/**
 * Data access over the SQLite database. Encapsulates idempotent event commits,
 * optimistic-concurrency snapshot saves, and profile/haunt persistence.
 */
import type { DB } from "./db.js";

export interface ProfileRow {
  hauntLevel: number;
  recentScares: string[];
  fragments: string[];
  lastFullScareAt: number; // epoch ms of the last FULL scare (0 = never)
  consecutiveFailures: number;
  witnessed: string[]; // story beats the player has seen
}

/** Thrown when a run id does not exist. The API maps it to 404. */
export class NoSuchRunError extends Error {
  constructor(runId: string) {
    super(`No such run: ${runId}`);
    this.name = "NoSuchRunError";
  }
}

export interface StoredEvent {
  runId: string | null;
  kind: string;
  /** The response committed with the event, or null for events stored before migration 3. */
  result: unknown | null;
}

export class Repo {
  constructor(private db: DB) {}

  private now(): string {
    return new Date().toISOString();
  }

  /** Runs fn in one SQLite transaction; any throw rolls everything back. */
  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  getProfile(): ProfileRow {
    let row = this.db.prepare("SELECT * FROM profile WHERE id = 1").get() as
      | {
          haunt_level: number;
          recent_scares: string;
          fragments: string;
          last_full_scare_at: number;
          consecutive_failures: number;
          witnessed: string;
        }
      | undefined;
    if (!row) {
      const now = this.now();
      this.db
        .prepare(
          "INSERT INTO profile (id, haunt_level, recent_scares, fragments, created_at, updated_at) VALUES (1, 0, '[]', '[]', ?, ?)",
        )
        .run(now, now);
      row = {
        haunt_level: 0, recent_scares: "[]", fragments: "[]",
        last_full_scare_at: 0, consecutive_failures: 0, witnessed: "[]",
      };
    }
    return {
      hauntLevel: row.haunt_level,
      recentScares: JSON.parse(row.recent_scares),
      fragments: JSON.parse(row.fragments),
      lastFullScareAt: row.last_full_scare_at,
      consecutiveFailures: row.consecutive_failures,
      witnessed: JSON.parse(row.witnessed),
    };
  }

  saveProfile(p: ProfileRow): void {
    this.getProfile(); // ensure row exists
    this.db
      .prepare(
        `UPDATE profile SET haunt_level = ?, recent_scares = ?, fragments = ?,
           last_full_scare_at = ?, consecutive_failures = ?, witnessed = ?, updated_at = ? WHERE id = 1`,
      )
      .run(
        p.hauntLevel,
        JSON.stringify(p.recentScares),
        JSON.stringify(p.fragments),
        p.lastFullScareAt,
        p.consecutiveFailures,
        JSON.stringify(p.witnessed),
        this.now(),
      );
  }

  createRun(input: {
    id: string;
    gameId: string;
    contentVersion: number;
    seed: number;
    difficulty?: string;
    costumeId?: string;
  }): void {
    const now = this.now();
    this.db
      .prepare(
        `INSERT INTO runs (id, game_id, content_version, seed, difficulty, costume_id, status, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', 0, ?, ?)`,
      )
      .run(
        input.id,
        input.gameId,
        input.contentVersion,
        input.seed,
        input.difficulty ?? "standard",
        input.costumeId ?? null,
        now,
        now,
      );
  }

  getRun(id: string): { revision: number; status: string } | undefined {
    return this.db.prepare("SELECT revision, status FROM runs WHERE id = ?").get(id) as
      | { revision: number; status: string }
      | undefined;
  }

  /**
   * Saves a snapshot with optimistic concurrency. Returns the new revision, or
   * a conflict with the latest revision if expectedRevision does not match.
   */
  saveSnapshot(input: {
    runId: string;
    expectedRevision: number;
    schemaVersion: number;
    logicalTick: number;
    phase: string;
    stateJson: string;
  }): { ok: true; revision: number } | { ok: false; conflict: true; latestRevision: number } {
    const tx = this.db.transaction(() => {
      const run = this.getRun(input.runId);
      if (!run) throw new NoSuchRunError(input.runId);
      if (run.revision !== input.expectedRevision) {
        return { ok: false as const, conflict: true as const, latestRevision: run.revision };
      }
      const now = this.now();
      const newRevision = run.revision + 1;
      this.db
        .prepare(
          `INSERT INTO snapshots (run_id, schema_version, logical_tick, phase, state_json, updated_at)
           VALUES (@runId, @sv, @tick, @phase, @state, @now)
           ON CONFLICT(run_id) DO UPDATE SET
             schema_version=@sv, logical_tick=@tick, phase=@phase, state_json=@state, updated_at=@now`,
        )
        .run({
          runId: input.runId,
          sv: input.schemaVersion,
          tick: input.logicalTick,
          phase: input.phase,
          state: input.stateJson,
          now,
        });
      this.db.prepare("UPDATE runs SET revision = ?, updated_at = ? WHERE id = ?").run(
        newRevision,
        now,
        input.runId,
      );
      return { ok: true as const, revision: newRevision };
    });
    return tx();
  }

  getSnapshot(runId: string): unknown | null {
    const row = this.db.prepare("SELECT state_json FROM snapshots WHERE run_id = ?").get(runId) as
      | { state_json: string }
      | undefined;
    return row ? JSON.parse(row.state_json) : null;
  }

  getEvent(eventId: string): StoredEvent | undefined {
    const row = this.db
      .prepare("SELECT run_id, kind, result_json FROM events WHERE event_id = ?")
      .get(eventId) as { run_id: string | null; kind: string; result_json: string | null } | undefined;
    if (!row) return undefined;
    return {
      runId: row.run_id,
      kind: row.kind,
      result: row.result_json === null ? null : JSON.parse(row.result_json),
    };
  }

  /**
   * Commits an event idempotently. If the event_id was already committed,
   * returns the stored result rather than applying it twice (spec: duplicate
   * request IDs return the committed result).
   */
  commitEvent(input: {
    eventId: string;
    runId: string | null;
    kind: string;
    payload: Record<string, unknown>;
    result?: unknown;
  }): { duplicate: boolean; kind: string; result: unknown | null } {
    const existing = this.getEvent(input.eventId);
    if (existing) return { duplicate: true, kind: existing.kind, result: existing.result };

    const result = input.result ?? null;
    this.db
      .prepare(
        "INSERT INTO events (event_id, run_id, kind, payload, created_at, result_json) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        input.eventId,
        input.runId,
        input.kind,
        JSON.stringify(input.payload),
        this.now(),
        result === null ? null : JSON.stringify(result),
      );
    return { duplicate: false, kind: input.kind, result };
  }

  /** Newest active run for a game that has a saved snapshot, or null. */
  latestActiveRun(gameId: string): {
    runId: string;
    revision: number;
    seed: number;
    costumeId: string | null;
    difficulty: string;
    state: unknown;
  } | null {
    const row = this.db
      .prepare(
        `SELECT r.id AS id, r.revision AS revision, r.seed AS seed, r.costume_id AS costume,
                r.difficulty AS difficulty, s.state_json AS state
         FROM runs r JOIN snapshots s ON s.run_id = r.id
         WHERE r.game_id = ? AND r.status = 'active'
         ORDER BY r.updated_at DESC LIMIT 1`,
      )
      .get(gameId) as
      | { id: string; revision: number; seed: number; costume: string | null; difficulty: string; state: string }
      | undefined;
    if (!row) return null;
    return {
      runId: row.id,
      revision: row.revision,
      seed: row.seed,
      costumeId: row.costume,
      difficulty: row.difficulty,
      state: JSON.parse(row.state),
    };
  }

  /** Marks older active runs of a game abandoned when a fresh run starts. */
  abandonActive(gameId: string): void {
    this.db
      .prepare("UPDATE runs SET status = 'abandoned', updated_at = ? WHERE game_id = ? AND status = 'active'")
      .run(this.now(), gameId);
  }

  setRunStatus(runId: string, status: string): void {
    this.db.prepare("UPDATE runs SET status = ?, updated_at = ? WHERE id = ?").run(
      status,
      this.now(),
      runId,
    );
  }

  addScore(input: { runId: string | null; gameId: string; score: number; mode?: string }): void {
    this.db
      .prepare(
        "INSERT INTO scores (run_id, game_id, score, mode, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(input.runId, input.gameId, input.score, input.mode ?? "realtime", this.now());
  }

  topScores(gameId: string, limit = 10): Array<{ score: number; mode: string; createdAt: string }> {
    return this.db
      .prepare(
        "SELECT score, mode, created_at AS createdAt FROM scores WHERE game_id = ? ORDER BY score DESC LIMIT ?",
      )
      .all(gameId, limit) as Array<{ score: number; mode: string; createdAt: string }>;
  }

  addFlavorEvent(input: { eventId: string; line: string; tone: string }): void {
    this.db
      .prepare("INSERT INTO flavor_events (event_id, line, tone, created_at) VALUES (?, ?, ?, ?)")
      .run(input.eventId, input.line, input.tone, this.now());
    // Keep only the last 100 per spec default.
    this.db.exec(
      "DELETE FROM flavor_events WHERE id NOT IN (SELECT id FROM flavor_events ORDER BY id DESC LIMIT 100)",
    );
  }

  recentFlavor(limit = 6): Array<{ line: string; tone: string }> {
    return this.db
      .prepare("SELECT line, tone FROM flavor_events ORDER BY id DESC LIMIT ?")
      .all(limit) as Array<{ line: string; tone: string }>;
  }

  resetProfile(scope: { story?: boolean; scores?: boolean }): void {
    const tx = this.db.transaction(() => {
      if (scope.story) {
        const now = this.now();
        this.db
          .prepare(
            `UPDATE profile SET haunt_level = 0, recent_scares = '[]', fragments = '[]',
               last_full_scare_at = 0, consecutive_failures = 0, witnessed = '[]', updated_at = ? WHERE id = 1`,
          )
          .run(now);
        // scores.run_id cascades on delete: detach the scores first, or deleting
        // the runs below would silently take every score with them.
        if (!scope.scores) this.db.exec("UPDATE scores SET run_id = NULL");
        this.db.exec("DELETE FROM events");
        this.db.exec("DELETE FROM flavor_events");
        this.db.exec("DELETE FROM snapshots");
        this.db.exec("DELETE FROM runs");
      }
      if (scope.scores) {
        this.db.exec("DELETE FROM scores");
      }
    });
    tx();
  }
}
