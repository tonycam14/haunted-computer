import { describe, it, expect, beforeEach, afterAll } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, openMemoryDatabase, runMigrations } from "../server/persistence/db.js";
import { migrations } from "../server/persistence/migrations.js";
import { NoSuchRunError, Repo } from "../server/persistence/repo.js";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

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

  it("story reset keeps scores that belong to a run (the runs are deleted, the scores are not)", () => {
    repo.createRun({ id: "run-with-score", gameId: "crypt-runner", contentVersion: 1, seed: 1 });
    repo.addScore({ runId: "run-with-score", gameId: "crypt-runner", score: 321 });
    repo.resetProfile({ story: true, scores: false });
    expect(repo.getRun("run-with-score")).toBeUndefined();
    expect(repo.topScores("crypt-runner").map((s) => s.score)).toContain(321);
    repo.resetProfile({ story: true, scores: true });
    expect(repo.topScores("crypt-runner")).toEqual([]);
  });
});

describe("persistence - migration 3 (events.result_json)", () => {
  const columns = (db: Database.Database) =>
    (db.prepare("PRAGMA table_info(events)").all() as Array<{ name: string }>).map((c) => c.name);
  const version = (db: Database.Database) =>
    (db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number }).v;

  it("adds a nullable result_json column, and re-running migrations is a no-op", () => {
    const dir = mkdtempSync(join(tmpdir(), "haunted-mig-"));
    dirs.push(dir);
    const db = openDatabase(dir);
    expect(columns(db)).toContain("result_json");
    expect(version(db)).toBe(3);
    runMigrations(db); // already current: nothing to apply, nothing throws
    db.close();
    const again = openDatabase(dir); // reopening the same file is safe too
    expect(version(again)).toBe(3);
    again.close();
  });

  it("upgrades a version-2 database; older events read back with a null result", () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    for (const m of migrations.filter((x) => x.version <= 2)) {
      db.exec(m.up);
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(m.version, "then");
    }
    db.prepare("INSERT INTO events (event_id, run_id, kind, payload, created_at) VALUES ('old', NULL, 'run_failed', '{}', 'then')").run();
    runMigrations(db);
    expect(version(db)).toBe(3);
    const r = new Repo(db);
    expect(r.getEvent("old")).toEqual({ runId: null, kind: "run_failed", result: null });
    expect(r.commitEvent({ eventId: "old", runId: null, kind: "run_failed", payload: {} })).toEqual({
      duplicate: true, kind: "run_failed", result: null,
    });
  });
});

describe("persistence - committed results and transactions", () => {
  it("stores the committed result and returns it for a duplicate event id", () => {
    repo.createRun({ id: "run-r", gameId: "number-crunch", contentVersion: 1, seed: 1 });
    const result = { kind: "run_failed", hauntLevel: 1, scare: { scareId: "s", mode: "full" } };
    repo.commitEvent({ eventId: "run-r:run_failed", runId: "run-r", kind: "run_failed", payload: {}, result });
    const dup = repo.commitEvent({ eventId: "run-r:run_failed", runId: "run-r", kind: "run_failed", payload: {}, result: { other: true } });
    expect(dup).toEqual({ duplicate: true, kind: "run_failed", result });
  });

  it("rolls back every write in a transaction that throws", () => {
    repo.createRun({ id: "run-t", gameId: "number-crunch", contentVersion: 1, seed: 1 });
    expect(() =>
      repo.transaction(() => {
        repo.commitEvent({ eventId: "t-1", runId: "run-t", kind: "run_failed", payload: {} });
        repo.setRunStatus("run-t", "failed");
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(repo.getEvent("t-1")).toBeUndefined();
    expect(repo.getRun("run-t")?.status).toBe("active");
  });

  it("saving a snapshot for an unknown run throws NoSuchRunError", () => {
    expect(() =>
      repo.saveSnapshot({ runId: "nope", expectedRevision: 0, schemaVersion: 1, logicalTick: 0, phase: "p", stateJson: "{}" }),
    ).toThrow(NoSuchRunError);
  });
});
