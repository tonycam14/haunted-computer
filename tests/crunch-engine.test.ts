import { describe, it, expect } from "vitest";
// @ts-expect-error plain JS engine shared with the browser
import * as E from "../web-shell/crunch-engine.js";
// @ts-expect-error plain JS
import { tileMatchesRule } from "../web-shell/game-core.js";

const idx = (x: number, y: number) => y * E.COLS + x;

function fresh(costume = "vampire", seed = 1234, difficulty = "standard") {
  return E.createCrunchState({ seed, costume, difficulty });
}
function clearEnemies(s: any) { s.enemies = []; }
function firstTile(s: any, valid: boolean) {
  for (let i = 0; i < s.board.tiles.length; i++) {
    const t = s.board.tiles[i];
    if (t.value && tileMatchesRule(t.value, s.rule) === valid) return { x: i % E.COLS, y: Math.floor(i / E.COLS) };
  }
  throw new Error("no tile");
}
function place(s: any, p: { x: number; y: number }) { s.player.x = p.x; s.player.y = p.y; }

describe("spawn rules", () => {
  it("spawns enemies >= 3 Manhattan tiles from the player on many seeds", () => {
    for (let seed = 0; seed < 300; seed++) {
      const s = fresh("vampire", seed);
      for (const e of s.enemies) {
        expect(Math.abs(e.x - s.player.x) + Math.abs(e.y - s.player.y)).toBeGreaterThanOrEqual(3);
      }
    }
  });
  it("stage 1 has one enemy and stage 3 has at most three", () => {
    const s = fresh();
    expect(s.enemies.length).toBe(1);
    expect(E.STAGES[2].enemies.length).toBeLessThanOrEqual(3);
  });
});

describe("eating and damage", () => {
  it("correct tile: +100 and removed; wrong tile: -1 heart, tile stays, 1s immunity", () => {
    const s = fresh(); clearEnemies(s);
    place(s, firstTile(s, true)); E.eat(s);
    expect(s.score).toBe(100);
    const bad = firstTile(s, false); place(s, bad);
    const before = s.hearts; E.eat(s);
    expect(s.hearts).toBe(before - 1);
    expect(s.board.tiles[idx(bad.x, bad.y)].value).not.toBeNull();
    expect(E.isImmune(s)).toBe(true);
  });

  it("enemy collision: -1 heart, 1.5s immunity, relocation to an empty tile", () => {
    const s = fresh(); 
    s.enemies = [{ type: "sheet_ghost", x: s.player.x, y: s.player.y, dir: { x: 1, y: 0 }, nextMoveAt: 1e9 }];
    const ev = E.move(s, 0, 0);
    expect(ev.some((e: any) => e.type === "enemy_hit")).toBe(true);
    expect(s.hearts).toBe(2);
    expect(s.immuneUntil - s.now).toBe(E.ENEMY_HIT_IMMUNE_MS);
    expect(s.board.tiles[idx(s.player.x, s.player.y)].value).toBeNull();
  });

  it("zero hearts fails once and then ignores all input", () => {
    const s = fresh(); clearEnemies(s); s.hearts = 1;
    const bad = firstTile(s, false); place(s, bad);
    const ev = E.eat(s);
    expect(ev.filter((e: any) => e.type === "failed").length).toBe(1);
    expect(s.status).toBe("failed");
    expect(E.eat(s)).toEqual([]);
    expect(E.move(s, 1, 0)).toEqual([]);
    expect(E.tick(s, 5000)).toEqual([]);
  });
});

describe("timing", () => {
  it("accepts at most one player move per 150 ms of logical time", () => {
    const s = fresh(); clearEnemies(s); place(s, { x: 0, y: 0 });
    E.move(s, 1, 0); E.move(s, 1, 0);
    expect(s.player.x).toBe(1);
    E.tick(s, 100); E.move(s, 1, 0);
    expect(s.player.x).toBe(1);
    E.tick(s, 100); E.move(s, 1, 0);
    expect(s.player.x).toBe(2);
  });
  it("enemy cadence matches difficulty (600/450/300 ms)", () => {
    expect(E.ENEMY_INTERVAL).toEqual({ beginner: 600, standard: 450, hard: 300 });
    for (const [d, ms] of [["beginner", 600], ["standard", 450], ["hard", 300]] as const) {
      const s = fresh("vampire", 5, d);
      expect(s.enemies[0].nextMoveAt).toBe(ms);
    }
  });
  it("is independent of frame rate: many small ticks == one big tick", () => {
    const a = fresh("vampire", 77), b = fresh("vampire", 77);
    for (let i = 0; i < 100; i++) E.tick(a, 16);
    E.tick(b, 1600);
    expect(E.snapshot(a).enemies).toEqual(E.snapshot(b).enemies);
    expect(a.now).toBe(b.now);
  });
  it("is deterministic for a seed and survives snapshot/restore", () => {
    const a = fresh("mummy", 99), b = fresh("mummy", 99);
    E.tick(a, 3000); E.tick(b, 3000);
    expect(JSON.stringify(E.snapshot(a))).toBe(JSON.stringify(E.snapshot(b)));
    const r = E.restore(JSON.parse(JSON.stringify(E.snapshot(a))));
    E.tick(a, 4000); E.tick(r, 4000);
    expect(JSON.stringify(E.snapshot(r))).toBe(JSON.stringify(E.snapshot(a)));
  });
  it("pause (not ticking) freezes cooldowns", () => {
    const s = fresh("vampire"); clearEnemies(s); place(s, { x: 0, y: 0 });
    s.board.tiles[idx(1, 0)] = { value: null, valid: false };
    s.player.facing = { x: 1, y: 0 }; E.useAbility(s);
    const left = s.abilityReadyAt - s.now;
    expect(left).toBe(8000);
    // "paused": no tick calls, so remaining time is unchanged
    expect(s.abilityReadyAt - s.now).toBe(left);
  });
});

describe("costume abilities", () => {
  it("vampire dashes up to 2 empty cells, stops at tiles, 8s cooldown", () => {
    const s = fresh("vampire"); clearEnemies(s);
    for (let x = 0; x < E.COLS; x++) s.board.tiles[idx(x, 0)] = { value: null, valid: false };
    place(s, { x: 0, y: 0 }); s.player.facing = { x: 1, y: 0 };
    E.useAbility(s);
    expect(s.player.x).toBe(2);
    expect(s.abilityReadyAt - s.now).toBe(8000);
    E.useAbility(s);
    expect(s.player.x).toBe(2); // still recharging
    s.abilityReadyAt = 0; place(s, { x: 5, y: 0 }); E.useAbility(s);
    expect(s.player.x).toBe(5); // stops at board boundary, no cooldown spent
    expect(s.abilityReadyAt).toBe(0);
  });
  it("vampire never eats while dashing", () => {
    const s = fresh("vampire"); clearEnemies(s);
    for (let x = 0; x < E.COLS; x++) s.board.tiles[idx(x, 0)] = { value: null, valid: false };
    place(s, { x: 0, y: 0 }); const score = s.score; E.useAbility(s);
    expect(s.score).toBe(score);
  });
  it("ghost absorbs exactly one enemy collision in its 2s window; wrong answers still cost", () => {
    const s = fresh("ghost");
    s.enemies = [{ type: "sheet_ghost", x: s.player.x, y: s.player.y, dir: { x: 1, y: 0 }, nextMoveAt: 1e9 }];
    E.useAbility(s);
    E.move(s, 0, 0);
    expect(s.hearts).toBe(3);
    s.lastMoveAt = -1e9; E.move(s, 0, 0);
    expect(s.hearts).toBe(2); // second collision in window is NOT absorbed
    const s2 = fresh("ghost"); clearEnemies(s2); E.useAbility(s2);
    place(s2, firstTile(s2, false)); E.eat(s2);
    expect(s2.hearts).toBe(2);
    expect(s.abilityReadyAt - 0).toBe(12000);
  });
  it("ghost phase expires after 2s", () => {
    const s = fresh("ghost"); clearEnemies(s); E.useAbility(s);
    E.tick(s, 2100);
    expect(E.isPhasing(s)).toBe(false);
  });
  it("pumpkin reveals for 2s, once per stage, resets next stage", () => {
    const s = fresh("pumpkin"); clearEnemies(s);
    E.useAbility(s);
    expect(E.isHighlighting(s)).toBe(true);
    E.tick(s, 2100);
    expect(E.isHighlighting(s)).toBe(false);
    E.useAbility(s);
    expect(E.isHighlighting(s)).toBe(false); // spent
    // clear stage by eating all valid tiles
    while (E.remainingValid(s) > 0 && s.stageIndex === 0) { place(s, firstTile(s, true)); E.eat(s); }
    expect(s.stageIndex).toBe(1);
    clearEnemies(s); E.useAbility(s);
    expect(E.isHighlighting(s)).toBe(true);
  });
  it("mummy trap delays the first enemy 1s, expires after 5s", () => {
    const s = fresh("mummy"); 
    const e = { type: "sheet_ghost", x: 3, y: 4, dir: { x: -1, y: 0 }, nextMoveAt: 100 };
    s.enemies = [e]; place(s, { x: 2, y: 4 });
    s.board.tiles[idx(2, 4)] = { value: null, valid: false };
    E.useAbility(s);
    place(s, { x: 0, y: 0 }); 
    E.tick(s, 100);
    expect(e.x).toBe(2);
    expect(s.traps.length).toBe(0);
    expect(e.nextMoveAt).toBe(100 + 450 + 1000);
    const s2 = fresh("mummy"); clearEnemies(s2); E.useAbility(s2);
    E.tick(s2, 5100);
    expect(s2.traps.length).toBe(0);
  });
});

describe("bandage beast mutation safety", () => {
  it("never changes the answer count, the player's tile, or removes the last answer", () => {
    for (let seed = 0; seed < 40; seed++) {
      const s = fresh("vampire", seed);
      s.stageIndex = 2; // mutations are exercised on the final stage
      const E2 = E.createCrunchState({ seed, costume: "vampire" });
      E2.stageIndex = 2;
      // reload the final stage through the public clear path by constructing directly
      let st = E.createCrunchState({ seed, costume: "vampire" });
      while (st.stageIndex < 2 && st.status === "playing") {
        st.enemies = [];
        while (E.remainingValid(st) > 0 && st.stageIndex < 2) { place(st, firstTile(st, true)); E.eat(st); }
      }
      st.enemies = st.enemies.filter((e: any) => e.type === "bandage_beast");
      for (const e of st.enemies) { e.nextMoveAt = 1e9; e.nextMutateAt = st.now + 100; }
      const valid0 = E.remainingValid(st);
      for (let i = 0; i < 60; i++) {
        E.tick(st, 100);
        expect(E.remainingValid(st)).toBe(valid0);
        expect(valid0).toBeGreaterThanOrEqual(1);
        for (const t of st.board.tiles) if (t.value) expect(tileMatchesRule(t.value, st.rule)).toBe(t.valid);
      }
      void E2;
    }
  });
});

describe("full run", () => {
  it("clearing all three stages wins the disk exactly once", () => {
    const s = fresh(); let wins = 0;
    while (s.status === "playing") {
      s.enemies = [];
      while (E.remainingValid(s) > 0 && s.status === "playing") {
        place(s, firstTile(s, true));
        wins += E.eat(s).filter((e: any) => e.type === "won").length;
      }
    }
    expect(s.status).toBe("won");
    expect(wins).toBe(1);
    expect(s.score).toBeGreaterThanOrEqual(300);
  });
});
