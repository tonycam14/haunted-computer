// Synthesized sound for HOLLOW II (WebAudio, no asset files).
// Audio can only start after a user gesture, so init() is called on the first
// keypress. Stingers are capped well below full scale and never spike.
import { settings } from "./core.js";

let ac = null, master = null, hum = null;

export function initAudio() {
  if (ac) { if (ac.state === "suspended") ac.resume(); return; }
  const AC = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;   // older Safari
  if (!AC) return;
  ac = new AC();
  master = ac.createGain();
  master.connect(ac.destination);
  applyVolume();
}

// Every level is clamped to 0..1 so no stored or typed value can spike the output.
const level = (v, fallback = 1) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;
};
const masterLevel = () => (settings.muted ? 0 : level(settings.volume, 0.6) * 0.5);
const effects = () => level(settings.effects, 1);

export function applyVolume() {
  if (!master) return;
  master.gain.value = masterLevel();
  if (hum) hum.gain.value = settings.muted ? 0 : level(settings.music, 0.5) * 0.03;
}

function tone(freq, ms, { type = "square", vol = 0.2, slideTo = null, delay = 0 } = {}) {
  if (!ac || settings.muted) return;
  const t0 = ac.currentTime + delay / 1000;
  const o = ac.createOscillator();
  const g = ac.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t0);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t0 + ms / 1000);
  const peak = vol * effects();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t0 + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + ms / 1000);
  o.connect(g); g.connect(master);
  o.start(t0); o.stop(t0 + ms / 1000 + 0.05);
}

function noise(ms, { vol = 0.1, delay = 0, lowpass = 1200 } = {}) {
  if (!ac || settings.muted) return;
  const t0 = ac.currentTime + delay / 1000;
  const len = Math.floor(ac.sampleRate * ms / 1000);
  const buf = ac.createBuffer(1, len, ac.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = ac.createBufferSource(); src.buffer = buf;
  const f = ac.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = lowpass;
  const g = ac.createGain(); g.gain.value = vol * effects();
  src.connect(f); f.connect(g); g.connect(master);
  src.start(t0);
}

export function startRoomHum() {
  if (!ac || hum) return;
  const o = ac.createOscillator(); o.type = "sine"; o.frequency.value = 55;
  hum = ac.createGain(); hum.gain.value = settings.muted ? 0 : level(settings.music, 0.5) * 0.03;
  o.connect(hum); hum.connect(master); o.start();
}

export const sfx = {
  boot() { tone(440, 140, { type: "square", vol: 0.12 }); tone(660, 220, { type: "square", vol: 0.12, delay: 160 }); },
  drive() { noise(60, { vol: 0.15, lowpass: 2500 }); noise(60, { vol: 0.12, delay: 140, lowpass: 2500 }); noise(90, { vol: 0.1, delay: 300, lowpass: 1800 }); },
  key() { tone(1800, 18, { type: "square", vol: 0.03 }); },
  move() { tone(220, 40, { type: "square", vol: 0.05 }); },
  eat() { tone(520, 70, { vol: 0.15 }); tone(780, 90, { vol: 0.15, delay: 70 }); },
  wrong() { tone(160, 220, { type: "sawtooth", vol: 0.15, slideTo: 90 }); },
  hit() { tone(200, 260, { type: "sawtooth", vol: 0.18, slideTo: 60 }); noise(140, { vol: 0.1 }); },
  candle() { tone(660, 80, { type: "triangle", vol: 0.15 }); tone(990, 120, { type: "triangle", vol: 0.15, delay: 80 }); },
  warn() { tone(330, 120, { type: "square", vol: 0.1 }); tone(310, 120, { type: "square", vol: 0.1, delay: 140 }); },
  ability() { tone(300, 160, { type: "triangle", vol: 0.15, slideTo: 900 }); },
  stage() { [523, 659, 784, 1046].forEach((f, i) => tone(f, 120, { type: "square", vol: 0.13, delay: i * 110 })); },
  win() { [523, 659, 784, 1046, 1318].forEach((f, i) => tone(f, 160, { type: "triangle", vol: 0.16, delay: i * 130 })); },
  fail() { tone(300, 600, { type: "sawtooth", vol: 0.12, slideTo: 50 }); },
  knock() { tone(90, 90, { type: "sine", vol: 0.22, slideTo: 60 }); tone(85, 90, { type: "sine", vol: 0.2, delay: 220, slideTo: 55 }); },
  quietKnock() { tone(90, 90, { type: "sine", vol: 0.08, slideTo: 60 }); },
  // Capped stinger: a low swell and a short filtered noise burst. Never a spike.
  stinger(strength = 1) {
    tone(70, 1400, { type: "sawtooth", vol: 0.14 * strength, slideTo: 220 });
    noise(500, { vol: 0.07 * strength, delay: 500, lowpass: 900 });
  },
  // Cinematic cues (cold open, set-piece, endings). All capped and smooth.
  powerOn() { tone(40, 900, { type: "sine", vol: 0.14, slideTo: 150 }); noise(220, { vol: 0.08, lowpass: 3000 }); tone(900, 70, { type: "square", vol: 0.05, delay: 820 }); },
  drone(ms = 2000, strength = 1) { tone(48, ms, { type: "sawtooth", vol: 0.1 * strength, slideTo: 44 }); tone(49.5, ms, { type: "sine", vol: 0.06 * strength }); },
  heartbeat(strength = 1) { tone(60, 120, { type: "sine", vol: 0.18 * strength, slideTo: 40 }); tone(58, 120, { type: "sine", vol: 0.14 * strength, delay: 230, slideTo: 38 }); },
  reveal() { tone(66, 1800, { type: "sawtooth", vol: 0.12, slideTo: 150 }); noise(700, { vol: 0.06, delay: 300, lowpass: 700 }); },
  release() { [392, 523, 659, 784, 1046].forEach((f, i) => tone(f, 900, { type: "triangle", vol: 0.12, delay: i * 180 })); },
  seal() { [262, 247, 220, 165, 110].forEach((f, i) => tone(f, 700, { type: "sine", vol: 0.13, delay: i * 200 })); noise(900, { vol: 0.05, delay: 900, lowpass: 500 }); },
  corrupt() { noise(300, { vol: 0.1, lowpass: 2000 }); tone(120, 300, { type: "sawtooth", vol: 0.08, slideTo: 300 }); },
  // Something Below (Odell Lake): watery blips and the rising shape beneath.
  bubble() { tone(520, 70, { type: "sine", vol: 0.1, slideTo: 760 }); tone(300, 50, { type: "sine", vol: 0.06, delay: 70 }); },
  snap() { tone(700, 60, { type: "triangle", vol: 0.14, slideTo: 300 }); noise(60, { vol: 0.06 }); },
  dart() { noise(180, { vol: 0.08, lowpass: 1400 }); tone(400, 160, { type: "sine", vol: 0.07, slideTo: 700 }); },
  // The lurker grows: a deep swell that drops lower as `stage` climbs.
  lurkerGrow(stage = 1) { const f = 90 - stage * 10; tone(f + 40, 900, { type: "sawtooth", vol: 0.08 + stage * 0.015, slideTo: f }); },
  lurkerRecede() { tone(60, 700, { type: "sine", vol: 0.08, slideTo: 110 }); },
};

// Ducks all sound to near-silence for `ms`, then ramps back over 150 ms (no
// click) to the current volume setting (the "water goes silent" beat before the
// mouth). Returns a promise.
export function duckSilence(ms = 700) {
  if (!ac || !master) return Promise.resolve();
  const now = ac.currentTime;
  master.gain.cancelScheduledValues(now);
  master.gain.setValueAtTime(master.gain.value, now);
  master.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);
  return new Promise((r) => setTimeout(() => {
    if (master) {
      const t = ac.currentTime;
      master.gain.cancelScheduledValues(t);
      master.gain.setValueAtTime(Math.max(0.0001, master.gain.value), t);
      master.gain.linearRampToValueAtTime(masterLevel(), t + 0.15);
    }
    r();
  }, ms));
}

// A short, gentle preview used by the SOUND command (voluntary).
export function previewSound() { sfx.boot(); }
