import { describe, it, expect } from "vitest";
import {
  isMultiple,
  isPrime,
  evaluateExpression,
  tileMatchesRule,
  ruleLabel,
  type Rule,
} from "../server/game/rules.js";

describe("isMultiple", () => {
  it("accepts true multiples", () => {
    expect(isMultiple(9, 3)).toBe(true);
    expect(isMultiple(0, 3)).toBe(true); // 0 is a multiple of everything
    expect(isMultiple(30, 3)).toBe(true);
  });
  it("rejects non-multiples", () => {
    expect(isMultiple(10, 3)).toBe(false);
    expect(isMultiple(7, 3)).toBe(false);
  });
  it("handles k=0 defensively", () => {
    expect(isMultiple(5, 0)).toBe(false);
  });
});

describe("isPrime boundary tests", () => {
  it("rejects values below 2", () => {
    expect(isPrime(0)).toBe(false);
    expect(isPrime(1)).toBe(false);
    expect(isPrime(-7)).toBe(false);
  });
  it("accepts small primes", () => {
    for (const p of [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37]) {
      expect(isPrime(p)).toBe(true);
    }
  });
  it("rejects composites", () => {
    for (const c of [4, 6, 8, 9, 10, 12, 15, 21, 25, 27, 33, 35, 49]) {
      expect(isPrime(c)).toBe(false);
    }
  });
  it("matches a brute-force oracle up to 1000", () => {
    const brute = (n: number) => {
      if (n < 2) return false;
      for (let d = 2; d < n; d++) if (n % d === 0) return false;
      return true;
    };
    for (let n = -5; n <= 1000; n++) {
      expect(isPrime(n)).toBe(brute(n));
    }
  });
});

describe("evaluateExpression", () => {
  it("evaluates integer arithmetic without eval", () => {
    expect(evaluateExpression({ a: 3, op: "*", b: 4 })).toBe(12);
    expect(evaluateExpression({ a: 7, op: "+", b: 5 })).toBe(12);
    expect(evaluateExpression({ a: 20, op: "-", b: 8 })).toBe(12);
  });
});

describe("tileMatchesRule", () => {
  it("evaluates expression rules on resolved values", () => {
    const rule: Rule = { kind: "expression", target: 12 };
    expect(tileMatchesRule({ type: "expr", expr: { a: 3, op: "*", b: 4 } }, rule)).toBe(true);
    expect(tileMatchesRule({ type: "expr", expr: { a: 3, op: "*", b: 5 } }, rule)).toBe(false);
    expect(tileMatchesRule({ type: "int", value: 12 }, rule)).toBe(true);
  });
});

describe("ruleLabel", () => {
  it("renders readable banners", () => {
    expect(ruleLabel({ kind: "multiples", k: 3 })).toBe("EAT MULTIPLES OF 3");
    expect(ruleLabel({ kind: "primes" })).toBe("EAT PRIME NUMBERS");
    expect(ruleLabel({ kind: "expression", target: 12 })).toBe("EAT EXPRESSIONS EQUAL TO 12");
  });
});
