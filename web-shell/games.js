// The three playable disks. Rules live in the pure engines; this file is input,
// rendering, sound, saving and the failure flow.
//
// Every game returns { outcome: "won" | "failed" | "quit", score, flavor }.
// A failed run is committed ONCE, plays exactly ONE scare (skippable), and only
// then returns to the lab. The optional AI line is requested while the scare plays
// and is shown in the aftermath only if it arrives in time.
import {
  settings, sleep, newRun, adoptRun, saveSnapshot, commitFailure, commitComplete, requestFlavor,
} from "./core.js";
import {
  print, input, showCanvas, clearCanvas, canvasText, ctx, canvas, readLine, showPrompt,
  cancelLine, ESC_SENTINEL, focusLossHooks, announce,
} from "./term.js";
import { sfx, applyVolume, duckSilence } from "./audio.js";
import { playScare } from "./scare.js";
import { SPRITES, TILES, drawSprite, drawTextTile } from "./sprites.js";
import { ruleLabel, tileDisplay, tileMatchesRule } from "./game-core.js";
import * as CE from "./crunch-engine.js";
import * as CR from "./crypt-engine.js";
import * as TE from "./terminal-engine.js";
import * as SM from "./step-mode.js";
import * as OD from "./odell-engine.js";
import { createOdellView, MENU_LABELS } from "./odell-view.js";

// Small canvas text (hints, footers, inactive status) uses the terminal's dim
// green: 7.8:1 on the screen background, so it stays readable at 9-12 px.
const DIM = "#58b87a";

// ---------- shared canvas loop with pause ----------
// Esc pauses (cooldowns/timers freeze because the engine is simply not ticked).
// Losing window focus also pauses and stays paused until the player acts.
// Resolves with the reason passed to finish(): a game event, "quit", or
// "error" when update/draw/onKey threw. Callers treat "error" like a quit
// (progress saved, back to the shell), never as a failure or a scare.
const PAUSE_SAVE_GAP_MS = 1000;
function canvasLoop({ update, draw, onKey, onPause, onQuitPaused }) {
  return new Promise((resolve) => {
    let paused = false, raf = 0, last = performance.now(), over = false;
    let lastPauseSave = -Infinity, pauseSaveTimer = 0;

    const finish = (reason) => {
      if (over) return; over = true;
      cancelAnimationFrame(raf);
      clearTimeout(pauseSaveTimer);
      input.keyHandler = null; input.onEscape = null;
      focusLossHooks.length = 0;
      resolve(reason);
    };
    const crash = (err) => {
      if (over) return;
      console.warn("HOLLOW II disk error:", err);
      try { if (onQuitPaused) onQuitPaused(); } catch { /* the save is best effort */ }
      finish("error");
    };
    // Pause saves are forced writes, so they are throttled to one per second
    // (with one trailing save) however fast pause is toggled.
    const savePaused = () => {
      if (!onPause) return;
      const wait = PAUSE_SAVE_GAP_MS - (performance.now() - lastPauseSave);
      if (wait <= 0) { lastPauseSave = performance.now(); onPause(); return; }
      if (pauseSaveTimer) return;
      pauseSaveTimer = setTimeout(() => {
        pauseSaveTimer = 0;
        if (over || !paused) return;
        lastPauseSave = performance.now(); onPause();
      }, wait);
    };
    const setPaused = (p) => {
      if (over || paused === p) return;
      paused = p;
      if (p) savePaused();
    };

    input.onEscape = () => setPaused(!paused);
    focusLossHooks.length = 0;
    focusLossHooks.push(() => setPaused(true));

    input.keyHandler = (e) => {
      const k = e.key.toLowerCase();
      if (paused) {
        if (k === "q") { e.preventDefault(); if (onQuitPaused) onQuitPaused(); finish("quit"); }
        else if (k === "m") { e.preventDefault(); settings.muted = !settings.muted; applyVolume(); }
        else if (k === " " || k === "enter") { e.preventDefault(); setPaused(false); }
        return;
      }
      try { onKey(e, finish); } catch (err) { crash(err); }
    };

    const frame = (now) => {
      if (over) return;
      const dt = Math.min(250, now - last); last = now;
      try {
        if (!paused) update(dt, finish);
        draw(paused);
        if (paused) drawPauseOverlay();
      } catch (err) { crash(err); return; }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
  });
}

// Mirrors a canvas game's status into the screen-reader live region. Each part
// is announced only when it changes, never every frame.
function statusMirror() {
  const last = {};
  return (parts) => {
    const changed = [];
    for (const [k, v] of Object.entries(parts)) {
      if (v && last[k] !== v) changed.push(v);
      last[k] = v;
    }
    if (changed.length) announce(changed.join(" "));
  };
}
const heartsText = (n) => `${n} ${n === 1 ? "heart" : "hearts"} left.`;
const PAUSED_TEXT = "Paused. Escape or Space resumes. Q quits the disk. M toggles sound.";

// A static outline around the player while immune, used instead of blinking
// under reduced motion.
function immuneOutline(x, y, size) {
  ctx.save();
  ctx.strokeStyle = "#d8ffe4"; ctx.lineWidth = 2;
  ctx.strokeRect(x - 3, y - 3, size + 6, size + 6);
  ctx.restore();
}

function drawPauseOverlay() {
  ctx.fillStyle = "rgba(2,10,5,0.78)";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  canvasText("PAUSED", canvas.width / 2, canvas.height / 2 - 40, 30, "#ffb000", "center");
  canvasText("ESC / SPACE resume", canvas.width / 2, canvas.height / 2 + 4, 14, "#4dff7a", "center");
  canvasText("Q quit disk (progress is saved)", canvas.width / 2, canvas.height / 2 + 26, 14, "#4dff7a", "center");
  canvasText(`M sound: ${settings.muted ? "MUTED" : "ON"}`, canvas.width / 2, canvas.height / 2 + 48, 14, "#4dff7a", "center");
}

// A saved run whose one ending already happened on screen but never reached the
// server (the commit failed, or the tab closed in between). Every disk treats it
// the same way: it is never replayed and never silently replaced. A win records
// its fragment; a loss is recorded once with no second scare. Then the aftermath.
async function settleEndedRun(runId, gameId, fragmentId, outcome, score = 0) {
  if (outcome === "won") await commitComplete(runId, gameId, fragmentId, score);
  else await commitFailure(runId, gameId, { alreadyPresented: true });
  return { outcome: "quit", score, ended: outcome === "won" ? "won" : "failed" };
}

async function failureSequence(runId, gameId, summary) {
  const { eventId, scare, repeated } = await commitFailure(runId, gameId);
  const flavorPromise = requestFlavor(eventId, "failure_taunt", summary); // never blocks the scare
  sfx.fail();
  await playScare(scare);
  showCanvas(false);
  const flavor = await Promise.race([flavorPromise, sleep(600).then(() => null)]);
  return { flavor, scare, repeated };
}

const MOVE_KEYS = {
  w: [0, -1], arrowup: [0, -1], s: [0, 1], arrowdown: [0, 1],
  a: [-1, 0], arrowleft: [-1, 0], d: [1, 0], arrowright: [1, 0],
};

// ============================================================================
//  Disk 1 - NUMBER CRUNCH AFTER DARK
// ============================================================================
const COSTUME_SPRITE = {
  vampire: "player_vampire", ghost: "player_ghost", pumpkin: "player_pumpkin", mummy: "player_mummy",
};
const ENEMY_SPRITE = { sheet_ghost: "ghost", pumpkin_stalker: "pumpkin", bandage_beast: "mummy" };

export async function playNumberCrunch(resume = null) {
  const endedAs = resume?.state?.status;
  if (endedAs === "won" || endedAs === "failed") {
    return settleEndedRun(resume.runId, "number-crunch", "frag-number-crunch", endedAs, resume.state.score ?? 0);
  }
  showCanvas(true);
  let s, runId;
  if (resume) {
    s = CE.restore(resume.state); runId = resume.runId; adoptRun(runId, resume.revision);
    s.accMs = 0;
  } else {
    const seed = (Math.random() * 2 ** 32) >>> 0;
    s = CE.createCrunchState({ seed, costume: settings.costume, difficulty: settings.difficulty });
    runId = await newRun("number-crunch", seed, settings.costume, settings.difficulty);
    s.message = "A fresh disk hums to life.";
  }
  await saveSnapshot(runId, CE.snapshot(s), "playing", s.now, true);

  const react = (events, finish) => {
    for (const ev of events) {
      if (ev.type === "eat_ok") sfx.eat();
      else if (ev.type === "eat_wrong") sfx.wrong();
      else if (ev.type === "enemy_hit") sfx.hit();
      else if (ev.type === "ability" || ev.type === "phase_absorb") sfx.ability();
      else if (ev.type === "trap_sprung" || ev.type === "mutate_warn") sfx.warn();
      else if (ev.type === "stage_clear") { sfx.stage(); saveSnapshot(runId, CE.snapshot(s), "stage", s.now, true); }
      else if (ev.type === "failed" || ev.type === "won") finish(ev.type);
    }
  };

  const mirror = statusMirror();
  const reason = await canvasLoop({
    update: (dt, finish) => react(CE.tick(s, dt), finish),
    draw: (paused) => {
      drawCrunch(s);
      mirror({
        rule: `Stage ${s.stageIndex + 1} of 3. ${ruleLabel(s.rule)}.`,
        hearts: heartsText(s.hearts),
        message: s.message,
        pause: paused ? PAUSED_TEXT : "",
      });
    },
    onKey: (e, finish) => {
      const k = e.key.toLowerCase();
      if (MOVE_KEYS[k]) { e.preventDefault(); sfx.move(); react(CE.move(s, ...MOVE_KEYS[k]), finish); }
      else if (k === " " || k === "enter") { e.preventDefault(); react(CE.eat(s), finish); }
      else if (k === "q") { e.preventDefault(); react(CE.useAbility(s), finish); }
      saveSnapshot(runId, CE.snapshot(s), "playing", s.now);
    },
    onPause: () => saveSnapshot(runId, CE.snapshot(s), "paused", s.now, true),
    onQuitPaused: () => saveSnapshot(runId, CE.snapshot(s), "paused", s.now, true),
  });

  if (reason === "quit" || reason === "error") {
    showCanvas(false);
    return { outcome: "quit", score: s.score, skipped: reason === "error" };
  }
  if (reason === "won") {
    sfx.win();
    await commitComplete(runId, "number-crunch", "frag-number-crunch", s.score);
    showCanvas(false);
    return { outcome: "won", score: s.score };
  }
  const { flavor, repeated } = await failureSequence(runId, "number-crunch",
    `ran out of hearts on stage ${s.stageIndex + 1} (${ruleLabel(s.rule)}) with score ${s.score}`);
  return { outcome: "failed", score: s.score, flavor, repeated, detail: `stage ${s.stageIndex + 1}` };
}

function drawCrunch(s) {
  clearCanvas();
  const padTop = 78, cols = CE.COLS, rows = CE.ROWS;
  const cell = Math.min((canvas.width - 80) / cols, (canvas.height - padTop - 54) / rows);
  const ox = (canvas.width - cell * cols) / 2, oy = padTop;
  const t = s.now;

  canvasText(ruleLabel(s.rule), canvas.width / 2, 12, 20, "#4dff7a", "center");
  canvasText(`STAGE ${s.stageIndex + 1}/3 · ${s.difficulty.toUpperCase()}`, 36, 42, 12, DIM);
  canvasText(`SCORE ${s.score}`, canvas.width / 2, 42, 14, "#ffb000", "center");
  canvasText("\u2665".repeat(s.hearts) + "\u00b7".repeat(3 - s.hearts), canvas.width - 36, 40, 16, "#ff4136", "right");
  const hint = s.costume === "pumpkin" ? `Q ${s.pumpkinUsed ? "USED" : "READY"}` : `Q ${CE.abilityStatus(s)}`;
  canvasText(`${s.costume.toUpperCase()}  ${hint}`, canvas.width / 2, 60, 11,
    CE.abilityStatus(s) === "READY" ? "#7dffa0" : DIM, "center");

  const mutCells = new Set(s.mutating.map((m) => m.cell));
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const gx = ox + x * cell, gy = oy + y * cell, i = y * cols + x;
    ctx.strokeStyle = "rgba(31,122,58,0.45)";
    ctx.strokeRect(gx, gy, cell, cell);
    const tile = s.board.tiles[i];
    if (!tile.value) continue;
    const reveal = CE.isHighlighting(s) && tileMatchesRule(tile.value, s.rule);
    if (reveal) { ctx.strokeStyle = "#ffb000"; ctx.lineWidth = 3; ctx.strokeRect(gx + 3, gy + 3, cell - 6, cell - 6); ctx.lineWidth = 1; }
    if (mutCells.has(i)) { ctx.strokeStyle = "#c86bff"; ctx.setLineDash([5, 4]); ctx.strokeRect(gx + 2, gy + 2, cell - 4, cell - 4); ctx.setLineDash([]); }
    // Every tile looks identical: the player has to do the math.
    drawTextTile(ctx, tileDisplay(tile), gx + cell / 2, gy + cell / 2, Math.floor(cell * 0.4),
      reveal ? "#ffb000" : "#4dff7a", true);
  }

  const sc = Math.max(1, Math.floor(cell / 8 * 0.8));
  for (const tr of s.traps) drawSprite(ctx, SPRITES.trap, ox + tr.x * cell + (cell - sc * 8) / 2, oy + tr.y * cell + (cell - sc * 8) / 2, sc);
  for (const en of s.enemies) {
    const gx = ox + en.x * cell + (cell - sc * 8) / 2, gy = oy + en.y * cell + (cell - sc * 8) / 2;
    drawSprite(ctx, SPRITES[ENEMY_SPRITE[en.type]], gx, gy, sc);
    if (en.telegraph) canvasText("!", gx + sc * 3, gy - sc * 4, sc * 5, "#ffb000");   // visible telegraph
  }
  // Immunity blinks the player; reduced motion shows a steady outline instead.
  const immune = CE.isImmune(s);
  const blink = immune && !settings.reducedMotion && Math.floor(t / 200) % 2 === 1;
  const px = ox + s.player.x * cell + (cell - sc * 8) / 2, py = oy + s.player.y * cell + (cell - sc * 8) / 2;
  if (!blink) {
    ctx.globalAlpha = CE.isPhasing(s) ? 0.45 : 1;
    drawSprite(ctx, SPRITES[COSTUME_SPRITE[s.costume] || "player"], px, py, sc);
    ctx.globalAlpha = 1;
  }
  if (immune && settings.reducedMotion) immuneOutline(px, py, sc * 8);
  canvasText(s.message, canvas.width / 2, canvas.height - 40, 13, "#7dffa0", "center");
  canvasText("ARROWS/WASD move · SPACE eat · Q costume power · ESC pause", canvas.width / 2, canvas.height - 18, 10, DIM, "center");
}

// ============================================================================
//  Disk 3 - CRYPT RUNNER
// ============================================================================
export async function playCryptRunner(content, resume = null) {
  const endedAs = resume?.state?.status;
  if (endedAs === "won" || endedAs === "failed") {
    return settleEndedRun(resume.runId, "crypt-runner", "frag-crypt-runner", endedAs, resume.state.score ?? 0);
  }
  showCanvas(true);
  let s, runId;
  if (resume) {
    s = CR.restore(content, resume.state); runId = resume.runId; adoptRun(runId, resume.revision); s.accMs = 0;
  } else {
    const seed = (Math.random() * 2 ** 32) >>> 0;
    s = CR.createCryptRun(content);
    runId = await newRun("crypt-runner", seed, settings.costume, settings.difficulty, content.contentVersion);
  }
  await saveSnapshot(runId, CR.snapshot(s), "playing", s.now, true);

  const react = (events, finish) => {
    for (const ev of events) {
      if (ev.type === "candle") sfx.candle();
      else if (ev.type === "warn") sfx.warn();
      else if (ev.type === "hit") sfx.hit();
      else if (ev.type === "map_clear") { sfx.stage(); saveSnapshot(runId, CR.snapshot(s), "stage", s.now, true); }
      else if (ev.type === "failed" || ev.type === "won") finish(ev.type);
    }
  };

  const mirror = statusMirror();
  const reason = await canvasLoop({
    update: (dt, finish) => react(CR.tick(s, dt), finish),
    draw: (paused) => {
      drawCrypt(s);
      mirror({
        map: `Crypt ${s.mapIndex + 1} of ${s.content.maps.length}.`,
        hearts: heartsText(s.hearts),
        candles: `Candles ${s.collected} of ${s.required}.`,
        message: s.message,
        pause: paused ? PAUSED_TEXT : "",
      });
    },
    onKey: (e, finish) => {
      const k = e.key.toLowerCase();
      if (MOVE_KEYS[k]) { e.preventDefault(); sfx.move(); react(CR.movePlayer(s, ...MOVE_KEYS[k]), finish); }
      else if (k === "q") { e.preventDefault(); s.message = "Q is reserved: costumes are cosmetic in this disk."; }
      saveSnapshot(runId, CR.snapshot(s), "playing", s.now);
    },
    onPause: () => saveSnapshot(runId, CR.snapshot(s), "paused", s.now, true),
    onQuitPaused: () => saveSnapshot(runId, CR.snapshot(s), "paused", s.now, true),
  });

  if (reason === "quit" || reason === "error") {
    showCanvas(false);
    return { outcome: "quit", score: s.score, skipped: reason === "error" };
  }
  if (reason === "won") {
    sfx.win();
    await commitComplete(runId, "crypt-runner", "frag-crypt-runner", s.score);
    showCanvas(false);
    return { outcome: "won", score: s.score };
  }
  const { flavor, repeated } = await failureSequence(runId, "crypt-runner",
    `was caught by skeletons in crypt ${s.mapIndex + 1} with ${s.collected} candles`);
  return { outcome: "failed", score: s.score, flavor, repeated, detail: `crypt ${s.mapIndex + 1}` };
}

function drawCrypt(s) {
  clearCanvas();
  const pad = 24;
  const cell = Math.min((canvas.width - pad * 2) / s.W, (canvas.height - 70) / s.H);
  const ox = (canvas.width - cell * s.W) / 2, oy = 38;
  const sc = Math.max(1, Math.floor(cell / 8));

  canvasText(`CRYPT RUNNER - crypt ${s.mapIndex + 1}/${s.content.maps.length}`, canvas.width / 2, 8, 16, "#4dff7a", "center");
  canvasText("\u2665".repeat(s.hearts) + "\u00b7".repeat(3 - s.hearts), 24, 10, 14, "#ff4136");
  canvasText(`CANDLES ${s.collected}/${s.required}`, canvas.width - 24, 10, 12, "#ffb000", "right");

  for (let y = 0; y < s.H; y++) for (let x = 0; x < s.W; x++) {
    const c = s.grid[y][x];
    if (c === "#") drawSprite(ctx, TILES.solid, ox + x * cell, oy + y * cell, sc);
    else if (c === "H") drawSprite(ctx, TILES.ladder, ox + x * cell, oy + y * cell, sc);
  }
  for (const cd of s.candles) drawSprite(ctx, TILES.candle, ox + cd.x * cell, oy + cd.y * cell, sc);
  drawSprite(ctx, TILES.exit, ox + s.exit.x * cell, oy + s.exit.y * cell, sc);

  for (const e of s.enemies) {
    const sprite = e.mode === "warn" ? SPRITES.skeleton_warn : SPRITES.skeleton;
    drawSprite(ctx, sprite, ox + e.x * cell, oy + e.y * cell, sc);
    if (e.mode === "warn") canvasText("!", ox + e.x * cell + sc * 3, oy + e.y * cell - sc * 5, sc * 6, "#ff4136");
    else if (e.mode === "chase") canvasText("»", ox + e.x * cell + sc * 2, oy + e.y * cell - sc * 5, sc * 6, "#ffb000");
  }
  const immune = CR.isImmune(s);
  const blink = immune && !settings.reducedMotion && Math.floor(s.now / 200) % 2 === 1;
  const px = ox + s.player.x * cell, py = oy + s.player.y * cell;
  if (!blink) drawSprite(ctx, SPRITES[COSTUME_SPRITE[settings.costume] || "player"], px, py, sc);
  if (immune && settings.reducedMotion) immuneOutline(px, py, sc * 8);

  canvasText(s.message, canvas.width / 2, canvas.height - 34, 12, "#7dffa0", "center");
  canvasText("ARROWS/WASD move & climb · Q locked (cosmetic costume) · ESC pause", canvas.width / 2, canvas.height - 16, 9, DIM, "center");
}

// ============================================================================
//  Disk 2 - THE MISSING DIRECTORY (typed terminal)
// ============================================================================
const AVATAR = { vampire: "[V]", ghost: "[G]", pumpkin: "[P]", mummy: "[M]" };

export async function playMissingDirectory(content, resume = null) {
  showCanvas(false);
  let state, runId;
  if (resume) {
    // EXIT leaves a resumable run (failed + exited); only a real ending is final.
    const saved = resume.state || {};
    if (saved.exited) { saved.failed = false; delete saved.exited; }
    // A saved run that already failed or completed has had its one outcome:
    // never replay it and never play a second scare (see settleEndedRun).
    if (saved.completed) {
      return settleEndedRun(resume.runId, "missing-directory", "frag-missing-directory", "won", 300 + (saved.integrity ?? 0) * 50);
    }
    if (saved.failed) return settleEndedRun(resume.runId, "missing-directory", "frag-missing-directory", "failed");
    state = saved; runId = resume.runId; adoptRun(runId, resume.revision);
    print("Resuming your saved session...", "line-dim");
  } else {
    const seed = (Math.random() * 2 ** 32) >>> 0;
    state = TE.createTerminalState(content);
    runId = await newRun("missing-directory", seed, settings.costume, settings.difficulty, content.contentVersion);
  }
  const save = (force = false) => saveSnapshot(runId, state, "playing", 0, force);
  await save(true);

  print("");
  print("THE MISSING DIRECTORY", "line-amber");
  print("An impossible file system. Repair the boot record. ESC saves and leaves.", "line-dim");
  print(`Integrity ${state.integrity}/${content.integrity}.  Type HELP. TAB completes.`, "line-dim");
  print(content.directories[state.cwd].description);

  input.onEscape = () => cancelLine();
  const complete = (head, word) => TE.complete(content, state, head, word);

  let quit = false;
  while (!state.completed && !state.failed) {
    const line = await readLine(`${AVATAR[settings.costume] || "[?]"} ${state.cwd} >`, { complete });
    if (line === ESC_SENTINEL) { quit = true; break; }
    const r = TE.runCommand(content, state, line);
    if (r.output) r.output.split("\n").forEach((l) => print(l, r.integrityLost ? "line-danger" : ""));
    if (r.integrityLost) sfx.wrong(); else if (r.progressed) sfx.candle();
    save(!!(r.progressed || r.integrityLost));
  }
  input.onEscape = null;
  showPrompt(false);

  if (quit) {
    await save(true);
    return { outcome: "quit", score: 0 };
  }
  if (state.completed) {
    sfx.win();
    await commitComplete(runId, "missing-directory", "frag-missing-directory", 300 + state.integrity * 50);
    return { outcome: "won", score: 300 + state.integrity * 50 };
  }
  if (state.exited) {
    state.failed = false; delete state.exited;   // leaving is not a failure; keep the run resumable
    await save(true);
    return { outcome: "quit", score: 0 };
  }
  print("Integrity lost. The cursor stops moving.", "line-danger");
  const { flavor, repeated } = await failureSequence(runId, "missing-directory", "lost all terminal integrity in the Missing Directory");
  return { outcome: "failed", score: 0, flavor, repeated, detail: "integrity 0" };
}

// ============================================================================
//  Accessible STEP MODE (Number Crunch = 1, Crypt Runner = 3)
//  Typed commands, one step at a time, full text descriptions. Scores are
//  recorded separately (mode "step"). Completing still earns the fragment.
// ============================================================================
export async function playStepMode(which, cryptContent) {
  showCanvas(false);
  const kind = which === 1 ? "crunch" : "crypt";
  const gameId = which === 1 ? "number-crunch" : "crypt-runner";
  const fragmentId = which === 1 ? "frag-number-crunch" : "frag-crypt-runner";
  const seed = (Math.random() * 2 ** 32) >>> 0;
  const s = kind === "crunch"
    ? CE.createCrunchState({ seed, costume: settings.costume, difficulty: settings.difficulty })
    : CR.createCryptRun(cryptContent);
  const runId = await newRun(gameId, seed, settings.costume, settings.difficulty,
    kind === "crypt" ? cryptContent.contentVersion : 1);

  print("");
  print(`STEP MODE: ${which === 1 ? "NUMBER CRUNCH AFTER DARK" : "CRYPT RUNNER"}`, "line-amber");
  SM.runStepCommand(kind, s, "HELP").lines.forEach((l) => print(l, "line-dim"));
  (kind === "crunch" ? SM.describeCrunch(s) : SM.describeCrypt(s)).forEach((l) => print(l));

  const words = SM.STEP_COMMANDS[kind];
  const complete = (head, word) => (head.trim() ? [] : words.filter((w) => w.startsWith(word.toUpperCase())));
  input.onEscape = () => cancelLine();
  let quit = false;

  while (s.status === "playing") {
    const line = await readLine("step >", { complete });
    if (line === ESC_SENTINEL) { quit = true; break; }
    const r = SM.runStepCommand(kind, s, line);
    for (const ev of r.events) {
      if (ev.type === "eat_ok" || ev.type === "candle") sfx.candle();
      else if (ev.type === "eat_wrong" || ev.type === "hit" || ev.type === "enemy_hit") sfx.hit();
      else if (ev.type === "warn") sfx.warn();
      else if (ev.type === "stage_clear" || ev.type === "map_clear") sfx.stage();
    }
    const danger = r.events.some((e) => ["eat_wrong", "hit", "enemy_hit", "failed"].includes(e.type));
    r.lines.forEach((l) => print(l, danger && l === r.lines[0] ? "line-danger" : ""));
    if (r.quit) { quit = true; break; }
  }
  input.onEscape = null;
  showPrompt(false);

  if (quit) return { outcome: "quit", score: s.score, step: true };
  if (s.status === "won") {
    sfx.win();
    await commitComplete(runId, gameId, fragmentId, s.score, "step");
    return { outcome: "won", score: s.score, step: true };
  }
  const { flavor, repeated } = await failureSequence(runId, gameId, `lost in step mode (${kind}) with score ${s.score}`);
  return { outcome: "failed", score: s.score, flavor, repeated, detail: "step mode", step: true };
}
// ============================================================================
//  Disk 4 - SOMETHING BELOW (Odell Lake)
//  MECC's Odell Lake on a green monitor. You are a fish; a creature appears and
//  you have until the timer runs out to pick Eat, Chase away, Ignore, Shallow
//  escape or Deep escape (no choice = Ignore). Outcomes come from the authentic
//  scoring matrix and are acted out in the water. Every five moves you become a
//  different species. The haunt rides on top: harmful choices feed the shape
//  below. Rules: odell-engine.js. Drawing and animation: odell-view.js.
// ============================================================================
const ODELL_DECIDE_MS = { beginner: 15000, standard: 10000, hard: 6000 };
const ODELL_KEYS = { e: "eat", c: "chase", i: "ignore", s: "shallow", d: "deep" };

// Menu box movement across the two rows: [Eat, Chase away, Ignore] / [Shallow, Deep].
function moveOdellBox(sel, key) {
  const row = sel < 3 ? 0 : 1;
  if (key === " " || key === "tab") return (sel + 1) % 5;
  if (key === "arrowright") return row === 0 ? (sel + 1) % 3 : sel === 3 ? 4 : 3;
  if (key === "arrowleft") return row === 0 ? (sel + 2) % 3 : sel === 3 ? 4 : 3;
  if (key === "arrowdown" || key === "arrowup") return row === 0 ? (sel === 2 ? 4 : 3) : (sel === 3 ? 0 : 2);
  return sel;
}

export async function playOdellLake(content, resume = null) {
  const endedAs = resume?.state?.status;
  if (endedAs === "won" || endedAs === "failed") {
    return settleEndedRun(resume.runId, "odell-lake", "frag-odell-lake", endedAs, resume.state.score ?? 0);
  }
  showCanvas(true);
  let s, runId;
  if (resume && resume.state?.status === "playing") {   // no usable state: start fresh
    s = OD.restore(content, resume.state); runId = resume.runId; adoptRun(runId, resume.revision);
  } else {
    const seed = (Math.random() * 2 ** 32) >>> 0;
    s = OD.createOdellRun(content, { seed });
    runId = await newRun("odell-lake", seed, settings.costume, settings.difficulty, content.contentVersion);
  }
  await saveSnapshot(runId, OD.snapshot(s), "playing", 0, true);

  // Authentic "play for points": creatures are not named. Beginner works like the
  // original's "go exploring" mode, where they are.
  const showNames = settings.difficulty === "beginner";
  const decideMs = ODELL_DECIDE_MS[settings.difficulty] ?? ODELL_DECIDE_MS.standard;
  const view = createOdellView(content, { reducedMotion: settings.reducedMotion, intensity: settings.intensity });
  const mirror = statusMirror();
  const sound = (k) => sfx[k]?.();
  const seeLine = () => (showNames ? `You see ${s.current.name}.` : "");

  let phase = "enter", sel = 0, timer = decideMs, lastTick = 0;
  let lines = [`You are a ${s.species.name}.`, "ARROWS or SPACE move the box. ENTER chooses. ESC pauses."];
  view.enter(s.current, s.species.id, true);

  const commit = (action) => {
    if (phase !== "decide") return;
    const prev = s.current;
    const events = action === "timeout" ? OD.timeOut(s) : OD.choose(s, action);
    if (!events.length || events[0].type === "invalid") return;
    for (const ev of events) {
      if (ev.type === "lurker_grow") sfx.lurkerGrow(ev.stage);
      else if (ev.type === "lurker_recede") sfx.lurkerRecede();
    }
    sfx.bubble();
    const o = s.lastOutcome;
    const pts = o.end ? "" : `  ${o.points >= 0 ? "+" : ""}${o.points}`;
    const grew = events.some((e) => e.type === "lurker_grow") && s.status === "playing";
    lines = [s.message + pts, grew ? `Below you: ${OD.lurkerDescription(s)}.` : ""];
    view.resolve(OD.outcomeScript(o, prev.id, s.caughtBy), sound);
    phase = "resolve";
    saveSnapshot(runId, OD.snapshot(s), "playing", 0, true);
  };

  const reason = await canvasLoop({
    update: (dt, finish) => {
      view.update(dt, s.lurker);
      if (phase === "enter" && !view.busy()) {
        phase = "decide"; timer = decideMs; sel = 0; lastTick = 0;
      } else if (phase === "decide") {
        timer -= dt;
        const secs = Math.ceil(timer / 1000);
        if (timer < 3000 && secs !== lastTick) { lastTick = secs; sfx.key(); }
        if (timer <= 0) commit("timeout");
      } else if (phase === "resolve" && !view.busy()) {
        if (s.status !== "playing") { finish(s.status); return; }
        phase = "enter";
        lines = [seeLine()];
        view.enter(s.current, s.species.id);
      }
    },
    draw: (paused) => {
      view.draw(ctx, {
        phase, sel, score: s.score, species: s.species.name, lines, showNames,
        timerFrac: phase === "decide" ? Math.max(0, timer / decideMs) : phase === "enter" ? 1 : 0,
        done: s.encounter, needed: s.needed,
      });
      mirror({
        species: `You are a ${s.species.name}.`,
        lines: lines.filter(Boolean).join(" "),
        choice: phase === "decide" ? `${MENU_LABELS[sel]} selected.` : "",
        pause: paused ? PAUSED_TEXT : "",
      });
    },
    onKey: (e) => {
      if (phase !== "decide") return;
      const k = e.key.toLowerCase();
      if (["arrowleft", "arrowright", "arrowup", "arrowdown", " ", "tab"].includes(k)) {
        e.preventDefault(); sel = moveOdellBox(sel, k); sfx.key(); return;
      }
      if (k === "enter") { e.preventDefault(); commit(OD.ACTIONS[sel]); return; }
      if (ODELL_KEYS[k]) { e.preventDefault(); sel = OD.ACTIONS.indexOf(ODELL_KEYS[k]); commit(ODELL_KEYS[k]); }
    },
    onPause: () => saveSnapshot(runId, OD.snapshot(s), "paused", 0, true),
    onQuitPaused: () => saveSnapshot(runId, OD.snapshot(s), "paused", 0, true),
  });

  // Quitting mid-animation cannot dodge an outcome that already happened.
  // An internal error ("error") is always treated as a quit, never a scare.
  if (reason === "error") { showCanvas(false); return { outcome: "quit", score: s.score, skipped: true }; }
  const result = reason === "quit" && s.status !== "playing" ? s.status : reason;
  if (result === "quit") { showCanvas(false); return { outcome: "quit", score: s.score }; }
  if (result === "won") {
    sfx.win();
    await commitComplete(runId, "odell-lake", "frag-odell-lake", s.score);
    showCanvas(false);
    return { outcome: "won", score: s.score };
  }

  // Caught: the water goes silent, then the mouth (the deep_mouth scare).
  // Intensity Off skips the silent beat; the scare itself is a still card then.
  if (settings.intensity !== "off") await duckSilence(900);
  const { flavor, repeated } = await failureSequence(runId, "odell-lake",
    s.caughtBy === "lurker"
      ? `the shape below rose and took the ${s.species.name} after ${s.encounter} encounters`
      : `the ${s.species.name} chose wrong and was taken after ${s.encounter} encounters`);
  return { outcome: "failed", score: s.score, flavor, repeated, detail: s.caughtBy === "lurker" ? "taken from below" : "caught" };
}
