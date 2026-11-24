import { describe, it, expect, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer, type BuiltServer } from "../server/api/server.js";

// Every test owns its data dir and clock; none depends on another's state.
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function freshDir(): string {
  const d = mkdtempSync(join(tmpdir(), "haunted-dir-"));
  dirs.push(d);
  return d;
}

/** A manual clock for the haunt director (cooldown window). */
function manualClock(start = 1_700_000_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

async function boot(dataDir: string, now: () => number = Date.now): Promise<BuiltServer> {
  const b = await buildServer({ dataDir, now });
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
  it("an already-presented failure does not start the full-scare cooldown", async () => {
    const clock = manualClock();
    const b = await boot(freshDir(), clock.now);
    const silent = await fail(b, "pre-1", { alreadyPresented: true }, "missing-directory");
    expect(silent.scare).toBeNull();
    expect(silent.hauntLevel).toBe(1);
    clock.advance(5_000);                         // well inside the cooldown window
    const real = await fail(b, "pre-2", { intensity: "full" }, "missing-directory");
    expect(real.scare.mode).toBe("full");         // a cooldown would have made this quiet
    expect(real.hauntLevel).toBe(2);
    await b.app.close();
  });
  it("first failure is a full scare; an immediate retry failure is a quiet cooldown substitute", async () => {
    const clock = manualClock();
    const b = await boot(freshDir(), clock.now);
    const first = await fail(b, "cd-1");
    expect(first.scare.mode).toBe("full");
    clock.advance(5_000);
    const second = await fail(b, "cd-2");
    expect(second.scare.mode).toBe("quiet");
    expect(second.scare.scareId).toBe("disk_knock");
    expect(second.hauntLevel).toBe(2);
    await b.app.close();
  });

  it("cooldown and haunt level survive an application restart", async () => {
    const dir = freshDir();
    const clock = manualClock();
    const b = await boot(dir, clock.now);
    expect((await fail(b, "rs-1")).scare.mode).toBe("full");
    await b.app.close();

    clock.advance(10_000);
    const b2 = await boot(dir, clock.now); // new process-like instance, same data dir
    const second = await fail(b2, "rs-2");
    expect(second.scare.mode).toBe("quiet"); // still inside the 30 s window after restart
    expect(second.hauntLevel).toBe(2);
    await b2.app.close();

    clock.advance(31_000);
    const b3 = await boot(dir, clock.now);
    const third = await fail(b3, "rs-3");
    expect(third.scare.mode).toBe("full"); // window over
    expect(third.hauntLevel).toBe(3);
    await b3.app.close();
  });

  it("Off intensity always yields a quiet, non-startling presentation", async () => {
    const b = await boot(freshDir());
    const r = await fail(b, "off-1", { intensity: "off" });
    expect(r.scare.mode).toBe("quiet");
    await b.app.close();
  });

  it("a failure commits exactly once even if the client retries the same event", async () => {
    const b = await boot(freshDir());
    const run = await newRun(b);
    const send = () => b.app.inject({ method: "POST", url: `/api/runs/${run}/events`, headers: hdr(b), payload: { eventId: "once", kind: "run_failed", gameId: "number-crunch" } });
    const a = (await send()).json(), c = (await send()).json();
    expect(a.duplicate).toBe(false);
    expect(c.duplicate).toBe(true);
    expect(c.hauntLevel).toBe(1);
    expect(c.scare).toEqual(a.scare);
    await b.app.close();
  });

  it("Seal becomes available only at haunt level 5, and witnessed beats persist", async () => {
    const dir = freshDir();
    const b = await boot(dir);
    let prof = (await b.app.inject({ method: "GET", url: "/api/profile", headers: hdr(b) })).json();
    expect(prof.sealAvailable).toBe(false);
    for (let i = 0; i < 5; i++) await fail(b, `seal-${i}`);
    prof = (await b.app.inject({ method: "GET", url: "/api/profile", headers: hdr(b) })).json();
    expect(prof.hauntLevel).toBe(5);
    expect(prof.sealAvailable).toBe(true);
    await b.app.inject({ method: "POST", url: "/api/profile/witness", headers: hdr(b), payload: { beat: "ending_seal" } });
    await b.app.close();
    const b2 = await boot(dir);
    prof = (await b2.app.inject({ method: "GET", url: "/api/profile", headers: hdr(b2) })).json();
    expect(prof.witnessed).toContain("ending_seal");
    await b2.app.close();
  });

  it("serves persona endings for the release/seal sequences", async () => {
    const b = await boot(freshDir());
    const p = (await b.app.inject({ method: "GET", url: "/api/content/persona", headers: hdr(b) })).json();
    expect(p.endings.release.length).toBeGreaterThan(10);
    expect(p.endings.seal.length).toBeGreaterThan(10);
    await b.app.close();
  });
});
