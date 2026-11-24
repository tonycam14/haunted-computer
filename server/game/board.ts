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
  evaluateExpression,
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
 * Inclusive operand range per operator for randomly generated expression tiles
 * (both operands use the same range). Mirrored in web-shell/game-core.js.
 */
export const EXPRESSION_OPERAND_RANGE: Readonly<Record<Expression["op"], readonly [number, number]>> = {
  "+": [1, 20],
  "-": [1, 20],
  "*": [1, 9],
};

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
      const [lo, hi] = EXPRESSION_OPERAND_RANGE[op];
      const a = rng.nextInt(lo, hi);
      const b = rng.nextInt(lo, hi);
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
  return fallbackTile(rng, rule, wantValid, cfg);
}

/**
 * Authored fallback expressions, used only when random generation misses 200
 * times. No operand is 0, so the fallback never shows a giveaway like "12+0".
 * Mirrored exactly in web-shell/game-core.js.
 */
export const FALLBACK_EXPRESSIONS: readonly Expression[] = [
  { a: 3, op: "*", b: 4 }, { a: 2, op: "*", b: 6 }, { a: 7, op: "+", b: 5 }, { a: 9, op: "+", b: 3 },
  { a: 20, op: "-", b: 8 }, { a: 15, op: "-", b: 3 }, { a: 3, op: "*", b: 5 }, { a: 2, op: "*", b: 5 },
  { a: 7, op: "+", b: 6 }, { a: 8, op: "+", b: 3 }, { a: 20, op: "-", b: 9 }, { a: 15, op: "-", b: 2 },
];

/** Picks a fallback expression that does (wantValid) or does not equal target. Exported for tests. */
export function fallbackExpression(rng: SeededRng, target: number, wantValid: boolean): Expression {
  const fits = FALLBACK_EXPRESSIONS.filter((e) => (evaluateExpression(e) === target) === wantValid);
  if (fits.length > 0) return { ...rng.pick(fits) };
  // Targets the authored list does not cover: still never a 0 operand.
  if (wantValid) return target !== 1 ? { a: target - 1, op: "+", b: 1 } : { a: 2, op: "-", b: 1 };
  return { a: target !== 0 ? target : 1, op: "+", b: 1 };
}

function fallbackTile(rng: SeededRng, rule: Rule, wantValid: boolean, cfg: BoardConfig): TileValue {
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
      return { type: "expr", expr: fallbackExpression(rng, rule.target, wantValid) };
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
    const wasValid = tiles[victim].valid; // read before clearing the tile
    tiles[victim] = { value: null, valid: false };
    if (wasValid) placedValid = Math.max(0, placedValid - 1);
    else placedInvalid = Math.max(0, placedInvalid - 1);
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
