/**
 * Crypt Runner map parsing and reachability validation.
 *
 * Spec section 5 / acceptance A04: validate every collectible and the exit
 * using the ACTUAL movement graph, including ladder and falling rules.
 *
 * Movement model (single-screen platformer):
 *  - Horizontal: step left/right into a non-solid cell IF the player is
 *    supported (standing on solid/ladder) or currently on a ladder.
 *  - Ladders: move up/down while on a ladder cell (or onto a ladder).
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

/**
 * Computes the set of rest positions reachable from spawn under the movement
 * model. BFS over settled positions, expanding by: move left, move right,
 * climb up (if on/into ladder), climb down (if on/into ladder).
 */
export function reachableCells(map: CryptMap): Set<string> {
  const start = settle(map, map.spawn.x, map.spawn.y);
  if (!start) return new Set();

  const visited = new Set<string>();
  const queue: Array<{ x: number; y: number }> = [start];
  visited.add(key(start.x, start.y));

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const { x, y } = cur;
    const onLadder = isLadder(at(map, x, y));

    const candidates: Array<{ x: number; y: number } | null> = [];

    // Move left / right (into passable), then settle (handles falling).
    if (isPassable(at(map, x - 1, y))) candidates.push(settle(map, x - 1, y));
    if (isPassable(at(map, x + 1, y))) candidates.push(settle(map, x + 1, y));

    // Climb up: only if currently on a ladder and the cell above is a ladder.
    if (onLadder && isLadder(at(map, x, y - 1))) {
      candidates.push({ x, y: y - 1 });
    }
    // Climb down: if the cell below is a ladder (step onto it) or we are on a
    // ladder with ladder/passable below.
    if (isLadder(at(map, x, y + 1))) {
      candidates.push({ x, y: y + 1 });
    } else if (onLadder && isPassable(at(map, x, y + 1))) {
      // Step off the bottom of a ladder into open air -> fall and settle.
      candidates.push(settle(map, x, y + 1));
    }

    for (const c of candidates) {
      if (!c) continue;
      const k = key(c.x, c.y);
      if (!visited.has(k)) {
        visited.add(k);
        queue.push(c);
      }
    }
  }

  return visited;
}

export interface CryptValidation {
  ok: boolean;
  reachableCandles: number;
  totalCandles: number;
  exitReachable: boolean;
  missing: Array<{ kind: "candle" | "exit"; x: number; y: number }>;
}

export function validateCryptMap(map: CryptMap): CryptValidation {
  const reachable = reachableCells(map);
  const missing: CryptValidation["missing"] = [];

  let reachableCandles = 0;
  for (const c of map.candles) {
    if (reachable.has(key(c.x, c.y))) reachableCandles++;
    else missing.push({ kind: "candle", x: c.x, y: c.y });
  }

  const exitReachable = reachable.has(key(map.exit.x, map.exit.y));
  if (!exitReachable) missing.push({ kind: "exit", x: map.exit.x, y: map.exit.y });

  return {
    ok: reachableCandles === map.candles.length && exitReachable,
    reachableCandles,
    totalCandles: map.candles.length,
    exitReachable,
    missing,
  };
}
