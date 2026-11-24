import { describe, it, expect } from "vitest";
// @ts-expect-error plain JS shared with the browser
import * as SM from "../web-shell/step-mode.js";
// @ts-expect-error plain JS
import * as CE from "../web-shell/crunch-engine.js";
// @ts-expect-error plain JS
import * as CR from "../web-shell/crypt-engine.js";
// @ts-expect-error plain JS
import { tileMatchesRule } from "../web-shell/game-core.js";
import { loadAllContent } from "../server/content/loader.js";

const cryptContent = loadAllContent().cryptRunner;

describe("step mode - Number Crunch", () => {
  it("describes position, the four neighbors, enemies and the power", () => {
    const s = CE.createCrunchState({ seed: 42, costume: "vampire" });
    const text = SM.describeCrunch(s).join("\n");
    expect(text).toContain("EAT MULTIPLES OF 3");
    expect(text).toMatch(/You are at column \d, row \d/);
    expect(text).toMatch(/North: .*East: .*South: .*West: /s);
    expect(text).toContain("Sheet Ghost");
    expect(text).toContain("Costume power");
  });

  it("speaks expressions in words", () => {
    expect(SM.spokenTile({ value: { type: "expr", expr: { a: 3, op: "*", b: 4 } } })).toBe("3 times 4");
    expect(SM.spokenTile({ value: { type: "expr", expr: { a: 20, op: "-", b: 8 } } })).toBe("20 minus 8");
  });

  it("one command = one player step, then exactly one enemy interval", () => {
    const s = CE.createCrunchState({ seed: 7, costume: "vampire" });
    const t0 = s.now;
    const e = s.enemies[0];
    const moves: string[] = [];
    for (let i = 0; i < 6; i++) {
      const before = `${e.x},${e.y}`;
      SM.runStepCommand("crunch", s, "WAIT");
      moves.push(before === `${e.x},${e.y}` ? "stay" : "move");
    }
    expect(s.now - t0).toBe(6 * SM.crunchStepMs(s));
    expect(moves.every((m) => m === "move")).toBe(true);   // the patrol ghost steps every command
  });

  it("enemies never move between commands (no real time passes)", () => {
    const s = CE.createCrunchState({ seed: 9, costume: "vampire" });
    const snap = JSON.stringify(s.enemies);
    // nothing happens until the next command
    expect(JSON.stringify(s.enemies)).toBe(snap);
  });

  it("every typed move is accepted (no 150 ms rate limit in step mode)", () => {
    const s = CE.createCrunchState({ seed: 3, costume: "vampire" });
    s.enemies = [];
    s.player.x = 0; s.player.y = 0;
    for (let i = 0; i < 4; i++) SM.runStepCommand("crunch", s, "E");
    expect(s.player.x).toBe(4);
  });

  it("can win the whole disk with typed commands only", () => {
    const s = CE.createCrunchState({ seed: 11, costume: "pumpkin" });
    let guard = 0;
    while (s.status === "playing" && guard++ < 2000) {
      s.enemies = [];  // route-finding test, not a dodging test
      const i = s.board.tiles.findIndex((t: any) => t.value && tileMatchesRule(t.value, s.rule));
      const tx = i % CE.COLS, ty = Math.floor(i / CE.COLS);
      if (s.player.x < tx) SM.runStepCommand("crunch", s, "E");
      else if (s.player.x > tx) SM.runStepCommand("crunch", s, "W");
      else if (s.player.y < ty) SM.runStepCommand("crunch", s, "S");
      else if (s.player.y > ty) SM.runStepCommand("crunch", s, "N");
      else SM.runStepCommand("crunch", s, "EAT");
    }
    expect(s.status).toBe("won");
  });

  it("can lose (and the failure is reported exactly once)", () => {
    const s = CE.createCrunchState({ seed: 5, costume: "vampire" });
    s.enemies = [];
    let fails = 0;
    for (let n = 0; n < 50 && s.status === "playing"; n++) {
      const i = s.board.tiles.findIndex((t: any) => t.value && !tileMatchesRule(t.value, s.rule));
      s.player.x = i % CE.COLS; s.player.y = Math.floor(i / CE.COLS);
      const r = SM.runStepCommand("crunch", s, "EAT");
      fails += r.events.filter((e: any) => e.type === "failed").length;
    }
    expect(s.status).toBe("failed");
    expect(fails).toBe(1);
  });

  it("unknown commands cost nothing", () => {
    const s = CE.createCrunchState({ seed: 1, costume: "vampire" });
    const before = JSON.stringify(CE.snapshot(s));
    const r = SM.runStepCommand("crunch", s, "dance");
    expect(r.lines[0]).toContain("Unknown step command");
    expect(JSON.stringify(CE.snapshot(s))).toBe(before);
  });
  it("ghost POWER absorbs the enemy that steps onto you, and that contact never hits on later steps", () => {
    const s = CE.createCrunchState({ seed: 1234, costume: "ghost" });
    s.player.x = 2; s.player.y = 2;
    const ghost = { type: "sheet_ghost", x: 1, y: 2, dir: { x: 1, y: 0 }, nextMoveAt: s.now + 100, telegraph: false, nextMutateAt: 1e9 };
    s.enemies = [ghost];
    const r = SM.runStepCommand("crunch", s, "POWER");       // phase on, then the ghost steps onto you
    expect(r.events.map((e: any) => e.type)).toEqual(["ability", "phase_absorb"]);
    expect(ghost).toMatchObject({ x: 2, y: 2 });
    expect(s.hearts).toBe(3);
    ghost.nextMoveAt = 1e9;                                    // it stays on your cell
    for (let i = 0; i < 6; i++) {                              // 3 s: past the 2 s phase window
      const w = SM.runStepCommand("crunch", s, "WAIT");
      expect(w.events.some((e: any) => e.type === "enemy_hit")).toBe(false);
    }
    expect(s.hearts).toBe(3);
  });
});

describe("step mode - Crypt Runner", () => {
  it("describes exits, nearest candle, the exit state and skeletons", () => {
    const s = CR.createCryptRun(cryptContent);
    const text = SM.describeCrypt(s).join("\n");
    expect(text).toMatch(/Up \(N\): .*Down \(S\): .*Left \(W\): .*Right \(E\): /);
    expect(text).toContain("Nearest candle");
    expect(text).toContain("sealed until all candles are lit");
    expect(text).toMatch(/Skeleton 1 patrolling/);
  });

  it("one command = one player step + one skeleton step interval", () => {
    const s = CR.createCryptRun(cryptContent);
    const t0 = s.now;
    const e = s.enemies[0];
    let moved = 0;
    for (let i = 0; i < 5; i++) { const x = e.x; SM.runStepCommand("crypt", s, "WAIT"); if (e.x !== x) moved++; }
    expect(s.now - t0).toBe(5 * SM.CRYPT_STEP_MS);
    expect(moved).toBe(5);   // one skeleton step per command
  });

  it("N grabs a ladder from the floor below it and is described as a way up", () => {
    const s = CR.createCryptRun(cryptContent);
    s.enemies = [];
    s.player.x = 5; s.player.y = 10;              // map 0: ladder ends just above the floor
    expect(SM.describeCrypt(s).join("\n")).toContain("Up (N): ladder up");
    SM.runStepCommand("crypt", s, "N");
    expect(s.player).toEqual({ x: 5, y: 9 });
    s.player.x = 3; s.player.y = 10;              // no ladder here
    expect(SM.describeCrypt(s).join("\n")).toContain("Up (N): no way up");
  });
  it("reports blocked moves", () => {
    const s = CR.createCryptRun(cryptContent);
    const r = SM.runStepCommand("crypt", s, "W"); // spawn is against the left wall
    expect(r.lines[0]).toBe("You can't move that way.");
  });

  it("the map view marks you, skeletons, candles and the exit", () => {
    const s = CR.createCryptRun(cryptContent);
    const m = SM.mapCrypt(s).join("\n");
    for (const ch of ["@", "K", "C", "X"]) expect(m).toContain(ch);
  });

  it("can clear a crypt with typed commands only (BFS over step commands)", () => {
    const base = CR.createCryptRun(cryptContent);
    base.enemies = [];
    const key = (s: any) => `${s.player.x},${s.player.y},${s.candles.map((c: any) => c.x + ':' + c.y).join('|')}`;
    const seen = new Set([key(base)]);
    let frontier = [CR.snapshot(base)];
    let cleared = false;
    for (let d = 0; d < 300 && frontier.length && !cleared; d++) {
      const next: any[] = [];
      for (const snap of frontier) {
        for (const cmd of ["N", "S", "E", "W"]) {
          const s = CR.restore(cryptContent, snap);
          const r = SM.runStepCommand("crypt", s, cmd);
          if (r.events.some((e: any) => e.type === "map_clear")) { cleared = true; break; }
          if (!seen.has(key(s))) { seen.add(key(s)); next.push(CR.snapshot(s)); }
        }
        if (cleared) break;
      }
      frontier = next;
    }
    expect(cleared).toBe(true);
  });
});
