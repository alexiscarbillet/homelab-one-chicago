import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function defaultDatabasePath() {
  return process.env.DB_PATH || join(process.cwd(), "data", "one-chicago.sqlite");
}

export function createDatabase(dbPath = defaultDatabasePath()) {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(resolve(dbPath)), { recursive: true });
  }

  const database = new DatabaseSync(dbPath);
  database.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS shows (
      series_key TEXT PRIMARY KEY,
      tvmaze_id INTEGER NOT NULL UNIQUE,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS episodes (
      tvmaze_id INTEGER PRIMARY KEY,
      series_key TEXT NOT NULL REFERENCES shows(series_key) ON DELETE CASCADE,
      season INTEGER NOT NULL CHECK(season > 0),
      number INTEGER NOT NULL CHECK(number > 0),
      name TEXT NOT NULL,
      airdate TEXT NOT NULL,
      airtime TEXT,
      airstamp TEXT,
      runtime INTEGER CHECK(runtime IS NULL OR runtime > 0),
      url TEXT NOT NULL,
      watched_at TEXT,
      active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0, 1)),
      UNIQUE(series_key, season, number)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS crossover_events (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      source_url TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS crossover_episodes (
      event_id TEXT NOT NULL REFERENCES crossover_events(id) ON DELETE CASCADE,
      episode_id INTEGER NOT NULL REFERENCES episodes(tvmaze_id) ON DELETE CASCADE,
      position INTEGER NOT NULL CHECK(position > 0),
      PRIMARY KEY(event_id, episode_id),
      UNIQUE(event_id, position),
      UNIQUE(episode_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS prime_video_ids (
      episode_id INTEGER PRIMARY KEY REFERENCES episodes(tvmaze_id) ON DELETE CASCADE,
      content_id TEXT NOT NULL,
      seconds INTEGER CHECK(seconds IS NULL OR seconds > 0)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS prime_video_seasons (
      series_key TEXT NOT NULL REFERENCES shows(series_key) ON DELETE CASCADE,
      season INTEGER NOT NULL CHECK(season > 0),
      content_id TEXT NOT NULL,
      PRIMARY KEY(series_key, season)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS catalog_state (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      imported_at TEXT NOT NULL,
      episode_count INTEGER NOT NULL CHECK(episode_count >= 0)
    ) STRICT;

    CREATE INDEX IF NOT EXISTS episodes_order_idx
      ON episodes(active, airdate, airtime, series_key, season, number);
    CREATE INDEX IF NOT EXISTS crossover_episodes_episode_idx
      ON crossover_episodes(episode_id);
  `);
  // Databases created before the season page import have no episode length.
  if (!database.prepare("PRAGMA table_info(prime_video_ids)").all().some(({ name }) => name === "seconds")) {
    database.exec("ALTER TABLE prime_video_ids ADD COLUMN seconds INTEGER CHECK(seconds IS NULL OR seconds > 0)");
  }
  return database;
}
