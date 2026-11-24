// Number Crunch After Dark - pure, deterministic game engine (no DOM, no wall clock).
//
// Time only advances through tick(state, dtMs), in fixed 100 ms logical ticks, so
// the simulation is independent of render frame rate and "pause" is simply "do
// not call tick" (cooldowns, immunity and traps all freeze).
//
// RULE PRECEDENCE (documented per spec section 3):
//  1. Wrong answer: always costs one heart (even during ghost phase or immunity),
//     leaves the tile, and grants 1000 ms of collision immunity.
//  2. Enemy collision is ignored while immune.
//  3. Otherwise, an active unconsumed Ghost phase absorbs exactly one collision.
//     The absorbed enemy is then ignored until it leaves the player's cell (or
//     the player leaves it), so the same contact cannot hit a tick later.
//  4. Otherwise the collision costs one heart, grants 1500 ms immunity and
//     relocates the player to the cell farthest from every enemy (never onto an
//     enemy; empty cells win ties).
//  5. Zero hearts => status "failed". After that every input/tick is ignored.
//
// ABILITIES (key Q): cooldowns start on activation.
//  vampire: dash up to 2 empty cells in the facing direction (no eating), 8 s.
//  ghost:   2 s phase window absorbs one enemy collision, 12 s cooldown.
//  pumpkin: reveal all valid tiles for 2 s, one use per stage.
//  mummy:   leave a trap on the current cell for 5 s; first enemy to enter it is
//           delayed 1 s; 10 s cooldown.

import {
  SeededRng, generateBoard, makeTile, tileMatchesRule, tileDisplay,
  BOARD_COLS, BOARD_ROWS,
} from "./game-core.js";

export const COLS = BOARD_COLS;
export const ROWS = BOARD_ROWS;
export const TICK_MS = 100;
export const MOVE_GAP_MS = 150;
export const ENEMY_HIT_IMMUNE_MS = 1500;
export const WRONG_IMMUNE_MS = 1000;
export const TELEGRAPH_MS = 300;
export const MUTATE_WARN_MS = 700;
export const MUTATE_EVERY_MS = 5000;
export const ENEMY_INTERVAL = { beginner: 600, standard: 450, hard: 300 };

// Mirrors content/games/number-crunch.json (tests/crunch-engine.test.ts asserts
// they are equal, so the two cannot drift).
export const STAGES = [
  { rule: { kind: "multiples", k: 3 },
    board: { minValid: 8, maxValid: 12, minInvalid: 8, valueMin: 1, valueMax: 30 },
    enemies: ["sheet_ghost"] },
  { rule: { kind: "primes" },
    board: { minValid: 8, maxValid: 12, minInvalid: 8, valueMin: 2, valueMax: 40 },
    enemies: ["sheet_ghost", "pumpkin_stalker"] },
  { rule: { kind: "expression", target: 12 },
    board: { minValid: 8, maxValid: 12, minInvalid: 8, valueMin: 1, valueMax: 30 },
    enemies: ["sheet_ghost", "pumpkin_stalker", "bandage_beast"] },
];

export const COSTUMES = {
  vampire: { label: "VAMPIRE", blurb: "Q: dash 2 empty cells. 8s cooldown." },
  ghost: { label: "GHOST", blurb: "Q: phase through one enemy hit (2s). 12s cooldown." },
  pumpkin: { label: "PUMPKIN", blurb: "Q: reveal all valid tiles for 2s. Once per stage." },
  mummy: { label: "MUMMY", blurb: "Q: leave a trap that delays an enemy 1s. 10s cooldown." },
};
const COOLDOWN = { vampire: 8000, ghost: 12000, pumpkin: 0, mummy: 10000 };
const PHASE_MS = 2000, HIGHLIGHT_MS = 2000, TRAP_MS = 5000, STUN_MS = 1000;

const dist = (ax, ay, bx, by) => Math.abs(ax - bx) + Math.abs(ay - by);
const idx = (x, y) => y * COLS + x;

export function createCrunchState({ seed, costume = "vampire", difficulty = "standard", hearts = 3 }) {
  const s = {
    seed: seed >>> 0, costume, difficulty, hearts, score: 0,
    status: "playing", stageIndex: 0, now: 0, accMs: 0,
    lastMoveAt: -1e9, immuneUntil: 0, abilityReadyAt: 0,
    pumpkinUsed: false, highlightUntil: 0, phaseUntil: 0, phaseConsumed: false,
    phasedEnemy: null,   // index in s.enemies of the enemy the ghost phase absorbed
    traps: [], mutating: [], stageStartedAt: 0, message: "",
    board: null, rule: null, player: null, enemies: [], rng: null,
  };
  loadStage(s);
  return s;
}

function loadStage(s) {
  const st = STAGES[s.stageIndex];
  s.rule = st.rule;
  s.board = generateBoard(s.seed + s.stageIndex * 101, st.rule, st.board);
  s.rng = new SeededRng((s.seed ^ (0x9e3779b9 + s.stageIndex * 7919)) >>> 0);
  s.player = { ...s.board.playerStart, facing: { x: 1, y: 0 } };
  s.traps = []; s.mutating = [];
  s.pumpkinUsed = false; s.highlightUntil = 0; s.phaseUntil = 0; s.phaseConsumed = false;
  s.phasedEnemy = null;
  s.stageStartedAt = s.now;
  s.enemies = spawnEnemies(s, st.enemies);
}

function intervalFor(s, type) {
  const base = ENEMY_INTERVAL[s.difficulty] ?? ENEMY_INTERVAL.standard;
  if (type === "pumpkin_stalker") return Math.round(base * 1.5);
  if (type === "bandage_beast") return base * 2;
  return base;
}

function spawnEnemies(s, types) {
  const list = [];
  for (const type of types) {
    const cells = [];
    for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) {
      if (dist(x, y, s.player.x, s.player.y) >= 3 && !list.some((e) => e.x === x && e.y === y)) cells.push({ x, y });
    }
    const c = s.rng.pick(cells);
    const horizontal = type !== "bandage_beast";
    const sign = s.rng.next() < 0.5 ? -1 : 1;
    list.push({
      type, x: c.x, y: c.y,
      dir: horizontal ? { x: sign, y: 0 } : { x: 0, y: sign },
      nextMoveAt: s.now + intervalFor(s, type), telegraph: false,
      nextMutateAt: s.now + MUTATE_EVERY_MS - MUTATE_WARN_MS,
    });
  }
  return list;
}

export function remainingValid(s) {
  return s.board.tiles.filter((t) => t.value && tileMatchesRule(t.value, s.rule)).length;
}

export function abilityStatus(s) {
  if (s.costume === "pumpkin") return s.pumpkinUsed ? "USED" : "READY";
  const left = s.abilityReadyAt - s.now;
  return left <= 0 ? "READY" : `${Math.ceil(left / 1000)}s`;
}

export function isHighlighting(s) { return s.now < s.highlightUntil; }
export function isPhasing(s) { return s.now < s.phaseUntil && !s.phaseConsumed; }
export function isImmune(s) { return s.now < s.immuneUntil; }

// ---------- player actions ----------

export function move(s, dx, dy) {
  if (s.status !== "playing") return [];
  if (s.now - s.lastMoveAt < MOVE_GAP_MS) return [];
  s.lastMoveAt = s.now;
  s.player.facing = { x: dx, y: dy };
  s.player.x = Math.max(0, Math.min(COLS - 1, s.player.x + dx));
  s.player.y = Math.max(0, Math.min(ROWS - 1, s.player.y + dy));
  return checkCollisions(s);
}

export function eat(s) {
  if (s.status !== "playing") return [];
  const i = idx(s.player.x, s.player.y);
  const tile = s.board.tiles[i];
  if (!tile.value) { s.message = "Nothing here to eat."; return []; }
  if (tileMatchesRule(tile.value, s.rule)) {
    s.score += 100;
    s.board.tiles[i] = { value: null, valid: false };
    s.message = "Correct! +100";
    const ev = [{ type: "eat_ok" }];
    if (remainingValid(s) === 0) ev.push(...clearStage(s));
    return ev;
  }
  s.message = `${tileDisplay(tile)} does not match the rule. -1 heart.`;
  s.immuneUntil = Math.max(s.immuneUntil, s.now + WRONG_IMMUNE_MS);
  return [{ type: "eat_wrong", tile: tileDisplay(tile) }, ...loseHeart(s)];
}

export function useAbility(s) {
  if (s.status !== "playing") return [];
  const c = s.costume;
  if (c === "pumpkin") {
    if (s.pumpkinUsed) { s.message = "The pumpkin's glow is spent this stage."; return []; }
    s.pumpkinUsed = true; s.highlightUntil = s.now + HIGHLIGHT_MS;
    s.message = "The pumpkin glows. Valid tiles revealed!";
    return [{ type: "ability", costume: c }];
  }
  if (s.now < s.abilityReadyAt) { s.message = `Ability recharging (${abilityStatus(s)}).`; return []; }
  if (c === "vampire") {
    const f = s.player.facing; let steps = 0;
    while (steps < 2) {
      const nx = s.player.x + f.x, ny = s.player.y + f.y;
      if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) break;
      if (s.board.tiles[idx(nx, ny)].value !== null) break;
      s.player.x = nx; s.player.y = ny; steps++;
    }
    if (steps === 0) { s.message = "No room to dash."; return []; }
    s.abilityReadyAt = s.now + COOLDOWN.vampire;
    s.message = "Dash!";
    return [{ type: "ability", costume: c }, ...checkCollisions(s)];
  }
  if (c === "ghost") {
    s.phaseUntil = s.now + PHASE_MS; s.phaseConsumed = false;
    s.abilityReadyAt = s.now + COOLDOWN.ghost;
    s.message = "You flicker out of phase...";
    return [{ type: "ability", costume: c }];
  }
  if (c === "mummy") {
    s.traps.push({ x: s.player.x, y: s.player.y, expiresAt: s.now + TRAP_MS });
    s.abilityReadyAt = s.now + COOLDOWN.mummy;
    s.message = "Bandage trap laid.";
    return [{ type: "ability", costume: c }];
  }
  return [];
}

// ---------- time ----------

export function tick(s, dtMs) {
  const events = [];
  if (s.status !== "playing") return events;
  s.accMs += dtMs;
  while (s.accMs >= TICK_MS && s.status === "playing") {
    s.accMs -= TICK_MS;
    events.push(...step(s));
  }
  return events;
}

function step(s) {
  s.now += TICK_MS;
  const events = [];
  s.traps = s.traps.filter((t) => t.expiresAt > s.now);

  for (const e of s.enemies) {
    e.telegraph = e.type === "pumpkin_stalker" && s.now >= e.nextMoveAt - TELEGRAPH_MS;
    if (s.now >= e.nextMoveAt) {
      moveEnemy(s, e);
      e.nextMoveAt = s.now + intervalFor(s, e.type);
      const ti = s.traps.findIndex((t) => t.x === e.x && t.y === e.y);
      if (ti >= 0) {
        s.traps.splice(ti, 1);
        e.nextMoveAt += STUN_MS;
        events.push({ type: "trap_sprung" });
      }
    }
    if (e.type === "bandage_beast") events.push(...stepMutation(s, e));
  }
  events.push(...checkCollisions(s));
  return events;
}

function moveEnemy(s, e) {
  if (e.type === "pumpkin_stalker") {
    const dx = s.player.x - e.x, dy = s.player.y - e.y;
    if (dx === 0 && dy === 0) return;
    if (Math.abs(dx) >= Math.abs(dy)) e.x += Math.sign(dx); else e.y += Math.sign(dy);
    return;
  }
  let nx = e.x + e.dir.x, ny = e.y + e.dir.y;
  if (nx < 0 || nx >= COLS || ny < 0 || ny >= ROWS) {
    e.dir = { x: -e.dir.x, y: -e.dir.y };
    nx = e.x + e.dir.x; ny = e.y + e.dir.y;
  }
  e.x = Math.max(0, Math.min(COLS - 1, nx));
  e.y = Math.max(0, Math.min(ROWS - 1, ny));
}

// Bandage beast: highlight a tile for 700 ms, then re-roll it WITHIN its own
// validity class. A valid tile stays valid and an invalid tile stays invalid, so
// the number of required answers never changes and the last one is never lost.
function stepMutation(s, e) {
  const events = [];
  if (s.now >= e.nextMutateAt && !s.mutating.some((m) => m.by === e)) {
    const cells = [];
    for (let i = 0; i < s.board.tiles.length; i++) {
      if (s.board.tiles[i].value !== null && i !== idx(s.player.x, s.player.y)) cells.push(i);
    }
    if (cells.length) {
      s.mutating.push({ by: e, cell: s.rng.pick(cells), applyAt: s.now + MUTATE_WARN_MS });
      events.push({ type: "mutate_warn" });
    }
    e.nextMutateAt = s.now + MUTATE_EVERY_MS;
  }
  s.mutating = s.mutating.filter((m) => {
    if (s.now < m.applyAt) return true;
    const tile = s.board.tiles[m.cell];
    const occupied = m.cell === idx(s.player.x, s.player.y);
    if (tile.value !== null && !occupied) {
      const cfg = STAGES[s.stageIndex].board;
      s.board.tiles[m.cell] = { value: makeTile(s.rng, s.rule, tile.valid, cfg), valid: tile.valid };
      events.push({ type: "mutated" });
    }
    return false;
  });
  return events;
}

// ---------- damage and stage flow ----------

const onPlayer = (s, e) => e.x === s.player.x && e.y === s.player.y;

function checkCollisions(s) {
  if (s.status !== "playing") return [];
  // The enemy the ghost phase absorbed stays harmless until the contact ends.
  // s.enemies is fixed for a stage, so its index is a stable identity.
  if (s.phasedEnemy != null) {
    const absorbed = s.enemies[s.phasedEnemy];
    if (!absorbed || !onPlayer(s, absorbed)) s.phasedEnemy = null;
  }
  if (isImmune(s)) return [];
  const hit = s.enemies.find((e, i) => i !== s.phasedEnemy && onPlayer(s, e));
  if (!hit) return [];
  if (isPhasing(s)) {
    s.phaseConsumed = true;
    s.phasedEnemy = s.enemies.indexOf(hit);
    s.message = "The enemy passes through you.";
    return [{ type: "phase_absorb" }];
  }
  s.immuneUntil = s.now + ENEMY_HIT_IMMUNE_MS;
  s.message = "An enemy caught you! -1 heart.";
  const ev = [{ type: "enemy_hit", enemy: hit.type }, ...loseHeart(s)];
  if (s.status === "playing") relocatePlayer(s);
  return ev;
}

function loseHeart(s) {
  s.hearts -= 1;
  if (s.hearts <= 0) {
    s.hearts = 0; s.status = "failed";
    return [{ type: "heart_lost" }, { type: "failed" }];
  }
  return [{ type: "heart_lost" }];
}

// Every cell is a candidate except one an enemy stands on. Pick the largest
// distance to the nearest enemy; on a tie an empty cell beats a tile, then the
// first cell in row-major order wins (deterministic, no randomness).
function relocatePlayer(s) {
  let best = null, bestDist = 0, bestEmpty = false;
  for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) {
    const d = Math.min(...s.enemies.map((e) => dist(x, y, e.x, e.y)));   // Infinity with no enemies
    if (d === 0) continue;
    const empty = s.board.tiles[idx(x, y)].value === null;
    if (d > bestDist || (d === bestDist && empty && !bestEmpty)) { best = { x, y }; bestDist = d; bestEmpty = empty; }
  }
  if (!best) best = { ...s.board.playerStart };
  s.player.x = best.x; s.player.y = best.y;
}

function clearStage(s) {
  const secs = Math.floor((s.now - s.stageStartedAt) / 1000);
  const bonus = Math.max(0, 300 - secs * 5);
  s.score += bonus;
  const cleared = s.stageIndex;
  s.stageIndex += 1;
  if (s.stageIndex >= STAGES.length) {
    s.status = "won";
    s.message = "Disk complete!";
    return [{ type: "stage_clear", stage: cleared, bonus }, { type: "won" }];
  }
  loadStage(s);
  s.message = `Stage clear! Speed bonus +${bonus}.`;
  return [{ type: "stage_clear", stage: cleared, bonus }];
}

// ---------- persistence ----------

export function snapshot(s) {
  const copy = JSON.parse(JSON.stringify({ ...s, rng: undefined, mutating: undefined }));
  copy.rngState = s.rng.state;
  copy.mutating = s.mutating.map((m) => ({ cell: m.cell, applyAt: m.applyAt, enemyIndex: s.enemies.indexOf(m.by) }));
  copy.schemaVersion = 2;
  return copy;
}

export function restore(snap) {
  const s = JSON.parse(JSON.stringify(snap));
  s.rng = new SeededRng(0); s.rng.state = snap.rngState;
  s.mutating = (snap.mutating || []).map((m) => ({ cell: m.cell, applyAt: m.applyAt, by: s.enemies[m.enemyIndex] }));
  s.phasedEnemy = snap.phasedEnemy ?? null;   // absent in schemaVersion 1 snapshots
  delete s.rngState; delete s.schemaVersion;
  return s;
}
