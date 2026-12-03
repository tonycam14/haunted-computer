// ============================================================================
// demo.js - the DEMO command. A ~2-minute guided walkthrough for a time-boxed
// judge: it narrates and shows the signature beats back to back -
//   1. the premise and the CRT,
//   2. a scripted Number Crunch loss -> the monitor-lunge scare,
//   3. the disk label changing (IT REMEMBERS),
//   4. the behind-the-monitor set-piece (the room reveal),
//   5. the terminal disk solving itself for a moment,
//   6. an invitation to play for real.
//
// It is skippable (any key advances; ESC aborts). It does not touch saved
// progress: it uses a throwaway in-memory state and never commits runs.
// ============================================================================
import { sleep } from "./core.js";
import { print, typeLine, clearScreen, showPrompt, showCanvas, canvas, ctx, canvasText, clearCanvas, input } from "./term.js";
import { initAudio, sfx } from "./audio.js";
import { playScareById, isScareActive, handleScareKey } from "./scare.js";
import { applyHaunt } from "./experience.js";
import { SPRITES, drawSprite, drawTextTile } from "./sprites.js";

let abort = false;
let skipBeat = false;

// This capture handler sees every key first, so it also starts audio and hands
// Escape/Enter/Space to an active scare under the same rules as in a game.
function armSkip() {
  abort = false; skipBeat = false;
  const onKey = (e) => {
    initAudio();
    e.preventDefault(); e.stopImmediatePropagation();
    if (isScareActive()) { handleScareKey(e); return; }
    if (e.key === "Escape") abort = true;
    skipBeat = true;
  };
  document.addEventListener("keydown", onKey, true);
  return () => document.removeEventListener("keydown", onKey, true);
}

async function beat(ms) {
  skipBeat = false;
  const end = performance.now() + ms;
  while (performance.now() < end && !skipBeat && !abort) await sleep(40);
  skipBeat = false;
}

async function say(text, cls = "line-amber", speed = 22) {
  if (abort) return;
  await typeLine(text, cls, speed);
}

// A tiny fake board, drawn once, so the judge sees the game look without a full run.
function drawFakeBoard(highlightValid, playerX) {
  clearCanvas();
  const cols = 6, rows = 5, cell = 56, ox = (canvas.width - cols * cell) / 2, oy = 86;
  canvasText("EAT MULTIPLES OF 3", canvas.width / 2, 16, 20, "#6dffa0", "center");
  canvasText("STAGE 1/3 · STANDARD", 40, 46, 12, "#58b87a");
  canvasText("SCORE 300", canvas.width / 2, 46, 14, "#ffb000", "center");
  canvasText("\u2665\u2665\u00b7", canvas.width - 40, 44, 16, "#ff4136", "right");
  const vals = [9, 10, 12, 7, 18, 5, 6, 11, 3, 20, 15, 8, 24, 13, 30, 2, 21, 14, 27, 4, 1, 33, 16, 17, 36, 19, 22, 25, 28, 29];
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const gx = ox + x * cell, gy = oy + y * cell, v = vals[y * cols + x];
    ctx.strokeStyle = "rgba(88,184,122,0.45)"; ctx.strokeRect(gx, gy, cell, cell);
    const valid = v % 3 === 0;
    if (highlightValid && valid) { ctx.strokeStyle = "#ffb000"; ctx.lineWidth = 3; ctx.strokeRect(gx + 3, gy + 3, cell - 6, cell - 6); ctx.lineWidth = 1; }
    drawTextTile(ctx, String(v), gx + cell / 2, gy + cell / 2, 22, "#6dffa0", true);
  }
  drawSprite(ctx, SPRITES.player_vampire, ox + playerX * cell + 12, oy + 2 * cell + 12, 4);
  drawSprite(ctx, SPRITES.ghost, ox + 0 * cell + 12, oy + 4 * cell + 12, 4);
  canvasText("DEMO · press any key to advance · ESC to exit", canvas.width / 2, canvas.height - 16, 11, "#58b87a", "center");
}

// `hauntLevel` is the player's real level, restored when the tour ends.
export async function runDemo(hauntLevel = 0) {
  const unskip = armSkip();
  const prevKeyHandler = input.keyHandler;
  try {
    showCanvas(false);
    showPrompt(false);
    clearScreen();
    applyHaunt(0);

    print("DEMO WALKTHROUGH", "line-bright");
    print("A two-minute tour. Press any key to move on, ESC to leave early.", "line-dim");
    print("");
    await beat(1400); if (abort) return;

    await say("This is the HOLLOW II: an old classroom computer you never quite trust.");
    await beat(900); if (abort) return;
    await say("Each fictional floppy is a complete little game. Watch the first one.", "line-dim", 18);
    await beat(900); if (abort) return;

    // --- 1. the board ---
    showCanvas(true);
    for (let x = 1; x <= 3 && !abort; x++) { drawFakeBoard(false, x); sfx.move(); await beat(420); }
    drawFakeBoard(false, 3); sfx.eat(); await beat(500);
    if (abort) return;

    // --- 2. the loss and the scare ---
    showCanvas(true); drawFakeBoard(false, 3);
    await beat(500);
    showCanvas(false);
    print("");
    print("> the last heart is gone. a normal game would say GAME OVER.", "line-dim");
    await beat(900); if (abort) return;
    print("> this machine does something else.", "line-amber");
    await beat(700);
    await playScareById("monitor_lunge", 2400);
    if (abort) return;

    // --- 3. the disk label changes ---
    print("");
    await say("Lose, and the computer reacts. The disk in the drive is not what it was:", "line-dim", 18);
    await beat(500);
    print("        +------------------------+", "line-dim");
    print("        |   DISK 1  NUMBER CR--   |", "line-dim");
    await beat(500); sfx.corrupt();
    print("        |   DISK 1  IT REMEMBERS  |", "line-danger");
    print("        +------------------------+", "line-dim");
    await beat(1500); if (abort) return;

    // --- 4. escalation + the set-piece ---
    print("");
    await say("Keep failing and the haunting grows. The lab itself starts to change...", "line-dim", 18);
    for (let h = 1; h <= 5 && !abort; h++) { applyHaunt(h); sfx.corrupt(); await beat(420); }
    await beat(300); if (abort) { applyHaunt(0); return; }
    await say("...until it is no longer only on the screen.", "line-amber", 24);
    await beat(500);
    await playScareById("behind_monitor", 3000);
    applyHaunt(0);
    if (abort) return;

    // --- 5. the terminal disk ---
    print("");
    await say("A second disk is a typed adventure - a terminal that talks back:", "line-dim", 18);
    await beat(400);
    const script = [
      ["/LAB >", "read note.txt"], ["", "THE INDEX REMEMBERS THE LIGHT."],
      ["/LAB >", "take lamp"], ["", "Taken: LAMP."],
      ["/ARCHIVE >", "use lamp on index"], ["", "Three symbols surface: 3 1 4."],
    ];
    for (const [ps, line] of script) {
      if (abort) return;
      if (ps) { print(`${ps} ${line}`, "line-bright"); sfx.key(); } else { print(line, "line-dim"); }
      await beat(650);
    }
    await beat(800); if (abort) return;

    // --- 6. the invitation ---
    print("");
    await say("Three disks. Three fragments. Two endings - set it free, or seal it in.", "line-amber", 20);
    await beat(600);
    await say("Your turn. Type PLAY 1 to start, or DISKS to choose.", "line-bright", 24);
    print("");
  } finally {
    unskip();
    applyHaunt(hauntLevel);           // back to the player's own lab
    showCanvas(false);
    input.keyHandler = prevKeyHandler ?? null;
    if (abort) { print("Demo ended. Type HELP or DISKS.", "line-dim"); }
  }
}
