import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BuiltServer } from "../server/api/server.js";

let built: BuiltServer;

beforeAll(async () => {
  // Isolate the DB in a temp dir so tests never touch real app data.
  process.env.HAUNTED_LAB_DATA_DIR = mkdtempSync(join(tmpdir(), "haunted-api-"));
  process.env.HAUNTED_LAB_MODE = "offline";
  process.env.NODE_ENV = "test";
  const { buildServer } = await import("../server/api/server.js");
  built = await buildServer();
  await built.app.ready();
});

afterAll(async () => {
  await built.app.close();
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
