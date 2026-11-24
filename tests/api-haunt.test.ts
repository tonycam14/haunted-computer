import { describe, it, expect, beforeAll } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BuiltServer } from "../server/api/server.js";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "haunted-dir-"));
  process.env.HAUNTED_LAB_DATA_DIR = dir;
  process.env.HAUNTED_LAB_MODE = "offline";
  process.env.NODE_ENV = "test";
});

async function boot(): Promise<BuiltServer> {
  const { buildServer } = await import("../server/api/server.js");
  const b = await buildServer();
  await b.app.ready();
  return b;
}
const hdr = (b: BuiltServer) => ({ "x-session-token": b.sessionToken, host: "127.0.0.1" });

async function newRun(b: BuiltServer, gameId = "number-crunch") {
  const r = await b.app.inject({ method: "POST", url: "/api/runs", headers: hdr(b), payload: { gameId, seed: 1, contentVersion: 1 } });
  return r.json().runId as string;
}
async function fail(b: BuiltServer, eventId: string, extra: Record<string, unknown> = {}, gameId = "number-crunch") {
  const run = await newRun(b, gameId);
  const r = await b.app.inject({
    method: "POST", url: `/api/runs/${run}/events`, headers: hdr(b),
    payload: { eventId, kind: "run_failed", gameId, ...extra },
  });
  return r.json();
}

describe("haunt director over the API (A06/A07)", () => {
  it("first failure is a full scare; an immediate retry failure is a quiet cooldown substitute", async () => {
    const b = await boot();
    const first = await fail(b, "cd-1");
    expect(first.scare.mode).toBe("full");
    const second = await fail(b, "cd-2");
    expect(second.scare.mode).toBe("quiet");
    expect(second.scare.scareId).toBe("disk_knock");
    expect(second.hauntLevel).toBe(2);
    await b.app.close();
  });

  it("cooldown and haunt level survive an application restart", async () => {
    const b = await boot(); // new process-like instance, same data dir
    const third = await fail(b, "cd-3");
    expect(third.scare.mode).toBe("quiet"); // still inside the 30 s window after restart
    expect(third.hauntLevel).toBe(3);
    await b.app.close();
  });

  it("Off intensity always yields a quiet, non-startling presentation", async () => {
    const d2 = mkdtempSync(join(tmpdir(), "haunted-dir2-"));
    process.env.HAUNTED_LAB_DATA_DIR = d2;
    const b = await boot();
    const r = await fail(b, "off-1", { intensity: "off" });
    expect(r.scare.mode).toBe("quiet");
    await b.app.close();
  });

  it("a failure commits exactly once even if the client retries the same event", async () => {
    const d3 = mkdtempSync(join(tmpdir(), "haunted-dir3-"));
    process.env.HAUNTED_LAB_DATA_DIR = d3;
    const b = await boot();
    const run = await newRun(b);
    const send = () => b.app.inject({ method: "POST", url: `/api/runs/${run}/events`, headers: hdr(b), payload: { eventId: "once", kind: "run_failed", gameId: "number-crunch" } });
    const a = (await send()).json(), c = (await send()).json();
    expect(a.duplicate).toBe(false);
    expect(c.duplicate).toBe(true);
    expect(c.hauntLevel).toBe(1);
    await b.app.close();
  });

  it("Seal becomes available only at haunt level 5, and witnessed beats persist", async () => {
    const d4 = mkdtempSync(join(tmpdir(), "haunted-dir4-"));
    process.env.HAUNTED_LAB_DATA_DIR = d4;
    const b = await boot();
    let prof = (await b.app.inject({ method: "GET", url: "/api/profile", headers: hdr(b) })).json();
    expect(prof.sealAvailable).toBe(false);
    for (let i = 0; i < 5; i++) await fail(b, `seal-${i}`);
    prof = (await b.app.inject({ method: "GET", url: "/api/profile", headers: hdr(b) })).json();
    expect(prof.hauntLevel).toBe(5);
    expect(prof.sealAvailable).toBe(true);
    await b.app.inject({ method: "POST", url: "/api/profile/witness", headers: hdr(b), payload: { beat: "ending_seal" } });
    await b.app.close();
    const b2 = await boot();
    prof = (await b2.app.inject({ method: "GET", url: "/api/profile", headers: hdr(b2) })).json();
    expect(prof.witnessed).toContain("ending_seal");
    await b2.app.close();
  });

  it("serves persona endings for the release/seal sequences", async () => {
    const d5 = mkdtempSync(join(tmpdir(), "haunted-dir5-"));
    process.env.HAUNTED_LAB_DATA_DIR = d5;
    const b = await boot();
    const p = (await b.app.inject({ method: "GET", url: "/api/content/persona", headers: hdr(b) })).json();
    expect(p.endings.release.length).toBeGreaterThan(10);
    expect(p.endings.seal.length).toBeGreaterThan(10);
    await b.app.close();
  });
});
