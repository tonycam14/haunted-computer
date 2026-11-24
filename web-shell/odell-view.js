// ============================================================================
// odell-view.js - the animated lake for Something Below (disk 4).
//
// Presentation only: the rules live in odell-engine.js. Layout follows MECC's
// Odell Lake on a green monochrome monitor:
//   status bar ("You are a ..." | Score), the water, a two-row action menu with
//   a moving highlight box, and a timer bar.
//
// The water is drawn into a 320x145 buffer and blitted at 2x, so everything has
// chunky Apple II-style pixels. Fish are drawn procedurally, column by column,
// with a travelling body wave (head steady, tail swinging) instead of a stiff
// sprite, and every outcome is acted out: the fish swims to its food, lunges,
// escapes up or down, or is taken.
// ============================================================================

const LW = 320, LH = 145;                         // low-res water buffer
const TOP_H = 30, WATER_Y = 30, WATER_H = 290;    // main-canvas layout (640x400)
const MENU_Y = 320, MENU_H = 60, TIMER_Y = 380;

const OUT = "#021009";                            // outline / darkest
const REST = { x: 54, y: 98 };                    // where the player fish hovers

// ---- the six species (also used when another fish is the visitor) ----------
// Distinct by size, silhouette and markings, since there is no color to lean on.
export const FISH = {
  chub:            { len: 47, depth: 13, back: "#2a9a52", side: "#6fe596", belly: "#c8ffd9", fin: "#239048", gill: "#17663a", pattern: "scales", scale: "#3fbf6c", tail: "notched" },
  whitefish:       { len: 59, depth: 11, back: "#3aa862", side: "#a6ffc4", belly: "#eafff1", fin: "#3aa862", gill: "#2a9a52", pattern: "plain", tail: "forked", adipose: true, smallHead: true },
  blueback_salmon: { len: 62, depth: 11, back: "#063018", side: "#8af5ae", belly: "#e3fff0", fin: "#17663a", gill: "#2a9a52", pattern: "plain", tail: "forked", adipose: true },
  rainbow_trout:   { len: 64, depth: 12, back: "#1f7a44", side: "#5fdb88", belly: "#e3fff0", fin: "#2a9a52", gill: "#17663a", pattern: "stripe", stripe: "#d0ffe0", spot: "#0b3d1e", tail: "square", adipose: true },
  dolly_varden:    { len: 66, depth: 12, back: "#17663a", side: "#4fd07c", belly: "#e3fff0", fin: "#2a9a52", gill: "#17663a", pattern: "spots", spot: "#eafff1", tail: "square", adipose: true, finEdge: "#eafff1" },
  mackinaw_trout:  { len: 79, depth: 14, back: "#1c7040", side: "#3fbf6c", belly: "#c8ffd9", fin: "#1c7040", gill: "#17663a", pattern: "mottle", spot: "#a8ffc4", tail: "forked", adipose: true },
};

const LABELS = {
  animal_plankton: "ANIMAL PLANKTON", bottom_organisms: "BOTTOM ORGANISMS", insects_larvae: "INSECTS & LARVAE",
  mass_of_algae: "MASS OF ALGAE", chub: "CHUB", whitefish: "WHITEFISH", blueback_salmon: "BLUEBACK SALMON",
  rainbow_trout: "RAINBOW TROUT", dolly_varden: "DOLLY VARDEN", mackinaw_trout: "MACKINAW TROUT",
  osprey: "OSPREY (ABOVE THE WATER)", otter: "OTTER",
};

const KIND = {
  otter: "otter", osprey: "osprey", insects_larvae: "insects", animal_plankton: "plankton",
  mass_of_algae: "algae", bottom_organisms: "bottom",
};
const SIZE = { otter: [70, 7], osprey: [40, 8], insects: [44, 6], plankton: [46, 12], algae: [44, 9], bottom: [84, 5] };
const IDLE = 0.35;                                // swim strength while hovering (tail keeps sculling)

function kindOf(id) { return FISH[id] ? "fish" : KIND[id] ?? "fish"; }
function lenOf(id) { const k = kindOf(id); return k === "fish" ? FISH[id].len : SIZE[k][0]; }
function halfOf(a) { return a.kind === "fish" ? FISH[a.id].depth * 0.8 + 3 : SIZE[a.kind][1] + 2; }

function restFor(kind, position) {
  if (kind === "osprey") return { x: 210, y: 10 };
  if (kind === "insects") return { x: 196, y: 13 };
  if (kind === "plankton") return { x: 200, y: position === "surface" ? 24 : 50 };
  if (kind === "algae") return { x: 200, y: 58 };
  if (kind === "bottom") return { x: 200, y: 134 };
  return { x: 196, y: 92 };                        // fish and otters, facing you
}

// ---- small helpers -----------------------------------------------------------
const ease = {
  inOut: (k) => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2),
  out: (k) => 1 - Math.pow(1 - k, 3),
  in: (k) => k * k * k,
};
function hash(i, j) {
  let h = Math.imul(i + 101, 374761393) ^ Math.imul(j + 37, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) % 100;
}
function mix(a, b, f) {
  return `rgb(${Math.round(a[0] + (b[0] - a[0]) * f)},${Math.round(a[1] + (b[1] - a[1]) * f)},${Math.round(a[2] + (b[2] - a[2]) * f)})`;
}

// ---- animation steps ----------------------------------------------------------
// A step is { dur, start?, tick?(k), end? }. Steps run one after another.
function tween(pairs, dur, e = ease.inOut, { swim = 1, after = IDLE } = {}) {
  return {
    dur,
    start() {
      this.from = pairs.map(([a]) => ({ x: a.x, y: a.y }));
      this.to = pairs.map(([, to]) => (typeof to === "function" ? to() : to));
      pairs.forEach(([a]) => { a.swimT = swim; });
    },
    tick(k) {
      const q = e(k);
      pairs.forEach(([a], i) => {
        a.x = this.from[i].x + (this.to[i].x - this.from[i].x) * q;
        a.y = this.from[i].y + (this.to[i].y - this.from[i].y) * q;
      });
    },
    end() { pairs.forEach(([a]) => { a.swimT = after; }); },
  };
}
const call = (fn) => ({ dur: 0, start: fn });
const wait = (dur) => ({ dur });
function fade(a, to, dur) {
  return { dur, start() { this.f = a.alpha; }, tick(k) { a.alpha = this.f + (to - this.f) * k; } };
}
function value(obj, key, to, dur, e = ease.inOut) {
  return { dur, start() { this.f = obj[key]; }, tick(k) { obj[key] = this.f + (to - this.f) * e(k); } };
}

// ============================================================================
// Drawing (all into the 320x145 water buffer)
// ============================================================================

// A fish, drawn as vertical slices from tail tip (u=0) to snout (u=1). The body
// centerline follows a travelling wave whose amplitude grows toward the tail, so
// the head holds steady while the tail sweeps - a real swimming stroke.
function drawFish(g, f, cx, cy, dir, phase, swim) {
  const len = f.len, d = f.depth, TAIL = 0.17;
  const amp = d * (0.09 + 0.24 * swim);
  const left = Math.round(cx - len / 2);
  const X = (i) => (dir === 1 ? left + i : left + len - 1 - i);
  const wave = (u) => amp * (1 - u) * (1 - u) * Math.sin(phase - (1 - u) * 2.6);
  const put = (i, y, h, color) => { if (h > 0) { g.fillStyle = color; g.fillRect(X(i), y, 1, h); } };
  const bodyStart = Math.round(TAIL * len);
  const at = (vv) => Math.round(bodyStart + vv * (len - bodyStart));
  const gillI = at(0.79), eyeI = at(f.smallHead ? 0.91 : 0.89);
  let headYc = cy, headHalf = 1;

  for (let i = 0; i < len; i++) {
    const u = (i + 0.5) / len;
    const yc = cy + wave(u);
    const mid = Math.round(yc);

    if (i < bodyStart) {
      // Caudal fin: a fan that widens toward the tip, forked or square.
      const t = 1 - i / bodyStart;
      const half = d * (0.16 + 0.46 * t);
      const top = Math.round(yc - half), bot = Math.round(yc + half);
      let notch = 0;
      if (f.tail === "forked" && t > 0.35) notch = Math.round(((t - 0.35) / 0.65) * half * 0.9);
      else if (f.tail === "notched" && t > 0.6) notch = Math.round(((t - 0.6) / 0.4) * half * 0.4);
      const segs = notch > 0 ? [[top, mid - notch], [mid + notch, bot]] : [[top, bot]];
      for (const [a, b] of segs) {
        if (b < a) continue;
        put(i, a - 1, b - a + 3, OUT);
        for (let y = a; y <= b; y++) put(i, y, 1, (y - a) % 2 ? f.side : f.fin);   // fin rays
      }
      continue;
    }

    const vv = (i - bodyStart + 0.5) / (len - bodyStart);   // 0 at the tail root .. 1 at the snout
    let shape = vv < 0.6 ? 0.25 + 0.75 * Math.sin((vv / 0.6) * Math.PI / 2)
      : Math.sqrt(Math.max(0, 1 - ((vv - 0.6) / 0.4) ** 2));
    if (f.smallHead && vv > 0.6) shape *= 0.9;
    const half = Math.max(0.6, (d / 2) * shape);
    const top = Math.round(yc - half * 0.88), bot = Math.round(yc + half * 1.12);
    const h = bot - top + 1;
    const b1 = top + Math.round(h * 0.36), b2 = top + Math.round(h * 0.7);

    put(i, top - 1, h + 2, OUT);
    put(i, top, b1 - top, f.back);
    put(i, b1, b2 - b1, f.side);
    put(i, b2, bot - b2 + 1, f.belly);

    // Markings ride the body, so they swim with it.
    if (vv > 0.06 && vv < 0.86 && f.pattern !== "plain") {
      for (let y = top; y <= bot; y++) {
        const j = y - mid, r = hash(i, j);
        if (f.pattern === "spots" && y < b2 && i % 2 === 0 && r < 16) put(i, y, 1, f.spot);
        else if (f.pattern === "mottle" && y < b2 && r < 26) put(i, y, 1, f.spot);
        else if (f.pattern === "stripe") {
          if (j === 0 || j === 1) put(i, y, 1, f.stripe);
          else if (y <= b1 && i % 2 && r < 14) put(i, y, 1, f.spot);
        } else if (f.pattern === "scales" && y >= b1 && y < b2 && (i + j) % 3 === 0) put(i, y, 1, f.scale);
      }
    }

    // Dorsal fin (with the char's pale leading edge where the species has one).
    if (vv >= 0.42 && vv <= 0.65) {
      const rel = (vv - 0.42) / 0.23;
      const fh = Math.round(d * 0.4 * (rel < 0.75 ? rel / 0.75 : 1 - ((rel - 0.75) / 0.25) * 0.85));
      if (fh > 0) { put(i, top - fh - 1, 1, OUT); put(i, top - fh, fh, f.fin); }
    }
    if (f.adipose && vv >= 0.1 && vv <= 0.15) { put(i, top - 2, 1, OUT); put(i, top - 1, 1, f.fin); }
    // Pelvic and anal fins underneath.
    const under = (lo, hi, k) => {
      if (vv < lo || vv > hi) return;
      const fh = Math.max(1, Math.round(d * k));
      put(i, bot + 1, fh, f.finEdge && vv > hi - 0.015 ? f.finEdge : f.fin);
      put(i, bot + 1 + fh, 1, OUT);
    };
    under(0.4, 0.46, 0.24);
    under(0.22, 0.29, 0.2);
    // Pectoral fin, flapping gently on the flank.
    if (vv >= 0.7 && vv <= 0.76) {
      const fh = 1 + Math.round((0.5 + 0.5 * Math.sin(phase * 0.9)) * d * 0.18);
      put(i, Math.round(yc + half * 0.35), fh, f.finEdge && vv > 0.745 ? f.finEdge : f.fin);
    }
    if (i === gillI) {                              // gill cover: a soft curved line, not a hard bar
      const gy = Math.round(yc - half * 0.35);
      put(i, gy + 1, Math.round(half * 1.05), f.gill);
      put(i - 1, gy, 1, f.gill); put(i - 1, gy + 1 + Math.round(half * 1.05), 1, f.gill);
    }
    if (i === eyeI) {
      const ey = Math.round(yc - half * 0.25);
      put(i - 1, ey, 1, f.belly); put(i + 1, ey, 1, f.belly); put(i, ey, 1, OUT);
    }
    if (i === len - 2 && half > 1.5) put(i, Math.round(yc + half * 0.3), 1, OUT);   // mouth
    headYc = yc; headHalf = half;
  }
  put(len, Math.round(headYc - Math.min(1, headHalf)), 3, OUT);                    // close the snout
}

// An otter: thick tapering tail, long arched body, a neck, a round head with a
// small ear, blunt muzzle and whiskers. Legs paddle in opposite pairs while the
// hips and tail undulate.
function drawOtter(g, cx, cy, dir, phase, swim) {
  const len = SIZE.otter[0], left = Math.round(cx - len / 2);
  const X = (i) => (dir === 1 ? left + i : left + len - 1 - i);
  const put = (i, y, h, c) => { if (h > 0) { g.fillStyle = c; g.fillRect(X(i), y, 1, h); } };
  const DARK = "#0b3d1e", FUR = "#17663a", LIGHT = "#2a9a52", PALE = "#a6ffc4";
  const amp = 1 + 2 * swim;
  // Undulation lives in the hips and tail; the back is arched like a swimming otter's.
  const wave = (u) => amp * Math.pow(1 - u, 1.8) * Math.sin(phase * 0.75 - (1 - u) * 2.2)
    - (u > 0.2 && u < 0.8 ? 1.6 * Math.sin(((u - 0.2) / 0.6) * Math.PI) : 0);
  const halfAt = (u) => {
    if (u < 0.3) return 1.2 + (u / 0.3) * 2.8;                                         // thick tapering tail
    if (u < 0.72) return 4 + 2.6 * Math.sin(((u - 0.3) / 0.42) * Math.PI * 0.85);      // long body
    if (u < 0.77) return 4.4;                                                          // neck
    const h = (u - 0.77) / 0.23;                                                       // round head, blunt muzzle
    return 2.4 + 2.8 * Math.sqrt(Math.max(0, 1 - (h * 1.2 - 0.2) ** 2));
  };

  // Legs first, so the body overlaps their roots. Front and back pairs paddle out of phase.
  for (const [lu, ph] of [[0.68, 0], [0.36, Math.PI]]) {
    const i = Math.round(len * lu), base = Math.round(cy + wave(lu) + halfAt(lu)) - 1;
    const swing = Math.sin(phase * 1.1 + ph);
    const x0 = X(i), x1 = X(i - Math.round(2 + swing * 3)), y1 = base + 6 - Math.round(Math.abs(swing));   // a backward stroke
    line(g, x0, base, x1, y1, OUT, 3);
    line(g, x0 + (dir === 1 ? 1 : 0), base, x1 + (dir === 1 ? 1 : 0), y1, FUR, 1);
    g.fillStyle = OUT; g.fillRect(Math.min(x1, x1 - dir * 3), y1 + 2, 4, 1);           // webbed foot
  }

  const tops = [], mids = [];
  for (let i = 0; i < len; i++) {
    const u = (i + 0.5) / len, yc = cy + wave(u), half = halfAt(u);
    const top = Math.round(yc - half), bot = Math.round(yc + half), h = bot - top + 1;
    tops[i] = top; mids[i] = Math.round(yc);
    put(i, top - 1, h + 2, OUT);
    put(i, top, Math.ceil(h * 0.45), DARK);
    put(i, top + Math.ceil(h * 0.45), h - Math.ceil(h * 0.45), FUR);
    if (u > 0.08 && u < 0.97) put(i, bot - 1, 1, LIGHT);                                // lighter underside
    if (u > 0.8) put(i, bot - Math.round(h * 0.38), Math.round(h * 0.38) + 1, PALE);   // pale cheeks and throat
  }
  const ear = Math.round(len * 0.82), eye = Math.round(len * 0.91), nose = len - 1;
  put(ear, tops[ear] - 2, 2, OUT); put(ear + 1, tops[ear + 1] - 2, 1, OUT); put(ear + 1, tops[ear + 1] - 1, 1, DARK);
  put(eye, tops[eye] + 2, 1, "#eafff1"); put(eye + 1, tops[eye] + 2, 1, OUT); put(eye, tops[eye] + 1, 1, OUT);
  const ny = mids[nose] - 1;
  put(nose, ny, 2, OUT); put(nose + 1, ny, 2, OUT);                                     // nose
  put(nose - 2, ny + 3, 1, OUT);                                                         // mouth line
  put(len + 1, ny + 2, 1, "#c8ffd9"); put(len + 2, ny + 1, 1, "#c8ffd9"); put(len + 2, ny + 3, 1, "#c8ffd9");   // whiskers
}

function line(g, x0, y0, x1, y1, color, thick = 1) {
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  g.fillStyle = color;
  for (let s = 0; s <= n; s++) {
    g.fillRect(Math.round(x0 + ((x1 - x0) * s) / n), Math.round(y0 + ((y1 - y0) * s) / n), thick, thick);
  }
}

// An osprey in a plunge dive: white underside, dark back and eye stripe, hooked
// beak, wings swept up and back, talons thrown forward. `tilt` pitches the body
// (positive = head down for the dive, negative = head up for the climb out).
function drawOsprey(g, cx, cy, dir, phase, swim, tilt = 0) {
  const X = (dx) => Math.round(cx + dx * dir), Y = (dx, dy) => Math.round(cy + dy + dx * tilt);
  const DARK = "#0b3d1e", BACK = "#1d6b3c", WHITE = "#eafff1", flap = Math.sin(phase * 0.55);
  // Tail fan, barred.
  for (let dx = -18; dx <= -12; dx++) {
    const half = 1 + (-12 - dx) * 0.3;
    g.fillStyle = OUT; g.fillRect(X(dx), Y(dx, -half - 1), 1, Math.round(half * 2) + 2);
    g.fillStyle = dx % 2 ? BACK : "#a6ffc4"; g.fillRect(X(dx), Y(dx, -half), 1, Math.round(half * 2));
  }
  // Talons, thrust forward under the chest when striking.
  if (swim > 0.5) {
    for (const off of [0, 2]) {
      line(g, X(1 + off), Y(1 + off, 2), X(6 + off), Y(6 + off, 7), OUT, 2);
      g.fillStyle = "#c8ffd9"; g.fillRect(X(7 + off), Y(7 + off, 7), 1, 2);
    }
  }
  // Body, column by column: dark back over a white breast.
  for (let dx = -12; dx <= 10; dx++) {
    const u = (dx + 12) / 22;
    const half = u < 0.75 ? 1.4 + 2.6 * Math.sin((u / 0.75) * Math.PI / 2) : 4 - 2.4 * ((u - 0.75) / 0.25);
    const top = Y(dx, -half), bot = Y(dx, half), mid = Y(dx, 0);
    g.fillStyle = OUT; g.fillRect(X(dx), top - 1, 1, bot - top + 3);
    g.fillStyle = u > 0.72 ? WHITE : BACK; g.fillRect(X(dx), top, 1, Math.max(1, mid - top));
    g.fillStyle = WHITE; g.fillRect(X(dx), mid, 1, bot - mid + 1);
  }
  // Head: dark stripe through the eye, white crown, hooked beak.
  g.fillStyle = DARK; for (let dx = 4; dx <= 8; dx++) g.fillRect(X(dx), Y(dx, -1), 1, 1);
  g.fillStyle = "#c8ffd9"; g.fillRect(X(7), Y(7, -1), 1, 1);                                  // the eye
  g.fillStyle = OUT; g.fillRect(X(11), Y(11, -1), 1, 2); g.fillRect(X(12), Y(12, 0), 1, 2);   // beak
  // Wings, swept up and back above the body, with separated primaries at the tip.
  const sx = X(2), sy = Y(2, -3);
  const wx = X(-5), wy = Y(-5, -9 - 3 * flap), tx = X(-16), ty = Y(-16, -13 - 5 * flap);
  line(g, sx, sy, wx, wy, OUT, 4); line(g, wx, wy, tx, ty, OUT, 3);
  line(g, sx, sy, wx, wy, BACK, 3); line(g, wx, wy, tx, ty, DARK, 2);
  line(g, sx, sy, wx, wy - 1, "#c8ffd9");                                                     // pale leading edge
  for (let k = 0; k < 3; k++) line(g, tx, ty, X(-19 - k), Y(-19 - k, -11 - 5 * flap + k * 2), DARK);
}

function drawInsects(g, cx, cy, t) {
  const flies = [[-16, -3], [-2, 2], [10, -4], [20, 1]];
  flies.forEach(([dx, dy], k) => {
    const x = Math.round(cx + dx + Math.sin(t * 2 + k) * 2), y = Math.round(cy + dy + Math.sin(t * 3 + k * 1.7) * 1.5);
    g.fillStyle = "#c8ffd9"; g.fillRect(x, y, 3, 1);
    g.fillStyle = OUT; g.fillRect(x + 3, y, 1, 1);
    g.fillStyle = "#a6ffc4";
    if (Math.floor(t * 14 + k) % 2) { g.fillRect(x + 1, y - 1, 1, 2); } else { g.fillRect(x, y - 1, 1, 1); g.fillRect(x + 2, y - 1, 1, 1); }
    g.fillStyle = "#6fe596"; g.fillRect(x - 2, y + 1, 2, 1);
  });
  for (let k = 0; k < 3; k++) {                                                            // larvae, wriggling
    const bx = Math.round(cx - 12 + k * 13), by = Math.round(cy + 8 + (k % 2) * 3);
    g.fillStyle = "#8af5ae";
    for (let j = 0; j < 6; j++) g.fillRect(bx + j, by + Math.round(Math.sin(t * 5 + j * 1.2 + k)), 1, 1);
  }
}

const PLANKTON = Array.from({ length: 34 }, (_, i) => {
  const a = (i * 2.399963) % (Math.PI * 2), r = Math.sqrt((i + 0.5) / 34);
  return [Math.cos(a) * r * 22, Math.sin(a) * r * 11];
});
function drawPlankton(g, cx, cy, t) {
  PLANKTON.forEach(([ox, oy], i) => {
    const x = Math.round(cx + ox + Math.sin(t * 0.9 + i) * 1.2), y = Math.round(cy + oy + Math.cos(t * 0.7 + i * 1.3) * 1.2);
    g.fillStyle = i % 2 ? "#a6ffc4" : "#4fd07c";
    g.fillRect(x, y, i % 5 === 0 ? 2 : 1, 1);
    if (i % 7 === 0) g.fillRect(x + 1, y - 1, 1, 1);                                       // a copepod's antenna
  });
}

function drawAlgae(g, cx, cy, t) {
  g.fillStyle = "#17663a";
  for (let y = -4; y <= 4; y++) { const w = Math.round(9 * Math.sqrt(1 - (y / 5) ** 2)); g.fillRect(Math.round(cx - w), Math.round(cy + y), w * 2, 1); }
  for (let j = 0; j < 7; j++) {
    const sx = cx - 20 + j * 2, sy = cy - 7 + j * 2.4, len = 26 + (j * 5) % 9;
    for (let s = 0; s < len; s++) {
      g.fillStyle = (s + j) % 5 === 0 ? "#8af5ae" : j % 2 ? "#2a9a52" : "#4fd07c";
      g.fillRect(Math.round(sx + s), Math.round(sy + Math.sin(t * 1.1 + s * 0.25 + j) * 1.6 + Math.sin(s * 0.5 + j)), 1, 1);
    }
  }
}

function drawBottom(g, cx, cy, t) {
  for (let x = -42; x <= 42; x++) {
    const top = Math.round(cy + 3 + Math.sin(x * 0.3) * 1.2);
    g.fillStyle = "#082e16"; g.fillRect(Math.round(cx + x), top, 1, LH - top);
    if (hash(x, 3) < 30) { g.fillStyle = "#2a9a52"; g.fillRect(Math.round(cx + x), top + 1 + (hash(x, 9) % 3), 1, 1); }
  }
  [-28, -10, 8, 24].forEach((wx, k) => {                                                   // worms
    for (let j = 0; j < 6; j++) {
      g.fillStyle = "#8af5ae";
      g.fillRect(Math.round(cx + wx + j), Math.round(cy + 2 - Math.abs(Math.sin(t * 3 + j * 0.9 + k)) * 2 * (j / 5)), 1, 1);
    }
  });
  [-18, 16].forEach((sx) => {                                                              // snails
    const x = Math.round(cx + sx), y = Math.round(cy);
    g.fillStyle = "#6fe596"; g.fillRect(x - 1, y + 2, 5, 1);
    g.fillStyle = "#c8ffd9"; g.fillRect(x, y, 3, 2);
    g.fillStyle = "#17663a"; g.fillRect(x + 1, y, 1, 1);
    g.fillStyle = "#a6ffc4"; g.fillRect(x + 4, y + 1, 1, 1);
  });
}

// ============================================================================
// The view: actors, an animation queue, and the full-screen draw.
// ============================================================================
// opts: { reducedMotion, intensity: "off" | "mild" | "full" } from the player's
// settings. They only change presentation: no red flash under reduced motion or
// Off, a fainter flash and no teeth under Mild, no surge at all under Off (the
// fish fades instead), and a cut instead of a rise under reduced motion.
export function createOdellView(content, opts = {}) {
  const reducedMotion = !!opts.reducedMotion;
  const intensity = opts.intensity === "off" || opts.intensity === "mild" ? opts.intensity : "full";
  const FLASH_ALPHA = reducedMotion || intensity === "off" ? 0 : intensity === "mild" ? 0.2 : 0.45;
  const TEETH = intensity === "full";
  const v = {
    t: 0, queue: [], flash: 0, surge: 0, lurkerShown: 0, lurkerMax: content.lurkerMax,
    player: null, creature: null, hookOn: false, bubbles: [], nextMouthBubble: 1.5,
    specks: Array.from({ length: 14 }, (_, i) => ({ x: (i * 53) % LW, y: 12 + ((i * 37) % (LH - 24)), vx: 1 + (i % 3) })),
    buf: null,
  };

  function actor(id) {
    return { id, kind: kindOf(id), len: lenOf(id), x: 0, y: 0, dir: -1, swim: IDLE, swimT: IDLE,
      phase: (id.length * 1.7) % 6, seed: (id.length * 0.9) % 3, visible: true, alpha: 1 };
  }
  function morph(a, id) { Object.assign(a, { id, kind: kindOf(id), len: lenOf(id) }); }
  function burst(x, y, n) {
    for (let k = 0; k < n; k++) v.bubbles.push({ x: x + ((k * 7) % 9) - 4, y: y + ((k * 5) % 7) - 3, vy: 12 + ((k * 11) % 16) });
  }

  // ---- outcome scripts (one per outcomeScript() name) -----------------------
  function home(dur = 0.65) {
    const p = v.player, base = tween([[p, REST]], dur, ease.inOut);
    return {
      dur,
      start() { this.turn = p.x > REST.x + 24; if (this.turn) p.dir = -1; base.start(); },
      tick(k) { base.tick(k); },
      end() { base.end(); p.dir = 1; },
    };
  }
  function leave(c, dur = 1.0) {
    if (c.kind === "osprey") return [wait(0.4)];
    if (c.kind === "bottom") return [fade(c, 0, 0.7)];
    const drift = c.kind !== "fish" && c.kind !== "otter";
    return [call(() => { if (!drift) c.dir = 1; }),
      tween([[c, () => ({ x: LW + c.len / 2 + 8, y: c.y - (drift ? 0 : 6) })]], dur, ease.in, { swim: drift ? 0.2 : 0.9 })];
  }
  function kill(sound) {
    return call(() => {
      const p = v.player;
      p.visible = false; v.flash = FLASH_ALPHA > 0 ? 1 : 0; v.hookOn = false;
      burst(p.x + p.len * 0.2, p.y, 10);
      sound("hit");
    });
  }
  function predatorStrike(c, sound) {
    const p = v.player;
    if (c.kind === "osprey") {
      // Plunges through the surface (a splash of bubbles), talons first, then climbs out.
      return [call(() => { Object.assign(c, { visible: true, x: p.x + 52, y: -20, dir: -1, tilt: 0.45 }); }),
        tween([[c, () => ({ x: p.x + 40, y: 1 })]], 0.16, ease.in, { swim: 1 }),
        call(() => { burst(c.x, 4, 12); sound("bubble"); }),
        tween([[c, () => ({ x: p.x + 4, y: p.y - 7 })]], 0.26, (k) => k, { swim: 1 }),
        kill(sound),
        call(() => { c.dir = 1; c.tilt = -0.5; }),
        tween([[c, () => ({ x: c.x + 44, y: -26 })]], 0.6, ease.in, { swim: 1 })];
    }
    return [tween([[c, () => ({ x: p.x + c.len / 2 - 8, y: p.y })]], 0.32, ease.in, { swim: 1 }),
      kill(sound),
      tween([[c, () => ({ x: c.x - 26, y: c.y + 2 })]], 0.45, ease.out, { swim: 0.6 })];
  }

  const SCRIPTS = {
    consume(sound) {
      const p = v.player, c = v.creature;
      const target = () => ({ x: c.kind === "fish" ? c.x - c.len / 2 - p.len / 2 + 6 : c.x - p.len / 2 + 2, y: c.y });
      return [tween([[p, target]], 0.55, ease.inOut),
        call(() => { c.visible = false; burst(c.x, c.y, 7); sound("snap"); }),
        wait(0.2), home(), wait(1.0)];
    },
    bite_fail(sound) {
      const p = v.player, c = v.creature;
      return [tween([[p, () => ({ x: c.x - c.len / 2 - p.len / 2 - 4, y: c.y })]], 0.45),
        call(() => sound("wrong")), ...leave(c, 0.55), home(0.6), wait(0.9)];
    },
    drive_off(sound) {
      const c = v.creature;
      return [tween([[v.player, { x: REST.x + 30, y: REST.y }]], 0.25, ease.out),
        call(() => sound("dart")), ...leave(c, 0.5), home(0.45), wait(0.9)];
    },
    chase_fail(sound) {
      const c = v.creature;
      return [tween([[v.player, { x: REST.x + 30, y: REST.y }]], 0.25, ease.out),
        call(() => sound("wrong")), wait(0.35), home(0.4), ...leave(c, 1.0), wait(0.7)];
    },
    pass() { return [wait(0.3), ...leave(v.creature, 1.1), wait(0.9)]; },
    escape_up(sound) { return escape(-18, sound); },
    escape_down(sound) { return escape(LH + 18, sound); },
    killed(sound) { return [wait(0.15), ...predatorStrike(v.creature, sound), wait(0.9)]; },
    killed_up(sound) { return dodgeThenCaught(-34, sound); },
    killed_down(sound) { return dodgeThenCaught(34, sound); },
    hooked(sound) {
      const p = v.player, c = v.creature;
      return [tween([[p, () => ({ x: c.x - p.len / 2 + 2, y: c.y })]], 0.5),
        call(() => { c.visible = false; v.hookOn = true; sound("hit"); }),
        wait(0.25),
        tween([[p, () => ({ x: p.x + 6, y: -32 })]], 0.9, ease.in, { swim: 1 }),
        call(() => { p.visible = false; v.hookOn = false; }), wait(0.8)];
    },
    reprieve(sound) {
      const p = v.player, c = v.creature;
      if (c.kind === "osprey") {                       // the plunge falls short and it climbs away empty
        return [call(() => { Object.assign(c, { visible: true, x: p.x + 52, y: -20, dir: -1, tilt: 0.45 }); }),
          tween([[c, () => ({ x: p.x + 40, y: 1 })]], 0.16, ease.in, { swim: 1 }),
          call(() => { burst(c.x, 4, 12); sound("bubble"); }),
          tween([[c, () => ({ x: p.x + 26, y: p.y - 24 })]], 0.24, ease.out, { swim: 1 }),
          call(() => { c.dir = 1; c.tilt = -0.5; }),
          tween([[c, () => ({ x: c.x + 40, y: -26 })]], 0.55, ease.in, { swim: 1 }),
          wait(0.8)];
      }
      return [tween([[c, () => ({ x: p.x + p.len / 2 + c.len / 2 + 10, y: p.y })]], 0.35, ease.in, { swim: 1 }),
        wait(0.35), ...leave(c, 0.8), wait(0.8)];
    },
    taken_below(sound) {
      // Off: nothing rises; the fish simply fades into the dark.
      if (intensity === "off") return [fade(v.player, 0, 1.0), kill(sound), wait(0.9)];
      // Reduced motion: the shape is simply there (a cut), with no travel.
      if (reducedMotion) return [wait(0.3), call(() => { v.surge = 1; }), kill(sound), wait(1.2)];
      return [value(v, "surge", 1, 0.6, ease.in), kill(sound), value(v, "surge", 0.55, 0.9, ease.out), wait(0.6)];
    },
  };
  function escape(toY, sound) {
    const p = v.player, c = v.creature;
    return [call(() => { p.dir = -1; sound("dart"); }),
      tween([[p, { x: -p.len, y: toY }]], 0.8, ease.in, { swim: 1 }),
      ...leave(c, 0.8),
      call(() => { p.x = -p.len; p.y = REST.y; p.dir = 1; }),
      tween([[p, REST]], 0.85, ease.out, { swim: 1 }),
      wait(0.7)];
  }
  function dodgeThenCaught(dy, sound) {
    const p = v.player;
    return [call(() => { p.dir = -1; sound("dart"); }),
      tween([[p, { x: REST.x - 14, y: REST.y + dy }]], 0.38, ease.out, { swim: 1 }),
      ...predatorStrike(v.creature, sound), wait(0.9)];
  }

  // ---- public API --------------------------------------------------------------
  const api = {
    /** A new creature arrives. If the player's species changed, the old fish swims off first. */
    enter(creature, speciesId, first = false) {
      if (!v.player) v.player = actor(speciesId);
      const p = v.player;
      if (first) { morph(p, speciesId); Object.assign(p, { dir: 1, x: -p.len, y: REST.y, visible: true, alpha: 1 }); }
      else if (p.id !== speciesId) {
        v.queue.push(call(() => { p.dir = -1; }),
          tween([[p, { x: -p.len, y: REST.y }]], 0.8, ease.in, { swim: 1 }),
          call(() => { morph(p, speciesId); Object.assign(p, { dir: 1, x: -p.len, y: REST.y }); }),
          tween([[p, REST]], 0.9, ease.out, { swim: 1 }));
      }
      const c = actor(creature.id);
      const rest = restFor(c.kind, creature.position);
      v.creature = c;
      if (c.kind === "osprey") {                       // authentic: an osprey shows as empty water
        c.visible = false; Object.assign(c, rest);
        v.queue.push(first ? tween([[p, REST]], 1.2, ease.out, { swim: 1 }) : wait(0.9));
        return;
      }
      if (c.kind === "bottom") {
        Object.assign(c, rest, { alpha: 0 });
        v.queue.push(first ? tween([[p, REST]], 1.2, ease.out, { swim: 1 }) : wait(0), fade(c, 1, 0.9));
        return;
      }
      const drift = c.kind !== "fish" && c.kind !== "otter";
      c.x = LW + c.len / 2 + 8; c.y = rest.y;
      const pairs = [[c, rest]];
      if (first) pairs.push([p, REST]);
      v.queue.push(tween(pairs, drift ? 1.7 : 1.25, ease.out, { swim: drift ? 0.3 : 1 }));
      if (first) v.queue.push(wait(1.6));             // let the opening line and controls be read
    },
    /** Act out a resolved outcome: a list of script names from OD.outcomeScript(). */
    resolve(names, sound = () => {}) {
      for (const n of names) v.queue.push(...(SCRIPTS[n] ? SCRIPTS[n](sound) : [wait(0.8)]));
    },
    busy() { return v.queue.length > 0; },
    playerSpeciesName() {
      return content.species.find((sp) => sp.id === v.player?.id)?.name ?? "";
    },

    update(dtMs, lurkerTarget) {
      let dt = dtMs / 1000;
      v.t += dt;
      // Run the animation queue, carrying leftover time across instant steps.
      while (dt >= 0 && v.queue.length) {
        const st = v.queue[0];
        if (!st.started) { st.started = true; st.el = 0; st.start?.(); }
        const use = Math.min(dt, st.dur - st.el);
        st.el += use; dt -= use;
        st.tick?.(st.dur ? st.el / st.dur : 1);
        if (st.el >= st.dur) { st.end?.(); v.queue.shift(); } else break;
      }
      const step = dtMs / 1000;
      for (const a of [v.player, v.creature]) {
        if (!a) continue;
        a.swim += (a.swimT - a.swim) * Math.min(1, step * 5);
        a.phase += step * (3.2 + 11 * a.swim);
      }
      v.lurkerShown += (lurkerTarget - v.lurkerShown) * Math.min(1, step * 1.8);
      v.flash = Math.max(0, v.flash - step * 1.3);
      for (const b of v.bubbles) { b.y -= b.vy * step; }
      v.bubbles = v.bubbles.filter((b) => b.y > -2);
      for (const s of v.specks) { s.x -= s.vx * step; if (s.x < 0) s.x += LW; }
      v.nextMouthBubble -= step;
      if (v.nextMouthBubble <= 0 && v.player?.visible) {
        v.nextMouthBubble = 2.2 + (v.t % 1.3);
        burst(v.player.x + (v.player.dir === 1 ? v.player.len / 2 : -v.player.len / 2), v.player.y - 1, 1);
      }
    },

    draw(ctx, hud) {
      if (!v.buf) { v.buf = document.createElement("canvas"); v.buf.width = LW; v.buf.height = LH; }
      const g = v.buf.getContext("2d");
      g.imageSmoothingEnabled = false;
      const f = Math.min(1, v.lurkerShown / v.lurkerMax);

      // Water: a fine vertical stipple, the way Apple II color reads on a green monitor.
      g.fillStyle = mix([17, 89, 45], [4, 30, 14], f * 0.45); g.fillRect(0, 0, LW, LH);
      g.fillStyle = mix([14, 76, 38], [3, 24, 11], f * 0.45);
      for (let x = 0; x < LW; x += 2) g.fillRect(x, 0, 1, LH);
      g.fillStyle = "rgba(111,229,150,0.45)";
      for (const s of v.specks) g.fillRect(Math.round(s.x), s.y, 1, 1);

      // Normally the shape stays behind everything; when it takes you it rises over your fish.
      const surging = v.surge > 0.02;
      if (!surging) drawLurker(g, f);

      const c = v.creature, p = v.player;
      if (c && c.visible) {
        g.globalAlpha = c.alpha;
        const bob = Math.sin(v.t * 1.3 + c.seed) * (1 - c.swim);
        if (c.kind === "fish") drawFish(g, FISH[c.id], c.x, c.y + bob, c.dir, c.phase, c.swim);
        else if (c.kind === "otter") drawOtter(g, c.x, c.y + bob, c.dir, c.phase, c.swim);
        else if (c.kind === "osprey") drawOsprey(g, c.x, c.y, c.dir, c.phase, c.swim, c.tilt || 0);
        else if (c.kind === "insects") drawInsects(g, c.x, c.y, v.t);
        else if (c.kind === "plankton") drawPlankton(g, c.x, c.y, v.t);
        else if (c.kind === "algae") drawAlgae(g, c.x, c.y, v.t);
        else if (c.kind === "bottom") drawBottom(g, c.x, c.y, v.t);
        g.globalAlpha = 1;
      }
      if (p && p.visible) {
        const bob = Math.sin(v.t * 1.3 + p.seed) * (1 - p.swim);
        g.globalAlpha = p.alpha ?? 1;
        drawFish(g, FISH[p.id], p.x, p.y + bob, p.dir, p.phase, p.swim);
        g.globalAlpha = 1;
        if (v.hookOn) {                                   // an angler's line hauling the fish up
          const hx = Math.round(p.x + p.len / 2 - 1);
          g.fillStyle = "#c8ffd9"; g.fillRect(hx, 0, 1, Math.max(0, Math.round(p.y) - 1));
        }
      }
      if (surging) drawLurker(g, f);
      g.fillStyle = "rgba(200,255,217,0.7)";
      for (const b of v.bubbles) g.fillRect(Math.round(b.x + Math.sin(b.y * 0.3)), Math.round(b.y), 1, 1);
      if (v.flash > 0 && FLASH_ALPHA > 0) { g.fillStyle = `rgba(150,10,10,${FLASH_ALPHA * v.flash})`; g.fillRect(0, 0, LW, LH); }

      // Compose the full screen.
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.shadowBlur = 0;
      ctx.fillStyle = "#000"; ctx.fillRect(0, 0, 640, 400);
      ctx.drawImage(v.buf, 0, WATER_Y, 640, WATER_H);
      if (hud.showNames && hud.phase === "decide" && c) drawLabel(ctx, c);
      drawTopBar(ctx, hud, api.playerSpeciesName() || hud.species);
      drawMenu(ctx, hud);
      drawTimer(ctx, hud);
      ctx.restore();
    },
  };

  // The shape below: a dark dome rising from the lake floor. It grows with every
  // harmful outcome; when it takes you it surges up to where your fish is.
  function drawLurker(g, f) {
    const s = v.surge;
    if (f < 0.02 && s < 0.02) return;
    const t = v.t, p = v.player;
    const w = 50 + f * 210 + s * 80;
    const baseTop = LH - (4 + f * 30);
    const top = baseTop + ((p ? p.y - 16 : LH / 2) - baseTop) * s + Math.sin(t * 1.1) * (1 + f);
    const cx = LW / 2 + Math.sin(t * 0.27) * 14 + (p ? (p.x - LW / 2) * s : 0);
    const depth = LH - top;
    for (let y = Math.max(0, Math.floor(top)); y < LH; y++) {
      const r = (y - top) / Math.max(1, depth);
      const hw = (w / 2) * Math.sqrt(Math.max(0, Math.min(1, r * 2.4)));
      g.fillStyle = r < 0.08 ? "#0a2e18" : "#020b06";
      g.fillRect(Math.round(cx - hw), y, Math.round(hw * 2), 1);
    }
    if (s > 0.3 && TEETH) {                                   // when it rises, the rim is a row of teeth (Full only)
      g.fillStyle = "#c8ffd9";
      for (let x = Math.ceil(cx - w * 0.3); x < cx + w * 0.3; x += 5) {
        const d = Math.abs(x - cx) / (w / 2);
        const rim = Math.round(top + ((d * d) / 2.4) * depth);
        const h = 2 + (Math.abs(x >> 2) % 2);
        g.fillRect(x, rim - h, 1, h);
        g.fillRect(x - 1, rim - 1, 3, 1);
      }
    }
    if (f > 0.4 || s > 0.3) {
      if ((Math.sin(t * 0.7) + 1) / 2 > 0.08) {               // it blinks, slowly
        const ey = Math.round(top + 3 + f * 3), dx = Math.round(w * 0.13);
        g.fillStyle = "#ff4136";
        g.fillRect(Math.round(cx - dx) - 1, ey, 2, 1); g.fillRect(Math.round(cx + dx) - 1, ey, 2, 1);
      }
    }
  }

  return api;
}

// ============================================================================
// Status bar, menu and timer (full-resolution text on the main canvas)
// ============================================================================
const BAR_BG = "#8af5ae", BAR_FG = "#03140a", HI_BG = "#03140a", HI_FG = "#a6ffc4";
const FONT = (px) => `bold ${px}px "Courier New", monospace`;
const MENU = [
  { label: "Eat", x: 72, y: 338 }, { label: "Chase away", x: 296, y: 338 }, { label: "Ignore", x: 541, y: 338 },
  { label: "Shallow escape", x: 191, y: 363 }, { label: "Deep escape", x: 480, y: 363 },
];
// Menu labels in OD.ACTIONS order, for the screen-reader status mirror.
export const MENU_LABELS = MENU.map((m) => m.label);

function txt(ctx, s, x, y, color, align = "left", px = 18) {
  ctx.font = FONT(px); ctx.textAlign = align; ctx.textBaseline = "middle";
  ctx.fillStyle = color; ctx.fillText(s, x, y);
}

function drawTopBar(ctx, hud, speciesName) {
  ctx.fillStyle = BAR_BG; ctx.fillRect(0, 0, 640, TOP_H);
  txt(ctx, `You are a ${speciesName}`, 14, 16, BAR_FG);
  ctx.fillStyle = BAR_FG; ctx.fillRect(424, 0, 3, TOP_H);
  txt(ctx, "Score:", 440, 16, BAR_FG);
  txt(ctx, String(hud.score), 624, 16, BAR_FG, "right");
}

function wrapLines(lines, max = 60) {
  const out = [];
  for (const l of lines) {
    if (!l) continue;
    let s = l;
    while (s.length > max) { let cut = s.lastIndexOf(" ", max); if (cut < 20) cut = max; out.push(s.slice(0, cut)); s = s.slice(cut + 1); }
    out.push(s);
  }
  return out.slice(0, 2);
}

function drawMenu(ctx, hud) {
  ctx.fillStyle = BAR_BG; ctx.fillRect(0, MENU_Y, 640, MENU_H);
  const lines = wrapLines(hud.lines || []);
  if (hud.phase === "resolve" || (hud.phase === "enter" && lines.length)) {
    lines.forEach((l, i) => txt(ctx, l, 320, lines.length === 1 ? 350 : 338 + i * 25, BAR_FG, "center", 16));
    return;
  }
  MENU.forEach((m, i) => {
    ctx.font = FONT(19);
    const w = ctx.measureText(m.label).width;
    if (hud.phase === "decide" && i === hud.sel) {
      ctx.fillStyle = HI_BG; ctx.fillRect(Math.round(m.x - w / 2 - 6), m.y - 12, Math.round(w + 12), 24);
      txt(ctx, m.label, m.x, m.y + 1, HI_FG, "center", 19);
    } else {
      txt(ctx, m.label, m.x, m.y + 1, BAR_FG, "center", 19);
    }
  });
}

function drawTimer(ctx, hud) {
  ctx.fillStyle = "#000"; ctx.fillRect(0, TIMER_Y, 640, 20);
  txt(ctx, "Timer:", 12, TIMER_Y + 10, BAR_BG, "left", 16);
  if (hud.timerFrac > 0) {
    ctx.fillStyle = "#6dffa0";
    ctx.fillRect(88, TIMER_Y + 4, Math.round(452 * hud.timerFrac), 12);
  }
  // Progress toward recovering this disk's fragment (the original had no end goal).
  for (let i = 0; i < hud.needed; i++) {
    ctx.fillStyle = i < hud.done ? BAR_BG : "#1a4a2a";
    ctx.fillRect(Math.round(552 + i * 8.5), TIMER_Y + 7, 6, 6);
  }
}

function drawLabel(ctx, c) {
  if (c.kind === "osprey") { txt(ctx, LABELS.osprey, 320, WATER_Y + 16, "#a6ffc4", "center", 12); return; }
  if (!c.visible) return;
  const below = c.y < LH * 0.72;
  const ly = WATER_Y + (below ? c.y + halfOf(c) + 7 : c.y - halfOf(c) - 7) * 2;
  txt(ctx, LABELS[c.id] ?? "", c.x * 2 + 1, ly + 1, OUT, "center", 12);
  txt(ctx, LABELS[c.id] ?? "", c.x * 2, ly, "#a6ffc4", "center", 12);
}
