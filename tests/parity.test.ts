// Server (server/game/*.ts) and browser (web-shell/game-core.js) must behave
// identically: same RNG stream, same predicates, same boards for every seed.
import { describe, it, expect } from "vitest";
import { isDeepStrictEqual } from "node:util";
import { loadAllContent } from "../server/content/loader.js";
import * as SB from "../server/game/board.js";
import * as SR from "../server/game/rules.js";
import { SeededRng } from "../server/game/rng.js";
// @ts-expect-error plain JS shared with the browser
import * as GC from "../web-shell/game-core.js";

const stages = loadAllContent().numberCrunch.stages;
const SEEDS = 1000;

type Rule = SR.Rule;
type Cfg = SB.BoardConfig;

/** Every invariant a generated board must hold; returns a list of problems. */
function boardProblems(board: SB.Board, rule: Rule, cfg: Cfg): string[] {
  const out: string[] = [];
  if (board.tiles.length !== SB.BOARD_CELLS) out.push(`${board.tiles.length} cells`);
  let valid = 0;
  let invalid = 0;
  board.tiles.forEach((t, i) => {
    if (t.value === null) {
      if (t.valid) out.push(`cell ${i}: empty but flagged valid`);
      return;
    }
    const truth = SR.tileMatchesRule(t.value, rule);
    if (t.valid !== truth) out.push(`cell ${i}: flag ${t.valid}, rule says ${truth}`);
    if (truth) valid++;
    else invalid++;
    if (t.value.type === "int") {
      const v = t.value.value;
      if (rule.kind === "expression") out.push(`cell ${i}: plain number on an expression stage`);
      if (!Number.isInteger(v) || v < cfg.valueMin || v > cfg.valueMax) {
        out.push(`cell ${i}: ${v} outside ${cfg.valueMin}..${cfg.valueMax}`);
      }
    } else {
      const { a, op, b } = t.value.expr;
      const [lo, hi] = SB.EXPRESSION_OPERAND_RANGE[op];
      if (rule.kind !== "expression") out.push(`cell ${i}: expression on a number stage`);
      if (![a, b].every((n) => Number.isInteger(n) && n >= lo && n <= hi)) out.push(`cell ${i}: ${a}${op}${b} outside ${lo}..${hi}`);
    }
  });
  if (valid < 8 || valid > 12 || valid < cfg.minValid || valid > cfg.maxValid) out.push(`${valid} valid tiles`);
  if (invalid < 8 || invalid < cfg.minInvalid) out.push(`${invalid} invalid tiles`);
  if (board.validCount !== valid || board.invalidCount !== invalid) out.push("reported counts differ from the tiles");
  if (board.tiles[board.playerStart.y * board.cols + board.playerStart.x].value !== null) out.push("player starts on a tile");
  return out;
}

describe("board parity: server vs browser, every content stage", () => {
  for (const stage of stages) {
    it(`stage ${stage.index} (${stage.rule.kind}): ${SEEDS} seeds, invariants hold and boards are identical`, () => {
      const problems: string[] = [];
      for (let seed = 0; seed < SEEDS; seed++) {
        const server = SB.generateBoard(seed, stage.rule, stage.board);
        const browser = GC.generateBoard(seed, stage.rule, stage.board);
        for (const p of boardProblems(server, stage.rule, stage.board)) problems.push(`server seed ${seed}: ${p}`);
        for (const p of boardProblems(browser, stage.rule, stage.board)) problems.push(`browser seed ${seed}: ${p}`);
        if (!isDeepStrictEqual(server, browser)) problems.push(`seed ${seed}: boards differ`);
        if (problems.length > 20) break;
      }
      expect(problems).toEqual([]);
    });
  }

  it("boards are identical for configs the content does not use (defaults, fallback-only targets)", () => {
    const rules: Rule[] = [
      { kind: "multiples", k: 7 },
      { kind: "expression", target: 400 }, // unreachable at random: every right answer is a fallback
      { kind: "expression", target: -100 },
      { kind: "expression", target: 1 },
    ];
    for (const rule of rules) {
      for (let seed = 0; seed < 100; seed++) {
        const server = SB.generateBoard(seed, rule);
        const browser = GC.generateBoard(seed, rule);
        expect(isDeepStrictEqual(server, browser), `${JSON.stringify(rule)} seed ${seed}`).toBe(true);
        for (const t of server.tiles) {
          if (t.value?.type === "expr") expect(t.value.expr.a !== 0 && t.value.expr.b !== 0).toBe(true);
          if (t.value) expect(t.valid).toBe(SR.tileMatchesRule(t.value, rule));
        }
      }
    }
  });
});

describe("fallback expressions", () => {
  it("the authored list is identical on server and browser, with no 0 operand and in range", () => {
    expect(GC.FALLBACK_EXPRESSIONS).toEqual(SB.FALLBACK_EXPRESSIONS);
    for (const e of SB.FALLBACK_EXPRESSIONS) {
      const [lo, hi] = SB.EXPRESSION_OPERAND_RANGE[e.op];
      expect(e.a).not.toBe(0);
      expect(e.b).not.toBe(0);
      expect(e.a >= lo && e.a <= hi && e.b >= lo && e.b <= hi, JSON.stringify(e)).toBe(true);
    }
    // The shipped target has both right and wrong authored answers.
    const target = 12;
    expect(SB.FALLBACK_EXPRESSIONS.some((e) => SR.evaluateExpression(e) === target)).toBe(true);
    expect(SB.FALLBACK_EXPRESSIONS.some((e) => SR.evaluateExpression(e) !== target)).toBe(true);
  });

  it("never has a 0 operand, is right or wrong as asked, and agrees between server and browser", () => {
    const problems: string[] = [];
    for (let target = -60; target <= 200; target++) {
      for (const wantValid of [true, false]) {
        for (const seed of [0, 1, 2, 3]) {
          const s = SB.fallbackExpression(new SeededRng(seed), target, wantValid);
          const b = GC.fallbackExpression(new GC.SeededRng(seed), target, wantValid);
          const where = `target ${target} valid ${wantValid} seed ${seed}`;
          if (s.a === 0 || s.b === 0) problems.push(`${where}: 0 operand ${JSON.stringify(s)}`);
          if ((SR.evaluateExpression(s) === target) !== wantValid) problems.push(`${where}: ${JSON.stringify(s)} is wrong`);
          if (!isDeepStrictEqual(s, b)) problems.push(`${where}: server ${JSON.stringify(s)} browser ${JSON.stringify(b)}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });
});

describe("RNG parity", () => {
  for (const seed of [0, 1, -5, 2 ** 32 + 7, 123.75]) {
    it(`seed ${seed}: identical next/nextInt/shuffle/pick streams over 1000 draws`, () => {
      const a = new SeededRng(seed);
      const b = new GC.SeededRng(seed);
      const draws = (r: any) => {
        const out: number[] = [];
        for (let i = 0; i < 1000; i++) out.push(r.next());
        for (let i = 0; i < 1000; i++) out.push(r.nextInt(-3, 17));
        out.push(...r.shuffle(Array.from({ length: 30 }, (_, i) => i)));
        for (let i = 0; i < 100; i++) out.push(r.pick([10, 20, 30, 40, 50]));
        return out;
      };
      const sa = draws(a);
      const sb = draws(b);
      expect(sb).toEqual(sa);
      expect(sa.slice(0, 1000).every((x) => x >= 0 && x < 1)).toBe(true);
      expect(new Set(sa.slice(0, 1000)).size).toBeGreaterThan(990);
    });
  }

  it("seeds normalize to 32 bits the same way (2**32 + 7 behaves like 7)", () => {
    const a = new SeededRng(2 ** 32 + 7);
    const b = new GC.SeededRng(7);
    for (let i = 0; i < 50; i++) expect(a.next()).toBe(b.next());
  });

  it("both guard against bad ranges and empty picks", () => {
    expect(() => new SeededRng(1).nextInt(5, 4)).toThrow();
    expect(() => new GC.SeededRng(1).nextInt(5, 4)).toThrow();
    expect(() => new SeededRng(1).pick([])).toThrow();
    expect(() => new GC.SeededRng(1).pick([])).toThrow();
  });
});

describe("predicate parity", () => {
  const odd = [2.5, -0, Number.NaN, Number.POSITIVE_INFINITY, 1e9 + 7, 2 ** 31 - 1];

  it("isPrime agrees over -50..5000 and odd inputs", () => {
    const bad: number[] = [];
    for (let n = -50; n <= 5000; n++) if (SR.isPrime(n) !== GC.isPrime(n)) bad.push(n);
    for (const n of odd) if (SR.isPrime(n) !== GC.isPrime(n)) bad.push(n);
    expect(bad).toEqual([]);
  });

  it("isMultiple agrees over v -120..120, k -12..12 (including k = 0) and odd inputs", () => {
    const bad: string[] = [];
    for (let v = -120; v <= 120; v++) {
      for (let k = -12; k <= 12; k++) if (SR.isMultiple(v, k) !== GC.isMultiple(v, k)) bad.push(`${v},${k}`);
    }
    for (const v of odd) for (const k of [3, 0, 2.5]) if (SR.isMultiple(v, k) !== GC.isMultiple(v, k)) bad.push(`${v},${k}`);
    expect(bad).toEqual([]);
  });

  it("expression evaluation and tile matching agree for a, b in -25..25", () => {
    const rules: Rule[] = [{ kind: "multiples", k: 3 }, { kind: "primes" }, { kind: "expression", target: 12 }];
    const bad: string[] = [];
    for (const op of ["+", "-", "*"] as const) {
      for (let a = -25; a <= 25; a++) {
        for (let b = -25; b <= 25; b++) {
          const expr = { a, op, b };
          if (SR.evaluateExpression(expr) !== GC.evaluateExpression(expr)) bad.push(`${a}${op}${b}`);
          for (const rule of rules) {
            const tile = { type: "expr" as const, expr };
            if (SR.tileMatchesRule(tile, rule) !== GC.tileMatchesRule(tile, rule)) bad.push(`${a}${op}${b} ${rule.kind}`);
          }
        }
      }
    }
    for (let v = -50; v <= 200; v++) {
      for (const rule of rules) {
        const tile = { type: "int" as const, value: v };
        if (SR.tileMatchesRule(tile, rule) !== GC.tileMatchesRule(tile, rule)) bad.push(`${v} ${rule.kind}`);
      }
    }
    for (const rule of rules) if (SR.ruleLabel(rule) !== GC.ruleLabel(rule)) bad.push(`label ${rule.kind}`);
    expect(bad).toEqual([]);
    expect(() => SR.evaluateExpression({ a: 1, op: "/", b: 1 } as never)).toThrow();
    expect(() => GC.evaluateExpression({ a: 1, op: "/", b: 1 })).toThrow();
  });
});
