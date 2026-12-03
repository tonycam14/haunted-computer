// Terminal I/O: scrollback output, typed line input (history + Tab completion),
// key routing to the active game, and canvas helpers. Nothing here is clickable;
// the whole experience is driven by the keyboard.
import { sleep } from "./core.js";
import { initAudio, sfx } from "./audio.js";
import { isScareActive, handleScareKey } from "./scare.js";
import { canvasGlow, canvasInk, canvasBackground } from "./sprites.js";

export const screenEl = document.getElementById("screen");
export const outputEl = document.getElementById("output");
const promptLine = document.getElementById("prompt-line");
const ps1El = document.getElementById("ps1");
const inputEcho = document.getElementById("input-echo");
export const terminalEl = document.getElementById("terminal");
export const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById("game-canvas"));
export const ctx = canvas.getContext("2d");

const MAX_LINES = 500;

// The backlog (#output) scrolls; the prompt sits below it, always visible.
function scrollToBottom() { outputEl.scrollTop = outputEl.scrollHeight; }

export function print(text = "", cls = "") {
  const div = document.createElement("div");
  if (cls) div.className = cls;
  div.textContent = text;
  outputEl.appendChild(div);
  while (outputEl.childNodes.length > MAX_LINES) outputEl.removeChild(outputEl.firstChild);
  scrollToBottom();
}
export function printBlock(text, cls = "") { text.split("\n").forEach((l) => print(l, cls)); }
export function clearScreen() { outputEl.innerHTML = ""; }

// Typewriter line. It stays hidden from screen readers while it types and is
// exposed once complete, so the log announces it once instead of per character.
// `skip` (optional) is polled each tick; when it returns true the rest prints at once.
export function typeLine(text, cls = "", speed = 10, skip = null) {
  return new Promise((resolve) => {
    const div = document.createElement("div");
    if (cls) div.className = cls;
    if (!text.length) { outputEl.appendChild(div); return resolve(); }
    div.setAttribute("aria-hidden", "true");
    outputEl.appendChild(div);
    let i = 0;
    const tick = () => {
      if (skip && skip()) i = text.length - 1;
      div.textContent = text.slice(0, ++i);
      scrollToBottom();
      if (i < text.length) setTimeout(tick, speed);
      else { div.removeAttribute("aria-hidden"); resolve(); }
    };
    tick();
  });
}

// Screen-reader mirror for the canvas games (#game-status, polite). Only a new
// string is written, so calling this every frame announces changes only.
const gameStatusEl = document.getElementById("game-status");
let lastStatus = "";
export function announce(text) {
  if (!gameStatusEl || !text || text === lastStatus) return;
  lastStatus = text;
  gameStatusEl.textContent = text;
}
function clearAnnounce() {
  lastStatus = "";
  if (gameStatusEl) gameStatusEl.textContent = "";
}

// ---------- input routing ----------
export const input = {
  keyHandler: null,   // active canvas game's key handler
  onEscape: null,     // pause/eject hook for the active game
};

let lineBuffer = "";
const cmdHistory = [];
let histIndex = 0;
let accepting = false;
let resolver = null;
let completer = null;

export function showPrompt(show) {
  promptLine.hidden = !show;     // the hidden attribute, not an inline style (CSP-safe)
  if (show) scrollToBottom();   // keep the backlog pinned so the prompt sits just below it
}
let masked = false, revealed = false;
function renderBuffer() {
  inputEcho.textContent = masked && !revealed ? "*".repeat(lineBuffer.length) : lineBuffer;
  scrollToBottom();
}

export function readLine(ps1 = "HOLLOW:\\>", opts = {}) {
  ps1El.textContent = ps1;
  showPrompt(true);
  lineBuffer = "";
  renderBuffer();
  accepting = true;
  masked = !!opts.mask; revealed = false;
  completer = opts.complete || null;
  histIndex = cmdHistory.length;
  return new Promise((resolve) => { resolver = resolve; });
}

export const ESC_SENTINEL = "\u0000ESC";
// Interrupts a pending readLine (used by Esc in the typed-terminal game).
export function cancelLine() {
  if (!accepting) return;
  accepting = false; lineBuffer = ""; renderBuffer(); showPrompt(false);
  const r = resolver; resolver = null;
  if (r) r(ESC_SENTINEL);
}

function submit() {
  const value = lineBuffer;
  accepting = false;
  print(`${ps1El.textContent} ${masked ? "*".repeat(value.length) : value}`, "line-bright");
  if (value.trim() && !masked) cmdHistory.push(value);
  masked = false; revealed = false;
  lineBuffer = ""; renderBuffer(); showPrompt(false);
  const r = resolver; resolver = null;
  if (r) r(value);
}

function tabComplete() {
  if (masked) { revealed = !revealed; renderBuffer(); return; }   // deliberate reveal toggle
  if (!completer) return;
  const m = lineBuffer.match(/^(.*?)([^\s]*)$/);
  const head = m[1], word = m[2];
  const options = completer(head, word);
  if (!options.length) return;
  if (options.length === 1) { lineBuffer = head + options[0] + " "; }
  else {
    let pre = options[0];
    for (const o of options) while (!o.toUpperCase().startsWith(pre.toUpperCase())) pre = pre.slice(0, -1);
    if (pre.length > word.length) lineBuffer = head + pre;
    else print(options.join("  "), "line-dim");
  }
  renderBuffer();
}

document.addEventListener("keydown", (e) => {
  initAudio();   // browsers require a gesture before audio can start
  // Tab never moves focus out of the screen; Odell's menu and Tab completion
  // still receive it below.
  if (e.key === "Tab") e.preventDefault();

  // An active scare is skippable; skipping leads to the same aftermath.
  // Held keys (auto-repeat) never skip, and skips need a short grace period.
  if (isScareActive()) { handleScareKey(e); return; }
  // Holding Escape must not toggle pause at key-repeat rate.
  if (e.key === "Escape" && input.onEscape) { e.preventDefault(); if (!e.repeat) input.onEscape(); return; }
  if (input.keyHandler) { input.keyHandler(e); return; }
  if (!accepting) return;

  if (e.key === "Enter") { e.preventDefault(); submit(); }
  else if (e.key === "Backspace") { e.preventDefault(); lineBuffer = lineBuffer.slice(0, -1); renderBuffer(); }
  else if (e.key === "Tab") { e.preventDefault(); tabComplete(); }
  else if (e.key === "ArrowUp") {
    e.preventDefault();
    if (cmdHistory.length) { histIndex = Math.max(0, histIndex - 1); lineBuffer = cmdHistory[histIndex] || ""; renderBuffer(); }
  } else if (e.key === "ArrowDown") {
    e.preventDefault();
    if (cmdHistory.length) { histIndex = Math.min(cmdHistory.length, histIndex + 1); lineBuffer = cmdHistory[histIndex] || ""; renderBuffer(); }
  } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    if (lineBuffer.length < 120) { lineBuffer += e.key; renderBuffer(); sfx.key(); }
  }
});

// Keystrokes are only captured while this window has focus (no global capture).
screenEl.addEventListener("click", () => screenEl.focus());
window.addEventListener("load", () => screenEl.focus());

// Focus loss pauses the active game; returning does NOT resume it.
export const focusLossHooks = [];
window.addEventListener("blur", () => focusLossHooks.forEach((f) => f()));
document.addEventListener("visibilitychange", () => { if (document.hidden) focusLossHooks.forEach((f) => f()); });

// ---------- canvas ----------
export function showCanvas(show) {
  canvas.classList.toggle("hidden", !show);
  terminalEl.classList.toggle("hidden", show);
  if (!show) clearAnnounce();
}
export function clearCanvas() {
  ctx.fillStyle = canvasBackground();
  ctx.fillRect(0, 0, canvas.width, canvas.height);
}
// Canvas text follows READABLE (no glow) and CONTRAST (high-contrast inks).
/** @param {CanvasTextAlign} [align] */
export function canvasText(text, x, y, size, color, align = "left") {
  const ink = canvasInk(color);
  ctx.save();
  ctx.font = `bold ${size}px "Courier New", monospace`;
  ctx.textAlign = align; ctx.textBaseline = "top";
  ctx.shadowColor = ink; ctx.shadowBlur = canvasGlow(6); ctx.fillStyle = ink;
  ctx.fillText(text, x, y);
  ctx.restore();
}

export { sleep };
