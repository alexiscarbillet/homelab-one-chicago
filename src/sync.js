import { readFile } from "node:fs/promises";
import { replaceEpisodeCatalog, SERIES } from "./catalog.js";
import { fetchEpisodeCatalog } from "./tvmaze.js";

const CROSSOVERS = new URL("../data/crossovers.json", import.meta.url);
const HOUR_MS = 3600000;
const MAX_AGE_MS = 24 * HOUR_MS;

// Imports the aired episodes from TVMaze. A failure leaves the saved catalog as it is.
export async function syncCatalog(database, { fetchImpl = fetch, now = new Date() } = {}) {
  const [shows, crossovers] = await Promise.all([
    fetchEpisodeCatalog({ fetchImpl, today: now.toISOString().slice(0, 10) }),
    readFile(CROSSOVERS, "utf8").then(JSON.parse)
  ]);
  return database.isOpen ? replaceEpisodeCatalog(database, shows, crossovers, now) : null;
}

export function syncNeeded(database, now = new Date()) {
  const state = database.prepare("SELECT imported_at FROM catalog_state WHERE id = 1").get();
  const shows = database.prepare("SELECT COUNT(*) AS count FROM shows").get().count;
  return !state || shows < SERIES.length || now.getTime() - Date.parse(state.imported_at) >= MAX_AGE_MS;
}

// Once a day; after a failure, again an hour later.
export function scheduleSync(database, { fetchImpl = fetch, clock = () => new Date(), everyMs = HOUR_MS } = {}) {
  async function check() {
    if (!database.isOpen || !syncNeeded(database, clock())) return;
    try {
      const result = await syncCatalog(database, { fetchImpl, now: clock() });
      if (result) console.log(JSON.stringify({ level: "info", event: "tvmaze_catalog_synced", ...result }));
    } catch (error) {
      console.error(JSON.stringify({ level: "error", event: "tvmaze_catalog_sync_failed", message: error.message }));
    }
  }
  const timer = setInterval(check, everyMs);
  timer.unref();
  return { first: check(), stop: () => clearInterval(timer) };
}
