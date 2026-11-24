/**
 * Crypt Runner map parsing and reachability validation.
 *
 * Spec section 5 / acceptance A04: validate every collectible and the exit
 * using the ACTUAL movement graph, including ladder and falling rules.
 *
 * Movement model (single-screen platformer):
 *  - Horizontal: step left/right into a non-solid cell IF the player is
 *    supported (standing on solid/ladder) or currently on a ladder.
 *  - Ladders: move down onto/along a ladder. Move up when the cell above is
 *    not solid and either the current cell or the cell above is a ladder (you
 *    can climb off a ladder's top and grab a ladder from the floor below it).
 *    Mirrors canClimbUp() in web-shell/crypt-engine.js.
 *  - Falling: if a player is in a non-solid, non-ladder cell with no support
 *    below, they fall until they land on solid ground (or a ladder) or hit the
 *    floor. We model reachability over "stable" positions where the player can
 *    rest, plus transitions through falls.
 */

export type CellType = "solid" | "ladder" | "candle" | "exit" | "spawn" | "enemy_patrol" | "empty";

export interface CryptMap {
  width: number;
  height: number;
  grid: CellType[][]; // [y][x]
  spawn: { x: number; y: number };
  exit: { x: number; y: number };
  candles: Array<{ x: number; y: number }>;
}

const CHAR_TO_TYPE: Record<string, CellType> = {
  "#": "solid",
  H: "ladder",
  C: "candle",
  E: "exit",
  S: "spawn",
  x: "enemy_patrol",
  ".": "empty",
};

export function parseCryptMap(rows: string[], width: number, height: number): CryptMap {
  if (rows.length !== height) {
    throw new Error(`Map height mismatch: expected ${height}, got ${rows.length}`);
  }
  const grid: CellType[][] = [];
  let spawn: { x: number; y: number } | null = null;
  let exit: { x: number; y: number } | null = null;
  const candles: Array<{ x: number; y: number }> = [];

  for (let y = 0; y < height; y++) {
    const row = rows[y];
    if (row.length !== width) {
      throw new Error(`Map width mismatch on row ${y}: expected ${width}, got ${row.length}`);
    }
    const gridRow: CellType[] = [];
    for (let x = 0; x < width; x++) {
      const ch = row[x];
      const type = CHAR_TO_TYPE[ch];
      if (!type) throw new Error(`Unknown map char '${ch}' at (${x},${y})`);
      gridRow.push(type);
      if (type === "spawn") spawn = { x, y };
      else if (type === "exit") exit = { x, y };
      else if (type === "candle") candles.push({ x, y });
    }
    grid.push(gridRow);
  }

  if (!spawn) throw new Error("Map has no spawn (S)");
  if (!exit) throw new Error("Map has no exit (E)");

  return { width, height, grid, spawn, exit, candles };
}

function at(map: CryptMap, x: number, y: number): CellType {
  if (x < 0 || x >= map.width || y < 0 || y >= map.height) return "solid"; // treat out of bounds as wall
  return map.grid[y][x];
}

const isSolid = (t: CellType) => t === "solid";
const isLadder = (t: CellType) => t === "ladder";
/** Non-solid cells are passable for standing/moving through. */
const isPassable = (t: CellType) => !isSolid(t);

/**
 * Resolves gravity: given a position the player moved into, settle them to the
 * cell they would come to rest in. Returns null if the position is invalid
 * (inside solid). The player rests when the cell below is solid or a ladder, or
 * when standing on a ladder, or at the bottom.
 */
function settle(map: CryptMap, x: number, y: number): { x: number; y: number } | null {
  if (isSolid(at(map, x, y))) return null;
  let cy = y;
  while (true) {
    const here = at(map, x, cy);
    const below = at(map, x, cy + 1);
    // On a ladder: supported.
    if (isLadder(here)) return { x, y: cy };
    // Supported by solid or ladder below, or at floor.
    if (isSolid(below) || isLadder(below)) return { x, y: cy };
    if (cy + 1 >= map.height) return { x, y: cy };
    // Otherwise fall one cell.
    cy += 1;
    if (isSolid(at(map, x, cy))) {
      // Can't fall into solid; rest on the cell above.
      return { x, y: cy - 1 };
    }
  }
}

function key(x: number, y: number): string {
  return `${x},${y}`;
}

export interface Pos {
  x: number;
  y: number;
}

/** Successor rest positions of one input from (x, y). */
export type MoveFn = (x: number, y: number) => Pos[];

/**
 * The rest positions one input (left, right, down, up) moves the player to from
 * the rest position (x, y), under the movement model above.
 */
export function moveTargets(map: CryptMap, x: number, y: number): Pos[] {
  const onLadder = isLadder(at(map, x, y));
  const candidates: Array<Pos | null> = [];

  // Move left / right (into passable), then settle (handles falling).
  if (isPassable(at(map, x - 1, y))) candidates.push(settle(map, x - 1, y));
  if (isPassable(at(map, x + 1, y))) candidates.push(settle(map, x + 1, y));

  // Climb down: if the cell below is a ladder (step onto it) or we are on a
  // ladder with ladder/passable below.
  if (isLadder(at(map, x, y + 1))) {
    candidates.push({ x, y: y + 1 });
  } else if (onLadder && isPassable(at(map, x, y + 1))) {
    // Step off the bottom of a ladder into open air -> fall and settle.
    candidates.push(settle(map, x, y + 1));
  }

  // Climb up: the cell above is open and we are on a ladder (climbing, or
  // stepping off its top) or the cell above is a ladder (grabbing it).
  const above = at(map, x, y - 1);
  if (isPassable(above) && (onLadder || isLadder(above))) {
    candidates.push(settle(map, x, y - 1));
  }

  const out: Pos[] = [];
  for (const c of candidates) {
    if (c && !(c.x === x && c.y === y) && !out.some((o) => o.x === c.x && o.y === c.y)) out.push(c);
  }
  return out;
}

/** Breadth-first search over rest positions from `start`. */
export function reachableFrom(start: Pos, next: MoveFn): Set<string> {
  const visited = new Set<string>([key(start.x, start.y)]);
  const queue: Pos[] = [start];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const c of next(cur.x, cur.y)) {
      const k = key(c.x, c.y);
      if (!visited.has(k)) {
        visited.add(k);
        queue.push(c);
      }
    }
  }
  return visited;
}

/** The rest position the player starts at (spawn after gravity). */
export function spawnRest(map: CryptMap): Pos | null {
  return settle(map, map.spawn.x, map.spawn.y);
}

/**
 * Computes the set of rest positions reachable from spawn under the movement
 * model. BFS over settled positions, expanding by: move left, move right,
 * climb up, climb down. `next` defaults to the server movement model; callers
 * may pass another implementation (for example the browser engine's).
 */
export function reachableCells(map: CryptMap, next: MoveFn = (x, y) => moveTargets(map, x, y)): Set<string> {
  const start = spawnRest(map);
  if (!start) return new Set();
  return reachableFrom(start, next);
}

/**
 * Soft-lock check: every rest position reachable from spawn must itself be able
 * to reach the spawn, every candle and the exit. Returns the positions that
 * cannot (empty when the map has no soft-lock).
 */
export function findSoftLocks(map: CryptMap, next: MoveFn = (x, y) => moveTargets(map, x, y)): Pos[] {
  const start = spawnRest(map);
  if (!start) return [];
  const goals = [start, ...map.candles, map.exit].map((g) => key(g.x, g.y));
  const locks: Pos[] = [];
  for (const k of reachableFrom(start, next)) {
    const [x, y] = k.split(",").map(Number);
    const from = reachableFrom({ x, y }, next);
    if (!goals.every((g) => from.has(g))) locks.push({ x, y });
  }
  return locks;
}

export interface CryptValidation {
  ok: boolean;
  reachableCandles: number;
  totalCandles: number;
  exitReachable: boolean;
  missing: Array<{ kind: "candle" | "exit"; x: number; y: number }>;
  /** Reachable positions from which spawn, a candle or the exit is unreachable. */
  softLocks: Pos[];
}

export function validateCryptMap(map: CryptMap, next?: MoveFn): CryptValidation {
  const reachable = reachableCells(map, next);
  const missing: CryptValidation["missing"] = [];

  let reachableCandles = 0;
  for (const c of map.candles) {
    if (reachable.has(key(c.x, c.y))) reachableCandles++;
    else missing.push({ kind: "candle", x: c.x, y: c.y });
  }

  const exitReachable = reachable.has(key(map.exit.x, map.exit.y));
  if (!exitReachable) missing.push({ kind: "exit", x: map.exit.x, y: map.exit.y });
  const softLocks = findSoftLocks(map, next);

  return {
    ok: reachableCandles === map.candles.length && exitReachable && softLocks.length === 0,
    reachableCandles,
    totalCandles: map.candles.length,
    exitReachable,
    missing,
    softLocks,
  };
}
