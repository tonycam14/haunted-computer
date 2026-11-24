/**
 * Seeded Number Crunch board generation.
 *
 * Spec section 3 / acceptance A02:
 *  - 6 columns by 5 rows (30 cells).
 *  - 8-12 valid tiles.
 *  - at least 8 invalid tiles.
 *  - values within a configured bounded range.
 *  - at least one valid reachable tile at start (no walls in game one, so every
 *    non-empty tile is reachable; we guarantee the player start cell is empty and
 *    at least one valid tile exists).
 *
 * Generation is fully deterministic given a seed.
 */
import { SeededRng } from "./rng.js";
import {
  type Rule,
  type TileValue,
  type Expression,
  tileMatchesRule,
  resolveTileValue,
} from "./rules.js";

export const BOARD_COLS = 6;
export const BOARD_ROWS = 5;
export const BOARD_CELLS = BOARD_COLS * BOARD_ROWS;

export interface BoardConfig {
  minValid: number; // default 8
  maxValid: number; // default 12
  minInvalid: number; // default 8
  valueMin: number; // inclusive lower bound for plain-int tiles
  valueMax: number; // inclusive upper bound for plain-int tiles
}

export const DEFAULT_BOARD_CONFIG: BoardConfig = {
  minValid: 8,
  maxValid: 12,
  minInvalid: 8,
  valueMin: 1,
  valueMax: 30,
};

export interface Tile {
  /** null means an empty, traversable cell. */
  value: TileValue | null;
  valid: boolean; // whether value matches the rule (false for empty)
}

export interface Board {
  cols: number;
  rows: number;
  tiles: Tile[]; // row-major, length cols*rows
  playerStart: { x: number; y: number };
  validCount: number;
  invalidCount: number;
}

function idx(x: number, y: number): number {
  return y * BOARD_COLS + x;
}

/**
 * Produces a candidate TileValue that satisfies (valid=true) or violates
 * (valid=false) the rule. Retries within a bounded attempt budget.
 */
function makeTile(rng: SeededRng, rule: Rule, wantValid: boolean, cfg: BoardConfig): TileValue {
  const maxAttempts = 200;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let candidate: TileValue;

    if (rule.kind === "expression") {
      // Build a structured expression.
      const op = rng.pick(["+", "-", "*"] as const);
      let a: number;
      let b: number;
      if (op === "*") {
        a = rng.nextInt(1, 9);
        b = rng.nextInt(1, 9);
      } else {
        a = rng.nextInt(1, 20);
        b = rng.nextInt(1, 20);
      }
      const expr: Expression = { a, op, b };
      candidate = { type: "expr", expr };
    } else {
      candidate = { type: "int", value: rng.nextInt(cfg.valueMin, cfg.valueMax) };
    }

    if (tileMatchesRule(candidate, rule) === wantValid) {
      return candidate;
    }
  }

  // Deterministic fallback so generation never fails. Construct exact values.
  return fallbackTile(rule, wantValid, cfg);
}

function fallbackTile(rule: Rule, wantValid: boolean, cfg: BoardConfig): TileValue {
  switch (rule.kind) {
    case "multiples": {
      if (wantValid) return { type: "int", value: rule.k }; // k is a multiple of k
      // k+1 is not a multiple of k for k>1; guard tiny k.
      const v = rule.k > 1 ? rule.k + 1 : 3;
      return { type: "int", value: v };
    }
    case "primes": {
      return wantValid ? { type: "int", value: 7 } : { type: "int", value: 4 };
    }
    case "expression": {
      const t = rule.target;
      if (wantValid) {
        return { type: "expr", expr: { a: t, op: "+", b: 0 } };
      }
      return { type: "expr", expr: { a: t + 1, op: "+", b: 0 } };
    }
    default: {
      void cfg;
      throw new Error("unreachable");
    }
  }
}

export function generateBoard(seed: number, rule: Rule, config: Partial<BoardConfig> = {}): Board {
  const cfg: BoardConfig = { ...DEFAULT_BOARD_CONFIG, ...config };
  const rng = new SeededRng(seed);

  const validCount = rng.nextInt(cfg.minValid, cfg.maxValid);
  // Invalid fills the remaining non-empty budget; keep a few empty cells for traversal/start.
  // Reserve at least 2 empty cells (one is the player start).
  const emptyReserve = 2;
  const maxNonEmpty = BOARD_CELLS - emptyReserve;
  const invalidCount = Math.max(cfg.minInvalid, Math.min(maxNonEmpty - validCount, BOARD_CELLS - validCount - emptyReserve));

  const tiles: Tile[] = new Array(BOARD_CELLS);
  for (let i = 0; i < BOARD_CELLS; i++) tiles[i] = { value: null, valid: false };

  // Build a shuffled list of cell indices to place tiles into.
  const cellOrder = rng.shuffle(Array.from({ length: BOARD_CELLS }, (_, i) => i));

  let placedValid = 0;
  let placedInvalid = 0;
  let cursor = 0;

  // Place valid tiles.
  while (placedValid < validCount && cursor < cellOrder.length) {
    const cell = cellOrder[cursor++];
    const value = makeTile(rng, rule, true, cfg);
    tiles[cell] = { value, valid: true };
    placedValid++;
  }

  // Place invalid tiles.
  while (placedInvalid < invalidCount && cursor < cellOrder.length) {
    const cell = cellOrder[cursor++];
    const value = makeTile(rng, rule, false, cfg);
    tiles[cell] = { value, valid: false };
    placedInvalid++;
  }

  // Remaining cells stay empty. Choose a player start among empty cells.
  const emptyCells: number[] = [];
  for (let i = 0; i < BOARD_CELLS; i++) {
    if (tiles[i].value === null) emptyCells.push(i);
  }

  // Guaranteed by emptyReserve, but guard defensively: if somehow no empty cell,
  // clear one invalid tile to make room for the player.
  let startCell: number;
  if (emptyCells.length === 0) {
    const victim = cellOrder[cellOrder.length - 1];
    tiles[victim] = { value: null, valid: false };
    if (!tiles[victim].valid) placedInvalid = Math.max(0, placedInvalid - 1);
    startCell = victim;
  } else {
    startCell = rng.pick(emptyCells);
  }

  const playerStart = { x: startCell % BOARD_COLS, y: Math.floor(startCell / BOARD_COLS) };

  return {
    cols: BOARD_COLS,
    rows: BOARD_ROWS,
    tiles,
    playerStart,
    validCount: placedValid,
    invalidCount: placedInvalid,
  };
}

/** Diagnostic: count tiles that currently satisfy the rule. */
export function countValid(board: Board, rule: Rule): number {
  return board.tiles.filter((t) => t.value !== null && tileMatchesRule(t.value, rule)).length;
}

/** Returns a plain display string for a tile, for terminals/tests. */
export function tileDisplay(tile: Tile): string {
  if (tile.value === null) return ".";
  if (tile.value.type === "int") return String(tile.value.value);
  const { a, op, b } = tile.value.expr;
  return `${a}${op}${b}`;
}

export { idx as cellIndex, resolveTileValue };
