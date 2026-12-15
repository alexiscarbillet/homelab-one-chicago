import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { replaceEpisodeCatalog } from "../src/catalog.js";
import { createApp } from "../src/app.js";
import { createDatabase } from "../src/database.js";
import { createRokuConfig } from "../src/roku.js";

const FIXTURE_SHOWS = [
  {
    key: "fire",
    id: 59,
    name: "Chicago Fire",
    url: "https://www.tvmaze.com/shows/59/chicago-fire",
    episodes: [{
      tvmazeId: 1001, series: "fire", season: 1, number: 1, name: "First Fire",
      airdate: "2020-01-01", airtime: "20:00", airstamp: "2020-01-02T01:00:00.000Z",
      runtime: 60, url: "https://www.tvmaze.com/episodes/1001/first-fire"
    }, {
      tvmazeId: 1002, series: "fire", season: 1, number: 2, name: "Second Fire",
      airdate: "2020-01-02", airtime: "20:00", airstamp: "2020-01-03T01:00:00.000Z",
      runtime: 60, url: "https://www.tvmaze.com/episodes/1002/second-fire"
    }]
  },
  {
    key: "pd",
    id: 56,
    name: "Chicago P.D.",
    url: "https://www.tvmaze.com/shows/56/chicago-pd",
    episodes: [{
      tvmazeId: 2001, series: "pd", season: 1, number: 1, name: "First P.D.",
      airdate: "2020-01-01", airtime: "22:00", airstamp: "2020-01-02T03:00:00.000Z",
      runtime: 60, url: "https://www.tvmaze.com/episodes/2001/first-pd"
    }]
  },
  {
    key: "med",
    id: 2246,
    name: "Chicago Med",
    url: "https://www.tvmaze.com/shows/2246/chicago-med",
    episodes: [{
      tvmazeId: 3001, series: "med", season: 1, number: 1, name: "First Med",
      airdate: "2020-01-01", airtime: "21:00", airstamp: "2020-01-02T02:00:00.000Z",
      runtime: 60, url: "https://www.tvmaze.com/episodes/3001/first-med"
    }]
  },
  {
    key: "justice",
    id: 12327,
    name: "Chicago Justice",
    url: "https://www.tvmaze.com/shows/12327/chicago-justice",
    episodes: [{
      tvmazeId: 4001, series: "justice", season: 1, number: 1, name: "First Justice",
      airdate: "2020-01-03", airtime: "21:00", airstamp: "2020-01-04T02:00:00.000Z",
      runtime: 60, url: "https://www.tvmaze.com/episodes/4001/first-justice"
    }]
  }
];

async function startApp(t, { rokuConfig, fetchImpl, env = { DEV_IDENTITY: "admin:alice" } } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "one-chicago-test-"));
  const dbPath = join(directory, "one-chicago.sqlite");
  const database = createDatabase(dbPath);
  replaceEpisodeCatalog(database, FIXTURE_SHOWS, []);
  database.close();

  const server = createApp({
    dbPath,
    rokuConfig: rokuConfig ?? createRokuConfig({}),
    env,
    ...(fetchImpl ? { fetchImpl } : {})
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  t.after(async () => {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    await rm(directory, { recursive: true, force: true });
  });
  return `http://127.0.0.1:${address.port}`;
}

async function request(baseUrl, path, options = {}) {
  const headers = {
    ...(options.body ? { "Content-Type": "application/json" } : {}),
    ...(["POST", "PUT"].includes(options.method)
      ? { "X-One-Chicago-Action": "1" }
      : {}),
    ...options.headers
  };
  const response = await fetch(`${baseUrl}${path}`, { ...options, headers });
  const body = response.headers.get("content-type")?.includes("application/json")
    ? await response.json()
    : await response.text();
  return { response, body };
}

// The household's order (data/watch-order.json) decides, not the air dates of these fixtures:
// Fire 1x01, Fire 1x02, P.D. 1x01, Med 1x01, Justice 1x01.
test("serves episodes in the household's order and per-series and overall progress", async (t) => {
  const baseUrl = await startApp(t);
  const episodes = await request(baseUrl, "/api/episodes");
  const progress = await request(baseUrl, "/api/progress");

  assert.deepEqual(
    episodes.body.episodes.slice(0, 3).map((episode) => episode.name),
    ["First Fire", "Second Fire", "First P.D."]
  );
  assert.equal(progress.body.overall.total, 5);
  assert.equal(progress.body.overall.watched, 0);
  assert.equal(progress.body.nextEpisode.name, "First Fire");
  assert.deepEqual(
    progress.body.series.map((series) => [series.key, series.total]),
    [["fire", 2], ["pd", 1], ["med", 1], ["justice", 1]]
  );
});

test("updates, corrects, filters, and resets watch progress", async (t) => {
  const baseUrl = await startApp(t);
  const markWatched = await request(baseUrl, "/api/episodes/1001/progress", {
    method: "PUT",
    body: JSON.stringify({ watched: true })
  });
  const filtered = await request(baseUrl, "/api/episodes?show=fire&status=unwatched");
  const corrected = await request(baseUrl, "/api/episodes/1001/progress", {
    method: "PUT",
    body: JSON.stringify({ watched: false })
  });
  const reset = await request(baseUrl, "/api/progress/reset", { method: "POST" });

  assert.equal(markWatched.body.progress.overall.watched, 1);
  assert.equal(markWatched.body.progress.nextEpisode.name, "Second Fire");
  assert.deepEqual(filtered.body.episodes.map((episode) => episode.name), ["Second Fire"]);
  assert.equal(corrected.body.progress.nextEpisode.name, "First Fire");
  assert.equal(reset.body.progress.overall.watched, 0);
});

test("sets where we are in one series or in the whole chronology", async (t) => {
  const baseUrl = await startApp(t);
  const here = async (episodeId, scope) => request(baseUrl, "/api/progress/position", {
    method: "PUT",
    body: JSON.stringify({ episodeId, scope })
  });
  const watched = async () => (await request(baseUrl, "/api/episodes?status=watched")).body.episodes.map(({ name }) => name);

  assert.equal((await here(1002, "series")).body.progress.overall.watched, 2);
  assert.deepEqual(await watched(), ["First Fire", "Second Fire"]);
  const before = (await request(baseUrl, "/api/episodes?show=fire")).body.episodes[0].watchedAt;

  // Order: First Fire, Second Fire, First P.D., First Med, First Justice.
  await here(3001, "all");
  assert.deepEqual(await watched(), ["First Fire", "Second Fire", "First P.D.", "First Med"]);
  assert.equal((await request(baseUrl, "/api/episodes?show=fire")).body.episodes[0].watchedAt, before);

  await here(1001, "series");
  assert.deepEqual(await watched(), ["First Fire", "First P.D.", "First Med"]);
  assert.equal((await here(999, "series")).response.status, 404);
  assert.equal((await here(1001, "everything")).response.status, 400);
});

test("requires a same-app action header and validates progress input", async (t) => {
  const baseUrl = await startApp(t);
  const noHeader = await fetch(`${baseUrl}/api/progress/reset`, { method: "POST" });
  const badPayload = await request(baseUrl, "/api/episodes/1001/progress", {
    method: "PUT",
    body: JSON.stringify({ watched: "yes" })
  });

  assert.equal(noHeader.status, 403);
  assert.equal(badPayload.response.status, 400);
});

test("launches only the configured Roku channel", async (t) => {
  const requests = [];
  const rokuConfig = createRokuConfig({
    ROKU_HOST: "192.168.1.50",
    ROKU_CHANNEL_ID: "151908",
    ROKU_CHANNEL_NAME: "Peacock"
  });
  const baseUrl = await startApp(t, {
    rokuConfig,
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return new Response("", { status: 200 });
    }
  });
  const launch = await request(baseUrl, "/api/roku/launch", { method: "POST" });

  assert.equal(launch.response.status, 200);
  assert.deepEqual(launch.body, { launched: true, channelName: "Peacock", episodeRequested: false });
  assert.equal(requests[0].url, "http://192.168.1.50:8060/launch/151908");
  assert.equal(requests[0].options.method, "POST");
});

test("sends only the Play key for pause and resume", async (t) => {
  const requests = [];
  const baseUrl = await startApp(t, {
    rokuConfig: createRokuConfig({ ROKU_HOST: "192.168.1.50", ROKU_CHANNEL_ID: "13" }),
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return new Response("", { status: 200 });
    }
  });
  const pressed = await request(baseUrl, "/api/roku/play-pause", { method: "POST" });

  assert.equal(pressed.response.status, 200);
  assert.deepEqual(pressed.body, { pressed: true });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "http://192.168.1.50:8060/keypress/Play");
  assert.equal(requests[0].options.method, "POST");

  const unconfigured = await startApp(t);
  const refused = await request(unconfigured, "/api/roku/play-pause", { method: "POST" });
  assert.equal(refused.response.status, 503);
});

test("imports a season, and follows an episode only when asked", async (t) => {
  const baseUrl = await startApp(t, {
    rokuConfig: createRokuConfig({ ROKU_HOST: "192.168.1.50", ROKU_CHANNEL_ID: "13" }),
    fetchImpl: async () => new Response("", { status: 200 })
  });
  const contentId = "amzn1.dv.gti.0a1b2c3d-0a1b-2c3d-4e5f-0a1b2c3d4e5f";
  const send = (method, path, body) => request(baseUrl, path, { method, ...(body ? { body: JSON.stringify(body) } : {}) });

  const imported = await send("PUT", "/api/prime-video/season",
    { series: "fire", season: 1, episodes: [{ number: 1, contentId, seconds: 2500 }], seasons: [{ season: 2, contentId }] });
  assert.deepEqual(imported.body, { saved: 1, unknown: [], inCatalog: 2 });
  assert.equal((await send("PUT", "/api/prime-video/season", { series: "fire" })).response.status, 400);
  assert.deepEqual((await request(baseUrl, "/api/prime-video/seasons")).body.seasons, [{ series: "fire", season: 2, contentId }]);

  const status = async () => (await request(baseUrl, "/api/roku/autoplay")).body;
  await send("POST", "/api/roku/launch", { episodeId: 1001 });
  assert.equal((await status()).active, false);
  await send("POST", "/api/roku/launch", { episodeId: 1001, autoplay: true });
  assert.deepEqual((await status()).episode, { id: 1001, label: "Chicago Fire S01E01", name: "First Fire" });
  assert.equal((await send("POST", "/api/roku/autoplay/stop")).body.active, false);
  // Without a link the channel opens, but there is nothing to follow.
  await send("POST", "/api/roku/launch", { episodeId: 1002, autoplay: true });
  assert.equal((await status()).active, false);

  // A link typed by hand has no known length.
  const edited = await send("PUT", "/api/episodes/1001/prime-video", { link: "B01BLX41NG" });
  assert.equal(edited.body.episode.primeVideoSeconds, null);
});

test("opens a saved Prime Video episode, and only the channel without one", async (t) => {
  const urls = [];
  const baseUrl = await startApp(t, {
    rokuConfig: createRokuConfig({ ROKU_HOST: "192.168.1.50", ROKU_CHANNEL_ID: "13" }),
    fetchImpl: async (url) => {
      urls.push(url);
      return new Response("", { status: 200 });
    }
  });
  const save = (id, link) => request(baseUrl, `/api/episodes/${id}/prime-video`, {
    method: "PUT",
    body: JSON.stringify({ link })
  });
  const launch = (episodeId) => request(baseUrl, "/api/roku/launch", {
    method: "POST",
    body: JSON.stringify({ episodeId })
  });

  const saved = await save(1001, "https://www.primevideo.com/detail/B01BLX41NG/ref=share");
  assert.equal(saved.response.status, 200);
  assert.equal(saved.body.episode.primeVideoId, "B01BLX41NG");
  assert.equal((await launch(1001)).body.episodeRequested, true);
  assert.equal(urls.at(-1), "http://192.168.1.50:8060/launch/13?contentID=B01BLX41NG&mediaType=episode");

  assert.equal((await save(1001, null)).body.episode.primeVideoId, null);
  assert.equal((await launch(1001)).body.episodeRequested, false);
  assert.equal(urls.at(-1), "http://192.168.1.50:8060/launch/13");

  assert.equal((await save(1001, "https://example.com/detail/B01BLX41NG")).response.status, 400);
  assert.equal((await save(9999, "B01BLX41NG")).response.status, 404);
  assert.equal((await launch(9999)).response.status, 404);
  assert.equal(urls.length, 2);
});

test("does not send Prime Video IDs to another channel", async (t) => {
  const urls = [];
  const baseUrl = await startApp(t, {
    rokuConfig: createRokuConfig({ ROKU_HOST: "192.168.1.50", ROKU_CHANNEL_ID: "151908" }),
    fetchImpl: async (url) => {
      urls.push(url);
      return new Response("", { status: 200 });
    }
  });
  await request(baseUrl, "/api/episodes/1001/prime-video", {
    method: "PUT",
    body: JSON.stringify({ link: "B01BLX41NG" })
  });
  const launch = await request(baseUrl, "/api/roku/launch", {
    method: "POST",
    body: JSON.stringify({ episodeId: 1001 })
  });

  assert.equal(launch.body.episodeRequested, false);
  assert.deepEqual(urls, ["http://192.168.1.50:8060/launch/151908"]);
});

test("reports an unreachable Roku without leaking errors in metrics", async (t) => {
  const rokuConfig = createRokuConfig({
    ROKU_HOST: "192.168.1.50",
    ROKU_CHANNEL_ID: "151908"
  });
  const baseUrl = await startApp(t, {
    rokuConfig,
    fetchImpl: async () => {
      throw new Error("private device address must not be logged");
    }
  });
  const launch = await request(baseUrl, "/api/roku/launch", { method: "POST" });
  const metrics = await request(baseUrl, "/metrics");

  assert.equal(launch.response.status, 502);
  assert.equal(launch.body.error, "The Roku device could not be reached.");
  assert.match(metrics.body, /homelab_one_chicago_roku_up 0/);
  assert.match(metrics.body, /homelab_one_chicago_roku_power_on -1/);
  assert.doesNotMatch(metrics.body, /192\.168\.1\.50|private device address/);
});

test("exposes Roku power, active app, and Wi-Fi metrics", async (t) => {
  const rokuConfig = createRokuConfig({
    ROKU_HOST: "roku.home.arpa",
    ROKU_CHANNEL_ID: "151908"
  });
  const fetchImpl = async (url) => {
    if (url.endsWith("/query/device-info")) {
      return new Response("<device-info><power-mode>PowerOn</power-mode></device-info>");
    }
    if (url.endsWith("/query/active-app")) {
      return new Response('<active-app><app id="12">Peacock &amp; TV</app></active-app>');
    }
    return new Response("<wifi-interfaces><signal-quality>87</signal-quality></wifi-interfaces>");
  };
  const baseUrl = await startApp(t, { rokuConfig, fetchImpl });
  const metrics = await request(baseUrl, "/metrics");

  assert.match(metrics.body, /homelab_one_chicago_roku_up 1/);
  assert.match(metrics.body, /homelab_one_chicago_roku_power_on 1/);
  assert.match(metrics.body, /homelab_one_chicago_roku_wifi_signal_quality_percent 87/);
  assert.match(metrics.body, /roku_active_app_info\{id="12",name="Peacock & TV"\} 1/);
});

test("rejects non-private Roku addresses and malformed channel IDs", () => {
  assert.throws(
    () => createRokuConfig({ ROKU_HOST: "example.com", ROKU_CHANNEL_ID: "12" }),
    /private IPv4 address/
  );
  assert.throws(
    () => createRokuConfig({ ROKU_HOST: "192.168.1.50", ROKU_CHANNEL_ID: "../admin" }),
    /unsupported characters/
  );
  assert.throws(
    () => createRokuConfig({ ROKU_HOST: "192.168.1.50", ROKU_CHANNEL_ID: ".." }),
    /unsupported characters/
  );
  assert.throws(
    () => createRokuConfig({ ROKU_HOST: "192.168.1.50" }),
    /Set both/
  );
});

test("the page can be installed: its icon, manifest and images resolve", async (t) => {
  const base = await startApp(t);
  const page = await (await fetch(`${base}/`)).text();
  const linked = [...page.matchAll(/<link rel="(?:icon|apple-touch-icon|manifest)" href="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(linked.length, 3);
  const manifest = await (await fetch(`${base}/manifest.webmanifest`)).json();
  for (const path of [...linked, ...manifest.icons.map((icon) => icon.src)]) {
    const response = await fetch(`${base}${path}`);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get("content-type"), /^(image\/|application\/manifest\+json)/, path);
    await response.arrayBuffer();
  }
});
