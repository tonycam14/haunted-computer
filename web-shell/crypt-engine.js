// Crypt Runner - pure, deterministic engine (no DOM, no wall clock, no randomness).
//
// Movement: horizontal steps are discrete; ladders ('H') allow vertical movement;
// an unsupported cell drops the player to the next solid platform. No digging.
// Up works when the cell above is open and either you are on a ladder (so you
// can climb off its top) or the cell above is a ladder (so you can grab it from
// the floor below). Mirrored in server/game/crypt.ts.
//
// Skeletons (maps mark them with 'x') follow a fixed patrol. When the player is
// on the SAME PLATFORM SEGMENT (same row, contiguous supported floor, no wall
// between) a skeleton shows a WARNING pose for 700 ms, then chases for at most
// 3 s, then rests for 2.5 s before it can notice the player again. They step
// every 450 ms; the player is never rate-limited, so the player is always faster
// and can escape by climbing a ladder or leaving the segment.
//
// Damage: a collision costs one heart, returns the player to spawn and grants
// 1500 ms of immunity. Collected candles stay collected within the stage.
// Zero hearts => status "failed". Completing all maps => status "won".

export const TICK_MS = 100;
export const ENEMY_STEP_MS = 450;
export const WARN_MS = 700;
export const CHASE_MS = 3000;
export const REST_MS = 2500;
export const IMMUNE_MS = 1500;

const isSolid = (c) => c === "#";
const isLadder = (c) => c === "H";

export function createCryptRun(content, opts = {}) {
  const s = {
    content, mapIndex: 0, hearts: opts.hearts ?? 3, score: 0,
    status: "playing", now: 0, accMs: 0, message: "Collect the candles. Reach the exit.",
  };
  loadMap(s, 0);
  return s;
}

export function loadMap(s, mapIndex) {
  const m = s.content.maps[mapIndex];
  s.mapIndex = mapIndex;
  s.W = m.width; s.H = m.height;
  s.grid = m.rows.map((r) => r.split(""));
  s.candles = []; s.enemies = []; s.collected = 0;
  s.required = s.content.requiredCandles;
  for (let y = 0; y < s.H; y++) for (let x = 0; x < s.W; x++) {
    const c = s.grid[y][x];
    if (c === "S") { s.spawn = { x, y }; s.grid[y][x] = "."; }
    else if (c === "E") { s.exit = { x, y }; s.grid[y][x] = "."; }
    else if (c === "C") { s.candles.push({ x, y }); s.grid[y][x] = "."; }
    else if (c === "x") {
      s.enemies.push({ x, y, dir: s.enemies.length % 2 === 0 ? 1 : -1, mode: "patrol",
        modeUntil: 0, nextStepAt: ENEMY_STEP_MS, restUntil: 0 });
      s.grid[y][x] = ".";
    }
  }
  s.player = { x: s.spawn.x, y: s.spawn.y };
  settle(s, s.player);
  s.immuneUntil = 0;
}

export function cell(s, x, y) {
  if (x < 0 || x >= s.W || y < 0 || y >= s.H) return "#";
  return s.grid[y][x];
}

// A cell is "supported" if you can stand there: on a ladder, or solid/ladder below.
export function supported(s, x, y) {
  return isLadder(cell(s, x, y)) || isSolid(cell(s, x, y + 1)) || isLadder(cell(s, x, y + 1)) || y + 1 >= s.H;
}

function settle(s, p) {
  while (!supported(s, p.x, p.y) && p.y + 1 < s.H) p.y += 1;
}

/** Can the player at (x, y) move up one cell? */
export function canClimbUp(s, x, y) {
  const above = cell(s, x, y - 1);
  return !isSolid(above) && (isLadder(cell(s, x, y)) || isLadder(above));
}

export function isImmune(s) { return s.now < s.immuneUntil; }

// ---------- player ----------

export function movePlayer(s, dx, dy) {
  if (s.status !== "playing") return [];
  const p = s.player;
  if (dx !== 0) {
    if (!isSolid(cell(s, p.x + dx, p.y))) { p.x += dx; settle(s, p); }
  } else if (dy < 0) {
    // The cell above always has support (a ladder, or the ladder below it), so
    // settle() never drops the player straight back down.
    if (canClimbUp(s, p.x, p.y)) { p.y -= 1; settle(s, p); }
  } else if (dy > 0) {
    const below = cell(s, p.x, p.y + 1);
    if (isLadder(below)) p.y += 1;
    else if (!isSolid(below)) { p.y += 1; settle(s, p); }
  }
  return [...collect(s), ...checkHit(s)];
}

function collect(s) {
  const ev = [];
  const p = s.player;
  for (let i = s.candles.length - 1; i >= 0; i--) {
    if (s.candles[i].x === p.x && s.candles[i].y === p.y) {
      s.candles.splice(i, 1); s.collected += 1; s.score += 50;
      s.message = `Candle! ${s.collected}/${s.required}`;
      ev.push({ type: "candle" });
    }
  }
  if (p.x === s.exit.x && p.y === s.exit.y) {
    if (s.collected >= s.required) ev.push(...clearMap(s));
    else { s.message = `The exit is sealed. ${s.collected}/${s.required} candles.`; ev.push({ type: "exit_blocked" }); }
  }
  return ev;
}

function clearMap(s) {
  const cleared = s.mapIndex;
  if (s.mapIndex + 1 >= s.content.maps.length) {
    s.status = "won"; s.message = "You escaped the crypt!";
    return [{ type: "map_clear", map: cleared }, { type: "won" }];
  }
  loadMap(s, s.mapIndex + 1);
  s.message = `Crypt cleared. Descending to crypt ${s.mapIndex + 1}...`;
  return [{ type: "map_clear", map: cleared }];
}

// ---------- time ----------

export function tick(s, dtMs) {
  const ev = [];
  if (s.status !== "playing") return ev;
  s.accMs += dtMs;
  while (s.accMs >= TICK_MS && s.status === "playing") {
    s.accMs -= TICK_MS;
    s.now += TICK_MS;
    for (const e of s.enemies) ev.push(...stepEnemy(s, e));
    ev.push(...checkHit(s));
  }
  return ev;
}

// Same row, every cell between (inclusive) is non-solid and standable.
export function sameSegment(s, e) {
  const p = s.player;
  if (p.y !== e.y || !supported(s, p.x, p.y)) return false;
  const [a, b] = p.x < e.x ? [p.x, e.x] : [e.x, p.x];
  for (let x = a; x <= b; x++) {
    if (isSolid(cell(s, x, e.y)) || !supported(s, x, e.y)) return false;
  }
  return true;
}

function canStep(s, x, y) {
  return !isSolid(cell(s, x, y)) && supported(s, x, y);
}

function stepEnemy(s, e) {
  const ev = [];
  if (e.mode === "warn" && s.now >= e.modeUntil) {
    e.mode = "chase"; e.modeUntil = s.now + CHASE_MS;
  }
  if (e.mode === "chase" && s.now >= e.modeUntil) {
    e.mode = "patrol"; e.restUntil = s.now + REST_MS;
  }
  if (e.mode === "patrol" && s.now >= e.restUntil && !isImmune(s) && sameSegment(s, e)) {
    e.mode = "warn"; e.modeUntil = s.now + WARN_MS;
    s.message = "A skeleton has seen you! Run or climb!";
    ev.push({ type: "warn" });
  }
  if (e.mode === "warn") return ev;
  if (s.now < e.nextStepAt) return ev;
  e.nextStepAt = s.now + ENEMY_STEP_MS;

  if (e.mode === "chase") {
    const want = Math.sign(s.player.x - e.x);
    if (want !== 0 && sameSegment(s, e) && canStep(s, e.x + want, e.y)) e.x += want;
    return ev;
  }
  if (canStep(s, e.x + e.dir, e.y)) e.x += e.dir;
  else {
    e.dir = -e.dir;
    if (canStep(s, e.x + e.dir, e.y)) e.x += e.dir;
  }
  return ev;
}

// ---------- damage ----------

function checkHit(s) {
  if (s.status !== "playing" || isImmune(s)) return [];
  const hit = s.enemies.find((e) => e.x === s.player.x && e.y === s.player.y);
  if (!hit) return [];
  s.hearts -= 1;
  s.immuneUntil = s.now + IMMUNE_MS;
  s.player.x = s.spawn.x; s.player.y = s.spawn.y; settle(s, s.player);
  for (const e of s.enemies) { if (e.mode !== "patrol") { e.mode = "patrol"; e.restUntil = s.now + REST_MS; } }
  if (s.hearts <= 0) {
    s.hearts = 0; s.status = "failed"; s.message = "The crypt claims you.";
    return [{ type: "hit" }, { type: "failed" }];
  }
  s.message = "A skeleton got you! Back to the start.";
  return [{ type: "hit" }];
}

// ---------- validation ----------

/**
 * Returns a function giving the cells one input (E, W, S, N) moves the player to
 * from (x, y) on a map, using the real movePlayer on a scratch state with no
 * skeletons and a sealed exit. Used by the content validator and tests.
 */
export function moveProbe(content, mapIndex) {
  const s = createCryptRun(content);
  loadMap(s, mapIndex);
  s.enemies = []; s.candles = []; s.required = Infinity;
  return (x, y) => {
    const out = [];
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      s.player = { x, y }; s.status = "playing";
      movePlayer(s, dx, dy);
      if (s.player.x !== x || s.player.y !== y) out.push({ x: s.player.x, y: s.player.y });
    }
    return out;
  };
}

// ---------- persistence ----------

export function snapshot(s) {
  const { content: _c, ...rest } = s;
  return JSON.parse(JSON.stringify(rest));
}

export function restore(content, snap) {
  return { ...JSON.parse(JSON.stringify(snap)), content };
}
