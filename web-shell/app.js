// ============================================================================
// HOLLOW II - the lab shell. Keyboard only: type commands at the prompt.
// Boot -> (first launch) onboarding -> shell loop -> disks -> aftermath.
// ============================================================================
import {
  session, bootstrapToken, api, settings, saveSettings, applyVisualSettings, sleep,
  loadResumable, isSessionEnded, RUNTIME,
} from "./core.js";
import {
  print, printBlock, typeLine, clearScreen, readLine, showPrompt, showCanvas, screenEl, input,
} from "./term.js";
import { initAudio, sfx, applyVolume, previewSound, startRoomHum } from "./audio.js";
import { COSTUMES } from "./crunch-engine.js";
import { playNumberCrunch, playMissingDirectory, playCryptRunner, playStepMode, playOdellLake } from "./games.js";
import { coldOpen, guidedIntro, applyHaunt, tubeCollapse, cinematicHold } from "./experience.js";
import { runDemo } from "./demo.js";

let profile = { hauntLevel: 0, fragments: [], sealAvailable: false, witnessed: [] };
const CONTENT = { crypt: null, directory: null, odell: null, persona: null };
let lastDisk = null;
let lastWasStep = false;

// The three CORE fragments reconstruct the Caretaker's boot routine (RELEASE).
// Disk 4 (Something Below) is a bonus disk: its fragment is extra and does not
// gate the ending, so the main arc and the "x/3" display stay intact.
const FRAGMENT_IDS = ["frag-number-crunch", "frag-missing-directory", "frag-crypt-runner"];
const DISK_NAMES = {
  1: "NUMBER CRUNCH AFTER DARK", 2: "THE MISSING DIRECTORY", 3: "CRYPT RUNNER", 4: "SOMETHING BELOW",
};
const GAME_IDS = { 1: "number-crunch", 2: "missing-directory", 3: "crypt-runner", 4: "odell-lake" };
const coreFragments = () => profile.fragments.filter((f) => FRAGMENT_IDS.includes(f)).length;

// ---------- boot ----------
// The cinematic cold open lives in experience.js. As the haunt level rises, the
// boot sequence itself corrupts: the Caretaker's whispers bleed into the BIOS.
async function bootSequence() {
  showPrompt(false);
  await coldOpen(profile.hauntLevel >= 1);
  // Corrupting boot: one extra whisper line per haunt level, from the persona.
  const whispers = CONTENT.persona?.boot_whispers;
  if (whispers && profile.hauntLevel > 0) {
    const line = whispers[Math.min(whispers.length - 1, profile.hauntLevel)];
    if (line) { sfx.corrupt(); await typeLine(line, "line-danger", 22); await cinematicHold(500); }
  }
  print("");
}

// Why the backend is unusable, if it is. Printed after the cold open (which
// clears the screen) and reused by the "content unavailable" lines.
let bootNotice = null;
const unavailable = () => (RUNTIME === "browser" ? "it did not download" : session.ended ? "this session has ended" : "backend offline");

async function loadAll() {
  try {
    const cfg = await api("/api/config");
    session.mode = cfg.mode; session.dataDir = cfg.dataDir;
    await refreshProfile();
    CONTENT.crypt = await api("/api/content/crypt-runner");
    CONTENT.directory = await api("/api/content/missing-directory");
    CONTENT.odell = await api("/api/content/odell-lake");
    CONTENT.persona = await api("/api/content/persona");
  } catch (e) {
    // The token is never stored, so a reloaded page (or a restarted server)
    // gets 401s. That is a finished session, not an offline backend.
    bootNotice = RUNTIME === "browser"
      ? ["(some disks did not download - check your connection and reload the page)", "line-dim"]
      : isSessionEnded(e)
        ? ["This session has ended. Restart HOLLOW II from its launcher window (Ctrl+C, then start it again).", "line-amber"]
        : ["(backend offline - saves and some disks are limited)", "line-dim"];
  }
}

async function refreshProfile() {
  try { profile = await api("/api/profile"); } catch { /* keep last known */ }
}

// ---------- first-launch onboarding ----------
async function onboarding() {
  print("FIRST BOOT SETUP", "line-amber");
  print("This is a horror-themed arcade: dark rooms, ghostly figures, short scares", "line-dim");
  print("after you lose a run. No flashing strobes. You can change anything later.", "line-dim");
  print("");
  // The browser build has no Bedrock, so it does not ask about live mode.
  if (RUNTIME !== "browser") {
    const mode = (await readLine("Mode? [O]ffline arcade (default) or [L]ive Bedrock flavor >")).trim().toLowerCase();
    if (mode.startsWith("l")) { print("You can finish live setup any time with the SETUP command.", "line-dim"); }
  }
  const inten = (await readLine("Scare intensity? OFF / MILD / FULL (default FULL) >")).trim().toLowerCase();
  if (["off", "mild", "full"].includes(inten)) settings.intensity = inten;
  const mot = (await readLine("Reduced motion (cuts instead of camera moves)? y/N >")).trim().toLowerCase();
  settings.reducedMotion = mot.startsWith("y") || settings.reducedMotion;
  const read = (await readLine("Hard to read the glowing text? Turn on readable mode (crisp, no glow)? y/N >")).trim().toLowerCase();
  settings.readable = read.startsWith("y");
  const vol = (await readLine("Sound volume 0-10 (default 6; a short preview plays) >")).trim();
  if (/^\d+$/.test(vol)) settings.volume = Math.min(10, Number(vol)) / 10;
  applyVolume(); previewSound();
  settings.onboarded = true;
  saveSettings();
  print("Saved.", "line-amber");
  print("");
}

// ---------- status and ambient beats ----------
function statusBar() {
  const marks = FRAGMENT_IDS.map((f) => (profile.fragments.includes(f) ? "■" : "□")).join("");
  const bonus = profile.fragments.includes("frag-odell-lake") ? "  +LAKE" : "";
  print(`HAUNT ${profile.hauntLevel}/5   FRAGMENTS ${marks} ${coreFragments()}/3${bonus}   COSTUME ${settings.costume.toUpperCase()}   ${settings.difficulty.toUpperCase()}   MODE ${session.mode.toUpperCase()}`, "line-amber");
}

const AMBIENT = [
  null,
  "The boot text was different last time. You are almost sure.",
  "Beside the keyboard, a paperclip sits where you did not leave it.",
  "A disk label has been rewritten in pencil: IT REMEMBERS.",
  "A silhouette stands in the dark behind the glass. It is not your reflection.",
  "The room behind you is lit now. Someone is waiting in it.",
];

// Only shown in safe pauses (lab prompt), never during a required action.
async function ambientBeat() {
  const line = AMBIENT[Math.min(5, profile.hauntLevel)];
  if (!line) return;
  print(line, "line-dim");
  const beat = `ambient_${profile.hauntLevel}`;
  if (!(profile.witnessed || []).includes(beat)) {
    try { await api("/api/profile/witness", { method: "POST", body: JSON.stringify({ beat }) }); } catch { /* optional */ }
  }
}

function authoredLine(...kinds) {
  for (const kind of kinds) {
    const pool = CONTENT.persona?.fallbacks?.[kind];
    if (pool?.length) return pool[Math.floor(Math.random() * pool.length)];
  }
  return null;
}

// Picks the most specific Caretaker reaction available for a failed run, so
// even offline the presence feels like it was watching THIS run.
function memoryTaunt(gameId, repeated) {
  return authoredLine(
    repeated ? "failure_repeat" : `failure_${gameId}`,
    `failure_${gameId}`,
    "failure_taunt",
  );
}

function caretaker(line) {
  if (!line) return;
  print(`  \u201c${line.line}\u201d`, line.tone === "teasing" ? "line-amber" : "line-dim");
}

// ---------- disks ----------
const DISKS = `
  1  NUMBER CRUNCH AFTER DARK   PLAY 1   math arcade, 3 stages, costume powers
  2  THE MISSING DIRECTORY      PLAY 2   typed command-line adventure
  3  CRYPT RUNNER               PLAY 3   ladder maze, 5 candles, 2 skeletons
  4  SOMETHING BELOW            PLAY 4   be a lake fish: eat/chase/ignore/escape
  (Disks 1-3 unlock the ending. Disk 4 is a bonus. RESUME <n> continues a saved
   run.  STEP 1 / STEP 3 = accessible step mode)`;

async function runDisk(n, resume = false) {
  if (!DISK_NAMES[n]) { print("No such disk. Try PLAY 1, 2, 3 or 4.", "line-danger"); return; }
  lastDisk = n; lastWasStep = false;
  let saved = null;
  if (resume) {
    saved = await loadResumable(GAME_IDS[n]);
    if (!saved) { print("No saved run on that disk. Use PLAY to start fresh.", "line-dim"); return; }
  } else {
    const existing = await loadResumable(GAME_IDS[n]);
    if (existing) print("A saved run exists on this disk. RESUME " + n + " continues it; starting fresh replaces it.", "line-dim");
  }
  if (n === 2 && !CONTENT.directory) { print(`Disk 2 content unavailable (${unavailable()}).`, "line-danger"); return; }
  if (n === 3 && !CONTENT.crypt) { print(`Disk 3 content unavailable (${unavailable()}).`, "line-danger"); return; }
  if (n === 4 && !CONTENT.odell) { print(`Disk 4 content unavailable (${unavailable()}).`, "line-danger"); return; }

  if (!resume) {
    print(`Loading disk ${n}: ${DISK_NAMES[n]} as ${settings.costume.toUpperCase()}...`, "line-dim");
    sfx.drive(); await sleep(450);
  }
  const resumeArg = saved ? { runId: saved.runId, revision: saved.revision, state: saved.state } : null;
  const prevHaunt = profile.hauntLevel;          // before the run, so a rise can be heard
  let result;
  if (n === 1) result = await playNumberCrunch(resumeArg);
  else if (n === 2) result = await playMissingDirectory(CONTENT.directory, resumeArg);
  else if (n === 3) result = await playCryptRunner(CONTENT.crypt, resumeArg);
  else result = await playOdellLake(CONTENT.odell, resumeArg);

  await aftermath(n, result, prevHaunt);
}

async function runStep(n) {
  if (n !== 1 && n !== 3) { print("Step mode is for disk 1 or 3. Disk 2 is already fully typed.", "line-dim"); return; }
  if (n === 3 && !CONTENT.crypt) { print(`Disk 3 content unavailable (${unavailable()}).`, "line-danger"); return; }
  lastDisk = n; lastWasStep = true;
  const prevHaunt = profile.hauntLevel;
  const result = await playStepMode(n, CONTENT.crypt);
  await aftermath(n, result, prevHaunt);
}

async function aftermath(n, r, prevHaunt = profile.hauntLevel) {
  await refreshProfile();
  applyHaunt(profile.hauntLevel);                // the lab visibly decays/heals
  if (profile.hauntLevel > prevHaunt && profile.hauntLevel >= 1) sfx.corrupt();

  print("");
  if (r.outcome === "won") {
    const last = coreFragments() >= 3 && n !== 4;
    const label = n === 4 ? "a strange extra fragment, cold and wet" : "Clean boot fragment recovered";
    print(`DISK COMPLETE - ${DISK_NAMES[n]}. ${label}. Score ${r.score}${r.step ? " (step-mode score)" : ""}.`, "line-amber");
    caretaker(authoredLine(last ? "success_last_fragment" : "success_remark", "success_remark"));
  } else if (r.outcome === "failed") {
    print(`Run failed (${r.detail || "no hearts left"}). Score ${r.score}.`, "line-danger");
    // Prefer a live AI line; otherwise a memory-aware authored taunt for THIS disk.
    const line = r.flavor && r.flavor.line
      ? { line: r.flavor.line, tone: r.flavor.tone }
      : memoryTaunt(GAME_IDS[n], !!r.repeated);
    caretaker(line);
    print("RETRY to try again  ·  DISKS to change disk  ·  QUIT to leave", "line-dim");
  } else if (r.skipped) {
    // The disk hit an internal error: treated like a quit, never a scare.
    print(`The disk skipped. Progress saved.  RESUME ${n} to continue.`, "line-dim");
  } else if (r.ended) {
    print(r.ended === "won"
      ? `That saved run was already complete. Its fragment is recorded now. PLAY ${n} starts a fresh one.`
      : `That saved run had already ended in a loss. It counts once. PLAY ${n} starts a fresh one.`, "line-dim");
  } else if (r.step) {
    print("You leave step mode. Step-mode runs start fresh each time.", "line-dim");
  } else {
    print("Disk ejected. Progress saved.  RESUME " + n + " to continue.", "line-dim");
  }
  statusBar();
  if (r.outcome !== "failed") await ambientBeat();
  if (coreFragments() >= 3) print("All three core fragments recovered. Type RELEASE to finish the Caretaker's boot routine.", "line-bright");
  if (profile.sealAvailable) print("The machine is loud. You could SEAL it.", "line-bright");
}

// ---------- endings ----------
async function ending(kind) {
  const text = CONTENT.persona?.endings?.[kind]
    ?? (kind === "release" ? "The boot routine completes. The lab is quiet." : "You close the machine. The haunting folds inward.");
  print("");
  showPrompt(false);
  if (kind === "release") {
    // The screen calms: the haunt decay lifts as the routine completes.
    applyHaunt(0);
    sfx.release();
  } else {
    sfx.seal();
  }
  for (const line of text.split(/(?<=[.])\s+/)) { await typeLine(line, "line-bright", 26); await cinematicHold(650); }
  try { await api("/api/profile/witness", { method: "POST", body: JSON.stringify({ beat: `ending_${kind}` }) }); } catch { /* optional */ }
  print("");
  if (kind === "release") {
    await typeLine("        -- the end --", "line-amber", 40);
    print("");
    print("Thank you for playing. The lab is quiet now. Stay a while, or type QUIT to close.", "line-dim");
  } else {
    print(RUNTIME === "browser"
      ? "Your progress is kept in this browser. Reload the page to return."
      : "Your progress is kept. Start HOLLOW II again from its launcher to return.", "line-dim");
    await readLine("Press ENTER to power down >");
    await tubeCollapse();
    input.keyHandler = () => {};
  }
}

function powerDown() {
  showPrompt(false);
  screenEl.style.transition = "opacity 1.2s";
  screenEl.style.opacity = "0";
  input.keyHandler = () => {};
}

// ---------- optional live setup ----------
async function setupFlow() {
  if (RUNTIME === "browser") {
    print("Live Bedrock flavor is only in the downloadable version.", "line-dim");
    print("This web version has no AI and no account, and it contacts no other server.", "line-dim");
    return;
  }
  print("Optional Bedrock flavor. Offline play needs none of this.", "line-dim");
  print("A connection test sends one small, potentially billable request.", "line-dim");
  const region = (await readLine("AWS region >")).trim();
  const model = (await readLine("Model or inference-profile id >")).trim();
  const key = (await readLine("Bedrock API key (masked, TAB reveals) >", { mask: true })).trim();
  if (!region || !model || !key) { print("Setup cancelled; staying offline.", "line-dim"); return; }
  try {
    await api("/api/config", { method: "POST", body: JSON.stringify({ mode: "live", region, modelId: model }) });
    await api("/api/credentials", { method: "POST", body: JSON.stringify({ key }) });
    print("Key held in process memory for this session only. It is never written to disk.", "line-dim");
    const test = (await readLine("Run the connection test now? y/N >")).trim().toLowerCase();
    if (test.startsWith("y")) {
      print("Testing (one small request)...", "line-dim");
      const r = await api("/api/bedrock/test", { method: "POST", body: "{}" });
      print(r.ok ? r.message : `Test failed [${r.category}]: ${r.message}`, r.ok ? "line-amber" : "line-danger");
      if (r.usage) print(`Usage reported by Bedrock: ${r.usage.inputTokens ?? "?"} in / ${r.usage.outputTokens ?? "?"} out tokens.`, "line-dim");
      if (!r.ok) print("Offline play and your saves are unaffected.", "line-dim");
    }
    const cfg = await api("/api/config"); session.mode = cfg.mode;
  } catch { print("Setup failed. Offline play is unaffected.", "line-danger"); }
}

async function resetFlow() {
  print("RESET clears story progress (haunt, fragments, saves). Scores and settings are kept unless you say ALL.", "line-dim");
  const ans = (await readLine("Type STORY, ALL or nothing to cancel >")).trim().toLowerCase();
  if (ans !== "story" && ans !== "all") { print("Reset cancelled.", "line-dim"); return; }
  const sure = (await readLine(`Really reset ${ans.toUpperCase()}? yes/no >`)).trim().toLowerCase();
  if (sure !== "yes") { print("Reset cancelled.", "line-dim"); return; }
  try {
    await api("/api/profile/reset", { method: "POST", body: JSON.stringify({ story: true, scores: ans === "all" }) });
    await refreshProfile();
    print("The haunting recedes.", "line-amber");
  } catch { print("Could not reach the backend.", "line-danger"); }
}

// ---------- settings commands ----------
const HELP = `
  DISKS / PLAY <1-4>     list disks, load one        RESUME <n>   continue a saved run
  RETRY                  replay the last disk        STATUS       haunt, fragments, settings
  STEP <1|3>             accessible step mode: typed moves, full text descriptions
  COSTUME [name]         vampire ghost pumpkin mummy DIFFICULTY <beginner|standard|hard>
  SOUND <0-10|on|off>    volume / mute               INTENSITY <off|mild|full>   scare level
  MOTION <on|off>        reduced motion              CRT <on|off>   scanlines/curvature
  READABLE <on|off>      remove text glow (crisp)    CONTRAST <on|off>   high contrast
  SETUP                  optional Bedrock flavor
  RELEASE / SEAL         endings                     RESET        clear story progress
  DEMO                   a 2-minute guided tour of the signature moments
  CLEAR  HELP  QUIT      In a game: ESC pauses, Q quits from the pause screen.`;

function onOff(v) { return ["on", "yes", "y", "1", "true"].includes(String(v).toLowerCase()); }

function costumeCards() {
  print("COSTUMES (cosmetic only in Crypt Runner and Missing Directory):", "line-dim");
  for (const [id, c] of Object.entries(COSTUMES)) {
    print(`  ${id === settings.costume ? "▶" : " "} ${c.label.padEnd(8)} ${c.blurb}`, id === settings.costume ? "line-amber" : "");
  }
}

const SHELL_WORDS = ["HELP", "DEMO", "DISKS", "PLAY", "RESUME", "STEP", "RETRY", "STATUS", "COSTUME", "DIFFICULTY", "SOUND", "INTENSITY",
  "MOTION", "CRT", "READABLE", "CONTRAST", "SETUP", "RELEASE", "SEAL", "RESET", "CLEAR", "QUIT"];

async function handle(raw) {
  const parts = raw.trim().split(/\s+/);
  const cmd = (parts[0] || "").toUpperCase();
  const arg = (parts[1] || "").toLowerCase();
  if (!cmd) return true;

  switch (cmd) {
    case "HELP": printBlock(HELP, "line-dim"); break;
    case "DISKS": printBlock(DISKS, "line-dim"); break;
    case "PLAY": await runDisk(Number(arg)); break;
    case "RESUME": await runDisk(Number(arg), true); break;
    case "STEP": await runStep(Number(arg)); break;
    case "RETRY":
      if (!lastDisk) print("Nothing to retry yet. Try DISKS.", "line-dim");
      else if (lastWasStep) await runStep(lastDisk);
      else await runDisk(lastDisk);
      break;
    case "STATUS":
      await refreshProfile(); statusBar();
      print(`Sound ${settings.muted ? "MUTED" : Math.round(settings.volume * 10) + "/10"}  Intensity ${settings.intensity.toUpperCase()}  Reduced motion ${settings.reducedMotion ? "ON" : "OFF"}  CRT ${settings.crt ? "ON" : "OFF"}  Readable ${settings.readable ? "ON" : "OFF"}  Contrast ${settings.highContrast ? "HIGH" : "NORMAL"}`, "line-dim");
      print(`Data: ${session.dataDir}`, "line-dim");
      break;
    case "COSTUME":
      if (COSTUMES[arg]) { settings.costume = arg; saveSettings(); print(`Costume set to ${arg.toUpperCase()}. ${COSTUMES[arg].blurb}`, "line-amber"); }
      else costumeCards();
      break;
    case "DIFFICULTY":
      if (["beginner", "standard", "hard"].includes(arg)) { settings.difficulty = arg; saveSettings(); print(`Difficulty ${arg.toUpperCase()}.`, "line-amber"); }
      else print("DIFFICULTY beginner | standard | hard", "line-dim");
      break;
    case "SOUND":
      if (/^\d+$/.test(arg)) { settings.volume = Math.min(10, Number(arg)) / 10; settings.muted = false; applyVolume(); saveSettings(); previewSound(); print(`Volume ${Math.round(settings.volume * 10)}/10.`, "line-dim"); }
      else if (arg === "off") { settings.muted = true; applyVolume(); saveSettings(); print("Muted.", "line-dim"); }
      else if (arg === "on") { settings.muted = false; applyVolume(); saveSettings(); previewSound(); print("Sound on.", "line-dim"); }
      else print("SOUND <0-10> | on | off", "line-dim");
      break;
    case "INTENSITY":
      if (["off", "mild", "full"].includes(arg)) { settings.intensity = arg; saveSettings(); print(`Scare intensity ${arg.toUpperCase()}.`, "line-amber"); }
      else print("INTENSITY off | mild | full", "line-dim");
      break;
    case "MOTION": settings.reducedMotion = onOff(arg) ? true : arg === "off" ? false : settings.reducedMotion; saveSettings(); print(`Reduced motion ${settings.reducedMotion ? "ON" : "OFF"}.`, "line-dim"); break;
    case "CRT": settings.crt = arg === "off" ? false : arg === "on" ? true : !settings.crt; saveSettings(); print(`CRT effects ${settings.crt ? "ON" : "OFF"}.`, "line-dim"); break;
    case "READABLE": settings.readable = arg === "off" ? false : arg === "on" ? true : !settings.readable; saveSettings(); print(`Readable mode ${settings.readable ? "ON (glow removed)" : "OFF"}.`, "line-amber"); break;
    case "CONTRAST": settings.highContrast = arg === "off" ? false : arg === "on" ? true : !settings.highContrast; saveSettings(); print(`High contrast ${settings.highContrast ? "ON" : "OFF"}.`, "line-dim"); break;
    case "SETUP": await setupFlow(); break;
    case "RESET": await resetFlow(); break;
    case "CLEAR": clearScreen(); break;
    case "DEMO": await runDemo(profile.hauntLevel); break;
    case "RELEASE":
      await refreshProfile();
      if (coreFragments() >= 3) await ending("release");
      else print(`The boot routine is incomplete. Core fragments ${coreFragments()}/3.`, "line-danger");
      break;
    case "SEAL":
      await refreshProfile();
      if (profile.sealAvailable) await ending("seal");
      else print("Nothing is loud enough to seal. The haunting is not at its peak.", "line-danger");
      break;
    case "QUIT": case "EXIT":
      print("Powering down HOLLOW II. You can close this tab.", "line-dim");
      try { await api("/api/app/exit", { method: "POST", body: "{}" }); } catch { /* already gone */ }
      powerDown();
      return false;
    default: print(`Unknown command: ${cmd}. Type HELP.`, "line-danger");
  }
  return true;
}

async function shellLoop() {
  const complete = (head, word) => {
    if (head.trim() !== "") return [];
    return SHELL_WORDS.filter((w) => w.startsWith(word.toUpperCase()));
  };
  for (;;) {
    const raw = await readLine("HOLLOW:\\>", { complete });
    if (!(await safeHandle(raw))) return;
  }
}

// A broken command must never take the prompt with it.
async function safeHandle(raw) {
  try {
    return await handle(raw);
  } catch (e) {
    console.warn("HOLLOW II command failed:", e);
    input.keyHandler = null; input.onEscape = null;
    showCanvas(false);
    print("The machine hiccups. That command did not finish.", "line-dim");
    return true;
  }
}

// ---------- main ----------
async function main() {
  bootstrapToken();
  applyVisualSettings();
  await loadAll();
  applyHaunt(profile.hauntLevel);                 // a returning player's lab already shows its decay
  const firstTime = !settings.onboarded;
  await bootSequence();
  if (bootNotice) print(...bootNotice);
  if (firstTime) await onboarding();
  statusBar();
  await ambientBeat();
  initAudio(); startRoomHum();

  if (firstTime) {
    // New players get walked in, not handed a command list.
    const ans = await guidedIntro(readLine);
    if (ans === "PLAY 1" || ans === "1" || ans === "PLAY") { await safeHandle("PLAY 1"); }
    else if (ans === "DEMO") { await safeHandle("DEMO"); }
    else if (ans === "HELP" || ans === "") { printBlock(HELP, "line-dim"); }
    else if (!(await safeHandle(ans))) return;
  } else {
    print("Type HELP for commands, DISKS to load one, or DEMO for a quick tour.", "line-dim");
  }
  await shellLoop();
}

main();
