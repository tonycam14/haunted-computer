import { describe, it, expect } from "vitest";
import {
  generateBoard,
  countValid,
  BOARD_CELLS,
  DEFAULT_BOARD_CONFIG,
} from "../server/game/board.js";
import { tileMatchesRule, type Rule } from "../server/game/rules.js";

const RULES: Rule[] = [
  { kind: "multiples", k: 3 },
  { kind: "primes" },
  { kind: "expression", target: 12 },
];

describe("generateBoard - acceptance A02 across 1000 seeds per rule", () => {
  for (const rule of RULES) {
    it(`satisfies constraints for rule ${rule.kind}`, () => {
      for (let seed = 0; seed < 1000; seed++) {
        const board = generateBoard(seed, rule);

        // Board dimensions.
        expect(board.tiles.length).toBe(BOARD_CELLS);

        // Valid count within [minValid, maxValid].
        const actualValid = countValid(board, rule);
        expect(actualValid).toBeGreaterThanOrEqual(DEFAULT_BOARD_CONFIG.minValid);
        expect(actualValid).toBeLessThanOrEqual(DEFAULT_BOARD_CONFIG.maxValid);

        // At least 8 invalid non-empty tiles.
        const invalid = board.tiles.filter(
          (t) => t.value !== null && !t.valid,
        ).length;
        expect(invalid).toBeGreaterThanOrEqual(DEFAULT_BOARD_CONFIG.minInvalid);

        // Player start cell is empty.
        const startIdx = board.playerStart.y * board.cols + board.playerStart.x;
        expect(board.tiles[startIdx].value).toBeNull();

        // At least one valid tile exists (reachability trivial: no walls).
        expect(actualValid).toBeGreaterThanOrEqual(1);

        // The .valid flag must agree with the rule for every tile (false for empty cells).
        const wrongFlags = board.tiles.filter(
          (t) => t.valid !== (t.value !== null && tileMatchesRule(t.value, rule)),
        ).length;
        expect(wrongFlags).toBe(0);
      }
    });
  }

  it("is deterministic: same seed -> identical board", () => {
    const a = generateBoard(12345, { kind: "primes" });
    const b = generateBoard(12345, { kind: "primes" });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("differs across seeds", () => {
    const a = generateBoard(1, { kind: "multiples", k: 3 });
    const b = generateBoard(2, { kind: "multiples", k: 3 });
    expect(JSON.stringify(a)).not.toBe(JSON.stringify(b));
  });
});
