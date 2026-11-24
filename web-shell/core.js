// Shared client core: session token, API calls, settings, run persistence.
// Settings are NON-SECRET preferences only. API keys never touch browser storage.

// `ended` turns true on the first 401: the token is gone and will not come back.
export const session = { token: null, mode: "offline", dataDir: "(unknown)", ended: false };

export function bootstrapToken() {
  const params = new URLSearchParams(location.hash.slice(1));
  const token = params.get("token");
  if (token) {
    session.token = token;
    history.replaceState(null, "", location.pathname + location.search);
  }
}

// Every call has a deadline so a stalled backend can never freeze a game.
// `timeoutMs` (default 5 s) combines with any caller-provided `signal`.
export const API_TIMEOUT_MS = 5000;
function deadline(ms, signal) {
  if (typeof AbortSignal === "undefined" || typeof AbortSignal.timeout !== "function") return signal;
  const timer = AbortSignal.timeout(ms);
  if (!signal) return timer;
  return typeof AbortSignal.any === "function" ? AbortSignal.any([signal, timer]) : signal;
}

// A 401 means this page's session token is gone (a reload scrubs it, or the
// server restarted). It is not "offline", so callers can tell the player.
export const isSessionEnded = (err) => !!err && err.sessionEnded === true;

/**
 * @param {string} path
 * @param {RequestInit & { timeoutMs?: number }} [options]
 */
export async function api(path, options = {}) {
  const { timeoutMs = API_TIMEOUT_MS, signal, ...rest } = options;
  const headers = { "Content-Type": "application/json", ...(rest.headers || {}) };
  if (session.token) headers["x-session-token"] = session.token;
  const res = await fetch(path, { ...rest, headers, signal: deadline(timeoutMs, signal) });
  if (!res.ok) {
    const err = /** @type {Error & { status?: number, sessionEnded?: boolean, body?: unknown }} */ (new Error(`${path} -> ${res.status}`));
    err.status = res.status;
    if (res.status === 401) { err.sessionEnded = true; session.ended = true; }
    try { err.body = await res.json(); } catch { /* ignore */ }
    throw err;
  }
  return res.json();
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- settings ----------
const KEY = "hollow2.settings.v1";
const DEFAULTS = {
  volume: 0.6, effects: 1, music: 0.5, muted: false,
  intensity: "full",            // off | mild | full
  reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  crt: true, highContrast: false, readable: false,
  difficulty: "standard",       // beginner | standard | hard
  costume: "vampire",
  onboarded: false,
};
export const settings = (() => {
  let s;
  try { s = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || "{}") }; }
  catch { s = { ...DEFAULTS }; }
  // Stored levels are untrusted: a bad value must never become a volume spike.
  for (const k of ["volume", "effects", "music"]) {
    const n = Number(s[k]);
    s[k] = Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : DEFAULTS[k];
  }
  return s;
})();
export function saveSettings() {
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* storage blocked */ }
  applyVisualSettings();
}
export function applyVisualSettings() {
  const screen = document.getElementById("screen");
  if (!screen) return;
  screen.classList.toggle("no-crt", !settings.crt);
  document.body.classList.toggle("high-contrast", !!settings.highContrast);
  document.body.classList.toggle("readable", !!settings.readable);
  document.body.classList.toggle("reduced-motion", !!settings.reducedMotion);
}

// ---------- runs, snapshots, events ----------
const runs = new Map(); // runId -> { rev, lastSaveAt }
export const SAVE_MIN_GAP_MS = 5000;

// `contentVersion` is the version of the content object the game started with
// (1 where a game has no client-side content).
export async function newRun(gameId, seed, costumeId, difficulty = "standard", contentVersion = 1) {
  const cv = Number.isInteger(contentVersion) && contentVersion > 0 ? contentVersion : 1;
  try {
    const r = await api("/api/runs", {
      method: "POST",
      body: JSON.stringify({ gameId, seed, contentVersion: cv, costumeId, difficulty }),
    });
    runs.set(r.runId, { rev: 0, lastSaveAt: 0 });
    return r.runId;
  } catch {
    return `offline-${Date.now()}`;
  }
}

export function adoptRun(runId, revision) {
  runs.set(runId, { rev: revision, lastSaveAt: 0 });
}

// Debounced to at most once per 5 s unless `force` (stage change, pause, end).
export async function saveSnapshot(runId, state, phase, logicalTick, force = false) {
  const r = runs.get(runId);
  if (!r) return;
  const nowMs = Date.now();
  if (!force && nowMs - r.lastSaveAt < SAVE_MIN_GAP_MS) return;
  r.lastSaveAt = nowMs;
  const body = { requestId: `${runId}-${nowMs}`, expectedRevision: r.rev, schemaVersion: 1, logicalTick, phase, state };
  try {
    const res = await api(`/api/runs/${runId}/snapshot`, { method: "PUT", body: JSON.stringify(body) });
    r.rev = res.revision;
  } catch (e) {
    if (e.status === 409 && e.body) {
      r.rev = e.body.latestRevision;
      try {
        const res = await api(`/api/runs/${runId}/snapshot`, {
          method: "PUT", body: JSON.stringify({ ...body, expectedRevision: r.rev }),
        });
        r.rev = res.revision;
      } catch { /* give up quietly; gameplay never depends on saves */ }
    }
  }
}

export async function loadResumable(gameId) {
  try {
    const r = await api(`/api/runs/latest/${gameId}`);
    return r && r.runId ? r : null;
  } catch { return null; }
}

// Event ids are derived from the run, so a repeated commit (retry, resume) is the
// same event: the server replays the originally chosen scare instead of applying
// a second penalty. Any non-2xx (409 run not active, 404 unknown run) or network
// error falls back to the quiet knock.
// Commit a failure ONCE and get the single scare chosen by the haunt director.
// `alreadyPresented`: the loss was already shown (a saved run whose ending never
// reached the server). The server records it once and chooses no scare.
export async function commitFailure(runId, gameId, { alreadyPresented = false } = {}) {
  const eventId = `${runId}:run_failed`;
  try {
    const res = await api(`/api/runs/${runId}/events`, {
      method: "POST",
      body: JSON.stringify({ eventId, kind: "run_failed", gameId, intensity: settings.intensity, ...(alreadyPresented ? { alreadyPresented } : {}) }),
    });
    return { eventId, scare: res.scare, hauntLevel: res.hauntLevel, repeated: !!res.repeatedFailures };
  } catch {
    return { eventId, scare: { scareId: "disk_knock", mode: "quiet", durationMs: 1500, presentation: "Label change only." }, hauntLevel: null };
  }
}

export async function commitComplete(runId, gameId, fragmentId, score, scoreMode = "realtime") {
  try {
    await api(`/api/runs/${runId}/events`, {
      method: "POST",
      body: JSON.stringify({ eventId: `${runId}:disk_complete`, kind: "disk_complete", gameId, fragmentId, score, scoreMode }),
    });
  } catch { /* offline: progress still shown locally */ }
}

// Optional AI flavor with a hard 4 s deadline. Always resolves; null => use authored text.
export async function requestFlavor(eventId, eventKind, summary) {
  if (session.mode !== "live") return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 4000);
  try {
    const res = await fetch("/api/flavor", {
      method: "POST", signal: ctl.signal,
      headers: { "Content-Type": "application/json", "x-session-token": session.token },
      body: JSON.stringify({ eventId, eventKind, eventSummary: summary, costumeId: settings.costume, difficulty: settings.difficulty }),
    });
    if (!res.ok) return null;
    const out = await res.json();
    return out && out.eventId === eventId ? out : null;
  } catch { return null; }
  finally { clearTimeout(timer); }
}
