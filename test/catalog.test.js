import assert from "node:assert/strict";
import test from "node:test";
import { getProgress, listOrderedEpisodes, replaceEpisodeCatalog } from "../src/catalog.js";
import { createDatabase } from "../src/database.js";
import { fetchEpisodeCatalog, TVMAZE_SHOWS } from "../src/tvmaze.js";

const CROSSOVERS = [{
  id: "sample-event",
  title: "Sample crossover",
  sourceUrl: "https://en.wikipedia.org/wiki/April_2014_Chicago_crossover_event",
  episodes: [
    { series: "fire", season: 2, number: 20, title: "A Dark Day", position: 1 },
    { series: "pd", season: 1, number: 12, title: "8:30 PM", position: 2 }
  ]
}];

function fixtureShows() {
  return [
    {
      key: "fire",
      id: 59,
      name: "Chicago Fire",
      url: "https://www.tvmaze.com/shows/59/chicago-fire",
      episodes: [{
        tvmazeId: 2272,
        series: "fire",
        type: "regular",
        season: 2,
        number: 20,
        name: "A Dark Day",
        airdate: "2014-04-29",
        airtime: "22:00",
        airstamp: "2014-04-30T02:00:00.000Z",
        runtime: 60,
        url: "https://www.tvmaze.com/episodes/2272/chicago-fire-2x20-a-dark-day"
      }]
    },
    {
      key: "pd",
      id: 56,
      name: "Chicago P.D.",
      url: "https://www.tvmaze.com/shows/56/chicago-pd",
      episodes: [{
        tvmazeId: 2133,
        series: "pd",
        type: "regular",
        season: 1,
        number: 12,
        name: "8:30 PM",
        airdate: "2014-04-29",
        airtime: "20:00",
        airstamp: "2014-04-30T02:00:00.000Z",
        runtime: 60,
        url: "https://www.tvmaze.com/episodes/2133/chicago-pd-1x12-830-pm"
      }]
    },
    {
      key: "med",
      id: 2246,
      name: "Chicago Med",
      url: "https://www.tvmaze.com/shows/2246/chicago-med",
      episodes: [{
        tvmazeId: 182007,
        series: "med",
        type: "regular",
        season: 1,
        number: 1,
        name: "Derailed",
        airdate: "2015-11-17",
        airtime: "21:00",
        airstamp: "2015-11-18T02:00:00.000Z",
        runtime: 60,
        url: "https://www.tvmaze.com/episodes/182007/chicago-med-1x01-derailed"
      }]
    },
    {
      key: "justice",
      id: 12327,
      name: "Chicago Justice",
      url: "https://www.tvmaze.com/shows/12327/chicago-justice",
      episodes: []
    }
  ];
}

test("validates crossover references and orders mapped parts before schedule ties", () => {
  const database = createDatabase(":memory:");
  try {
    replaceEpisodeCatalog(database, fixtureShows(), CROSSOVERS, new Date("2026-01-01T00:00:00.000Z"));
    const episodes = listOrderedEpisodes(database);

    assert.deepEqual(episodes.slice(0, 2).map((episode) => episode.name), ["A Dark Day", "8:30 PM"]);
    assert.equal(episodes[0].crossover.title, "Sample crossover");
    assert.equal(episodes[1].crossover.position, 2);
    assert.equal(getProgress(database).nextEpisode.id, 2272);
  } finally {
    database.close();
  }
});

test("rejects a stale manual crossover map without replacing the existing catalog", () => {
  const database = createDatabase(":memory:");
  try {
    replaceEpisodeCatalog(database, fixtureShows(), CROSSOVERS);
    const staleMap = structuredClone(CROSSOVERS);
    staleMap[0].episodes[0].title = "Wrong episode";

    assert.throws(
      () => replaceEpisodeCatalog(database, fixtureShows(), staleMap),
      /could not match/
    );
    assert.equal(listOrderedEpisodes(database)[0].name, "A Dark Day");
  } finally {
    database.close();
  }
});

test("preserves watched state when episode metadata is refreshed", () => {
  const database = createDatabase(":memory:");
  try {
    replaceEpisodeCatalog(database, fixtureShows(), CROSSOVERS);
    database.prepare("UPDATE episodes SET watched_at = ? WHERE tvmaze_id = ?")
      .run("2026-01-02T03:04:05.000Z", 2272);
    const updatedShows = fixtureShows();
    updatedShows[0].episodes[0].runtime = 55;

    replaceEpisodeCatalog(database, updatedShows, CROSSOVERS);
    const episode = listOrderedEpisodes(database).find((row) => row.id === 2272);
    assert.equal(database.prepare("SELECT runtime FROM episodes WHERE tvmaze_id = 2272").get().runtime, 55);
    assert.equal(episode.watchedAt, "2026-01-02T03:04:05.000Z");
  } finally {
    database.close();
  }
});

test("imports only aired, numbered TVMaze episodes for the configured shows", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const show = TVMAZE_SHOWS.find((entry) => url.includes(`/shows/${entry.id}`));
    if (url.endsWith(`/shows/${show.id}`)) {
      return Response.json({
        id: show.id,
        name: show.name,
        url: `https://www.tvmaze.com/shows/${show.id}/show`
      });
    }
    return Response.json([
      {
        id: show.id * 100,
        type: "regular",
        season: 1,
        number: 1,
        name: "Pilot",
        airdate: "2015-01-01",
        airtime: "20:00",
        airstamp: "2015-01-02T01:00:00Z",
        runtime: 60,
        url: `https://www.tvmaze.com/episodes/${show.id * 100}/pilot`
      },
      {
        id: show.id * 100 + 1,
        type: "regular",
        season: 1,
        number: 2,
        name: "Future",
        airdate: "2027-01-01",
        airtime: "20:00",
        airstamp: "2027-01-02T01:00:00Z",
        runtime: 60,
        url: `https://www.tvmaze.com/episodes/${show.id * 100 + 1}/future`
      },
      {
        id: show.id * 100 + 2,
        type: "special",
        season: 0,
        number: 1,
        name: "Special",
        airdate: "2015-01-01",
        airtime: "20:00",
        airstamp: "2015-01-02T01:00:00Z",
        runtime: 60,
        url: `https://www.tvmaze.com/episodes/${show.id * 100 + 2}/special`
      }
    ]);
  };

  const shows = await fetchEpisodeCatalog({ fetchImpl, today: "2026-12-03" });
  assert.equal(calls.length, 8);
  assert.deepEqual(shows.map((show) => show.episodes.length), [1, 1, 1, 1]);
  assert.deepEqual(shows.map((show) => show.episodes[0].series), ["fire", "pd", "med", "justice"]);
});

test("rejects unexpected TVMaze show matches instead of importing them", async () => {
  const fetchImpl = async (url) => {
    const show = TVMAZE_SHOWS.find((entry) => url.includes(`/shows/${entry.id}`));
    return Response.json({
      id: show.id,
      name: "Different show",
      url: `https://www.tvmaze.com/shows/${show.id}/different`
    });
  };

  await assert.rejects(
    () => fetchEpisodeCatalog({ fetchImpl }),
    /did not match the expected/
  );
});
