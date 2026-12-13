import { createDatabase, defaultDatabasePath } from "../src/database.js";
import { syncCatalog } from "../src/sync.js";

// The app does this by itself once a day; this script is for doing it now.
const database = createDatabase(defaultDatabasePath());

try {
  const result = await syncCatalog(database);
  console.log(JSON.stringify({ level: "info", event: "tvmaze_catalog_synced", ...result }));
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
