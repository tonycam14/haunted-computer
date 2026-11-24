import { describe, it, expect } from "vitest";
// @ts-expect-error plain JS engine shared with the browser
import * as E from "../web-shell/crunch-engine.js";
// @ts-expect-error plain JS
import { tileMatchesRule, SeededRng } from "../web-shell/game-core.js";
import { loadAllContent } from "../server/content/loader.js";

const idx = (x: number, y: number) => y * E.COLS + x;

/** A sheet ghost that stays put unless the test schedules a move. */
function enemy(x: number, y: number, o: Record<string, unknown> = {}) {
  return { type: "sheet_ghost", x, y, dir: { x: 1, y: 0 }, nextMoveAt: 1e9, telegraph: false, nextMutateAt: 1e9, ...o };
}
function nearestEnemy(s: any, x: number, y: number) {
  return Math.min(...s.enemies.map((e: any) => Math.abs(e.x - x) + Math.abs(e.y - y)));
}
/** The largest distance to the nearest enemy over every cell of the board. */
function farthest(s: any) {
  let best = 0;
  for (let y = 0; y < E.ROWS; y++) for (let x = 0; x < E.COLS; x++) best = Math.max(best, nearestEnemy(s, x, y));
  return best;
}
function emptyAtDistance(s: any, d: number) {
  for (let y = 0; y < E.ROWS; y++) for (let x = 0; x < E.COLS; x++) {
    if (s.board.tiles[idx(x, y)].value === null && nearestEnemy(s, x, y) === d) return true;
  }
  return false;
}
/** Plays the first two stages by eating every answer (enemies removed), landing on stage 3. */
function toFinalStage(seed: number, costume = "vampire") {
  const s = E.createCrunchState({ seed, costume });
  while (s.stageIndex < 2) { s.enemies = []; place(s, firstTile(s, true)); E.eat(s); }
  return s;
}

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

describe("stages", () => {
  it("STAGES equals the stages in content/games/number-crunch.json (rules, boards, enemy lists)", () => {
    const fromContent = loadAllContent().numberCrunch.stages.map((st) => ({
      rule: st.rule,
      board: st.board,
      enemies: st.enemies.flatMap((e) => Array.from({ length: e.count }, () => e.type)),
    }));
    expect(E.STAGES).toEqual(fromContent);
  });
});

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

  it("enemy collision: -1 heart, 1.5s immunity, relocation never onto an enemy, as far as possible", () => {
    const s = fresh();
    s.enemies = [enemy(s.player.x, s.player.y)];
    const far = farthest(s);
    const ev = E.move(s, 0, 0);
    expect(ev.some((e: any) => e.type === "enemy_hit")).toBe(true);
    expect(s.hearts).toBe(2);
    expect(s.immuneUntil - s.now).toBe(E.ENEMY_HIT_IMMUNE_MS);
    const d = nearestEnemy(s, s.player.x, s.player.y);
    expect(d).toBeGreaterThan(0);
    expect(d).toBe(far);
    // On a tie an empty cell beats a tile.
    if (emptyAtDistance(s, far)) expect(s.board.tiles[idx(s.player.x, s.player.y)].value).toBeNull();
  });

  it("relocation over 2000 seeds of stage 3: never onto an enemy, at least 2 away when possible", () => {
    for (let seed = 0; seed < 2000; seed++) {
      const s = toFinalStage(seed);
      expect(s.enemies.length).toBe(3);
      const rng = new SeededRng(seed);
      // Hit by a real spawned enemy, then by one of three enemies scattered anywhere (clusters included).
      for (const scatter of [false, true]) {
        if (scatter) for (const e of s.enemies) { e.x = rng.nextInt(0, E.COLS - 1); e.y = rng.nextInt(0, E.ROWS - 1); }
        for (const e of s.enemies) e.nextMoveAt = 1e9;
        place(s, s.enemies[rng.nextInt(0, s.enemies.length - 1)]);
        s.immuneUntil = 0; s.lastMoveAt = -1e9; s.hearts = 3;
        const far = farthest(s);
        const ev = E.move(s, 0, 0);
        if (!ev.some((e: any) => e.type === "enemy_hit")) throw new Error(`seed ${seed}: no hit`);
        const d = nearestEnemy(s, s.player.x, s.player.y);
        if (d === 0) throw new Error(`seed ${seed}: relocated onto an enemy`);
        if (d !== far) throw new Error(`seed ${seed}: relocated ${d} away, ${far} was possible`);
        if (far >= 2 && d < 2) throw new Error(`seed ${seed}: relocated only ${d} away`);
      }
    }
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
    const s = fresh("ghost"); place(s, { x: 2, y: 2 });
    const absorbed = enemy(2, 2);
    const other = enemy(4, 2, { type: "pumpkin_stalker" });
    s.enemies = [absorbed, other];
    E.useAbility(s);
    expect(E.move(s, 0, 0)).toEqual([{ type: "phase_absorb" }]);
    expect(s.hearts).toBe(3);
    // The absorbed enemy stays on the player but can't hit on the following ticks...
    for (let i = 0; i < 5; i++) expect(E.tick(s, 100).some((e: any) => e.type === "enemy_hit")).toBe(false);
    s.lastMoveAt = -1e9;
    expect(E.move(s, 0, 0)).toEqual([]);
    expect(s.hearts).toBe(3);
    // ...while a different enemy still can, inside the same 2 s window.
    other.x = 3; other.nextMoveAt = s.now + 100;
    const ev = E.tick(s, 100);
    expect(s.now).toBeLessThan(2000);
    expect(ev.find((e: any) => e.type === "enemy_hit")).toEqual({ type: "enemy_hit", enemy: "pumpkin_stalker" });
    expect(s.hearts).toBe(2);
    const s2 = fresh("ghost"); clearEnemies(s2); E.useAbility(s2);
    place(s2, firstTile(s2, false)); E.eat(s2);
    expect(s2.hearts).toBe(2);
    expect(s.abilityReadyAt - 0).toBe(12000);
  });
  it("ghost phase: walking into an enemy is absorbed; that contact stays harmless until it ends", () => {
    const s = fresh("ghost"); place(s, { x: 1, y: 2 });
    s.enemies = [enemy(2, 2)];
    E.useAbility(s);
    expect(E.move(s, 1, 0)).toEqual([{ type: "phase_absorb" }]);
    expect(s.player).toMatchObject({ x: 2, y: 2 });
    // Still touching, through and past the end of the 2 s window: no hit.
    const ev = E.tick(s, 3000);
    expect(E.isPhasing(s)).toBe(false);
    expect(ev.some((e: any) => e.type === "enemy_hit")).toBe(false);
    expect(s.hearts).toBe(3);
    // Contact ends, then a fresh touch by the same enemy is a normal hit.
    E.move(s, -1, 0);
    expect(s.phasedEnemy).toBeNull();
    E.tick(s, 200);
    expect(E.move(s, 1, 0).some((e: any) => e.type === "enemy_hit")).toBe(true);
    expect(s.hearts).toBe(2);
  });

  it("ghost phase: an enemy stepping onto the player is absorbed the same way", () => {
    const s = fresh("ghost"); place(s, { x: 2, y: 2 });
    const e = enemy(1, 2, { nextMoveAt: 100 });
    s.enemies = [e];
    E.useAbility(s);
    expect(E.tick(s, 100)).toEqual([{ type: "phase_absorb" }]);
    expect(e).toMatchObject({ x: 2, y: 2 });
    e.nextMoveAt = 1e9;
    expect(E.tick(s, 2500).some((q: any) => q.type === "enemy_hit")).toBe(false);
    expect(s.hearts).toBe(3);
  });

  it("ghost phase survives snapshot/restore mid-contact; a schemaVersion 1 snapshot still restores", () => {
    const s = fresh("ghost"); place(s, { x: 2, y: 2 });
    s.enemies = [enemy(0, 0), enemy(2, 2)];
    E.useAbility(s);
    E.move(s, 0, 0);
    expect(s.phasedEnemy).toBe(1);
    const snap = JSON.parse(JSON.stringify(E.snapshot(s)));
    expect(snap.schemaVersion).toBe(2);
    expect(snap.phasedEnemy).toBe(1);
    const r = E.restore(snap);
    expect(r.phasedEnemy).toBe(1);
    expect(E.tick(r, 1000).some((q: any) => q.type === "enemy_hit")).toBe(false);
    expect(r.hearts).toBe(3);
    E.tick(s, 1000);
    expect(JSON.stringify(E.snapshot(r))).toBe(JSON.stringify(E.snapshot(s)));

    // schemaVersion 1 had no phasedEnemy: it restores as "nothing absorbed".
    const v1 = { ...snap, schemaVersion: 1 };
    delete v1.phasedEnemy;
    const r1 = E.restore(v1);
    expect(r1.phasedEnemy).toBeNull();
    expect(r1.status).toBe("playing");
    expect(E.snapshot(r1).schemaVersion).toBe(2);
    expect(() => E.tick(r1, 1000)).not.toThrow();

    // With no contact in progress, a v1 snapshot plays out exactly like a v2 one.
    const calm = fresh("ghost", 99);
    E.tick(calm, 1200);
    const v2Snap = JSON.parse(JSON.stringify(E.snapshot(calm)));
    expect(v2Snap.phasedEnemy).toBeNull();
    const v1Snap = { ...v2Snap, schemaVersion: 1 };
    delete v1Snap.phasedEnemy;
    const a = E.restore(v2Snap), b = E.restore(v1Snap);
    E.tick(a, 4000); E.tick(b, 4000);
    expect(E.snapshot(b)).toEqual(E.snapshot(a)); // same state (key order may differ)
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
    // Plain checks inside the loop (one expect at the end) keep 300 seeds fast.
    const problems: string[] = [];
    let mutations = 0;
    for (let seed = 0; seed < 1000; seed++) {
      const st = toFinalStage(seed); // mutations are exercised on the final stage
      st.enemies = st.enemies.filter((e: any) => e.type === "bandage_beast");
      expect(st.enemies.length).toBe(1);
      for (const e of st.enemies) { e.nextMoveAt = 1e9; e.nextMutateAt = st.now + 100; }
      // Odd seeds play down to the last answer so its safety is exercised too.
      if (seed % 2 === 1) while (E.remainingValid(st) > 1) { place(st, firstTile(st, true)); E.eat(st); }
      // Stand on a wrong-answer tile away from the beast: that tile must never be rewritten.
      const beast = st.enemies[0];
      const spot = st.board.tiles.findIndex((t: any, c: number) =>
        t.value && !t.valid && c !== idx(beast.x, beast.y));
      place(st, { x: spot % E.COLS, y: Math.floor(spot / E.COLS) });
      const playerCell = idx(st.player.x, st.player.y);
      const playerTile = JSON.stringify(st.board.tiles[playerCell]);
      const valid0 = E.remainingValid(st);
      if (valid0 < 1) problems.push(`seed ${seed}: no answers left before mutating`);
      for (let i = 0; i < 60; i++) {
        const ev = E.tick(st, 100);
        mutations += ev.filter((e: any) => e.type === "mutated").length;
        if (ev.some((e: any) => e.type === "enemy_hit")) problems.push(`seed ${seed} tick ${i}: the player was hit`);
        if (E.remainingValid(st) !== valid0) problems.push(`seed ${seed} tick ${i}: answer count changed`);
        if (JSON.stringify(st.board.tiles[playerCell]) !== playerTile) problems.push(`seed ${seed} tick ${i}: player's tile changed`);
        st.board.tiles.forEach((t: any, c: number) => {
          if (t.value && tileMatchesRule(t.value, st.rule) !== t.valid) problems.push(`seed ${seed} tick ${i}: cell ${c} flag wrong`);
        });
      }
    }
    expect(problems).toEqual([]);
    expect(mutations).toBeGreaterThanOrEqual(1000); // at least one rewrite per seed on average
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
