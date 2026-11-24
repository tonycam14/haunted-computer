// Browser copy of the deterministic game core. Mirrors server/game/* exactly.
// Kept in sync intentionally: the same predicates and board generator run in the
// browser step-mode companion and in server-side validation. No eval anywhere.

export class SeededRng {
  constructor(seed) { this.state = seed >>> 0; }
  next() {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  nextInt(min, max) {
    if (max < min) throw new Error(`nextInt: max (${max}) < min (${min})`);
    return min + Math.floor(this.next() * (max - min + 1));
  }
  shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = this.nextInt(0, i);
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }
  pick(arr) {
    if (arr.length === 0) throw new Error("pick: empty array");
    return arr[this.nextInt(0, arr.length - 1)];
  }
}

export function isMultiple(v, k) {
  return Number.isInteger(v) && Number.isInteger(k) && k !== 0 && v % k === 0;
}
export function isPrime(v) {
  if (!Number.isInteger(v) || v < 2) return false;
  if (v < 4) return true;
  if (v % 2 === 0) return false;
  for (let d = 3; d * d <= v; d += 2) if (v % d === 0) return false;
  return true;
}
export function evaluateExpression(e) {
  if (e.op === "+") return e.a + e.b;
  if (e.op === "-") return e.a - e.b;
  if (e.op === "*") return e.a * e.b;
  throw new Error("bad op");
}
export function resolveTileValue(t) {
  return t.type === "int" ? t.value : evaluateExpression(t.expr);
}
export function tileMatchesRule(tile, rule) {
  const r = resolveTileValue(tile);
  if (rule.kind === "multiples") return isMultiple(r, rule.k);
  if (rule.kind === "primes") return isPrime(r);
  if (rule.kind === "expression") return r === rule.target;
  return false;
}
export function ruleLabel(rule) {
  if (rule.kind === "multiples") return `EAT MULTIPLES OF ${rule.k}`;
  if (rule.kind === "primes") return "EAT PRIME NUMBERS";
  return `EAT EXPRESSIONS EQUAL TO ${rule.target}`;
}

export const BOARD_COLS = 6, BOARD_ROWS = 5, BOARD_CELLS = 30;

// Inclusive operand range per operator for random expression tiles.
// Mirrors EXPRESSION_OPERAND_RANGE in server/game/board.ts.
export const EXPRESSION_OPERAND_RANGE = { "+": [1, 20], "-": [1, 20], "*": [1, 9] };

export function makeTile(rng, rule, wantValid, cfg) {
  for (let a = 0; a < 200; a++) {
    let candidate;
    if (rule.kind === "expression") {
      const op = rng.pick(["+", "-", "*"]);
      const [lo, hi] = EXPRESSION_OPERAND_RANGE[op];
      const x = rng.nextInt(lo, hi), y = rng.nextInt(lo, hi);
      candidate = { type: "expr", expr: { a: x, op, b: y } };
    } else {
      candidate = { type: "int", value: rng.nextInt(cfg.valueMin, cfg.valueMax) };
    }
    if (tileMatchesRule(candidate, rule) === wantValid) return candidate;
  }
  // fallback
  if (rule.kind === "multiples") return { type: "int", value: wantValid ? rule.k : (rule.k > 1 ? rule.k + 1 : 3) };
  if (rule.kind === "primes") return { type: "int", value: wantValid ? 7 : 4 };
  return { type: "expr", expr: fallbackExpression(rng, rule.target, wantValid) };
}

// Authored fallback expressions (no 0 operand, so never a "12+0" giveaway).
// Mirrors FALLBACK_EXPRESSIONS in server/game/board.ts exactly.
export const FALLBACK_EXPRESSIONS = [
  { a: 3, op: "*", b: 4 }, { a: 2, op: "*", b: 6 }, { a: 7, op: "+", b: 5 }, { a: 9, op: "+", b: 3 },
  { a: 20, op: "-", b: 8 }, { a: 15, op: "-", b: 3 }, { a: 3, op: "*", b: 5 }, { a: 2, op: "*", b: 5 },
  { a: 7, op: "+", b: 6 }, { a: 8, op: "+", b: 3 }, { a: 20, op: "-", b: 9 }, { a: 15, op: "-", b: 2 },
];

export function fallbackExpression(rng, target, wantValid) {
  const fits = FALLBACK_EXPRESSIONS.filter((e) => (evaluateExpression(e) === target) === wantValid);
  if (fits.length > 0) return { ...rng.pick(fits) };
  if (wantValid) return target !== 1 ? { a: target - 1, op: "+", b: 1 } : { a: 2, op: "-", b: 1 };
  return { a: target !== 0 ? target : 1, op: "+", b: 1 };
}

export function generateBoard(seed, rule, config = {}) {
  const cfg = { minValid: 8, maxValid: 12, minInvalid: 8, valueMin: 1, valueMax: 30, ...config };
  const rng = new SeededRng(seed);
  const validCount = rng.nextInt(cfg.minValid, cfg.maxValid);
  const emptyReserve = 2;
  const invalidCount = Math.max(cfg.minInvalid, Math.min(BOARD_CELLS - emptyReserve - validCount, BOARD_CELLS - validCount - emptyReserve));
  const tiles = Array.from({ length: BOARD_CELLS }, () => ({ value: null, valid: false }));
  const order = rng.shuffle(Array.from({ length: BOARD_CELLS }, (_, i) => i));
  let pv = 0, pi = 0, c = 0;
  while (pv < validCount && c < order.length) { tiles[order[c++]] = { value: makeTile(rng, rule, true, cfg), valid: true }; pv++; }
  while (pi < invalidCount && c < order.length) { tiles[order[c++]] = { value: makeTile(rng, rule, false, cfg), valid: false }; pi++; }
  const empties = [];
  for (let i = 0; i < BOARD_CELLS; i++) if (tiles[i].value === null) empties.push(i);
  let startCell;
  if (empties.length === 0) {
    // Impossible config guard (mirrors the server): clear the last placed tile.
    const victim = order[order.length - 1];
    const wasValid = tiles[victim].valid;
    tiles[victim] = { value: null, valid: false };
    if (wasValid) pv = Math.max(0, pv - 1); else pi = Math.max(0, pi - 1);
    startCell = victim;
  } else {
    startCell = rng.pick(empties);
  }
  return {
    cols: BOARD_COLS, rows: BOARD_ROWS, tiles,
    playerStart: { x: startCell % BOARD_COLS, y: Math.floor(startCell / BOARD_COLS) },
    validCount: pv, invalidCount: pi,
  };
}

export function tileDisplay(tile) {
  if (tile.value === null) return ".";
  if (tile.value.type === "int") return String(tile.value.value);
  const { a, op, b } = tile.value.expr;
  return `${a}${op}${b}`;
}
