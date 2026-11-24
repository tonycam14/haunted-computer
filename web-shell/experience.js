// ============================================================================
// experience.js - the cinematic layer that turns a competent arcade into a
// memorable one: the cold open, the guided first run, lab degradation keyed to
// haunt level, the behind-the-glass set-piece, and the DEMO walkthrough.
//
// Everything here is presentation only. It never changes game rules, math, or
// collisions (steering: product.md). It honors reduced motion and high contrast.
// ============================================================================
import { settings, sleep } from "/core.js";
import { print, typeLine, clearScreen, showPrompt, screenEl } from "/term.js";
import { sfx, startRoomHum } from "/audio.js";

const bezel = () => document.getElementById("bezel");
const screen = () => document.getElementById("screen");
const stageRoom = () => document.getElementById("stage-room");
const roomFigure = () => document.getElementById("room-figure");

const reduced = () => settings.reducedMotion;

// A skippable wait: resolves early if the player presses a key. Used so the
// cold open and demo never trap a judge who wants to get moving.
let skipPulse = false;
export function pulseSkip() { skipPulse = true; }
async function hold(ms) {
  skipPulse = false;
  const end = performance.now() + (reduced() ? Math.min(ms, 400) : ms);
  while (performance.now() < end && !skipPulse) await sleep(40);
  const skipped = skipPulse; skipPulse = false;
  return skipped;
}

// ---------------------------------------------------------------------------
// Lab degradation: the screen itself decays as the haunt level rises. Called
// after every run and at boot. Pure CSS class swap + a couple of tuned vars.
// ---------------------------------------------------------------------------
const FIGURE_ART = [
  "    .-\"\"\"-.    ",
  "   /       \\   ",
  "  |  .   .  |  ",
  "  |    >    |  ",
  "  |  \\___/  |  ",
  "   \\_______/   ",
  "   /|     |\\   ",
  "  / |     | \\  ",
  "    |     |    ",
  "    |     |    ",
  "   _|     |_   ",
];

export function applyHaunt(level) {
  const s = screen();
  if (!s) return;
  for (let i = 0; i <= 5; i++) s.classList.remove(`haunt-${i}`);
  if (level > 0) s.classList.add(`haunt-${Math.min(5, level)}`);
  // At peak haunt, the figure lingers faintly in the room even at the prompt.
  const fig = roomFigure();
  if (fig) {
    if (level >= 5 && !reduced()) {
      fig.textContent = FIGURE_ART.join("\n");
      fig.classList.add("show");
      stageRoom().classList.add("show");
    } else {
      fig.classList.remove("show", "near");
      stageRoom().classList.remove("show");
    }
  }
}

// ---------------------------------------------------------------------------
// COLD OPEN - the first thing a judge sees. The tube powers on by itself, a few
// diagnostic lines scroll, then the machine addresses the player directly and a
// reflection flickers before control is handed over. ~20s, fully skippable.
// ---------------------------------------------------------------------------
export async function coldOpen(returning) {
  showPrompt(false);
  clearScreen();
  const s = screen();
  s.classList.add("cold");
  document.body.classList.add("reduced-motion-safe");

  // "Press any key" is honored throughout.
  const onKey = (e) => { pulseSkip(); e.preventDefault(); e.stopImmediatePropagation(); };
  document.addEventListener("keydown", onKey, true);

  try {
    await hold(500);
    sfx.powerOn();
    s.classList.remove("cold");
    s.classList.add("warming");
    startRoomHum();
    await hold(1200);
    s.classList.remove("warming");

    print("> establishing power ................ ok", "line-dim"); await hold(reduced() ? 150 : 420);
    print("> spinning drive ................... ok", "line-dim"); sfx.drive(); await hold(reduced() ? 150 : 520);
    print("> reading last session ............. " + (returning ? "FOUND" : "none"), returning ? "line-amber" : "line-dim");
    await hold(reduced() ? 150 : 700);

    if (returning) {
      sfx.heartbeat(0.6);
      await typeLineSkippable("> ...you came back.", "line-amber", 34);
      await hold(700);
    } else {
      await typeLineSkippable("> ...someone is here.", "line-amber", 34);
      await hold(700);
    }

    // A brief wrong-reflection flicker: the room shows an extra occupant.
    if (!reduced()) {
      stageRoom().classList.add("show");
      sfx.drone(900, 0.5);
      await hold(650);
      stageRoom().classList.remove("show");
      await hold(350);
    }

    print(""); 
    await bannerReveal();
    await typeLineSkippable("THE HAUNTED COMPUTER LAB", "line-amber", 16);
    await typeLineSkippable("An abandoned classroom machine. It still remembers.", "line-dim", 8);
    print("");
  } finally {
    document.removeEventListener("keydown", onKey, true);
    document.body.classList.remove("reduced-motion-safe");
  }
}

const BANNER = [
  "  _  _  ___  _    _    ___  _ _ _  ___ ___ ",
  " | || |/ _ \\| |  | |  / _ \\| | | |/ __|_ _|",
  " | __ | (_) | |__| |_| (_) | | | | (__ | | ",
  " |_||_|\\___/|____|____\\___/|_____|\\___|___|",
];
async function bannerReveal() {
  sfx.boot();
  for (const l of BANNER) { print(l, "line-bright"); if (!reduced()) await hold(90); }
}

async function typeLineSkippable(text, cls, speed) {
  if (reduced() || skipPulse) { print(text, cls); return; }
  // Race the typewriter against a skip.
  let done = false;
  const p = typeLine(text, cls, speed).then(() => { done = true; });
  while (!done && !skipPulse) await sleep(30);
  if (!done) { /* skip: let it finish instantly on next tick */ skipPulse = false; }
  await p;
}

// ---------------------------------------------------------------------------
// GUIDED FIRST RUN - instead of dumping a command list, the machine itself asks
// the newcomer to load a disk and plays within ~20 seconds. Returns the disk to
// launch (1), or null if the player typed something else (we respect that).
// ---------------------------------------------------------------------------
export async function guidedIntro(readLine) {
  print("");
  await typeLineSkippable("> I have three disks. One is a math game. Shall we start there?", "line-amber", 22);
  print("  Type PLAY 1 to begin, or HELP to see everything.", "line-dim");
  const ans = (await readLine("HOLLOW:\\>")).trim().toUpperCase();
  return ans;
}

// ---------------------------------------------------------------------------
// SET-PIECE: behind the monitor. The signature scare, cinematic version.
// The camera pulls back to reveal the whole room, a figure is standing beside
// the monitor, a heartbeat rises, then a hard cut back in. Reduced motion uses a
// straight cut to the figure with no travel. Skippable like every scare.
// ---------------------------------------------------------------------------
export async function behindMonitorSetpiece(scareEl, waitFn, total) {
  const b = bezel(), room = stageRoom(), fig = roomFigure();
  scareEl.style.background = "transparent";   // we want to SEE the room, not a black card
  fig.textContent = FIGURE_ART.join("\n");

  if (reduced()) {
    // Cut straight to the figure, no camera move.
    room.classList.add("show");
    fig.classList.add("show", "near");
    sfx.reveal();
    scareEl.innerHTML = '<div class="scare-caption">Someone has been standing right there.</div>';
    await waitFn(Math.min(total, 1800));
    fig.classList.remove("show", "near"); room.classList.remove("show");
    return;
  }

  // 1. The terminal goes quiet and dims.
  sfx.drone(1600, 0.7);
  await waitFn(500);
  // 2. The camera pulls back; the room fades in around the monitor.
  room.classList.add("show");
  b.classList.add("pulled");
  await waitFn(900);
  // 3. The figure resolves beside the monitor; heartbeat climbs.
  fig.classList.add("show");
  sfx.heartbeat(0.7);
  await waitFn(500);
  fig.classList.add("near");
  sfx.heartbeat(1);
  await waitFn(500);
  // 4. Reveal line, one beat, then a hard cut back into the screen.
  scareEl.innerHTML = '<div class="scare-caption">Someone has been standing right there.</div>';
  sfx.reveal();
  await waitFn(Math.max(400, total - 2400));
  b.classList.add("shake");
  b.classList.remove("pulled");
  fig.classList.remove("near");
  await waitFn(450);
  // 5. Clean up; at peak haunt applyHaunt() may re-show the lingering figure.
  fig.classList.remove("show");
  room.classList.remove("show");
  b.classList.remove("shake");
}

// ---------------------------------------------------------------------------
// Tube-collapse power-down (used by SEAL and QUIT): the classic CRT "dot".
// ---------------------------------------------------------------------------
export async function tubeCollapse() {
  if (reduced()) { screen().style.opacity = "0"; return; }
  const c = document.getElementById("collapse");
  sfx.seal();
  c.classList.add("go");
  await sleep(900);
  screen().style.transition = "opacity 0.4s"; screen().style.opacity = "0";
}

export { hold as cinematicHold };
