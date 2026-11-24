import { describe, it, expect } from "vitest";
import {
  parseCryptMap,
  validateCryptMap,
  findSoftLocks,
  moveTargets,
  reachableCells,
  type Pos,
} from "../server/game/crypt.js";
import { loadAllContent } from "../server/content/loader.js";
// @ts-expect-error plain JS engine shared with the browser
import { moveProbe } from "../web-shell/crypt-engine.js";

const content = loadAllContent().cryptRunner;
const maps = content.maps.map((m) => parseCryptMap(m.rows, m.width, m.height));
const sorted = (cells: Iterable<string>) => [...cells].sort();
const keys = (ps: Pos[]) => sorted(new Set(ps.map((p) => `${p.x},${p.y}`)));

describe("Crypt Runner reachability - acceptance A04", () => {
  it("has the required number of candles collectible per map", () => {
    for (const map of maps) {
      expect(map.candles.length).toBeGreaterThanOrEqual(content.requiredCandles);
    }
  });

  it("every candle and the exit are reachable from spawn", () => {
    maps.forEach((map, i) => {
      const result = validateCryptMap(map);
      if (!result.ok) {
        // Surface which cells failed for debugging.
        throw new Error(
          `Map ${i} unreachable cells: ${JSON.stringify(result.missing)} soft-locks: ${JSON.stringify(result.softLocks)} ` +
            `(candles ${result.reachableCandles}/${result.totalCandles}, exit ${result.exitReachable})`,
        );
      }
      expect(result.ok).toBe(true);
    });
  });

  it("no map has a soft-lock under the server movement model", () => {
    maps.forEach((map, i) => {
      expect(findSoftLocks(map), `map ${i}`).toEqual([]);
    });
  });

  it("no map has a soft-lock under the browser engine's real movePlayer", () => {
    maps.forEach((map, i) => {
      const probe = moveProbe(content, i);
      expect(findSoftLocks(map, probe), `map ${i}`).toEqual([]);
      expect(validateCryptMap(map, probe).ok, `map ${i}`).toBe(true);
    });
  });

  it("server model and browser engine agree on every reachable cell and every move from it", () => {
    maps.forEach((map, i) => {
      const probe = moveProbe(content, i);
      const server = reachableCells(map);
      const browser = reachableCells(map, probe);
      expect(sorted(browser), `map ${i} reachable set`).toEqual(sorted(server));
      expect(server.size).toBeGreaterThan(content.requiredCandles);
      for (const k of server) {
        const [x, y] = k.split(",").map(Number);
        expect(keys(probe(x, y)), `map ${i} moves from ${k}`).toEqual(keys(moveTargets(map, x, y)));
      }
    });
  });

  it("server model: climb off a ladder top into row 1 and grab a ladder from the floor (map 0)", () => {
    const map = maps[0];
    expect(keys(moveTargets(map, 9, 2))).toContain("9,1"); // ladder top -> corridor above
    expect(keys(moveTargets(map, 5, 10))).toContain("5,9"); // floor -> ladder above
    expect(keys(moveTargets(map, 3, 10))).not.toContain("3,9"); // no ladder: no way up
  });
});

describe("Crypt validator detects bad layouts", () => {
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

  it("flags a pit you can drop into but never leave, even though everything is reachable", () => {
    const rows = [
      "#######",
      "#S.E..#",
      "#####.#",
      "#C....#",
      "#######",
    ];
    const map = parseCryptMap(rows, 7, 5);
    const result = validateCryptMap(map);
    expect(result.missing).toEqual([]); // the candle and the exit are both reachable from spawn
    expect(result.ok).toBe(false);
    expect(keys(result.softLocks)).toEqual(["1,3", "2,3", "3,3", "4,3", "5,3"]);
  });
});
