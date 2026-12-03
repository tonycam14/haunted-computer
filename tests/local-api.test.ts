import { describe, it, expect, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error plain JS module shared with the browser
import { createLocalApi, STORE_KEY, KEEP_FINISHED_RUNS, KEEP_SCORES_PER_GAME, CONTENT_FILES } from "../web-shell/local-api.js";
import { buildServer } from "../server/api/server.js";
import { SeededRng } from "../server/game/rng.js";
import { loadAllContent } from "../server/content/loader.js";
import { contentFiles } from "../tools/build-pages.js";

// web-shell/local-api.js answers /api calls in the GitHub Pages build, where
// there is no server. It must follow the same rules as server/api/server.ts and
// give the same answers.

const CONTENT = contentFiles(loadAllContent());
const loadContent = async (id: string) => {
  if (!(id in CONTENT)) throw new Error(`no content file ${id}`);
  return JSON.parse(JSON.stringify(CONTENT[id]));
};

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => { map.set(k, String(v)); },
  };
}

type Storage = { getItem(k: string): string | null; setItem(k: string, v: string): void };
type Opts = { storage?: Storage | null; now?: () => number; newId?: () => string; load?: (id: string) => Promise<unknown> };

function local(opts: Opts = {}) {
  const storage = opts.storage === undefined ? memoryStorage() : opts.storage;
  const api = createLocalApi({ storage, loadContent: opts.load ?? loadContent, now: opts.now, newId: opts.newId });
  const call = (method: string, url: string, body?: unknown) =>
    api.request(method, url, body === undefined ? undefined : JSON.stringify(body));
  return { api, storage, call };
}

type Call = ReturnType<typeof local>["call"];

async function newRun(call: Call, gameId = "missing-directory") {
  const r = await call("POST", "/api/runs", { gameId, seed: 1, contentVersion: 1 });
  expect(r.status).toBe(200);
  return r.body.runId as string;
}

const fail = (call: Call, runId: string, extra: Record<string, unknown> = {}) =>
  call("POST", `/api/runs/${runId}/events`, { eventId: `${runId}:run_failed`, kind: "run_failed", gameId: "missing-directory", ...extra });

describe("local API: the failure flow", () => {
  it("commits a failure once with exactly one scare; a repeated event id never applies twice", async () => {
    const { call } = local();
    const run = await newRun(call);
    const first = await fail(call, run);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ duplicate: false, kind: "run_failed", hauntLevel: 1 });
    expect(first.body.scare).toMatchObject({ scareId: expect.any(String), mode: "full" });

    const again = await fail(call, run);
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ ...first.body, duplicate: true });
    expect((await call("GET", "/api/profile")).body.hauntLevel).toBe(1);
  });

  it("refuses a used event id under another kind, and ending a run that already ended", async () => {
    const { call } = local();
    const run = await newRun(call);
    await fail(call, run);
    const clash = await call("POST", `/api/runs/${run}/events`, { eventId: `${run}:run_failed`, kind: "disk_complete", gameId: "missing-directory" });
    expect(clash).toEqual({ status: 409, body: { error: "event id already used" } });
    const late = await call("POST", `/api/runs/${run}/events`, { eventId: `${run}:disk_complete`, kind: "disk_complete", gameId: "missing-directory", fragmentId: "frag-missing-directory" });
    expect(late).toEqual({ status: 409, body: { error: "run not active" } });
    expect((await call("GET", "/api/profile")).body.fragments).toEqual([]);
  });

  it("counts an already-presented loss once with no scare and no cooldown change", async () => {
    let t = 1_000_000;
    const { call } = local({ now: () => t });
    const shown = await fail(call, await newRun(call), { alreadyPresented: true });
    expect(shown.body).toMatchObject({ hauntLevel: 1, scare: null });
    t += 1000;                                     // well inside the 30 s cooldown
    const next = await fail(call, await newRun(call));
    expect(next.body.scare.mode).toBe("full");     // the cooldown clock never started
  });

  it("answers a failure with no scare catalog with 503, and loads it on the next try", async () => {
    let broken = true;
    const { call } = local({ load: async (id) => { if (broken && id === "scares") throw new Error("offline"); return loadContent(id); } });
    const run = await newRun(call);
    expect((await fail(call, run)).status).toBe(503);
    expect((await call("GET", "/api/profile")).body.hauntLevel).toBe(0);
    broken = false;
    expect((await fail(call, run)).body.hauntLevel).toBe(1);
  });
});

describe("local API: saves", () => {
  it("uses expectedRevision, and resumes the newest active run that has a snapshot", async () => {
    const { call } = local();
    const old = await newRun(call, "crypt-runner");
    const run = await newRun(call, "crypt-runner");          // abandons the older run
    const snap = (rev: number, state: unknown) =>
      call("PUT", `/api/runs/${run}/snapshot`, { expectedRevision: rev, schemaVersion: 1, logicalTick: 3, phase: "playing", state });
    expect((await call("GET", "/api/runs/latest/crypt-runner")).body).toEqual({ runId: null });
    expect(await snap(0, { candles: 1 })).toEqual({ status: 200, body: { revision: 1 } });
    expect(await snap(0, { candles: 9 })).toEqual({ status: 409, body: { conflict: true, latestRevision: 1 } });
    expect((await call("PUT", `/api/runs/${old}-x/snapshot`, { expectedRevision: 0, schemaVersion: 1, logicalTick: 0, phase: "p", state: {} })).status).toBe(404);
    const latest = await call("GET", "/api/runs/latest/crypt-runner");
    expect(latest.body).toEqual({ runId: run, revision: 1, seed: 1, costumeId: null, difficulty: "standard", state: { candles: 1 } });
  });

  it("keeps progress for the next visit (a new page over the same storage)", async () => {
    const storage = memoryStorage();
    const first = local({ storage });
    await fail(first.call, await newRun(first.call));
    await first.call("POST", "/api/profile/witness", { beat: "ambient_1" });
    const second = local({ storage });
    const profile = (await second.call("GET", "/api/profile")).body;
    expect(profile).toMatchObject({ hauntLevel: 1, witnessed: ["ambient_1"] });
    expect(JSON.parse(storage.map.get(STORE_KEY)!).v).toBe(1);
  });

  it("keeps playing for this tab when storage is blocked", async () => {
    const blocked = { getItem: () => { throw new Error("SecurityError"); }, setItem: () => { throw new Error("SecurityError"); } };
    const { call, api } = local({ storage: blocked });
    expect((await call("GET", "/api/config")).body.dataDir).toMatch(/this tab only/);
    await fail(call, await newRun(call));
    expect((await call("GET", "/api/profile")).body.hauntLevel).toBe(1);
    expect(api.isPersistent()).toBe(false);
    const none = local({ storage: null });
    await fail(none.call, await newRun(none.call));
    expect((await none.call("GET", "/api/profile")).body.hauntLevel).toBe(1);
  });

  it("keeps going in memory when storage fills up, without losing what it had", async () => {
    const storage = memoryStorage();
    let writes = 0;
    const full = { getItem: storage.getItem, setItem: (k: string, v: string) => { if (++writes > 1) throw new Error("QuotaExceededError"); storage.setItem(k, v); } };
    const { call } = local({ storage: full });
    const run = await newRun(call);                  // write 1 lands
    await fail(call, run);                           // write 2 fails: memory from here on
    expect((await call("GET", "/api/profile")).body.hauntLevel).toBe(1);
    expect((await fail(call, run)).body.duplicate).toBe(true);
    expect(JSON.parse(storage.map.get(STORE_KEY)!).runs[run].status).toBe("active");
  });

  it("treats stored data as untrusted: corrupt JSON starts fresh, bad values are dropped or clamped", async () => {
    const storage = memoryStorage();
    storage.setItem(STORE_KEY, "{not json");
    expect((await local({ storage }).call("GET", "/api/profile")).body.hauntLevel).toBe(0);
    storage.setItem(STORE_KEY, JSON.stringify({
      v: 1, seq: 4,
      profile: { hauntLevel: 99, fragments: ["frag-crypt-runner", 7, "frag-crypt-runner"], witnessed: "nope", recentScares: [1, "a", "b", "c", "d", "e"] },
      runs: { good: { gameId: "crypt-runner", seed: 2, revision: 1, status: "active", touched: 3, snapshot: { phase: "p", state: { x: 1 } } }, bad: { gameId: "rm -rf", seed: 1, revision: 0, status: "active", touched: 1 } },
      events: { e1: { runId: "bad", kind: "run_failed", result: {} } },
      scores: [{ gameId: "crypt-runner", score: 5, mode: "realtime", createdAt: "x" }, { gameId: "crypt-runner", score: "lots" }],
    }));
    const { call } = local({ storage });
    const profile = (await call("GET", "/api/profile")).body;
    expect(profile).toMatchObject({ hauntLevel: 5, sealAvailable: true, fragments: ["frag-crypt-runner"], witnessed: [] });
    expect(profile.scores["crypt-runner"]).toEqual([{ score: 5, mode: "realtime", createdAt: "x" }]);
    expect((await call("GET", "/api/runs/latest/crypt-runner")).body.runId).toBe("good");
    await call("POST", "/api/profile/witness", { beat: "ambient_2" });   // the next write stores the cleaned state
    const stored = JSON.parse(storage.map.get(STORE_KEY)!);
    expect(stored.profile.recentScares).toEqual(["a", "b", "c", "d"]);
    expect(Object.keys(stored.runs)).toEqual(["good"]);
    expect(stored.events).toEqual({});
  });

  it("bounds what it keeps, and the newest finished runs still replay their result", async () => {
    const storage = memoryStorage();
    const { call } = local({ storage });
    let last = "";
    let lastResult: unknown = null;
    for (let i = 0; i < KEEP_FINISHED_RUNS + 20; i++) {
      last = await newRun(call, "odell-lake");
      lastResult = (await call("POST", `/api/runs/${last}/events`, {
        eventId: `${last}:disk_complete`, kind: "disk_complete", gameId: "odell-lake", fragmentId: "frag-odell-lake", score: i,
      })).body;
    }
    const stored = JSON.parse(storage.map.get(STORE_KEY)!);
    expect(Object.keys(stored.runs).length).toBe(KEEP_FINISHED_RUNS);
    expect(Object.keys(stored.events).length).toBe(KEEP_FINISHED_RUNS);
    expect(stored.scores.length).toBe(KEEP_SCORES_PER_GAME);
    expect(Object.values(stored.runs).every((r) => (r as { snapshot: unknown }).snapshot === null)).toBe(true);
    const replay = await call("POST", `/api/runs/${last}/events`, {
      eventId: `${last}:disk_complete`, kind: "disk_complete", gameId: "odell-lake", fragmentId: "frag-odell-lake", score: 1,
    });
    expect(replay.body).toEqual({ ...(lastResult as object), duplicate: true });
    const top = (await call("GET", "/api/profile")).body.scores["odell-lake"].map((s: { score: number }) => s.score);
    expect(top).toEqual([69, 68, 67, 66, 65]);
  });

  it("RESET clears story progress and keeps scores unless asked", async () => {
    const { call } = local();
    const run = await newRun(call, "odell-lake");
    await call("POST", `/api/runs/${run}/events`, { eventId: `${run}:disk_complete`, kind: "disk_complete", gameId: "odell-lake", fragmentId: "frag-odell-lake", score: 42 });
    await fail(call, await newRun(call));
    expect(await call("POST", "/api/profile/reset", { story: true })).toEqual({ status: 200, body: { ok: true } });
    let p = (await call("GET", "/api/profile")).body;
    expect(p).toMatchObject({ hauntLevel: 0, fragments: [], witnessed: [] });
    expect(p.scores["odell-lake"]).toHaveLength(1);
    await call("POST", "/api/profile/reset", { story: true, scores: true });
    p = (await call("GET", "/api/profile")).body;
    expect(p.scores["odell-lake"]).toHaveLength(0);
  });
});

describe("local API: routes", () => {
  it("serves the same content the server validates, and keeps the scare catalog internal", async () => {
    const { call } = local();
    expect([...CONTENT_FILES].sort()).toEqual(Object.keys(CONTENT).sort());
    expect((await call("GET", "/api/content/persona")).body).toEqual(CONTENT.persona);
    expect((await call("GET", "/api/content/scares")).status).toBe(404);
    expect((await call("GET", "/api/content/..%2Fsecrets")).status).toBe(404);
  });

  it("answers the Bedrock and credential routes with 400 and never claims a credential", async () => {
    const { call } = local();
    for (const [m, u] of [["POST", "/api/config"], ["POST", "/api/credentials"], ["DELETE", "/api/credentials"], ["POST", "/api/bedrock/test"], ["POST", "/api/flavor"]]) {
      expect((await call(m, u, { key: "k", mode: "live" })).status).toBe(400);
    }
    expect((await call("GET", "/api/config")).body).toMatchObject({ mode: "offline", credentialAvailable: false, credentialSource: "none" });
    expect((await call("GET", "/api/nope")).status).toBe(404);
  });

  it("rejects malformed requests the way the server's schemas do", async () => {
    const { call, api } = local();
    expect((await call("POST", "/api/runs", { gameId: "number-crunch", seed: 1.5, contentVersion: 1 })).status).toBe(400);
    expect((await call("POST", "/api/runs", { gameId: "number-crunch", seed: 1, contentVersion: 1, difficulty: "nightmare" })).status).toBe(400);
    const run = await newRun(call);
    expect((await call("POST", `/api/runs/${run}/events`, { eventId: "has space", kind: "run_failed", gameId: "number-crunch" })).status).toBe(400);
    expect((await call("POST", `/api/runs/${run}/events`, { eventId: "a", kind: "run_failed" })).status).toBe(400);
    expect((await call("POST", "/api/profile/witness", { beat: "x".repeat(61) })).status).toBe(400);
    expect((await api.request("POST", "/api/runs", "{oops")).status).toBe(400);
  });
});

// --- parity with the real server ------------------------------------------

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const GAMES = ["number-crunch", "missing-directory", "crypt-runner", "odell-lake"] as const;

/** Score timestamps come from each side's own clock source; everything else must match. */
function normalize(body: unknown): unknown {
  if (body && typeof body === "object" && "scores" in body && body.scores && typeof body.scores === "object") {
    const scores = Object.fromEntries(Object.entries(body.scores as Record<string, Array<Record<string, unknown>>>)
      .map(([g, list]) => [g, list.map(({ createdAt: _c, ...rest }) => rest)]));
    return { ...body, scores };
  }
  return body;
}

async function paritySession(seed: number) {
  const dataDir = mkdtempSync(join(tmpdir(), "haunted-parity-"));
  dirs.push(dataDir);
  let t = 1_700_000_000_000;
  const now = () => t;
  const server = await buildServer({ dataDir, now });
  await server.app.ready();
  const headers = { "x-session-token": server.sessionToken, host: "127.0.0.1" };
  const pendingIds: string[] = [];
  const browser = local({ now, newId: () => pendingIds.shift() ?? "missing-id" });

  const rng = new SeededRng(seed);
  const runs: Array<{ id: string; gameId: string; rev: number }> = [];
  let compared = 0;

  async function both(method: string, url: string, body?: unknown) {
    const s = await server.app.inject({ method: method as "GET", url, headers, ...(body === undefined ? {} : { payload: body as object }) });
    const fromServer = { status: s.statusCode, body: s.json() };
    if (method === "POST" && url === "/api/runs" && fromServer.status === 200) pendingIds.push(fromServer.body.runId);
    const fromBrowser = await browser.call(method, url, body);
    expect(normalize(fromBrowser.body), `${method} ${url} ${JSON.stringify(body)}`).toEqual(normalize(fromServer.body));
    expect(fromBrowser.status, `${method} ${url}`).toBe(fromServer.status);
    compared++;
    return fromServer;
  }
  const pickRun = () => (runs.length && rng.next() < 0.9 ? rng.pick(runs) : { id: `unknown-${rng.nextInt(0, 9)}`, gameId: "crypt-runner", rev: 0 });

  for (let step = 0; step < 200; step++) {
    const roll = rng.next();
    if (roll < 0.12 && runs.length < 40) {
      const gameId = rng.pick([...GAMES]);
      const body: Record<string, unknown> = { gameId, seed: rng.nextInt(0, 2 ** 31), contentVersion: 1 };
      if (rng.next() < 0.5) body.difficulty = rng.pick(["beginner", "standard", "hard", "nightmare"]);
      if (rng.next() < 0.5) body.costumeId = rng.pick(["vampire", "ghost"]);
      const r = await both("POST", "/api/runs", body);
      if (r.status === 200) runs.push({ id: r.body.runId, gameId, rev: 0 });
    } else if (roll < 0.27) {
      const run = pickRun();
      const expectedRevision = rng.next() < 0.8 ? run.rev : run.rev + 1;
      const r = await both("PUT", `/api/runs/${run.id}/snapshot`, { expectedRevision, schemaVersion: 1, logicalTick: step, phase: "playing", state: { step } });
      if (r.status === 200) run.rev = r.body.revision;
    } else if (roll < 0.35) {
      await both("GET", `/api/runs/latest/${rng.pick([...GAMES, "nope"])}`);
    } else if (roll < 0.55) {
      const run = pickRun();
      const body: Record<string, unknown> = { eventId: `${run.id}:run_failed`, kind: "run_failed", gameId: run.gameId };
      if (rng.next() < 0.7) body.intensity = rng.pick(["off", "mild", "full"]);
      if (rng.next() < 0.2) body.alreadyPresented = true;
      if (rng.next() < 0.05) delete body.gameId;
      await both("POST", `/api/runs/${run.id}/events`, body);
    } else if (roll < 0.68) {
      const run = pickRun();
      const kind = rng.next() < 0.8 ? "disk_complete" : "stage_complete";
      const eventId = rng.next() < 0.9 ? `${run.id}:${kind}` : `${run.id}:run_failed`;
      const body: Record<string, unknown> = { eventId, kind, gameId: run.gameId, score: step };
      if (rng.next() < 0.8) body.fragmentId = `frag-${run.gameId}`;
      if (rng.next() < 0.3) body.scoreMode = "step";
      await both("POST", `/api/runs/${run.id}/events`, body);
    } else if (roll < 0.76) {
      await both("GET", "/api/profile");
    } else if (roll < 0.82) {
      await both("POST", "/api/profile/witness", { beat: rng.pick(["ambient_1", "ambient_3", "ending_seal", "", "x".repeat(61)]) });
    } else if (roll < 0.86) {
      await both("GET", `/api/content/${rng.pick(["persona", "crypt-runner", "odell-lake", "scares", "nope"])}`);
    } else if (roll < 0.88) {
      const story = rng.next() < 0.8;
      const r = await both("POST", "/api/profile/reset", { story, scores: rng.next() < 0.5 });
      if (r.status === 200 && story) runs.length = 0;
    } else {
      t += rng.pick([500, 5_000, 20_000, 31_000, 120_000]);   // across and inside the 30 s cooldown
    }
  }
  await both("GET", "/api/profile");
  await server.app.close();
  return compared;
}

describe("local API parity with server/api/server.ts", () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    it(`gives the server's answer to every request in seeded session ${seed}`, async () => {
      expect(await paritySession(seed)).toBeGreaterThan(150);
    });
  }
});
