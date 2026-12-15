import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { seasonsToSave } from "../public/prime-page.js";
import { createFolderWatch, importFile, pageToOpen } from "../scripts/import-season-pages.js";

const ID = "0ABCDEFGHIJKLMNOPQRSTUVWXY";

function folder(t) {
  const path = mkdtempSync(join(tmpdir(), "one-chicago-pages-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

function page({ listed = 1 } = {}) {
  const body = {
    atf: { state: { detail: { headerDetail: { a: { titleType: "season", parentTitle: "Chicago Med", seasonNumber: 2 } } } } },
    btf: { state: { detail: { detail: { "amzn1.dv.gti.x": { titleType: "episode", episodeNumber: 1, duration: 2500 } } }, episodeList: { totalCardSize: listed } } }
  };
  return `<script id="dv-web-page-hydration-data" type="application/json">${JSON.stringify({ init: { preparations: { body } } })}</script>`;
}

test("sees a saved page once, when it is completely written", (t) => {
  const path = folder(t);
  const changed = createFolderWatch(path);
  writeFileSync(join(path, "season.html"), "half");
  writeFileSync(join(path, "photo.jpg"), "x");
  assert.deepEqual(changed(), []);
  writeFileSync(join(path, "season.html"), "half and the rest");
  assert.deepEqual(changed(), []);
  assert.deepEqual(changed().map(({ name }) => name), ["season.html"]);
  assert.deepEqual(changed(), []);
  writeFileSync(join(path, "season.html"), "saved again, longer than before");
  changed();
  assert.deepEqual(changed().map(({ name }) => name), ["season.html"]);
});

test("sends a season page to the app, and nothing for another file", (t) => {
  const path = join(folder(t), "page.html");
  const calls = [];
  const api = (...call) => {
    calls.push(call);
    return { saved: 1, unknown: [], inCatalog: 1 };
  };
  writeFileSync(path, "<p>a recipe</p>");
  assert.match(importFile(path, api).reason, /not a saved Prime Video season page/);
  assert.equal(calls.length, 0);

  writeFileSync(path, page());
  const result = importFile(path, api);
  assert.deepEqual([result.complete, result.saved, result.notes], [true, 1, []]);
  assert.deepEqual(calls, [["PUT", "/api/prime-video/season", {
    series: "med", season: 2, episodes: [{ number: 1, contentId: "amzn1.dv.gti.x", seconds: 2500 }], seasons: []
  }]]);

  writeFileSync(path, page({ listed: 23 }));
  assert.equal(importFile(path, api).complete, false);
});

test("lists the seasons left in viewing order and finds their page", () => {
  const episode = (series, season, watchedAt = null, primeVideoId = null) =>
    ({ series, seriesName: `Chicago ${series}`, season, watchedAt, primeVideoId });
  const left = seasonsToSave([episode("Fire", 4, "2026"), episode("Med", 2), episode("Fire", 5, null, "x"), episode("PD", 4), episode("Med", 2)]);
  assert.deepEqual(left.map(({ series, season }) => [series, season]), [["Med", 2], ["PD", 4]]);

  assert.deepEqual(pageToOpen(left[0], [{ series: "Med", season: 2, contentId: ID }]),
    { url: `https://www.primevideo.com/detail/${ID}`, direct: true });
  assert.deepEqual(pageToOpen(left[0], [{ series: "Med", season: 3, contentId: ID }]),
    { url: "https://www.primevideo.com/search?phrase=Chicago+Med", direct: false });
});
