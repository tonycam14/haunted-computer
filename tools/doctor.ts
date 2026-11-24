/**
 * doctor - preflight checks for the local environment.
 *
 * Spec section 12: checks runtimes, native module loading, a writable data
 * directory, and local port behavior. Credential persistence is checked without
 * printing secrets.
 */
import { createServer } from "node:net";
import { writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { resolveDataDir } from "../server/persistence/db.js";

interface Check {
  name: string;
  run: () => Promise<string> | string;
}

async function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = createServer();
    srv.once("error", () => resolve(false));
    srv.once("listening", () => srv.close(() => resolve(true)));
    srv.listen(port, "127.0.0.1");
  });
}

const checks: Check[] = [
  {
    name: "Node.js version",
    run: () => {
      const major = Number(process.versions.node.split(".")[0]);
      if (major < 24) throw new Error(`Node ${process.versions.node} < 24`);
      return `Node ${process.versions.node}`;
    },
  },
  {
    name: "better-sqlite3 native module",
    run: async () => {
      const { default: Database } = await import("better-sqlite3");
      const db = new Database(":memory:");
      db.exec("CREATE TABLE t(x)");
      db.close();
      return "loads and runs";
    },
  },
  {
    name: "Writable data directory",
    run: () => {
      const dir = resolveDataDir();
      const probe = join(dir, ".doctor-probe");
      writeFileSync(probe, "ok");
      rmSync(probe);
      return dir;
    },
  },
  {
    name: "Preferred port 4317",
    run: async () => {
      const free = await portFree(4317);
      return free ? "available" : "in use (fallback will be used)";
    },
  },
  {
    name: "Credential storage (optional OS keyring)",
    run: async () => {
      try {
        // Optional dependency; resolved by name so tsc does not require its types.
        const mod = "@napi-rs/keyring";
        await import(/* @vite-ignore */ mod);
        return "keyring module present";
      } catch {
        return "keyring not installed; session-only (process memory) credentials";
      }
    },
  },
];

async function main() {
  console.log("Haunted Computer Lab - doctor\n");
  let failures = 0;
  for (const check of checks) {
    try {
      const detail = await check.run();
      console.log(`  ✓ ${check.name}: ${detail}`);
    } catch (err) {
      failures++;
      console.log(`  ✗ ${check.name}: ${(err as Error).message}`);
    }
  }
  console.log("");
  if (failures > 0) {
    console.error(`${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("All checks passed.");
}

main();
