/**
 * Loopback Fastify API.
 *
 * Spec section 8:
 *  - Binds to 127.0.0.1, prefers port 4317, falls back to an available port.
 *  - Requires a launcher-issued session token; validates Host and Origin.
 *  - Static game + API share the same origin.
 *  - Credentials never echoed; request bodies/keys excluded from logs.
 */
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import fastifyStatic from "@fastify/static";
import rateLimit from "@fastify/rate-limit";
import { z } from "zod";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { STATUS_CODES } from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { AppConfig, REGION_PATTERN } from "../config.js";
import { openDatabase, resolveDataDir } from "../persistence/db.js";
import { NoSuchRunError, Repo, type ProfileRow } from "../persistence/repo.js";
import { loadAllContent, type LoadedContent } from "../content/loader.js";
import {
  createHauntProfile,
  onRunFailed,
  onDiskCompleted,
  selectScare,
  type HauntProfile,
  type ScareDecision,
} from "../game/haunt.js";
import { requestFlavor, fallbackLine, testConnection } from "../bedrock/adapter.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

function findWebShell(): string {
  let dir = __dirname;
  for (let i = 0; i < 6; i++) {
    const candidate = join(dir, "web-shell", "index.html");
    if (existsSync(candidate)) return join(dir, "web-shell");
    dir = join(dir, "..");
  }
  return join(__dirname, "..", "..", "web-shell");
}

const WEB_SHELL = findWebShell();

/**
 * True when running from a packaged build: the app root (nearest ancestor with
 * package.json) holds the bundled `runtime/` next to `dist/` (tools/package.ts).
 */
export function isPackagedBuild(startDir = __dirname): boolean {
  let dir = startDir;
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, "package.json"))) {
      return existsSync(join(dir, "runtime")) && existsSync(join(dir, "dist"));
    }
    dir = join(dir, "..");
  }
  return false;
}

export interface BuiltServer {
  app: FastifyInstance;
  sessionToken: string;
  config: AppConfig;
}

export interface BuildServerOptions {
  /** Data directory; defaults to resolveDataDir(). */
  dataDir?: string;
  /** Clock for the haunt director and connection-test cooldown. Defaults to Date.now. */
  now?: () => number;
  /** Called by POST /api/app/exit after the response is sent. Defaults to close + process.exit(0). */
  requestExit?: () => void;
}

const API_PATH = /^\/api(\/|$)/i;
const HOST_PATTERN = /^(127\.0\.0\.1|localhost|\[::1\])(?::(\d+))?$/;
const ORIGIN_PATTERN = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::(\d+))?$/;

/** Decoded pathname of a request target, or null if it cannot be decoded. */
function decodedPathname(url: string): string | null {
  const q = url.indexOf("?");
  const raw = q < 0 ? url : url.slice(0, q);
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function tokenMatches(given: unknown, expected: Buffer): boolean {
  if (typeof given !== "string") return false;
  const buf = Buffer.from(given, "utf8");
  if (buf.length !== expected.length) return false;
  return timingSafeEqual(buf, expected);
}

export async function buildServer(options: BuildServerOptions = {}): Promise<BuiltServer> {
  const dataDir = options.dataDir ?? resolveDataDir();
  const db = openDatabase(dataDir);
  const repo = new Repo(db);
  const content: LoadedContent = loadAllContent();
  const config = new AppConfig(dataDir);
  const now = options.now ?? Date.now;

  const sessionToken = randomUUID();
  const sessionTokenBytes = Buffer.from(sessionToken, "utf8");
  const testTokenRoute = process.env.HAUNTED_LAB_E2E === "1" && !isPackagedBuild();

  const app = Fastify({
    logger: process.env.NODE_ENV === "test" ? false : {
      level: "info",
      // Keep request bodies, headers and keys out of logs.
      redact: ["req.headers.authorization", "req.headers.cookie", 'req.headers["x-session-token"]'],
      serializers: {
        req(req) {
          return { method: req.method, url: req.url };
        },
      },
    },
  });

  // Only API calls count toward the limit. Static files (the page, its scripts and
  // styles) are excluded, so reloading the page can never lock the player out.
  // The browser test harness (same gate as the test token route) replays whole
  // journeys far faster than a person can type, so it gets a higher ceiling.
  await app.register(rateLimit, {
    max: testTokenRoute ? 5000 : 240,
    timeWindow: "1 minute",
    allowList: (req) => !API_PATH.test(decodedPathname(req.url) ?? req.url),
  });

  // Close the database with the app (also flushes the WAL).
  app.addHook("onClose", async () => {
    if (db.open) db.close();
  });

  // Log server-side; never send internals to the client. 4xx keep Fastify's shape.
  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, req, reply) => {
    if (err instanceof NoSuchRunError) {
      return reply.code(404).send({ error: "no such run" });
    }
    const status = err.statusCode;
    if (typeof status === "number" && status >= 400 && status < 500) {
      return reply.code(status).send({
        statusCode: status,
        code: err.code,
        error: STATUS_CODES[status] ?? "Error",
        message: err.message,
      });
    }
    req.log.error({ err }, "request failed");
    return reply.code(500).send({ error: "internal error" });
  });

  /** Port the server listens on, or null under inject (not listening). */
  const listeningPort = (): number | null => {
    const addr = app.server.address();
    return addr && typeof addr === "object" ? addr.port : null;
  };

  // Host/Origin + session-token guard for /api routes. Decided from the matched
  // route and the decoded path, never from the raw URL, and denied by default.
  app.addHook("onRequest", async (req, reply) => {
    // Absolute-form ("http://host/api/...") and asterisk-form targets are refused.
    if (!req.url.startsWith("/")) {
      return reply.code(400).send({ error: "bad request target" });
    }
    const route = req.routeOptions.url;
    const path = decodedPathname(req.url);
    if (path === null) return reply.code(400).send({ error: "bad request target" });
    const isApi = (route !== undefined && API_PATH.test(route)) || API_PATH.test(path);
    if (!isApi) return;
    if (route === "/api/health") return; // health is nonsecret

    // Host must be loopback and, when listening, name our port.
    const port = listeningPort();
    const host = HOST_PATTERN.exec(req.headers.host ?? "");
    if (!host || (port !== null && Number(host[2] ?? 80) !== port)) {
      return reply.code(403).send({ error: "bad host" });
    }
    // Origin, when present, must be the same loopback origin.
    const originHeader = req.headers.origin;
    if (originHeader !== undefined) {
      const origin = ORIGIN_PATTERN.exec(originHeader);
      if (!origin || (port !== null && Number(origin[2] ?? 80) !== port)) {
        return reply.code(403).send({ error: "bad origin" });
      }
    }
    // Test harness only: the token route skips the token check, nothing else.
    if (testTokenRoute && route === "/api/test/token") return;
    // Session token required.
    if (!tokenMatches(req.headers["x-session-token"], sessionTokenBytes)) {
      return reply.code(401).send({ error: "unauthorized" });
    }
  });

  // --- In-memory haunt profile, hydrated from DB ---
  const haunt: HauntProfile = createHauntProfile();
  {
    const p = repo.getProfile();
    haunt.hauntLevel = p.hauntLevel;
    haunt.recentScareIds = p.recentScares;
    haunt.completedDisks = new Set(p.fragments);
  }
  // Director state that must survive restarts (cooldown, repeat failures, story beats).
  const director: Director = (() => {
    const p = repo.getProfile();
    return {
      lastFullScareAt: p.lastFullScareAt,
      consecutiveFailures: p.consecutiveFailures,
      witnessed: p.witnessed,
    };
  })();
  const persistHaunt = () => repo.saveProfile(profileRow(haunt, director));

  const requestExit =
    options.requestExit ??
    (() => {
      app.close().finally(() => process.exit(0));
    });

  if (testTokenRoute) {
    console.warn(
      "WARNING: HAUNTED_LAB_E2E=1 - the test-only /api/test/token route is ENABLED. Never use this for play.",
    );
  }

  registerRoutes(app, {
    repo, content, config, haunt, director, persistHaunt, sessionToken, now, requestExit, testTokenRoute,
  });

  // No-cache for the local app so the browser always loads fresh assets.
  app.addHook("onSend", async (req, reply, payload) => {
    if (!req.url.startsWith("/api/")) {
      reply.header("Cache-Control", "no-store, must-revalidate");
    }
    return payload;
  });

  // Static web shell (setup UI + accessible companion), same origin as API.
  await app.register(fastifyStatic, { root: WEB_SHELL, prefix: "/" });

  return { app, sessionToken, config };
}

// --- Route registration ---

const ConfigPostSchema = z.object({
  mode: z.enum(["offline", "live"]).optional(),
  region: z.string().regex(REGION_PATTERN).optional(),
  modelId: z.string().min(1).optional(),
});

const CredentialSchema = z.object({ key: z.string().min(1) });

const RunCreateSchema = z.object({
  gameId: z.enum(["number-crunch", "missing-directory", "crypt-runner", "odell-lake"]),
  seed: z.number().int(),
  contentVersion: z.number().int().positive(),
  costumeId: z.string().optional(),
  difficulty: z.enum(["beginner", "standard", "hard"]).optional(),
});

// Not strict: unknown keys (e.g. a client requestId) are stripped, not rejected.
const SnapshotSchema = z.object({
  expectedRevision: z.number().int().min(0),
  schemaVersion: z.number().int().positive(),
  logicalTick: z.number().int().min(0),
  phase: z.string().min(1),
  state: z.unknown(),
});

/** Client event ids, e.g. "<runId>:run_failed" or "<runId>:disk_complete". */
const EVENT_ID_PATTERN = /^[A-Za-z0-9:._-]{1,120}$/;

const EventSchema = z.object({
  eventId: z.string().regex(EVENT_ID_PATTERN),
  kind: z.enum(["stage_complete", "run_failed", "disk_complete"]),
  payload: z.record(z.string(), z.unknown()).optional(),
  gameId: z.enum(["number-crunch", "missing-directory", "crypt-runner", "odell-lake"]).optional(),
  fragmentId: z.string().optional(),
  score: z.number().int().optional(),
  intensity: z.enum(["off", "mild", "full"]).optional(),
  scoreMode: z.enum(["realtime", "step"]).optional(),
  // run_failed only: the client already presented this loss (a saved run whose
  // ending never reached the server). Record the failure once, choose no scare.
  alreadyPresented: z.boolean().optional(),
});

const FlavorSchema = z.object({
  eventId: z.string().min(1).max(120),
  eventKind: z.string().min(1).max(64).regex(/^[a-z0-9_-]+$/),
  eventSummary: z.string().max(200),
  costumeId: z.string().max(32).nullable().optional(),
  difficulty: z.string().max(32).optional(),
});

const ResetSchema = z.object({
  story: z.boolean().optional(),
  scores: z.boolean().optional(),
});

export interface Director {
  lastFullScareAt: number;
  consecutiveFailures: number;
  witnessed: string[];
}

function profileRow(h: HauntProfile, d: Director): ProfileRow {
  return {
    hauntLevel: h.hauntLevel,
    recentScares: h.recentScareIds,
    fragments: [...h.completedDisks],
    lastFullScareAt: d.lastFullScareAt,
    consecutiveFailures: d.consecutiveFailures,
    witnessed: d.witnessed,
  };
}

/** Minimum gap between player-initiated connection tests. */
const CONNECTION_TEST_COOLDOWN_MS = 10_000;

interface RouteDeps {
  repo: Repo;
  content: LoadedContent;
  config: AppConfig;
  haunt: HauntProfile;
  director: Director;
  persistHaunt: () => void;
  sessionToken: string;
  now: () => number;
  requestExit: () => void;
  testTokenRoute: boolean;
}

function registerRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { repo, content, config, haunt, director, persistHaunt, sessionToken, now, requestExit } = deps;

  app.get("/api/health", async () => ({ status: "ok", schema: "ready", app: "haunted-computer-lab" }));

  // TEST-ONLY: hands the e2e harness the session token so it can drive the UI.
  // Registered only with HAUNTED_LAB_E2E=1 outside a packaged build. Host and
  // Origin checks still apply; only the token check is skipped.
  if (deps.testTokenRoute) {
    app.get("/api/test/token", async () => ({ token: sessionToken }));
  }

  app.get("/api/config", async () => config.toPublic());

  app.post("/api/config", async (req, reply) => {
    const parsed = ConfigPostSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid config" });
    if (parsed.data.mode) config.mode = parsed.data.mode;
    if (parsed.data.region) config.region = parsed.data.region;
    if (parsed.data.modelId) config.modelId = parsed.data.modelId;
    return config.toPublic(); // never echoes credential
  });

  app.post("/api/credentials", async (req, reply) => {
    const parsed = CredentialSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid credential" });
    config.setCredential(parsed.data.key);
    return { credentialAvailable: config.credentialAvailable(), source: config.toPublic().credentialSource };
  });

  app.delete("/api/credentials", async () => {
    config.clearCredential();
    return { credentialAvailable: config.credentialAvailable() };
  });

  // One explicit, player-initiated, potentially billable request. Never automatic.
  // One test in flight at a time, with a cooldown between tests. No retries.
  let testInFlight = false;
  let lastTestFinishedAt: number | null = null;
  app.post("/api/bedrock/test", async (_req, reply) => {
    if (config.mode !== "live") {
      return reply.code(400).send({ ok: false, category: "config", message: "Switch to live mode first. Offline mode makes no requests." });
    }
    if (
      testInFlight ||
      (lastTestFinishedAt !== null && now() - lastTestFinishedAt < CONNECTION_TEST_COOLDOWN_MS)
    ) {
      return {
        ok: false,
        category: "throttled",
        message: "A connection test just ran. Wait ten seconds and try again.",
      };
    }
    testInFlight = true;
    try {
      const result = await testConnection(config);
      // A config error made no request, so it does not start the cooldown.
      if (result.category !== "config") lastTestFinishedAt = now();
      return result; // categories: ok | auth | model_access | region_model | throttled | model_error | service | network | config
    } finally {
      testInFlight = false;
    }
  });

  app.get("/api/profile", async () => ({
    hauntLevel: haunt.hauntLevel,
    fragments: [...haunt.completedDisks],
    sealAvailable: haunt.hauntLevel >= 5,
    witnessed: director.witnessed,
    scores: {
      "number-crunch": repo.topScores("number-crunch", 5),
      "missing-directory": repo.topScores("missing-directory", 5),
      "crypt-runner": repo.topScores("crypt-runner", 5),
      "odell-lake": repo.topScores("odell-lake", 5),
    },
  }));

  // Serves validated, shipped game content to the browser client (token-guarded).
  app.get<{ Params: { gameId: string } }>("/api/content/:gameId", async (req, reply) => {
    switch (req.params.gameId) {
      case "number-crunch":
        return content.numberCrunch;
      case "missing-directory":
        return content.missingDirectory;
      case "crypt-runner":
        return content.cryptRunner;
      case "odell-lake":
        return content.odellLake;
      case "persona":
        return content.persona;
      default:
        return reply.code(404).send({ error: "no such game" });
    }
  });

  app.post("/api/runs", async (req, reply) => {
    const parsed = RunCreateSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid run" });
    const id = randomUUID();
    repo.abandonActive(parsed.data.gameId);
    repo.createRun({
      id,
      gameId: parsed.data.gameId,
      contentVersion: parsed.data.contentVersion,
      seed: parsed.data.seed,
      costumeId: parsed.data.costumeId,
      difficulty: parsed.data.difficulty,
    });
    return { runId: id };
  });

  app.get<{ Params: { gameId: string } }>("/api/runs/latest/:gameId", async (req) => {
    const run = repo.latestActiveRun(req.params.gameId);
    return run ?? { runId: null };
  });

  app.put<{ Params: { id: string } }>("/api/runs/:id/snapshot", async (req, reply) => {
    const parsed = SnapshotSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid snapshot" });
    // An unknown run throws NoSuchRunError, which the error handler maps to 404.
    const result = repo.saveSnapshot({
      runId: req.params.id,
      expectedRevision: parsed.data.expectedRevision,
      schemaVersion: parsed.data.schemaVersion,
      logicalTick: parsed.data.logicalTick,
      phase: parsed.data.phase,
      stateJson: JSON.stringify(parsed.data.state),
    });
    if (!result.ok) return reply.code(409).send({ conflict: true, latestRevision: result.latestRevision });
    return { revision: result.revision };
  });

  app.post<{ Params: { id: string } }>("/api/runs/:id/events", async (req, reply) => {
    const parsed = EventSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid event" });
    const { eventId, kind, payload, gameId, fragmentId, score, scoreMode } = parsed.data;
    if (kind === "run_failed" && !gameId) return reply.code(400).send({ error: "invalid event" });
    const runId = req.params.id;

    // Everything below is one transaction: check, event insert (with the
    // response), run status, score and profile. New haunt/director state is
    // computed on copies and adopted only after the commit succeeds.
    const outcome = repo.transaction(() => {
      const run = repo.getRun(runId);
      if (!run) return { status: 404, body: { error: "no such run" } } as const;

      const existing = repo.getEvent(eventId);
      if (existing) {
        if (existing.runId !== runId || existing.kind !== kind) {
          return { status: 409, body: { error: "event id already used" } } as const;
        }
        // Idempotent: return the committed result without re-applying side effects.
        const committed =
          existing.result !== null && typeof existing.result === "object"
            ? (existing.result as Record<string, unknown>)
            : { kind: existing.kind, hauntLevel: haunt.hauntLevel }; // committed before migration 3
        return { status: 200, body: { ...committed, duplicate: true } } as const;
      }

      if ((kind === "run_failed" || kind === "disk_complete") && run.status !== "active") {
        return { status: 409, body: { error: "run not active" } } as const;
      }

      const nextHaunt: HauntProfile = {
        hauntLevel: haunt.hauntLevel,
        recentScareIds: [...haunt.recentScareIds],
        completedDisks: new Set(haunt.completedDisks),
      };
      const nextDirector: Director = { ...director, witnessed: [...director.witnessed] };

      let scare: ScareDecision | null = null;
      if (kind === "run_failed" && gameId && parsed.data.alreadyPresented) {
        // The loss was already shown on the client: it counts once, with no new
        // scare and no change to the full-scare cooldown clock.
        onRunFailed(nextHaunt);
        nextDirector.consecutiveFailures += 1;
      } else if (kind === "run_failed" && gameId) {
        onRunFailed(nextHaunt);
        nextDirector.consecutiveFailures += 1;
        // Select exactly one scare now, committed before presentation.
        const nowMs = now();
        const since =
          nextDirector.lastFullScareAt === 0 ? 999 : (nowMs - nextDirector.lastFullScareAt) / 1000;
        scare = selectScare(content.scares, nextHaunt, {
          gameId,
          secondsSinceLastFullScare: since,
          repeatedFailures: nextDirector.consecutiveFailures >= 2,
          intensity: parsed.data.intensity ?? "full",
          eventSeed: hashString(eventId),
        });
        if (scare.mode === "full") nextDirector.lastFullScareAt = nowMs;
      } else if (kind === "disk_complete") {
        if (fragmentId) onDiskCompleted(nextHaunt, fragmentId);
        nextDirector.consecutiveFailures = 0;
      }

      const result = {
        kind,
        hauntLevel: nextHaunt.hauntLevel,
        repeatedFailures: nextDirector.consecutiveFailures >= 2,
        scare,
      };
      repo.commitEvent({ eventId, runId, kind, payload: payload ?? {}, result });
      if (kind === "run_failed") repo.setRunStatus(runId, "failed");
      if (kind === "disk_complete") repo.setRunStatus(runId, "complete");
      if ((kind === "disk_complete" || kind === "stage_complete") && typeof score === "number" && gameId) {
        repo.addScore({ runId, gameId, score, mode: scoreMode ?? "realtime" });
      }
      repo.saveProfile(profileRow(nextHaunt, nextDirector));
      return {
        status: 200,
        body: { duplicate: false, ...result },
        next: { haunt: nextHaunt, director: nextDirector },
      } as const;
    });

    const next = "next" in outcome ? outcome.next : undefined;
    if (next) {
      // Committed: adopt the new state in place (routes share these objects).
      haunt.hauntLevel = next.haunt.hauntLevel;
      haunt.recentScareIds = next.haunt.recentScareIds;
      haunt.completedDisks = next.haunt.completedDisks;
      Object.assign(director, next.director);
    }
    return reply.code(outcome.status).send(outcome.body);
  });

  app.post("/api/flavor", { bodyLimit: 4096 }, async (req, reply) => {
    const parsed = FlavorSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid flavor request" });

    // fallbackLine is total: it never throws for any event kind.
    const fallback = fallbackLine(content.persona, parsed.data.eventKind, parsed.data.eventId);

    if (!config.canSpendRequest()) {
      return { ...fallback, source: "fallback" };
    }
    try {
      const recentLines = repo.recentFlavor(6);
      const out = await requestFlavor(config, content.persona, {
        eventId: parsed.data.eventId,
        eventKind: parsed.data.eventKind,
        costumeId: parsed.data.costumeId ?? null,
        difficulty: parsed.data.difficulty ?? "standard",
        hauntLevel: haunt.hauntLevel,
        recentLines,
        eventSummary: parsed.data.eventSummary,
      });
      repo.addFlavorEvent({ eventId: out.eventId, line: out.line, tone: out.tone });
      return { ...out, source: "bedrock" };
    } catch {
      // Any failure -> authored fallback, playability preserved.
      return { ...fallback, source: "fallback" };
    }
  });

  // Records that the player saw a story beat (ending, ambient event). Idempotent.
  app.post("/api/profile/witness", async (req, reply) => {
    const parsed = z.object({ beat: z.string().min(1).max(60) }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid beat" });
    if (!director.witnessed.includes(parsed.data.beat)) {
      director.witnessed.push(parsed.data.beat);
      persistHaunt();
    }
    return { witnessed: director.witnessed };
  });

  app.post("/api/profile/reset", async (req, reply) => {
    const parsed = ResetSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid reset" });
    repo.resetProfile({ story: parsed.data.story, scores: parsed.data.scores });
    if (parsed.data.story) {
      haunt.hauntLevel = 0;
      haunt.recentScareIds = [];
      haunt.completedDisks = new Set();
      director.lastFullScareAt = 0;
      director.consecutiveFailures = 0;
      director.witnessed = [];
    }
    return { ok: true };
  });

  app.post("/api/app/exit", async (_req, reply) => {
    reply.send({ ok: true });
    // Give the response a tick to flush, then shut down gracefully.
    setTimeout(requestExit, 100);
  });
}

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export type { FastifyRequest };
