import assert from "node:assert/strict";
import test from "node:test";
import { createDatabase } from "../src/database.js";
import { scheduleSync, syncNeeded } from "../src/sync.js";
import { TVMAZE_SHOWS } from "../src/tvmaze.js";
import crossovers from "../data/crossovers.json" with { type: "json" };

// Answers like TVMaze, with just the episodes the crossover map needs.
async function fakeTvmaze(url) {
  const show = TVMAZE_SHOWS.find(({ id }) => url.includes(`/shows/${id}`));
  if (!url.endsWith("/episodes")) {
    return Response.json({ id: show.id, name: show.name, url: `https://www.tvmaze.com/shows/${show.id}/x` });
  }
  return Response.json(crossovers.flatMap((event) => event.episodes).filter(({ series }) => series === show.key)
    .map(({ season, number, title }) => ({
      id: show.id * 10000 + season * 100 + number, type: "regular", season, number, name: title,
      airdate: "2017-03-01", airtime: "20:00", airstamp: "2017-03-02T01:00:00Z", runtime: 60,
      url: "https://www.tvmaze.com/episodes/1/x"
    })));
}

test("imports the episodes at the first start, then once a day, and tries again after a failure", async () => {
  const database = createDatabase(":memory:");
  const now = new Date("2026-12-13T12:00:00.000Z");
  const later = (hours) => new Date(now.getTime() + hours * 3600000);
  const run = async (fetchImpl) => {
    const sync = scheduleSync(database, { fetchImpl, clock: () => now });
    await sync.first;
    sync.stop();
  };
  const count = () => database.prepare("SELECT COUNT(*) AS count FROM episodes").get().count;
  try {
    await run(async () => { throw new Error("offline"); });
    assert.equal(count(), 0);
    assert.equal(syncNeeded(database, now), true);

    await run(fakeTvmaze);
    assert.equal(count(), crossovers.flatMap((event) => event.episodes).length);
    assert.equal(syncNeeded(database, later(23)), false);
    assert.equal(syncNeeded(database, later(24)), true);

    // A catalog from before a series was added is imported again at once.
    database.prepare("DELETE FROM shows WHERE series_key = 'justice'").run();
    assert.equal(syncNeeded(database, now), true);
  } finally {
    database.close();
  }
});
