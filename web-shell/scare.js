// Authored scare presentations for the six catalog entries.
//
// Safety rules (see .kiro/steering/product.md): no strobe or fast flashing (only
// smooth single transitions), no volume spikes (stingers are capped in audio.js),
// no fake OS errors, no forced fullscreen. Escape/Enter/Space skip to the SAME
// aftermath state. Quiet mode, Off intensity and reduced motion all use static
// equivalents with no camera travel.
import { settings, sleep } from "./core.js";
import { sfx } from "./audio.js";
import { behindMonitorSetpiece } from "./experience.js";

const scareEl = document.getElementById("scare");
let skipFlag = false;
let active = false;
let startedAt = 0;

// A key held through the moment of death must not swallow the scare: skips are
// accepted only from a fresh (non-repeat) press, at least SKIP_GRACE_MS in.
const SKIP_GRACE_MS = 400;
const SKIP_KEYS = ["Escape", "Enter", " "];

export const isScareActive = () => active;
export function skipScare() {
  if (!active || performance.now() - startedAt < SKIP_GRACE_MS) return false;
  skipFlag = true;
  return true;
}

// Key routing for an active scare (shared by term.js and the DEMO's capture
// handler). Escape, Enter and Space skip to the same aftermath; every other key
// is ignored while the scare plays.
export function handleScareKey(e) {
  if (!SKIP_KEYS.includes(e.key)) return;
  e.preventDefault();
  if (!e.repeat) skipScare();
}

// Plays a specific scare by id (used by the DEMO walkthrough). Full mode.
export function playScareById(scareId, durationMs = 2500) {
  return playScare({ scareId, mode: "full", durationMs });
}

const ART = {
  ghost: [
    "      .-------.      ",
    "    .'  _   _  '.    ",
    "   /   (o) (o)   \\   ",
    "  |       ^       |  ",
    "  |     .---.     |  ",
    "  |    (     )    |  ",
    "  |_/\\_/\\_/\\_/\\_/|  ",
  ],
  face: [
    "   ___________   ",
    "  /  _     _  \\  ",
    " |  (@)   (@)  | ",
    " |      ^      | ",
    " |   \\_____/   | ",
    "  \\___________/  ",
  ],
  eyes: [
    "  | |  | |  | |  ",
    "  | |  | |  | |  ",
    " =|=|==|=|==|=|= ",
    "  | | (O)(O)| |  ",
    " =|=|==|=|==|=|= ",
    "  | |  | |  | |  ",
  ],
  figure: [
    "     .---.     ",
    "    / o o \\    ",
    "    \\  ~  /    ",
    "   __|   |__   ",
    "  /  |   |  \\  ",
    " /___|___|___\\ ",
    "     |   |     ",
    "    _|   |_    ",
  ],
  reflection: [
    "                         ",
    "      ,,,,       ",
    "     (o  o)      ",
    "      \\__/       ",
    "     /|  |\\      ",
  ],
  label: [
    "+-----------------+",
    "|  I T  R E M E M |",
    "|    B E R S      |",
    "+-----------------+",
  ],
};

function card(lines, caption, { color = "var(--danger)", size = 1 } = {}) {
  scareEl.innerHTML = "";
  const wrap = document.createElement("div");
  wrap.className = "scare-card";
  const pre = document.createElement("pre");
  pre.className = "scare-art";
  pre.style.color = color;
  pre.style.fontSize = `${size * 1.9}em`;   // art fills the screen before any lunge
  pre.textContent = lines.join("\n");
  const cap = document.createElement("div");
  cap.className = "scare-caption";
  cap.textContent = caption;
  wrap.append(pre, cap);
  scareEl.appendChild(wrap);
  return { wrap, pre, cap };
}

// Waits `ms`, but returns early if the player skips.
async function wait(ms) {
  const end = performance.now() + ms;
  while (performance.now() < end && !skipFlag) await sleep(40);
}

function animate(el, keyframes, ms) {
  if (!el.animate) return null;
  return el.animate(keyframes, { duration: ms, easing: "ease-in", fill: "forwards" });
}

const CAPTIONS = {
  monitor_lunge: "It was always looking at you.",
  terminal_face: "THE TERMINAL REMEMBERS YOUR NAME.",
  ladder_eyes: "Something is on the other side of the rungs.",
  behind_monitor: "Someone has been standing right there.",
  wrong_reflection: "The glass shows more than the room.",
  disk_knock: "IT REMEMBERS",
  deep_mouth: "It was always beneath you.",
};

const MOUTH_ART = [
  "  \\                              /  ",
  "   \\   .WW.          .WW.       /   ",
  "    \\                         /     ",
  "  WW      WW      WW      WW      WW",
  "    WW  WW  WW  WW  WW  WW  WW  WW  ",
  "  WW      WW      WW      WW      WW",
  "    /                         \\     ",
  "   /    'WW'          'WW'      \\   ",
  "  /                              \\  ",
];

/**
 * @param {{scareId:string, mode:'full'|'quiet', durationMs:number}} scare
 * Resolves when the presentation ends or is skipped. Always cleans up.
 */
export async function playScare(scare) {
  const id = scare.scareId;
  const still = scare.mode === "quiet" || settings.intensity === "off" || settings.reducedMotion;
  const mild = settings.intensity === "mild";
  const total = Math.min(3000, scare.durationMs || 2000);
  skipFlag = false; active = true; startedAt = performance.now();
  scareEl.classList.remove("hidden");
  scareEl.setAttribute("aria-hidden", "false");
  scareEl.style.background = "#000";
  scareEl.setAttribute("role", "status");

  try {
    if (still) { await playStill(id, total); }
    else if (id === "monitor_lunge") await lunge(total, mild);
    else if (id === "terminal_face") await face(total, mild);
    else if (id === "ladder_eyes") await ladderEyes(total);
    else if (id === "behind_monitor") await behindMonitor(total, mild);
    else if (id === "wrong_reflection") await reflection(total);
    else if (id === "deep_mouth") await deepMouth(total, mild);
    else await diskKnock(total);
  } finally {
    // Defensive cleanup in case a skip interrupts the set-piece mid-transition.
    document.getElementById("bezel")?.classList.remove("pulled", "pulled-flat", "shake");
    document.getElementById("room-figure")?.classList.remove("near");
    scareEl.classList.add("hidden");
    scareEl.setAttribute("aria-hidden", "true");
    scareEl.style.background = "";
    scareEl.innerHTML = "";
    active = false;
  }
  await sleep(250); // short recovery beat
}

// ---- quiet equivalents: static art, soft knock, no travel ----
async function playStill(id, total) {
  const art = id === "terminal_face" ? ART.face : id === "ladder_eyes" ? ART.eyes
    : id === "behind_monitor" ? ART.figure : id === "wrong_reflection" ? ART.reflection
    : id === "deep_mouth" ? MOUTH_ART
    : id === "disk_knock" ? ART.label : ART.ghost;
  const c = card(art, CAPTIONS[id] || "", { color: "var(--phosphor-dim)", size: 0.9 });
  c.wrap.style.opacity = "0.85";
  sfx.quietKnock();
  await wait(Math.min(total, 1800));
}

// ---- full sequences ----
async function lunge(total, mild) {
  const c = card(ART.ghost, "", { size: 0.8 });
  c.pre.style.opacity = "0"; c.pre.style.filter = "blur(1px)";
  animate(c.pre, [{ opacity: 0 }, { opacity: 1 }], 400);
  sfx.stinger(mild ? 0.5 : 1);
  await wait(500);
  c.pre.style.filter = "";
  animate(c.pre, [{ transform: "scale(1)" }, { transform: `scale(${mild ? 1.8 : 3.2})`, opacity: 0.35 }], total - 700);
  await wait(total - 700);
  c.cap.textContent = CAPTIONS.monitor_lunge;
  await wait(500);
}

async function face(total, mild) {
  const c = card([""], "", { size: 0.95 });
  sfx.knock();
  const lines = ART.face;
  for (let i = 1; i <= lines.length && !skipFlag; i++) {   // characters assemble line by line
    c.pre.textContent = lines.slice(0, i).join("\n");
    await wait(160);
  }
  await wait(250);                                           // the cursor stops, the face waits
  sfx.stinger(mild ? 0.4 : 0.9);
  animate(c.pre, [{ transform: "scale(1)" }, { transform: `scale(${mild ? 1.6 : 2.8})` }], Math.max(500, total - 1500));
  await wait(Math.max(500, total - 1500));
  c.cap.textContent = CAPTIONS.terminal_face;
  await wait(400);
}

async function ladderEyes(total) {
  const c = card(ART.eyes.map((l) => l.replace("(O)(O)", "      ")), "", { color: "var(--phosphor-dim)" });
  await wait(700);                                           // darkness first
  c.pre.textContent = ART.eyes.join("\n");
  c.pre.style.color = "var(--danger)";
  animate(c.pre, [{ opacity: 0 }, { opacity: 1 }], 700);
  sfx.stinger(0.5);
  await wait(total - 1000);
  c.cap.textContent = CAPTIONS.ladder_eyes;
  await wait(300);
}

async function behindMonitor(total, mild) {
  // The cinematic set-piece lives in experience.js so it can own the room, the
  // camera pull-back and the figure. It uses the same skippable wait() we use here.
  scareEl.innerHTML = "";
  await behindMonitorSetpiece(scareEl, wait, total, { mild });
}

async function reflection(total) {
  const c = card(ART.reflection, "", { color: "rgba(77,255,122,0.25)", size: 0.9 });
  animate(c.pre, [{ opacity: 0 }, { opacity: 0.8 }, { opacity: 0 }], total);
  sfx.quietKnock();
  await wait(total);
  c.cap.textContent = CAPTIONS.wrong_reflection;
  await wait(300);
}

async function diskKnock(total) {
  const c = card(ART.label, "", { color: "var(--amber)", size: 1 });
  sfx.knock(); await wait(500);
  c.cap.textContent = CAPTIONS.disk_knock;
  await wait(Math.max(400, total - 700));
}

// The shape below rushes up: the water is already silent (the game ducked it),
// so this starts small and surges forward into a mouth filling the screen.
async function deepMouth(total, mild) {
  const c = card(MOUTH_ART, "", { color: "#b8e8ff", size: 0.9 });
  c.pre.style.opacity = "0";
  c.wrap.style.background = "radial-gradient(ellipse at center, #06243a 0%, #000 70%)";
  animate(c.pre, [{ opacity: 0 }, { opacity: 1 }], 350);
  await wait(450);
  sfx.stinger(mild ? 0.5 : 1);
  animate(c.pre, [{ transform: "scale(0.5)" }, { transform: `scale(${mild ? 2.2 : 3.6})` }], total - 700);
  await wait(total - 700);
  c.cap.textContent = CAPTIONS.deep_mouth;
  await wait(500);
}
