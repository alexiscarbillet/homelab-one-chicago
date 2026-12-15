import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readPrimeSeasonPage } from "../public/prime-page.js";
import { listOrderedEpisodes, replaceEpisodeCatalog } from "../src/catalog.js";
import { createDatabase } from "../src/database.js";
import { listPrimeSeasons, parsePrimeSeason, savePrimeSeason } from "../src/prime-video.js";

const gti = (n) => `amzn1.dv.gti.0a1b2c3d-0a1b-2c3d-4e5f-${String(n).padStart(12, "0")}`;
const SEASON_2 = "0ABCDEFGHIJKLMNOPQRSTUVWXY";

// The parts of a real page (saved on 2026-12-15, in French) that the app reads.
function page({ title = "Chicago Fire: caserne 51", season = 1, numbers = [2, 1], listed = numbers.length } = {}) {
  const header = { titleType: "season", title: `Chicago - Saison ${season}`, parentTitle: title, seasonNumber: season };
  const body = {
    atf: { state: {
      detail: { headerDetail: { [gti(99)]: header } },
      seasons: { [gti(99)]: [
        { sequenceNumber: 2, seasonLink: `/-/fr/detail/${SEASON_2}?ref_=atv_dp_season_select_s2` },
        { sequenceNumber: 3, seasonLink: "javascript:alert(1)" }
      ] }
    } },
    btf: { state: {
      detail: { detail: {
        ...Object.fromEntries(numbers.map((n) => [gti(n), { titleType: "episode", episodeNumber: n, title: "Être là", duration: 2500 + n }])),
        [gti(99)]: header
      } },
      episodeList: { totalCardSize: listed }
    } }
  };
  return `<html><script id="dv-web-page-hydration-data" data-testid="x" type="application/json">${
    JSON.stringify({ init: { preparations: { body } } })}</script></html>`;
}

function catalog() {
  const database = createDatabase(":memory:");
  replaceEpisodeCatalog(database, [["fire", 59], ["pd", 56], ["med", 2246], ["justice", 12327]].map(([key, id]) => ({
    key, id, name: `Chicago ${key}`, url: `https://www.tvmaze.com/shows/${id}`,
    episodes: [1, 2].map((number) => ({
      tvmazeId: id * 10 + number, series: key, season: 1, number, name: `${key} ${number}`,
      airdate: `2020-01-0${number}`, airtime: "20:00", airstamp: null, runtime: 60,
      url: `https://www.tvmaze.com/episodes/${id * 10 + number}`
    }))
  })), []);
  return database;
}

test("reads the episodes and the other seasons from a saved page", () => {
  assert.deepEqual(readPrimeSeasonPage(page({ listed: 22 })), {
    series: "fire",
    season: 1,
    episodes: [
      { number: 1, contentId: gti(1), seconds: 2501 },
      { number: 2, contentId: gti(2), seconds: 2502 }
    ],
    listed: 22,
    seasons: [{ season: 2, contentId: SEASON_2 }]
  });
  for (const [title, series] of [["Chicago P.D.", "pd"], ["Chicago PD", "pd"], ["Chicago Police Department", "pd"],
    ["Chicago Med", "med"], ["Chicago Justice", "justice"]]) {
    assert.equal(readPrimeSeasonPage(page({ title })).series, series, title);
  }
});

test("refuses other pages with a reason", () => {
  assert.throws(() => readPrimeSeasonPage("<html></html>"), /not a saved Prime Video season page/);
  assert.throws(() => readPrimeSeasonPage(page({ title: "Another show" })), /not a season of a One Chicago show/);
  assert.throws(() => readPrimeSeasonPage(page({ numbers: [] })), /No episodes/);
});

test("saves a season, and reports numbers the catalog does not have", () => {
  const database = catalog();
  const { listed, ...season } = readPrimeSeasonPage(page({ numbers: [1, 2, 3] }));
  const result = savePrimeSeason(database, parsePrimeSeason(season, ["fire"]));
  assert.deepEqual(result, { saved: 2, unknown: [3], inCatalog: 2 });
  assert.equal(listed, 3);
  const saved = listOrderedEpisodes(database).filter(({ primeVideoId }) => primeVideoId);
  assert.deepEqual(saved.map(({ series, number, primeVideoId, primeVideoSeconds }) => [series, number, primeVideoId, primeVideoSeconds]),
    [["fire", 1, gti(1), 2501], ["fire", 2, gti(2), 2502]]);
  assert.deepEqual(listPrimeSeasons(database).map((item) => ({ ...item })), [{ series: "fire", season: 2, contentId: SEASON_2 }]);
  database.close();
});

test("refuses a season with anything invalid in it", () => {
  const good = { series: "fire", season: 1, episodes: [{ number: 1, contentId: gti(1), seconds: null }] };
  assert.ok(parsePrimeSeason(good, ["fire"]));
  for (const change of [
    { series: "other" }, { season: 0 }, { episodes: [] }, { episodes: null }, { seasons: {} },
    { episodes: [{ number: 1, contentId: "../../keypress/Home", seconds: null }] },
    { episodes: [{ number: 1, contentId: gti(1), seconds: -4 }] },
    { episodes: [good.episodes[0], good.episodes[0]] },
    { seasons: [{ season: 2, contentId: "x" }] }
  ]) {
    assert.equal(parsePrimeSeason({ ...good, ...change }, ["fire"]), null, JSON.stringify(change));
  }
  assert.equal(parsePrimeSeason(null, ["fire"]), null);
});

test("adds the length to a database created before the import", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "one-chicago-old-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "old.sqlite");
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE prime_video_ids (episode_id INTEGER PRIMARY KEY, content_id TEXT NOT NULL) STRICT");
  old.exec("INSERT INTO prime_video_ids VALUES (1, 'B01BLX41NG')");
  old.close();
  for (let opened = 0; opened < 2; opened += 1) {
    const database = createDatabase(path);
    assert.deepEqual({ ...database.prepare("SELECT * FROM prime_video_ids").get() },
      { episode_id: 1, content_id: "B01BLX41NG", seconds: null });
    database.close();
  }
});
