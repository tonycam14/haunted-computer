import { describe, it, expect } from "vitest";
import { parseCryptMap, validateCryptMap } from "../server/game/crypt.js";
import { loadAllContent } from "../server/content/loader.js";

describe("Crypt Runner reachability - acceptance A04", () => {
  const content = loadAllContent().cryptRunner;

  it("has the required number of candles collectible per map", () => {
    for (const m of content.maps) {
      const map = parseCryptMap(m.rows, m.width, m.height);
      expect(map.candles.length).toBeGreaterThanOrEqual(content.requiredCandles);
    }
  });

  it("every candle and the exit are reachable from spawn", () => {
    for (const m of content.maps) {
      const map = parseCryptMap(m.rows, m.width, m.height);
      const result = validateCryptMap(map);
      if (!result.ok) {
        // Surface which cells failed for debugging.
        throw new Error(
          `Map ${m.index} unreachable cells: ${JSON.stringify(result.missing)} ` +
            `(candles ${result.reachableCandles}/${result.totalCandles}, exit ${result.exitReachable})`,
        );
      }
      expect(result.ok).toBe(true);
    }
  });
});

describe("Crypt validator detects unreachable layouts", () => {
  it("flags a candle walled off from spawn", () => {
    const rows = [
      "######",
      "#S...#",
      "######",
      "#...C#",
      "#...E#",
      "######",
    ];
    const map = parseCryptMap(rows, 6, 6);
    const result = validateCryptMap(map);
    expect(result.ok).toBe(false);
  });
});
