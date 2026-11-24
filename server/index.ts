/**
 * Launcher entry point.
 *
 * Spec section 8 / 12:
 *  - Bind to 127.0.0.1, prefer port 4317, fall back to an available port.
 *  - Print the local URL, pass the bootstrap session token in the URL fragment.
 *  - Open the browser when ready; stay in the foreground; support Ctrl+C.
 *  - Closing the browser tab does not terminate the server.
 */
import { buildServer } from "./api/server.js";

const HOST = process.env.HAUNTED_LAB_HOST ?? "127.0.0.1";
const PREFERRED_PORT = Number(process.env.HAUNTED_LAB_PORT ?? 4317);

async function listenWithFallback(
  app: Awaited<ReturnType<typeof buildServer>>["app"],
  host: string,
  preferredPort: number,
): Promise<number> {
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
    const res = await fetch(`http://${host}:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    const body = (await res.json()) as { app?: string; status?: string };
    return body.app === "haunted-computer-lab" && body.status === "ok";
  } catch {
    return false;
  }
}

async function main() {
  if (await existingInstance(HOST, PREFERRED_PORT)) {
    console.log("\nThe Haunted Computer Lab is already running on this computer.");
    console.log("Switch to its browser tab, or close the other launcher window (Ctrl+C) and start again.");
    console.log("(A new session link cannot be issued for an instance this window does not own.)\n");
    process.exit(0);
  }
  const { app, sessionToken, config } = await buildServer();
  const port = await listenWithFallback(app, HOST, PREFERRED_PORT);

  // Bootstrap token travels in the URL fragment; the web shell exchanges it and
  // scrubs it from the visible URL. Never put a Bedrock key here.
  const url = `http://${HOST}:${port}/#token=${sessionToken}`;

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

  const shutdown = async () => {
    console.log("\nShutting down...");
    await app.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("Failed to start:", err);
  process.exit(1);
});
