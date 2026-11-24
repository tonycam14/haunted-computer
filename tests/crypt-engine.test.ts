import { describe, it, expect } from "vitest";
// @ts-expect-error plain JS engine shared with the browser
import * as C from "../web-shell/crypt-engine.js";
import { loadAllContent } from "../server/content/loader.js";

const content = loadAllContent().cryptRunner;
const fresh = () => C.createCryptRun(content);

describe("Crypt Runner content", () => {
  it("each map has exactly two skeletons standing on solid ground", () => {
    for (let i = 0; i < content.maps.length; i++) {
      const s = fresh(); C.loadMap(s, i);
      expect(s.enemies.length).toBe(2);
      for (const e of s.enemies) expect(C.supported(s, e.x, e.y)).toBe(true);
    }
  });
  it("starts with 3 hearts and a settled player on a supported cell", () => {
    const s = fresh();
    expect(s.hearts).toBe(3);
    expect(C.supported(s, s.player.x, s.player.y)).toBe(true);
  });
});

describe("ladders (map 0)", () => {
  const onMap0 = (x: number, y: number) => {
    const s = fresh(); C.loadMap(s, 0); s.enemies = [];
    s.player.x = x; s.player.y = y;
    return s;
  };

  it("climbing up off a ladder's top lands in the row 1 corridor", () => {
    const s = onMap0(9, 2);                       // top rung, just under row 1
    expect(C.cell(s, 9, 2)).toBe("H");
    expect(C.canClimbUp(s, 9, 2)).toBe(true);
    C.movePlayer(s, 0, -1);
    expect(s.player).toEqual({ x: 9, y: 1 });
    C.movePlayer(s, 1, 0);                        // and can walk the corridor from there
    expect(s.player).toEqual({ x: 10, y: 1 });
    C.movePlayer(s, -1, 0); C.movePlayer(s, 0, 1); // back down onto the ladder
    expect(s.player).toEqual({ x: 9, y: 2 });
  });

  it("a ladder that ends above the floor can be grabbed from row 10", () => {
    for (const x of [5, 9]) {
      const s = onMap0(x, 10);
      expect(C.cell(s, x, 9)).toBe("H");
      C.movePlayer(s, 0, -1);
      expect(s.player).toEqual({ x, y: 9 });
    }
  });

  it("climbs from the floor all the way to row 1 on the x=9 ladder", () => {
    const s = onMap0(9, 10);
    for (let i = 0; i < 9; i++) C.movePlayer(s, 0, -1);
    expect(s.player).toEqual({ x: 9, y: 1 });
    C.movePlayer(s, 0, -1);                       // row 0 is solid
    expect(s.player).toEqual({ x: 9, y: 1 });
  });

  it("no ladder, no way up", () => {
    const s = onMap0(3, 10);
    expect(C.canClimbUp(s, 3, 10)).toBe(false);
    C.movePlayer(s, 0, -1);
    expect(s.player).toEqual({ x: 3, y: 10 });
  });
});

describe("skeleton behavior", () => {
  it("warns first, chases for a limited time, then rests", () => {
    const s = fresh(); C.loadMap(s, 0);
    const e = s.enemies.find((q: any) => q.y === 5)!;
    s.player.x = e.x - 3; s.player.y = e.y; s.immuneUntil = 0;
    s.hearts = 99;
    const modes: string[] = [];
    for (let t = 0; t < 120; t++) {
      C.tick(s, 100);
      if (modes[modes.length - 1] !== e.mode) modes.push(e.mode);
      s.player.x = Math.min(s.player.x, e.x - 2); // keep the player on the segment, out of reach
      s.immuneUntil = s.now + 1;
    }
    // warn -> limited chase -> rest (patrol) -> only then can it notice again
    expect(modes.slice(0, 4)).toEqual(["warn", "chase", "patrol", "warn"]);
  });
  it("warning lasts 700 ms before any chase movement", () => {
    const s = fresh(); C.loadMap(s, 0);
    const e = s.enemies.find((q: any) => q.y === 5)!;
    s.player.x = e.x - 4; s.player.y = e.y;
    let warnAt = -1, chaseAt = -1;
    for (let t = 0; t < 40 && chaseAt < 0; t++) {
      C.tick(s, 100);
      s.immuneUntil = 0;
      if (e.mode === "warn" && warnAt < 0) warnAt = s.now;
      if (e.mode === "chase") chaseAt = s.now;
    }
    expect(chaseAt - warnAt).toBe(C.WARN_MS);
  });
  it("a skeleton on another platform segment never notices the player", () => {
    const s = fresh(); C.loadMap(s, 0);
    const e = s.enemies.find((q: any) => q.y === 5)!;
    s.player.x = 1; s.player.y = 1; // top corridor
    expect(C.sameSegment(s, e)).toBe(false);
  });
  it("the player can always outrun a skeleton (enemy step >= 450 ms)", () => {
    expect(C.ENEMY_STEP_MS).toBeGreaterThanOrEqual(450);
  });
  it("is deterministic", () => {
    const a = fresh(), b = fresh();
    for (let i = 0; i < 200; i++) { C.tick(a, 100); C.tick(b, 100); }
    expect(JSON.stringify(C.snapshot(a))).toBe(JSON.stringify(C.snapshot(b)));
  });
});

describe("damage and failure", () => {
  it("collision: -1 heart, back to spawn, 1.5s immunity, candles stay collected", () => {
    const s = fresh(); C.loadMap(s, 0);
    s.collected = 2; s.candles.pop();
    const e = s.enemies[0];
    s.player.x = e.x; s.player.y = e.y;
    const ev = C.movePlayer(s, 0, 0);
    expect(ev.some((q: any) => q.type === "hit")).toBe(true);
    expect(s.hearts).toBe(2);
    expect(s.player.x).toBe(s.spawn.x);
    expect(s.immuneUntil - s.now).toBe(C.IMMUNE_MS);
    expect(s.collected).toBe(2);
    // immune: standing on an enemy again costs nothing
    s.player.x = e.x; s.player.y = e.y; C.movePlayer(s, 0, 0);
    expect(s.hearts).toBe(2);
  });
  it("three hits fail the run exactly once and ignore later input", () => {
    const s = fresh(); C.loadMap(s, 0);
    let failed = 0;
    for (let i = 0; i < 3; i++) {
      s.immuneUntil = 0;
      const e = s.enemies[0]; s.player.x = e.x; s.player.y = e.y;
      failed += C.movePlayer(s, 0, 0).filter((q: any) => q.type === "failed").length;
    }
    expect(s.status).toBe("failed");
    expect(failed).toBe(1);
    expect(C.movePlayer(s, 1, 0)).toEqual([]);
    expect(C.tick(s, 1000)).toEqual([]);
  });
});

describe("a winning route exists", () => {
  // Breadth-first search over (player cell, collected candles) using the REAL
  // movePlayer, with enemies removed, proves each map is completable by the rules.
  it("every map can be cleared by inputs alone", () => {
    for (let m = 0; m < content.maps.length; m++) {
      const base = fresh(); C.loadMap(base, m); base.enemies = [];
      const key = (s: any) => `${s.player.x},${s.player.y},${s.candles.map((c: any) => c.x + ":" + c.y).join("|")}`;
      const seen = new Set([key(base)]);
      let frontier = [C.snapshot(base)];
      let cleared = false;
      for (let depth = 0; depth < 400 && frontier.length && !cleared; depth++) {
        const next: any[] = [];
        for (const snap of frontier) {
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const s = C.restore(content, snap);
            const ev = C.movePlayer(s, dx, dy);
            if (ev.some((q: any) => q.type === "map_clear")) { cleared = true; break; }
            const k = key(s);
            if (!seen.has(k)) { seen.add(k); next.push(C.snapshot(s)); }
          }
          if (cleared) break;
        }
        frontier = next;
      }
      expect(cleared, `map ${m} not clearable`).toBe(true);
    }
  });
  it("completing every map wins the disk", () => {
    const s = fresh();
    for (let m = 0; m < content.maps.length; m++) {
      s.enemies = []; s.collected = s.required;
      s.player.x = s.exit.x; s.player.y = s.exit.y;
      C.movePlayer(s, 0, 0);
    }
    expect(s.status).toBe("won");
  });
});
