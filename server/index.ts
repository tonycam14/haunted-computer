/**
 * Launcher entry point.
 *
 * Spec section 8 / 12:
 *  - Bind to 127.0.0.1, prefer port 4317, fall back to an available port.
 *  - Print the local URL, pass the bootstrap session token in the URL fragment.
 *  - Open the browser when ready; stay in the foreground; support Ctrl+C.
 *  - Closing the browser tab does not terminate the server.
 *  - One instance per data directory, enforced by a lock file, so two
 *    instances on different ports never share one SQLite file.
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildServer } from "./api/server.js";
import { resolveDataDir } from "./persistence/db.js";

/** The lab only ever listens on this computer. */
const ALLOWED_HOSTS = new Set(["127.0.0.1", "::1"]);
const HOST = process.env.HAUNTED_LAB_HOST ?? "127.0.0.1";
const PREFERRED_PORT = Number(process.env.HAUNTED_LAB_PORT ?? 4317);
const LOCK_FILE = "hollow.lock";

type App = Awaited<ReturnType<typeof buildServer>>["app"];

/** Host part of a URL: IPv6 literals need brackets. */
function urlHost(host: string): string {
  return host.includes(":") ? `[${host}]` : host;
}

async function listenWithFallback(app: App, host: string, preferredPort: number): Promise<number> {
  const candidates = [preferredPort, 0]; // 0 = OS-assigned free port
  let lastErr: unknown;
  for (const port of candidates) {
    try {
      await app.listen({ host, port });
      const addr = app.server.address();
      if (addr && typeof addr === "object") return addr.port;
      return port;
    } catch (err) {
      lastErr = err;
      app.log.warn(`port ${port} unavailable, trying fallback`);
    }
  }
  throw lastErr;
}

/** True if a healthy Haunted Lab already answers on host:port. */
async function existingInstance(host: string, port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://${urlHost(host)}:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    const body = (await res.json()) as { app?: string; status?: string };
    return body.app === "haunted-computer-lab" && body.status === "ok";
  } catch {
    return false;
  }
}

function printAlreadyRunning(): void {
  console.log("\nThe Haunted Computer Lab is already running on this computer.");
  console.log("Switch to its browser tab, or close the other launcher window (Ctrl+C) and start again.");
  console.log("(A new session link cannot be issued for an instance this window does not own.)\n");
}

// --- Data-directory lock -----------------------------------------------------

interface LockInfo {
  pid: number;
  port: number | null; // null while the owner is still starting
  host: string;
}

/** Raw lock file text, or null if it does not exist (or cannot be read). */
function readRaw(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function readLock(path: string): LockInfo | null {
  try {
    const j = JSON.parse(readRaw(path) ?? "") as Partial<LockInfo>;
    if (typeof j.pid !== "number") return null;
    return {
      pid: j.pid,
      port: typeof j.port === "number" ? j.port : null,
      host: typeof j.host === "string" && ALLOWED_HOSTS.has(j.host) ? j.host : HOST,
    };
  } catch {
    return null;
  }
}

function writeLock(path: string, port: number | null, flag: "wx" | "w"): void {
  writeFileSync(path, JSON.stringify({ pid: process.pid, port, host: HOST }), { flag });
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid, 0); // signal 0 only checks that the process exists
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM"; // exists, owned by someone else
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Takes the exclusive lock for a data directory. Returns false if a live,
 * healthy instance already holds it. A lock whose owner is gone or does not
 * answer /api/health is stale and is replaced.
 */
async function acquireLock(path: string): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      writeLock(path, null, "wx");
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    let raw = readRaw(path);
    let lock = readLock(path);
    // A starting owner may not have written its port (or any content) yet.
    for (let waited = 0; raw !== null && waited < 5000; waited += 250) {
      if (lock && (lock.port !== null || !pidAlive(lock.pid))) break;
      await sleep(250);
      raw = readRaw(path);
      lock = readLock(path);
    }
    if (raw === null) continue; // removed meanwhile; try to take it again
    if (lock && lock.port !== null && pidAlive(lock.pid) && (await existingInstance(lock.host, lock.port))) {
      return false;
    }
    // Stale. Remove it only if it is still the file we inspected.
    if (readRaw(path) === raw) rmSync(path, { force: true });
  }
  throw new Error(`could not take the data-directory lock ${path}`);
}

/** Removes the lock only if this process owns it. Safe to call repeatedly. */
function releaseLock(path: string): void {
  try {
    if (readLock(path)?.pid === process.pid) rmSync(path, { force: true });
  } catch {
    // Best effort on the way out.
  }
}

async function main() {
  if (!ALLOWED_HOSTS.has(HOST)) {
    console.error("HAUNTED_LAB_HOST must be 127.0.0.1 or ::1. The lab only listens on this computer.");
    process.exit(1);
  }
  if (await existingInstance(HOST, PREFERRED_PORT)) {
    printAlreadyRunning();
    process.exit(0);
  }

  // Same data directory AppConfig and the database use.
  const dataDir = resolveDataDir();
  const lockPath = join(dataDir, LOCK_FILE);
  if (!(await acquireLock(lockPath))) {
    printAlreadyRunning();
    process.exit(0);
  }
  process.on("exit", () => releaseLock(lockPath));

  let app: App | undefined;
  let closing: Promise<void> | null = null;
  // Safe to call more than once (Ctrl+C twice, SIGTERM during QUIT, ...).
  const shutdown = (): Promise<void> => {
    closing ??= (async () => {
      console.log("\nShutting down...");
      try {
        await app?.close();
      } catch (err) {
        console.error("Error while shutting down:", err);
      }
      releaseLock(lockPath);
      process.exit(0);
    })();
    return closing;
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  const built = await buildServer({ dataDir, requestExit: () => void shutdown() });
  app = built.app;
  const { sessionToken, config } = built;
  const port = await listenWithFallback(app, HOST, PREFERRED_PORT);
  writeLock(lockPath, port, "w");

  // Bootstrap token travels in the URL fragment; the web shell exchanges it and
  // scrubs it from the visible URL. Never put a Bedrock key here.
  const url = `http://${urlHost(HOST)}:${port}/#token=${sessionToken}`;

  app.log.info(`Haunted Computer Lab ready.`);
  app.log.info(`Mode: ${config.mode}. Data: ${config.dataDir}`);
  console.log("\n==============================================");
  console.log("  THE HAUNTED COMPUTER LAB is running.");
  console.log(`  Open: ${url}`);
  console.log("  Press Ctrl+C to stop.");
  console.log("==============================================\n");

  // Open the default browser when ready (best-effort, non-fatal).
  if (process.env.HAUNTED_LAB_NO_BROWSER !== "1") {
    try {
      const { default: open } = await import("open");
      await open(url);
    } catch {
      console.log("Could not auto-open a browser. Copy the URL above.");
    }
  }
}

main().catch((err) => {
  console.error("Failed to start:", err);
  process.exit(1);
});
