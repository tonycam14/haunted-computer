/**
 * Number Crunch rule predicates.
 *
 * The spec (section 3) requires three authored rule stages: multiples, primes,
 * and equality expressions. All evaluation uses integer arithmetic and explicit
 * predicates. Expressions are evaluated from structured operands/operators,
 * never with `eval`.
 */

export type RuleKind = "multiples" | "primes" | "expression";

export interface MultiplesRule {
  kind: "multiples";
  /** The divisor k; a tile value v is valid when v % k === 0. */
  k: number;
}

export interface PrimesRule {
  kind: "primes";
}

/** A structured arithmetic expression, e.g. { a: 3, op: "*", b: 4 } === 12. */
export interface Expression {
  a: number;
  op: "+" | "-" | "*";
  b: number;
}

export interface ExpressionRule {
  kind: "expression";
  /** A tile is valid when its expression evaluates to this target. */
  target: number;
}

export type Rule = MultiplesRule | PrimesRule | ExpressionRule;

/** A tile's underlying content. Expression tiles display an expression; others display a plain integer. */
export type TileValue = { type: "int"; value: number } | { type: "expr"; expr: Expression };

/** Integer multiple check. */
export function isMultiple(value: number, k: number): boolean {
  if (!Number.isInteger(value) || !Number.isInteger(k) || k === 0) return false;
  return value % k === 0;
}

/**
 * Primality test by trial division.
 * A prime is an integer greater than 1 with no positive divisor other than 1 and itself.
 */
export function isPrime(value: number): boolean {
  if (!Number.isInteger(value) || value < 2) return false;
  if (value < 4) return true; // 2 and 3
  if (value % 2 === 0) return false;
  for (let d = 3; d * d <= value; d += 2) {
    if (value % d === 0) return false;
  }
  return true;
}

/** Evaluates a structured expression with integer arithmetic. No eval. */
export function evaluateExpression(expr: Expression): number {
  switch (expr.op) {
    case "+":
      return expr.a + expr.b;
    case "-":
      return expr.a - expr.b;
    case "*":
      return expr.a * expr.b;
    default: {
      // Exhaustiveness guard.
      const _never: never = expr.op;
      throw new Error(`Unknown operator: ${String(_never)}`);
    }
  }
}

/** Returns the integer a tile resolves to, regardless of display form. */
export function resolveTileValue(tile: TileValue): number {
  return tile.type === "int" ? tile.value : evaluateExpression(tile.expr);
}

/** Core predicate: does this tile satisfy the active rule? */
export function tileMatchesRule(tile: TileValue, rule: Rule): boolean {
  const resolved = resolveTileValue(tile);
  switch (rule.kind) {
    case "multiples":
      return isMultiple(resolved, rule.k);
    case "primes":
      return isPrime(resolved);
    case "expression":
      return resolved === rule.target;
    default: {
      const _never: never = rule;
      throw new Error(`Unknown rule: ${String(_never)}`);
    }
  }
}

/** Human-readable rule banner shown at the top of the board. */
export function ruleLabel(rule: Rule): string {
  switch (rule.kind) {
    case "multiples":
      return `EAT MULTIPLES OF ${rule.k}`;
    case "primes":
      return "EAT PRIME NUMBERS";
    case "expression":
      return `EAT EXPRESSIONS EQUAL TO ${rule.target}`;
  }
}
