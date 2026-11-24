import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BuiltServer } from "../server/api/server.js";
import { Repo } from "../server/persistence/repo.js";

let built: BuiltServer;
let dataDir: string;

beforeAll(async () => {
  // Isolate the DB in a temp dir so tests never touch real app data.
  dataDir = mkdtempSync(join(tmpdir(), "haunted-api-"));
  process.env.HAUNTED_LAB_DATA_DIR = dataDir;
  process.env.HAUNTED_LAB_MODE = "offline";
  process.env.NODE_ENV = "test";
  const { buildServer } = await import("../server/api/server.js");
  built = await buildServer();
  await built.app.ready();
});

afterAll(async () => {
  await built.app.close();
  rmSync(dataDir, { recursive: true, force: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function auth() {
  return { "x-session-token": built.sessionToken, host: "127.0.0.1" };
}

describe("API - auth guard (A10 trust boundary)", () => {
  it("allows health without a token", async () => {
    const res = await built.app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "ok" });
  });

  it("rejects api calls without the session token", async () => {
    const res = await built.app.inject({ method: "GET", url: "/api/config", headers: { host: "127.0.0.1" } });
    expect(res.statusCode).toBe(401);
  });

  it("rejects a non-loopback host", async () => {
    const res = await built.app.inject({
      method: "GET",
      url: "/api/config",
      headers: { host: "evil.example.com", "x-session-token": built.sessionToken },
    });
    expect(res.statusCode).toBe(403);
  });

  it("config never echoes a credential value", async () => {
    const res = await built.app.inject({ method: "GET", url: "/api/config", headers: auth() });
    const body = res.json();
    expect(body).not.toHaveProperty("key");
    expect(body).not.toHaveProperty("credential");
    expect(body).toHaveProperty("credentialAvailable");
  });
});

describe("API - run lifecycle and failure scare (A06)", () => {
  it("creates a run, saves a snapshot, and commits a failure that returns one scare", async () => {
    const create = await built.app.inject({
      method: "POST",
      url: "/api/runs",
      headers: auth(),
      payload: { gameId: "number-crunch", seed: 123, contentVersion: 1, costumeId: "vampire" },
    });
    expect(create.statusCode).toBe(200);
    const runId = create.json().runId as string;

    const snap = await built.app.inject({
      method: "PUT",
      url: `/api/runs/${runId}/snapshot`,
      headers: auth(),
      payload: {
        requestId: "r1",
        expectedRevision: 0,
        schemaVersion: 1,
        logicalTick: 5,
        phase: "playing",
        state: { health: 1, score: 100 },
      },
    });
    expect(snap.statusCode).toBe(200);
    expect(snap.json().revision).toBe(1);

    const fail = await built.app.inject({
      method: "POST",
      url: `/api/runs/${runId}/events`,
      headers: auth(),
      payload: { eventId: "evt-a", kind: "run_failed", gameId: "number-crunch" },
    });
    expect(fail.statusCode).toBe(200);
    const failBody = fail.json();
    expect(failBody.duplicate).toBe(false);
    expect(failBody.scare).toBeTruthy();
    expect(failBody.hauntLevel).toBe(1);

    // Duplicate event id must not double-apply (haunt level stays 1).
    const dup = await built.app.inject({
      method: "POST",
      url: `/api/runs/${runId}/events`,
      headers: auth(),
      payload: { eventId: "evt-a", kind: "run_failed", gameId: "number-crunch" },
    });
    expect(dup.json().duplicate).toBe(true);
    expect(dup.json().hauntLevel).toBe(1);
  });

  it("returns 409 with latest revision on a stale snapshot write", async () => {
    const create = await built.app.inject({
      method: "POST",
      url: "/api/runs",
      headers: auth(),
      payload: { gameId: "crypt-runner", seed: 5, contentVersion: 1 },
    });
    const runId = create.json().runId as string;
    await built.app.inject({
      method: "PUT",
      url: `/api/runs/${runId}/snapshot`,
      headers: auth(),
      payload: { requestId: "x", expectedRevision: 0, schemaVersion: 1, logicalTick: 1, phase: "playing", state: {} },
    });
    const stale = await built.app.inject({
      method: "PUT",
      url: `/api/runs/${runId}/snapshot`,
      headers: auth(),
      payload: { requestId: "y", expectedRevision: 0, schemaVersion: 1, logicalTick: 2, phase: "playing", state: {} },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().latestRevision).toBe(1);
  });
});

describe("API - flavor falls back offline (A08)", () => {
  it("returns an authored fallback line in offline mode", async () => {
    const res = await built.app.inject({
      method: "POST",
      url: "/api/flavor",
      headers: auth(),
      payload: { eventId: "evt-f", eventKind: "failure_taunt", eventSummary: "lost all hearts" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.source).toBe("fallback");
    expect(body.line.length).toBeLessThanOrEqual(90);
  });
});

describe("API - failure/completion event contract", () => {
  async function run(gameId = "number-crunch"): Promise<string> {
    const r = await built.app.inject({
      method: "POST", url: "/api/runs", headers: auth(), payload: { gameId, seed: 7, contentVersion: 1 },
    });
    return r.json().runId as string;
  }
  const send = (runId: string, payload: Record<string, unknown>) =>
    built.app.inject({ method: "POST", url: `/api/runs/${runId}/events`, headers: auth(), payload });
  const hauntLevel = async () =>
    (await built.app.inject({ method: "GET", url: "/api/profile", headers: auth() })).json().hauntLevel as number;

  it("accepts <runId>:run_failed and allows only one failure per run (409 after)", async () => {
    const id = await run();
    const first = await send(id, { eventId: `${id}:run_failed`, kind: "run_failed", gameId: "number-crunch" });
    expect(first.statusCode).toBe(200);
    expect(first.json().scare).toBeTruthy();
    const level = await hauntLevel();

    const second = await send(id, { eventId: `${id}:run_failed:again`, kind: "run_failed", gameId: "number-crunch" });
    expect(second.statusCode).toBe(409);
    expect(second.json()).toEqual({ error: "run not active" });
    expect(await hauntLevel()).toBe(level); // no side effects
  });

  it("an already-presented failure counts once and chooses no scare", async () => {
    const id = await run("missing-directory");
    const before = await hauntLevel();
    const res = await send(id, { eventId: `${id}:run_failed`, kind: "run_failed", gameId: "missing-directory", alreadyPresented: true });
    expect(res.statusCode).toBe(200);
    expect(res.json().scare).toBeNull();
    expect(await hauntLevel()).toBe(Math.min(5, before + 1));
    // The run is closed, and a retry of the same event is a duplicate with no new effect.
    const retry = await send(id, { eventId: `${id}:run_failed`, kind: "run_failed", gameId: "missing-directory", alreadyPresented: true });
    expect(retry.json()).toMatchObject({ duplicate: true, scare: null });
    expect(await hauntLevel()).toBe(Math.min(5, before + 1));
  });

  it("a duplicate event id returns the originally committed result, including the same scare", async () => {
    const id = await run();
    const eventId = `${id}:run_failed`;
    const first = (await send(id, { eventId, kind: "run_failed", gameId: "number-crunch" })).json();
    // Change the live haunt state in between, so a recomputed answer would differ.
    const other = await run("crypt-runner");
    await send(other, { eventId: `${other}:run_failed`, kind: "run_failed", gameId: "crypt-runner" });
    const levelBefore = await hauntLevel();

    const dup = await send(id, { eventId, kind: "run_failed", gameId: "number-crunch" });
    expect(dup.statusCode).toBe(200);
    expect(dup.json()).toEqual({ ...first, duplicate: true });
    expect(dup.json().scare).toEqual(first.scare);
    expect(await hauntLevel()).toBe(levelBefore); // no side effects
  });

  it("disk_complete for <runId>:disk_complete completes the run once; later events get 409", async () => {
    const id = await run();
    const done = await send(id, {
      eventId: `${id}:disk_complete`, kind: "disk_complete", gameId: "number-crunch", fragmentId: "frag-api", score: 10,
    });
    expect(done.statusCode).toBe(200);
    expect(done.json().duplicate).toBe(false);
    const again = await send(id, { eventId: `${id}:disk_complete:2`, kind: "disk_complete", gameId: "number-crunch", fragmentId: "frag-api" });
    expect(again.statusCode).toBe(409);
    const failAfter = await send(id, { eventId: `${id}:run_failed`, kind: "run_failed", gameId: "number-crunch" });
    expect(failAfter.statusCode).toBe(409);
    expect(failAfter.json()).toEqual({ error: "run not active" });
    const dup = await send(id, { eventId: `${id}:disk_complete`, kind: "disk_complete", gameId: "number-crunch", fragmentId: "frag-api", score: 10 });
    expect(dup.json()).toEqual({ ...done.json(), duplicate: true });
  });

  it("run_failed without gameId is rejected with 400", async () => {
    const id = await run();
    const res = await send(id, { eventId: `${id}:run_failed`, kind: "run_failed" });
    expect(res.statusCode).toBe(400);
  });

  it.each([["has space"], ["x".repeat(121)], [""], ["semi;colon"]])("rejects event id %j", async (eventId) => {
    const id = await run();
    const res = await send(id, { eventId, kind: "run_failed", gameId: "number-crunch" });
    expect(res.statusCode).toBe(400);
  });

  it("an unknown run id returns 404 for events and snapshot saves", async () => {
    const ev = await send("no-such-run", { eventId: "no-such-run:run_failed", kind: "run_failed", gameId: "number-crunch" });
    expect(ev.statusCode).toBe(404);
    expect(ev.json()).toEqual({ error: "no such run" });
    const snap = await built.app.inject({
      method: "PUT", url: "/api/runs/no-such-run/snapshot", headers: auth(),
      payload: { expectedRevision: 0, schemaVersion: 1, logicalTick: 0, phase: "playing", state: {} },
    });
    expect(snap.statusCode).toBe(404);
    expect(snap.json()).toEqual({ error: "no such run" });
  });

  it("an event id reused on a different run is refused, not replayed", async () => {
    const a = await run();
    await send(a, { eventId: `${a}:run_failed`, kind: "run_failed", gameId: "number-crunch" });
    const b = await run("crypt-runner");
    const res = await send(b, { eventId: `${a}:run_failed`, kind: "run_failed", gameId: "crypt-runner" });
    expect(res.statusCode).toBe(409);
  });

  it("a failed commit rolls back every write and leaves in-memory state untouched", async () => {
    const id = await run();
    const before = await hauntLevel();
    vi.spyOn(Repo.prototype, "saveProfile").mockImplementationOnce(() => {
      throw new Error("disk full at /secret/path");
    });
    const boom = await send(id, { eventId: `${id}:run_failed`, kind: "run_failed", gameId: "number-crunch" });
    expect(boom.statusCode).toBe(500);
    expect(boom.json()).toEqual({ error: "internal error" }); // no internals leaked
    expect(await hauntLevel()).toBe(before);

    // Nothing was committed: the same event id now applies normally, exactly once.
    const retry = await send(id, { eventId: `${id}:run_failed`, kind: "run_failed", gameId: "number-crunch" });
    expect(retry.statusCode).toBe(200);
    expect(retry.json().duplicate).toBe(false);
    expect(await hauntLevel()).toBe(Math.min(5, before + 1));
  });

  it("keeps 4xx validation errors as they are (malformed JSON is a 400, not a 500)", async () => {
    const res = await built.app.inject({
      method: "POST", url: "/api/runs", headers: { ...auth(), "content-type": "application/json" }, payload: "{not json",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().statusCode).toBe(400);
  });

  it("a snapshot body without requestId is accepted (unused field removed)", async () => {
    const id = await run();
    const res = await built.app.inject({
      method: "PUT", url: `/api/runs/${id}/snapshot`, headers: auth(),
      payload: { expectedRevision: 0, schemaVersion: 1, logicalTick: 1, phase: "playing", state: {} },
    });
    expect(res.statusCode).toBe(200);
  });
});
