import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createDatabase, defaultDatabasePath } from "../src/database.js";
import { replaceEpisodeCatalog } from "../src/catalog.js";
import { fetchEpisodeCatalog } from "../src/tvmaze.js";

const crossoversPath = fileURLToPath(new URL("../data/crossovers.json", import.meta.url));
const database = createDatabase(defaultDatabasePath());

try {
  const [shows, crossovers] = await Promise.all([
    fetchEpisodeCatalog(),
    readFile(crossoversPath, "utf8").then(JSON.parse)
  ]);
  const result = replaceEpisodeCatalog(database, shows, crossovers);
  console.log(JSON.stringify({
    level: "info",
    event: "tvmaze_catalog_synced",
    episodeCount: result.episodeCount,
    crossoverCount: result.crossoverCount
  }));
} catch (error) {
  console.error(JSON.stringify({
    level: "error",
    event: "tvmaze_catalog_sync_failed",
    message: error.message
  }));
  process.exitCode = 1;
} finally {
  database.close();
}
