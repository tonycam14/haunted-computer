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
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { AppConfig } from "../config.js";
import { openDatabase, resolveDataDir } from "../persistence/db.js";
import { Repo } from "../persistence/repo.js";
import { loadAllContent, type LoadedContent } from "../content/loader.js";
import {
  createHauntProfile,
  onRunFailed,
  onDiskCompleted,
  selectScare,
  type HauntProfile,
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

export interface BuiltServer {
  app: FastifyInstance;
  sessionToken: string;
  config: AppConfig;
}

export async function buildServer(): Promise<BuiltServer> {
  const dataDir = resolveDataDir();
  const db = openDatabase(dataDir);
  const repo = new Repo(db);
  const content: LoadedContent = loadAllContent();
  const config = new AppConfig(dataDir);

  const sessionToken = randomUUID();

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

  await app.register(rateLimit, { max: 240, timeWindow: "1 minute" });

  // Host/Origin + session-token guard for /api routes.
  app.addHook("onRequest", async (req, reply) => {
    if (!req.url.startsWith("/api/")) return;
    if (req.url === "/api/health") return; // health is nonsecret
    if (process.env.HAUNTED_LAB_E2E === "1" && req.url === "/api/test/token") return; // test harness only

    // Host must be loopback.
    const host = req.headers.host ?? "";
    if (!/^127\.0\.0\.1(:\d+)?$/.test(host) && !/^localhost(:\d+)?$/.test(host)) {
      reply.code(403).send({ error: "bad host" });
      return;
    }
    // Origin, when present, must be same loopback origin.
    const origin = req.headers.origin;
    if (origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) {
      reply.code(403).send({ error: "bad origin" });
      return;
    }
    // Session token required.
    const token = req.headers["x-session-token"];
    if (token !== sessionToken) {
      reply.code(401).send({ error: "unauthorized" });
      return;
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
  const persistHaunt = () =>
    repo.saveProfile({
      hauntLevel: haunt.hauntLevel,
      recentScares: haunt.recentScareIds,
      fragments: [...haunt.completedDisks],
      lastFullScareAt: director.lastFullScareAt,
      consecutiveFailures: director.consecutiveFailures,
      witnessed: director.witnessed,
    });

  registerRoutes(app, { repo, content, config, haunt, director, persistHaunt, sessionToken });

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
  region: z.string().min(1).optional(),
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

const SnapshotSchema = z.object({
  requestId: z.string().min(1),
  expectedRevision: z.number().int().min(0),
  schemaVersion: z.number().int().positive(),
  logicalTick: z.number().int().min(0),
  phase: z.string().min(1),
  state: z.unknown(),
});

const EventSchema = z.object({
  eventId: z.string().min(1),
  kind: z.enum(["stage_complete", "run_failed", "disk_complete"]),
  payload: z.record(z.string(), z.unknown()).optional(),
  gameId: z.enum(["number-crunch", "missing-directory", "crypt-runner", "odell-lake"]).optional(),
  fragmentId: z.string().optional(),
  score: z.number().int().optional(),
  intensity: z.enum(["off", "mild", "full"]).optional(),
  scoreMode: z.enum(["realtime", "step"]).optional(),
});

const FlavorSchema = z.object({
  eventId: z.string().min(1),
  eventKind: z.string().min(1),
  eventSummary: z.string().max(200),
  costumeId: z.string().nullable().optional(),
  difficulty: z.string().optional(),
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

interface RouteDeps {
  repo: Repo;
  content: LoadedContent;
  config: AppConfig;
  haunt: HauntProfile;
  director: Director;
  persistHaunt: () => void;
  sessionToken: string;
}

function registerRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { repo, content, config, haunt, director, persistHaunt, sessionToken } = deps;

  app.get("/api/health", async () => ({ status: "ok", schema: "ready", app: "haunted-computer-lab" }));

  // TEST-ONLY: hands the e2e harness the session token so it can drive the UI.
  // Guarded by an env flag that production launches never set.
  if (process.env.HAUNTED_LAB_E2E === "1") {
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
  app.post("/api/bedrock/test", async (_req, reply) => {
    if (config.mode !== "live") {
      return reply.code(400).send({ ok: false, category: "config", message: "Switch to live mode first. Offline mode makes no requests." });
    }
    const result = await testConnection(config);
    return result; // categories: ok | auth | model_access | region_model | throttled | model_error | service | network | config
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

  app.get<{ Params: { gameId: string } }>("/api/runs/latest/:gameId", async (req, reply) => {
    const run = repo.latestActiveRun(req.params.gameId);
    void reply;
    return run ?? { runId: null };
  });

  app.put<{ Params: { id: string } }>("/api/runs/:id/snapshot", async (req, reply) => {
    const parsed = SnapshotSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid snapshot" });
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

    const commit = repo.commitEvent({ eventId, runId: req.params.id, kind, payload: payload ?? {} });
    if (commit.duplicate) {
      // Idempotent: return the committed result without re-applying side effects.
      return { duplicate: true, kind: commit.kind, hauntLevel: haunt.hauntLevel };
    }

    // Apply side effects exactly once.
    if (kind === "run_failed") {
      onRunFailed(haunt);
      director.consecutiveFailures += 1;
      repo.setRunStatus(req.params.id, "failed");
    } else if (kind === "disk_complete" && fragmentId) {
      onDiskCompleted(haunt, fragmentId);
      director.consecutiveFailures = 0;
      repo.setRunStatus(req.params.id, "complete");
      if (typeof score === "number" && gameId) {
        repo.addScore({ runId: req.params.id, gameId, score, mode: scoreMode ?? "realtime" });
      }
    } else if (kind === "stage_complete" && typeof score === "number" && gameId) {
      repo.addScore({ runId: req.params.id, gameId, score, mode: scoreMode ?? "realtime" });
    }
    persistHaunt();

    // For a failure, select exactly one scare now (committed before presentation).
    let scare = null;
    if (kind === "run_failed" && gameId) {
      const seed = hashString(eventId);
      const nowMs = Date.now();
      const since = director.lastFullScareAt === 0 ? 999 : (nowMs - director.lastFullScareAt) / 1000;
      scare = selectScare(deps.content.scares, haunt, {
        gameId,
        secondsSinceLastFullScare: since,
        repeatedFailures: director.consecutiveFailures >= 2,
        intensity: parsed.data.intensity ?? "full",
        eventSeed: seed,
      });
      if (scare.mode === "full") director.lastFullScareAt = nowMs;
      persistHaunt(); // selection may have updated recentScareIds and the cooldown clock
    }

    return {
      duplicate: false,
      kind,
      hauntLevel: haunt.hauntLevel,
      repeatedFailures: director.consecutiveFailures >= 2,
      scare,
    };
  });

  app.post("/api/flavor", async (req, reply) => {
    const parsed = FlavorSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid flavor request" });

    const recentLines = repo.recentFlavor(6);
    const fallback = fallbackLine(content.persona, parsed.data.eventKind, parsed.data.eventId);

    if (!config.canSpendRequest()) {
      return { ...fallback, source: "fallback" };
    }
    try {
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
    setTimeout(() => {
      app.close().finally(() => process.exit(0));
    }, 100);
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
