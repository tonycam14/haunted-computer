// local-api.js - the browser build's stand-in for the loopback server.
//
// The GitHub Pages build has no backend, so core.js sends every /api call here
// instead of to fetch. It answers the same paths with the same status codes and
// response shapes as server/api/server.ts and keeps the same rules: a failed run
// commits once and gets exactly one scare, a repeated event id returns the
// committed result without applying it again, and snapshot saves use
// optimistic concurrency (expectedRevision). tests/local-api.test.ts sends the
// same requests here and to the real server and compares every answer.
//
// State is one JSON document in the player's browser storage (STORE_KEY). If
// storage is blocked or full, play continues and progress lasts for this tab.
// There is no Bedrock here: the live-flavor routes answer 400.
//
// Pure: storage, clock, id source and content loader are injected. No DOM.
import { onRunFailed, onDiskCompleted, selectScare } from "./haunt-core.js";

export const STORE_KEY = "hollow2.lab.v1";
export const GAME_IDS = ["number-crunch", "missing-directory", "crypt-runner", "odell-lake"];
/** Content served by GET /api/content/:id. The scare catalog is internal, as on the server. */
export const PUBLIC_CONTENT_IDS = [...GAME_IDS, "persona"];
/** Every content file the browser build ships (tools/build-pages.ts writes these). */
export const CONTENT_FILES = [...PUBLIC_CONTENT_IDS, "scares"];
/** Finished runs kept, with their events, so a late retry still replays its result. */
export const KEEP_FINISHED_RUNS = 50;
/** Scores kept per game. The profile shows the top 5. */
export const KEEP_SCORES_PER_GAME = 20;

const DIFFICULTIES = ["beginner", "standard", "hard"];
const INTENSITIES = ["off", "mild", "full"];
const SCORE_MODES = ["realtime", "step"];
const EVENT_KINDS = ["stage_complete", "run_failed", "disk_complete"];
const RUN_STATUSES = ["active", "failed", "complete", "abandoned"];
const EVENT_ID_PATTERN = /^[A-Za-z0-9:._-]{1,120}$/;
const NOT_IN_BROWSER = new Set([
  "POST /api/config", "POST /api/credentials", "DELETE /api/credentials", "POST /api/bedrock/test", "POST /api/flavor",
]);

const isInt = Number.isSafeInteger;
const isStr = (v) => typeof v === "string";
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const strList = (v) => (Array.isArray(v) ? v.filter(isStr) : []);
const json = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const reply = (status, body) => ({ status, body });
const ok = (body) => reply(200, body);
const bad = (error) => reply(400, { error });

/** FNV-1a, the same event-id hash the server seeds scare selection with. */
export function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** A random v4 UUID (run ids), from the platform's CSPRNG. */
export function randomId() {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  const b = globalThis.crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function freshProfile() {
  return { hauntLevel: 0, recentScares: [], fragments: [], lastFullScareAt: 0, consecutiveFailures: 0, witnessed: [] };
}

function freshState() {
  return { v: 1, seq: 0, profile: freshProfile(), runs: {}, events: {}, scores: [] };
}

/** Stored data is untrusted (anyone can edit their own storage): keep only well-formed parts. */
export function sanitizeState(raw) {
  const s = freshState();
  if (!isObj(raw) || raw.v !== 1) return s;
  if (isInt(raw.seq) && raw.seq >= 0) s.seq = raw.seq;
  const p = isObj(raw.profile) ? raw.profile : {};
  s.profile = {
    hauntLevel: isInt(p.hauntLevel) ? Math.min(5, Math.max(0, p.hauntLevel)) : 0,
    recentScares: strList(p.recentScares).slice(0, 4),
    fragments: [...new Set(strList(p.fragments))],
    lastFullScareAt: Number.isFinite(p.lastFullScareAt) && p.lastFullScareAt >= 0 ? p.lastFullScareAt : 0,
    consecutiveFailures: isInt(p.consecutiveFailures) && p.consecutiveFailures >= 0 ? p.consecutiveFailures : 0,
    witnessed: [...new Set(strList(p.witnessed))],
  };
  for (const [id, r] of Object.entries(isObj(raw.runs) ? raw.runs : {})) {
    if (!isObj(r) || !GAME_IDS.includes(r.gameId) || !RUN_STATUSES.includes(r.status)) continue;
    if (!isInt(r.seed) || !isInt(r.revision) || r.revision < 0 || !isInt(r.touched)) continue;
    const snap = isObj(r.snapshot) && isStr(r.snapshot.phase) ? r.snapshot : null;
    s.runs[id] = {
      gameId: r.gameId,
      seed: r.seed,
      contentVersion: isInt(r.contentVersion) ? r.contentVersion : 1,
      costumeId: isStr(r.costumeId) ? r.costumeId : null,
      difficulty: DIFFICULTIES.includes(r.difficulty) ? r.difficulty : "standard",
      status: r.status,
      revision: r.revision,
      touched: r.touched,
      snapshot: snap && {
        schemaVersion: isInt(snap.schemaVersion) ? snap.schemaVersion : 1,
        logicalTick: isInt(snap.logicalTick) ? snap.logicalTick : 0,
        phase: snap.phase,
        state: snap.state ?? null,
      },
    };
  }
  for (const [id, e] of Object.entries(isObj(raw.events) ? raw.events : {})) {
    if (isObj(e) && isStr(e.runId) && EVENT_KINDS.includes(e.kind) && isObj(e.result) && s.runs[e.runId]) {
      s.events[id] = { runId: e.runId, kind: e.kind, result: e.result };
    }
  }
  if (Array.isArray(raw.scores)) {
    for (const sc of raw.scores) {
      if (isObj(sc) && GAME_IDS.includes(sc.gameId) && isInt(sc.score) && SCORE_MODES.includes(sc.mode) && isStr(sc.createdAt)) {
        s.scores.push({ gameId: sc.gameId, score: sc.score, mode: sc.mode, createdAt: sc.createdAt });
      }
    }
  }
  return s;
}

/** Bounds what one browser keeps: old finished runs (and their events) and low scores go. */
function prune(st) {
  const finished = Object.entries(st.runs)
    .filter(([, r]) => r.status !== "active")
    .sort((a, b) => b[1].touched - a[1].touched);
  for (const [, r] of finished) r.snapshot = null;   // only active runs can be resumed
  for (const [id] of finished.slice(KEEP_FINISHED_RUNS)) delete st.runs[id];
  for (const [id, e] of Object.entries(st.events)) if (!st.runs[e.runId]) delete st.events[id];
  const kept = [];
  for (const g of GAME_IDS) {
    kept.push(...st.scores.filter((s) => s.gameId === g).sort((a, b) => b.score - a.score).slice(0, KEEP_SCORES_PER_GAME));
  }
  st.scores = kept;
}

// --- request validation (mirrors the zod schemas in server/api/server.ts) ---

function parseRun(b) {
  if (!isObj(b) || !GAME_IDS.includes(b.gameId) || !isInt(b.seed)) return null;
  if (!isInt(b.contentVersion) || b.contentVersion <= 0) return null;
  if (b.costumeId !== undefined && !isStr(b.costumeId)) return null;
  if (b.difficulty !== undefined && !DIFFICULTIES.includes(b.difficulty)) return null;
  return b;
}

function parseSnapshot(b) {
  if (!isObj(b)) return null;
  if (!isInt(b.expectedRevision) || b.expectedRevision < 0) return null;
  if (!isInt(b.schemaVersion) || b.schemaVersion <= 0) return null;
  if (!isInt(b.logicalTick) || b.logicalTick < 0) return null;
  if (!isStr(b.phase) || b.phase.length < 1) return null;
  return b;
}

function parseEvent(b) {
  if (!isObj(b) || !isStr(b.eventId) || !EVENT_ID_PATTERN.test(b.eventId)) return null;
  if (!EVENT_KINDS.includes(b.kind)) return null;
  if (b.payload !== undefined && !isObj(b.payload)) return null;
  if (b.gameId !== undefined && !GAME_IDS.includes(b.gameId)) return null;
  if (b.fragmentId !== undefined && !isStr(b.fragmentId)) return null;
  if (b.score !== undefined && !isInt(b.score)) return null;
  if (b.intensity !== undefined && !INTENSITIES.includes(b.intensity)) return null;
  if (b.scoreMode !== undefined && !SCORE_MODES.includes(b.scoreMode)) return null;
  if (b.alreadyPresented !== undefined && typeof b.alreadyPresented !== "boolean") return null;
  return b;
}

function parseFlag(b, key) {
  return b[key] === undefined || typeof b[key] === "boolean";
}

/**
 * @param {{
 *   storage: { getItem(k: string): string | null, setItem(k: string, v: string): void } | null,
 *   loadContent: (id: string) => Promise<unknown>,
 *   now?: () => number,
 *   newId?: () => string,
 * }} deps
 */
export function createLocalApi({ storage, loadContent, now = Date.now, newId = randomId }) {
  let persistent = !!storage;
  let memory = null;              // the last state written; used once storage fails
  const contentCache = new Map();

  function read() {
    if (persistent) {
      try {
        const raw = storage.getItem(STORE_KEY);
        if (raw === null) return freshState();
        try { return sanitizeState(JSON.parse(raw)); } catch { return freshState(); }
      } catch { persistent = false; }
    }
    return memory ? json(memory) : freshState();
  }

  function write(st) {
    prune(st);
    memory = json(st);
    if (!persistent) return;
    try { storage.setItem(STORE_KEY, JSON.stringify(st)); } catch { persistent = false; }
  }

  function content(id) {
    let p = contentCache.get(id);
    if (!p) {
      p = Promise.resolve().then(() => loadContent(id));
      p.catch(() => { if (contentCache.get(id) === p) contentCache.delete(id); });   // a failed load may be retried
      contentCache.set(id, p);
    }
    return p;
  }

  function publicConfig() {
    read();                                         // finds out whether storage works
    return {
      mode: "offline",
      region: null,
      modelId: null,
      credentialAvailable: false,
      credentialSource: "none",
      dataDir: persistent ? "this browser's local storage" : "this tab only (browser storage is blocked or full)",
      modelRequestBudget: 0,
    };
  }

  function profileView(st) {
    const top = (g) => st.scores
      .filter((s) => s.gameId === g)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map(({ score, mode, createdAt }) => ({ score, mode, createdAt }));
    return {
      hauntLevel: st.profile.hauntLevel,
      fragments: st.profile.fragments,
      sealAvailable: st.profile.hauntLevel >= 5,
      witnessed: st.profile.witnessed,
      scores: Object.fromEntries(GAME_IDS.map((g) => [g, top(g)])),
    };
  }

  function createRun(body) {
    const b = parseRun(body);
    if (!b) return bad("invalid run");
    const st = read();
    const id = newId();
    for (const r of Object.values(st.runs)) {
      if (r.gameId === b.gameId && r.status === "active") { r.status = "abandoned"; r.touched = ++st.seq; }
    }
    st.runs[id] = {
      gameId: b.gameId, seed: b.seed, contentVersion: b.contentVersion,
      costumeId: b.costumeId ?? null, difficulty: b.difficulty ?? "standard",
      status: "active", revision: 0, touched: ++st.seq, snapshot: null,
    };
    write(st);
    content("scares").catch(() => {});             // warm the catalog before a loss needs it
    return ok({ runId: id });
  }

  function latestRun(gameId) {
    const st = read();
    let best = null;
    for (const [id, r] of Object.entries(st.runs)) {
      if (r.gameId !== gameId || r.status !== "active" || !r.snapshot) continue;
      if (!best || r.touched > best.r.touched) best = { id, r };
    }
    if (!best) return ok({ runId: null });
    const { id, r } = best;
    return ok({ runId: id, revision: r.revision, seed: r.seed, costumeId: r.costumeId, difficulty: r.difficulty, state: r.snapshot.state });
  }

  function putSnapshot(runId, body) {
    const b = parseSnapshot(body);
    if (!b) return bad("invalid snapshot");
    const st = read();
    const run = st.runs[runId];
    if (!run) return reply(404, { error: "no such run" });
    if (run.revision !== b.expectedRevision) return reply(409, { conflict: true, latestRevision: run.revision });
    run.revision += 1;
    run.touched = ++st.seq;
    run.snapshot = { schemaVersion: b.schemaVersion, logicalTick: b.logicalTick, phase: b.phase, state: b.state ?? null };
    write(st);
    return ok({ revision: run.revision });
  }

  async function postEvent(runId, body) {
    const p = parseEvent(body);
    if (!p) return bad("invalid event");
    if (p.kind === "run_failed" && !p.gameId) return bad("invalid event");
    // The only await comes first, so the check-and-commit below runs without a
    // break and two calls in this tab cannot interleave inside it.
    let catalog = null;
    if (p.kind === "run_failed" && !p.alreadyPresented) {
      try { catalog = await content("scares"); } catch { return reply(503, { error: "content unavailable" }); }
    }

    const st = read();
    const run = st.runs[runId];
    if (!run) return reply(404, { error: "no such run" });
    const existing = st.events[p.eventId];
    if (existing) {
      if (existing.runId !== runId || existing.kind !== p.kind) return reply(409, { error: "event id already used" });
      // Idempotent: return the committed result without re-applying side effects.
      return ok({ ...existing.result, duplicate: true });
    }
    if ((p.kind === "run_failed" || p.kind === "disk_complete") && run.status !== "active") {
      return reply(409, { error: "run not active" });
    }

    const prof = st.profile;
    const haunt = {
      hauntLevel: prof.hauntLevel,
      recentScareIds: [...prof.recentScares],
      completedDisks: new Set(prof.fragments),
    };
    const director = { lastFullScareAt: prof.lastFullScareAt, consecutiveFailures: prof.consecutiveFailures };

    let scare = null;
    if (p.kind === "run_failed" && p.alreadyPresented) {
      // The loss was already shown: it counts once, with no new scare and no
      // change to the full-scare cooldown clock.
      onRunFailed(haunt);
      director.consecutiveFailures += 1;
    } else if (p.kind === "run_failed") {
      onRunFailed(haunt);
      director.consecutiveFailures += 1;
      const nowMs = now();
      const since = director.lastFullScareAt === 0 ? 999 : (nowMs - director.lastFullScareAt) / 1000;
      scare = selectScare(catalog, haunt, {
        gameId: p.gameId,
        secondsSinceLastFullScare: since,
        repeatedFailures: director.consecutiveFailures >= 2,
        intensity: p.intensity ?? "full",
        eventSeed: hashString(p.eventId),
      });
      if (scare.mode === "full") director.lastFullScareAt = nowMs;
    } else if (p.kind === "disk_complete") {
      if (p.fragmentId) onDiskCompleted(haunt, p.fragmentId);
      director.consecutiveFailures = 0;
    }

    const result = {
      kind: p.kind,
      hauntLevel: haunt.hauntLevel,
      repeatedFailures: director.consecutiveFailures >= 2,
      scare,
    };
    st.events[p.eventId] = { runId, kind: p.kind, result };
    if (p.kind === "run_failed") { run.status = "failed"; run.touched = ++st.seq; }
    if (p.kind === "disk_complete") { run.status = "complete"; run.touched = ++st.seq; }
    if ((p.kind === "disk_complete" || p.kind === "stage_complete") && isInt(p.score) && p.gameId) {
      st.scores.push({ gameId: p.gameId, score: p.score, mode: p.scoreMode ?? "realtime", createdAt: new Date(now()).toISOString() });
    }
    st.profile = {
      hauntLevel: haunt.hauntLevel,
      recentScares: haunt.recentScareIds,
      fragments: [...haunt.completedDisks],
      lastFullScareAt: director.lastFullScareAt,
      consecutiveFailures: director.consecutiveFailures,
      witnessed: prof.witnessed,
    };
    write(st);
    return ok({ duplicate: false, ...result });
  }

  function witness(body) {
    if (!isObj(body) || !isStr(body.beat) || body.beat.length < 1 || body.beat.length > 60) return bad("invalid beat");
    const st = read();
    if (!st.profile.witnessed.includes(body.beat)) {
      st.profile.witnessed.push(body.beat);
      write(st);
    }
    return ok({ witnessed: st.profile.witnessed });
  }

  function reset(body) {
    if (!isObj(body) || !parseFlag(body, "story") || !parseFlag(body, "scores")) return bad("invalid reset");
    const st = read();
    if (body.story) { st.profile = freshProfile(); st.runs = {}; st.events = {}; }
    if (body.scores) st.scores = [];
    write(st);
    return ok({ ok: true });
  }

  async function route(method, path, body) {
    const key = `${method} ${path}`;
    if (key === "GET /api/health") return ok({ status: "ok", schema: "ready", app: "haunted-computer-lab" });
    if (key === "GET /api/config") return ok(publicConfig());
    if (NOT_IN_BROWSER.has(key)) return bad("not available in the browser version");
    if (key === "GET /api/profile") return ok(profileView(read()));
    if (key === "POST /api/runs") return createRun(body);
    if (key === "POST /api/profile/witness") return witness(body);
    if (key === "POST /api/profile/reset") return reset(body);
    if (key === "POST /api/app/exit") return ok({ ok: true });
    let m;
    if (method === "GET" && (m = /^\/api\/content\/([^/]+)$/.exec(path))) {
      if (!PUBLIC_CONTENT_IDS.includes(m[1])) return reply(404, { error: "no such game" });
      try { return ok(await content(m[1])); } catch { return reply(503, { error: "content unavailable" }); }
    }
    if (method === "GET" && (m = /^\/api\/runs\/latest\/([^/]+)$/.exec(path))) return latestRun(m[1]);
    if (method === "PUT" && (m = /^\/api\/runs\/([^/]+)\/snapshot$/.exec(path))) return putSnapshot(m[1], body);
    if (method === "POST" && (m = /^\/api\/runs\/([^/]+)\/events$/.exec(path))) return postEvent(m[1], body);
    return reply(404, { error: "not found" });
  }

  /**
   * Answers one API call the way the server would. The body is the request's
   * JSON text; the response body is a fresh JSON copy, as if it crossed a network.
   * @param {string} method
   * @param {string} url
   * @param {string} [bodyText]
   * @returns {Promise<{ status: number, body: any }>}
   */
  async function request(method, url, bodyText) {
    const q = url.indexOf("?");
    let path;
    try { path = decodeURIComponent(q < 0 ? url : url.slice(0, q)); } catch { return bad("bad request target"); }
    let body;
    if (bodyText !== undefined && bodyText !== null && bodyText !== "") {
      try { body = JSON.parse(String(bodyText)); } catch { return bad("invalid JSON body"); }
    }
    try {
      const res = await route(String(method || "GET").toUpperCase(), path, body);
      return { status: res.status, body: json(res.body) };
    } catch {
      return reply(500, { error: "internal error" });
    }
  }

  return { request, isPersistent: () => persistent };
}
