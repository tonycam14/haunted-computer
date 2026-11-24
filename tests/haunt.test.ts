import { describe, it, expect } from "vitest";
import { loadAllContent } from "../server/content/loader.js";
import {
  createHauntProfile,
  onRunFailed,
  onDiskCompleted,
  selectScare,
  MAX_HAUNT,
  type ScareSelectionContext,
} from "../server/game/haunt.js";

const catalog = loadAllContent().scares;

function ctx(overrides: Partial<ScareSelectionContext> = {}): ScareSelectionContext {
  return {
    gameId: "number-crunch",
    secondsSinceLastFullScare: 999,
    repeatedFailures: false,
    intensity: "full",
    eventSeed: 1,
    ...overrides,
  };
}

describe("haunt level model - acceptance A18", () => {
  it("increments on failure capped at 5", () => {
    const p = createHauntProfile();
    for (let i = 0; i < 10; i++) onRunFailed(p);
    expect(p.hauntLevel).toBe(MAX_HAUNT);
  });

  it("first disk completion reduces haunt, floored at 0", () => {
    const p = createHauntProfile();
    onRunFailed(p);
    onRunFailed(p);
    expect(p.hauntLevel).toBe(2);
    const granted = onDiskCompleted(p, "frag-a");
    expect(granted).toBe(true);
    expect(p.hauntLevel).toBe(1);
    // completing the same disk again grants nothing and does not reduce further
    const again = onDiskCompleted(p, "frag-a");
    expect(again).toBe(false);
    expect(p.hauntLevel).toBe(1);
  });
});

describe("scare selection - acceptance A07", () => {
  it("uses a quiet cooldown substitute within the cooldown window", () => {
    const p = createHauntProfile();
    const d = selectScare(catalog, p, ctx({ secondsSinceLastFullScare: 5 }));
    expect(d.mode).toBe("quiet");
  });

  it("off intensity always produces a quiet presentation", () => {
    const p = createHauntProfile();
    const d = selectScare(catalog, p, ctx({ intensity: "off" }));
    expect(d.mode).toBe("quiet");
  });

  it("avoids repeating the two most recent full scares when another eligible option exists", () => {
    // At max haunt, number-crunch has >=3 eligible full scares
    // (monitor_lunge, behind_monitor, wrong_reflection, disk_knock),
    // so repeat-avoidance is testable.
    const p = createHauntProfile();
    p.hauntLevel = MAX_HAUNT;
    const seen: string[] = [];
    for (let i = 0; i < 8; i++) {
      const d = selectScare(catalog, p, ctx({ eventSeed: i + 1, repeatedFailures: true }));
      if (d.mode === "full") {
        expect(seen.slice(-2)).not.toContain(d.scareId);
        seen.push(d.scareId);
      }
    }
    // Sanity: we actually exercised multiple distinct full scares.
    expect(new Set(seen).size).toBeGreaterThanOrEqual(2);
  });

  it("is deterministic for the same seed and profile state", () => {
    const a = selectScare(catalog, createHauntProfile(), ctx({ eventSeed: 42 }));
    const b = selectScare(catalog, createHauntProfile(), ctx({ eventSeed: 42 }));
    expect(a.scareId).toBe(b.scareId);
  });

  it("only offers behind_monitor at max haunt", () => {
    const low = createHauntProfile();
    const picksLow = new Set<string>();
    for (let i = 0; i < 50; i++) picksLow.add(selectScare(catalog, createHauntProfile(), ctx({ eventSeed: i })).scareId);
    expect(picksLow.has("behind_monitor")).toBe(false);

    const high = createHauntProfile();
    high.hauntLevel = MAX_HAUNT;
    let sawBehind = false;
    for (let i = 0; i < 50; i++) {
      const hp = createHauntProfile();
      hp.hauntLevel = MAX_HAUNT;
      if (selectScare(catalog, hp, ctx({ eventSeed: i })).scareId === "behind_monitor") sawBehind = true;
    }
    expect(sawBehind).toBe(true);
  });
});
