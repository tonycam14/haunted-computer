/**
 * SQLite persistence with WAL mode, foreign keys, and numbered migrations.
 *
 * Spec section 8:
 *  - WAL mode, foreign keys, transactions.
 *  - Application-managed numbered SQL migrations with transactional rollback.
 *  - Data stored under the platform application-data directory (env-paths),
 *    honoring HAUNTED_LAB_DATA_DIR, outside the install folder.
 */
import Database from "better-sqlite3";
import envPaths from "env-paths";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { migrations } from "./migrations.js";

export type DB = Database.Database;

export function resolveDataDir(): string {
  const override = process.env.HAUNTED_LAB_DATA_DIR;
  if (override && override.trim().length > 0) {
    mkdirSync(override, { recursive: true });
    return override;
  }
  // No automatic suffix, per spec section 12.
  const paths = envPaths("HauntedComputerLab", { suffix: "" });
  mkdirSync(paths.data, { recursive: true });
  return paths.data;
}

export function openDatabase(dataDir = resolveDataDir()): DB {
  const dbPath = join(dataDir, "haunted-lab.sqlite");
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  runMigrations(db);
  return db;
}

/** Opens an in-memory database (used by tests). */
export function openMemoryDatabase(): DB {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  runMigrations(db);
  return db;
}

function currentVersion(db: DB): number {
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
  );
  const row = db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as {
    v: number | null;
  };
  return row.v ?? 0;
}

export function runMigrations(db: DB): void {
  const from = currentVersion(db);
  const pending = migrations.filter((m) => m.version > from).sort((a, b) => a.version - b.version);
  for (const migration of pending) {
    const tx = db.transaction(() => {
      db.exec(migration.up);
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(
        migration.version,
        new Date().toISOString(),
      );
    });
    tx(); // transactional rollback on error
  }
}
