import { describe, it, expect, beforeEach } from "vitest";
import { openMemoryDatabase } from "../server/persistence/db.js";
import { Repo } from "../server/persistence/repo.js";

let repo: Repo;

beforeEach(() => {
  repo = new Repo(openMemoryDatabase());
});

describe("persistence - migrations and schema", () => {
  it("creates a default profile on first read", () => {
    const p = repo.getProfile();
    expect(p.hauntLevel).toBe(0);
    expect(p.fragments).toEqual([]);
  });
});

describe("persistence - idempotent events (A06)", () => {
  it("commits an event once; duplicate event id returns the committed result", () => {
    repo.createRun({ id: "run-1", gameId: "number-crunch", contentVersion: 1, seed: 7 });
    const first = repo.commitEvent({ eventId: "evt-1", runId: "run-1", kind: "run_failed", payload: {} });
    expect(first.duplicate).toBe(false);
    const second = repo.commitEvent({ eventId: "evt-1", runId: "run-1", kind: "run_failed", payload: {} });
    expect(second.duplicate).toBe(true);
    expect(second.kind).toBe("run_failed");
  });
});

describe("persistence - snapshot optimistic concurrency (A09)", () => {
  it("saves and restores state; rejects stale revisions", () => {
    repo.createRun({ id: "run-2", gameId: "number-crunch", contentVersion: 1, seed: 99, costumeId: "vampire" });

    const r1 = repo.saveSnapshot({
      runId: "run-2",
      expectedRevision: 0,
      schemaVersion: 1,
      logicalTick: 10,
      phase: "playing",
      stateJson: JSON.stringify({ health: 3, score: 200 }),
    });
    expect(r1.ok).toBe(true);
    if (r1.ok) expect(r1.revision).toBe(1);

    // Stale write with the old expected revision must conflict.
    const stale = repo.saveSnapshot({
      runId: "run-2",
      expectedRevision: 0,
      schemaVersion: 1,
      logicalTick: 20,
      phase: "playing",
      stateJson: JSON.stringify({ health: 2 }),
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.latestRevision).toBe(1);

    // Correct revision succeeds.
    const r2 = repo.saveSnapshot({
      runId: "run-2",
      expectedRevision: 1,
      schemaVersion: 1,
      logicalTick: 20,
      phase: "playing",
      stateJson: JSON.stringify({ health: 2, score: 300 }),
    });
    expect(r2.ok).toBe(true);

    const restored = repo.getSnapshot("run-2") as { health: number; score: number };
    expect(restored.health).toBe(2);
    expect(restored.score).toBe(300);
  });
});

describe("persistence - flavor history cap and scores", () => {
  it("retains at most 100 flavor events", () => {
    for (let i = 0; i < 120; i++) {
      repo.addFlavorEvent({ eventId: `e${i}`, line: `line ${i}`, tone: "whisper" });
    }
    const recent = repo.recentFlavor(1000);
    expect(recent.length).toBe(100);
    expect(recent[0].line).toBe("line 119");
  });

  it("records and ranks scores, separating step mode", () => {
    repo.addScore({ runId: null, gameId: "number-crunch", score: 100 });
    repo.addScore({ runId: null, gameId: "number-crunch", score: 500 });
    repo.addScore({ runId: null, gameId: "number-crunch", score: 300, mode: "step" });
    const top = repo.topScores("number-crunch", 10);
    expect(top[0].score).toBe(500);
    expect(top.find((s) => s.mode === "step")?.score).toBe(300);
  });
});

describe("persistence - reset scopes (A18)", () => {
  it("story reset clears progression but can preserve scores", () => {
    const p = repo.getProfile();
    p.hauntLevel = 4;
    p.fragments = ["frag-a"];
    repo.saveProfile(p);
    repo.addScore({ runId: null, gameId: "number-crunch", score: 999 });

    repo.resetProfile({ story: true, scores: false });

    const after = repo.getProfile();
    expect(after.hauntLevel).toBe(0);
    expect(after.fragments).toEqual([]);
    // Scores preserved.
    expect(repo.topScores("number-crunch")[0].score).toBe(999);
  });
});
