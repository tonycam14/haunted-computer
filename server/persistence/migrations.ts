/**
 * Numbered, append-only SQL migrations. Never edit a shipped migration; add a
 * new one. Each runs inside a transaction (see runMigrations).
 */
export interface Migration {
  version: number;
  up: string;
}

export const migrations: Migration[] = [
  {
    version: 1,
    up: `
      CREATE TABLE profile (
        id            INTEGER PRIMARY KEY CHECK (id = 1),
        haunt_level   INTEGER NOT NULL DEFAULT 0,
        recent_scares TEXT    NOT NULL DEFAULT '[]',
        fragments     TEXT    NOT NULL DEFAULT '[]',
        created_at    TEXT    NOT NULL,
        updated_at    TEXT    NOT NULL
      );

      CREATE TABLE runs (
        id              TEXT PRIMARY KEY,
        game_id         TEXT NOT NULL,
        content_version INTEGER NOT NULL,
        seed            INTEGER NOT NULL,
        difficulty      TEXT NOT NULL DEFAULT 'standard',
        costume_id      TEXT,
        status          TEXT NOT NULL DEFAULT 'active',
        revision        INTEGER NOT NULL DEFAULT 0,
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL
      );

      CREATE TABLE snapshots (
        run_id          TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
        schema_version  INTEGER NOT NULL,
        logical_tick    INTEGER NOT NULL,
        phase           TEXT NOT NULL,
        state_json      TEXT NOT NULL,
        updated_at      TEXT NOT NULL
      );

      CREATE TABLE scores (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id     TEXT REFERENCES runs(id) ON DELETE CASCADE,
        game_id    TEXT NOT NULL,
        score      INTEGER NOT NULL,
        mode       TEXT NOT NULL DEFAULT 'realtime',
        created_at TEXT NOT NULL
      );

      CREATE TABLE events (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id    TEXT NOT NULL UNIQUE,
        run_id      TEXT REFERENCES runs(id) ON DELETE CASCADE,
        kind        TEXT NOT NULL,
        payload     TEXT NOT NULL DEFAULT '{}',
        created_at  TEXT NOT NULL
      );

      CREATE TABLE flavor_events (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id    TEXT NOT NULL,
        line        TEXT NOT NULL,
        tone        TEXT NOT NULL,
        created_at  TEXT NOT NULL
      );

      CREATE INDEX idx_scores_game ON scores(game_id, score DESC);
      CREATE INDEX idx_events_run ON events(run_id);
      CREATE INDEX idx_flavor_created ON flavor_events(created_at DESC);
    `,
  },
  {
    version: 2,
    up: `
      ALTER TABLE profile ADD COLUMN last_full_scare_at INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE profile ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE profile ADD COLUMN witnessed TEXT NOT NULL DEFAULT '[]';
    `,
  },
  {
    // The committed response (including the chosen scare) so a duplicate event
    // id returns exactly what the first request returned. NULL for older rows.
    version: 3,
    up: `
      ALTER TABLE events ADD COLUMN result_json TEXT;
    `,
  },
];
