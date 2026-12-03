import { describe, it, expect } from "vitest";
import * as TS from "../server/game/haunt.js";
// @ts-expect-error plain JS module shared with the browser
import * as JS from "../web-shell/haunt-core.js";
import { SeededRng } from "../server/game/rng.js";
import { loadAllContent } from "../server/content/loader.js";
import type { GameId, ScareCatalogContent } from "../server/content/schemas.js";

// The browser build chooses scares in the page (web-shell/haunt-core.js). It must
// make exactly the choices the server makes (server/game/haunt.ts).
const catalog = loadAllContent().scares;
const GAMES: GameId[] = ["number-crunch", "missing-directory", "crypt-runner", "odell-lake"];
const INTENSITIES = ["off", "mild", "full"] as const;

type Profile = { hauntLevel: number; recentScareIds: string[]; completedDisks: Set<string> };
const copy = (p: Profile): Profile => ({ ...p, recentScareIds: [...p.recentScareIds], completedDisks: new Set(p.completedDisks) });
const view = (p: Profile) => ({ ...p, completedDisks: [...p.completedDisks] });

function randomCase(rng: SeededRng) {
  const ids = catalog.scares.map((s) => s.id);
  const profile: Profile = {
    hauntLevel: rng.nextInt(0, 5),
    recentScareIds: Array.from({ length: rng.nextInt(0, 4) }, () => rng.pick(ids)),
    completedDisks: new Set(GAMES.filter(() => rng.next() < 0.3).map((g) => `frag-${g}`)),
  };
  const ctx = {
    gameId: rng.pick(GAMES),
    secondsSinceLastFullScare: rng.pick([0, 5, 29.9, 30, 31, 999]),
    repeatedFailures: rng.next() < 0.5,
    intensity: rng.pick([...INTENSITIES]),
    eventSeed: rng.nextInt(0, 0xffffffff),
  };
  return { profile, ctx };
}

function bothSelect(cat: ScareCatalogContent, profile: Profile, ctx: ReturnType<typeof randomCase>["ctx"]) {
  const a = copy(profile);
  const b = copy(profile);
  const fromServer = TS.selectScare(cat, a, ctx);
  const fromBrowser = JS.selectScare(cat, b, ctx);
  return { fromServer, fromBrowser, a, b };
}

describe("haunt director parity: server/game/haunt.ts vs web-shell/haunt-core.js", () => {
  it("chooses the same scare and records the same history across 5000 seeded cases", () => {
    const rng = new SeededRng(20260101);
    const seen = new Set<string>();
    for (let i = 0; i < 5000; i++) {
      const { profile, ctx } = randomCase(rng);
      const { fromServer, fromBrowser, a, b } = bothSelect(catalog, profile, ctx);
      expect(fromBrowser).toEqual(fromServer);
      expect(view(b)).toEqual(view(a));
      seen.add(`${fromServer.scareId}:${fromServer.mode}`);
    }
    // The cases reach every scare in the catalog, quiet and full.
    for (const s of catalog.scares) expect([...seen].some((k) => k.startsWith(`${s.id}:`))).toBe(true);
    expect([...seen].some((k) => k.endsWith(":quiet"))).toBe(true);
    expect([...seen].some((k) => k.endsWith(":full"))).toBe(true);
  });

  it("agrees on the no-eligible-scare fallback", () => {
    const empty: ScareCatalogContent = { ...catalog, scares: catalog.scares.map((s) => ({ ...s, triggerFit: [] })) };
    const rng = new SeededRng(7);
    for (let i = 0; i < 200; i++) {
      const { profile, ctx } = randomCase(rng);
      const { fromServer, fromBrowser } = bothSelect(empty, profile, ctx);
      expect(fromBrowser).toEqual(fromServer);
    }
  });

  it("moves the haunt level identically on failures and first completions", () => {
    const a = TS.createHauntProfile();
    const b = JS.createHauntProfile();
    const rng = new SeededRng(99);
    for (let i = 0; i < 500; i++) {
      if (rng.next() < 0.6) {
        TS.onRunFailed(a);
        JS.onRunFailed(b);
      } else {
        const frag = `frag-${rng.pick(GAMES)}`;
        expect(JS.onDiskCompleted(b, frag)).toBe(TS.onDiskCompleted(a, frag));
      }
      expect(view(b)).toEqual(view(a));
    }
    expect(JS.MAX_HAUNT).toBe(TS.MAX_HAUNT);
  });
});
