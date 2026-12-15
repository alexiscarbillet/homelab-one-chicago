import assert from "node:assert/strict";
import test from "node:test";
import { createAutoplay } from "../src/autoplay.js";
import { listOrderedEpisodes, replaceEpisodeCatalog } from "../src/catalog.js";
import { createDatabase } from "../src/database.js";
import { createRokuConfig } from "../src/roku.js";

const LENGTH = 2500;
const gti = (n) => `amzn1.dv.gti.0a1b2c3d-0a1b-2c3d-4e5f-${String(n).padStart(12, "0")}`;

// A Roku whose player the test sets, a clock it moves, and Fire 1x01 to 1x06 with links.
function setup(t, { count = 6, linked = count } = {}) {
  const database = createDatabase(":memory:");
  replaceEpisodeCatalog(database, [["fire", 59], ["pd", 56], ["med", 2246], ["justice", 12327]].map(([key, id]) => ({
    key, id, name: `Chicago ${key}`, url: `https://www.tvmaze.com/shows/${id}`,
    episodes: Array.from({ length: key === "fire" ? count : 1 }, (_, index) => ({
      tvmazeId: id * 100 + index + 1, series: key, season: key === "fire" ? 1 : 30, number: index + 1, name: `${key} ${index + 1}`,
      airdate: key === "fire" ? `2012-10-0${index + 1}` : "2040-01-01", airtime: "20:00", airstamp: null, runtime: 60,
      url: `https://www.tvmaze.com/episodes/${id * 100 + index + 1}`
    }))
  })), []);
  for (let n = 1; n <= linked; n += 1) {
    database.prepare("INSERT INTO prime_video_ids VALUES (?, ?, ?)").run(5900 + n, gti(n), LENGTH);
  }
  const tv = { on: true, app: "13", state: "close", seconds: null, launched: [], keys: [] };
  let time = Date.parse("2026-12-15T20:00:00Z");
  const autoplay = createAutoplay({
    database,
    rokuConfig: createRokuConfig({ ROKU_HOST: "192.168.1.50", ROKU_CHANNEL_ID: "13", ROKU_CHANNEL_NAME: "Prime Video" }),
    clock: () => new Date(time),
    fetchImpl: async (url) => {
      if (!tv.on) throw new Error("unreachable");
      const { pathname, searchParams } = new URL(url);
      if (pathname.startsWith("/launch/")) {
        tv.launched.push(searchParams.get("contentID"));
        return new Response("");
      }
      if (pathname.startsWith("/keypress/")) {
        tv.keys.push(pathname);
        return new Response("");
      }
      if (pathname === "/query/active-app") return new Response(`<active-app><app id="${tv.app}">App</app></active-app>`);
      const playing = ["play", "pause"].includes(tv.state);
      return new Response(`<player error="false" state="${tv.state}">${playing
        ? `<plugin id="13" name="Prime Video"/><position>${tv.seconds * 1000} ms</position>` : ""}</player>`);
    }
  });
  t.after(() => { autoplay.stop(); database.close(); });
  return {
    autoplay, database, tv,
    episodes: () => listOrderedEpisodes(database),
    watched: () => listOrderedEpisodes(database).filter(({ watchedAt }) => watchedAt).map(({ number }) => number),
    async at(seconds, changes = {}) {
      time += seconds * 1000;
      Object.assign(tv, changes);
      await autoplay.tick();
      return autoplay.status();
    }
  };
}

async function watching(app) {
  app.autoplay.start(app.episodes()[0]);
  return app.at(30, { state: "play", seconds: 20 });
}

test("marks the episode at its end and opens the next one after a countdown", async (t) => {
  const app = setup(t);
  assert.equal((await watching(app)).phase, "watching");
  assert.equal((await app.at(2300, { seconds: 2320 })).phase, "watching");
  assert.deepEqual(app.watched(), []);

  // Past the listed length the episode can still be running.
  assert.equal((await app.at(300, { seconds: LENGTH + 200 })).phase, "watching");
  assert.deepEqual(app.watched(), []);

  const ended = await app.at(5, { state: "close" });
  assert.equal(ended.phase, "countdown");
  assert.equal(ended.next.label, "Chicago fire S01E02");
  assert.deepEqual(app.watched(), [1]);
  await app.at(5);
  assert.deepEqual(app.tv.launched, []);
  await app.at(11);
  assert.deepEqual(app.tv.launched, [gti(2)]);

  // The Roku still reports the end of the first episode: the second must not be marked.
  assert.equal((await app.at(25, { state: "play", seconds: LENGTH - 2 })).phase, "starting");
  assert.equal((await app.at(5, { seconds: 4 })).phase, "watching");
  assert.deepEqual(app.watched(), [1]);
});

test("a pause waits as long as needed", async (t) => {
  const app = setup(t);
  await watching(app);
  const paused = await app.at(600, { state: "pause", seconds: 600 });
  assert.equal(paused.paused, true);
  assert.equal((await app.at(3 * 3600)).phase, "watching");
  assert.equal((await app.at(60, { state: "play", seconds: 650 })).paused, false);
  assert.deepEqual(app.tv.launched, []);
});

test("takes over when Prime Video starts its own next episode or returns to its pages", async (t) => {
  for (const after of [{ state: "play", seconds: 3 }, { state: "close" }]) {
    const app = setup(t);
    await watching(app);
    await app.at(2400, { seconds: 2420 });
    assert.equal((await app.at(5, after)).phase, "countdown");
    assert.deepEqual(app.watched(), [1]);
  }
});

test("opens nothing when somebody leaves, starts something else or turns the TV off", async (t) => {
  for (const [seconds, change, reason] of [
    [1000, { app: "12", state: "close" }, /closed on the TV/],
    [2450, { app: "12", state: "close" }, /closed on the TV/],
    [1000, { state: "close" }, /before its end/],
    [1000, { seconds: 2 }, /Another video/]
  ]) {
    const app = setup(t);
    await watching(app);
    await app.at(seconds, { seconds });
    let status = await app.at(5, change);
    if (change.app) {
      assert.equal(status.active, true);
      await app.at(5);
      status = await app.at(5);
    }
    assert.equal(status.active, false);
    assert.match(status.message, reason);
    assert.deepEqual(app.watched(), []);
    assert.deepEqual(app.tv.launched, []);
  }
  const app = setup(t);
  await watching(app);
  app.tv.on = false;
  for (let i = 0; i < 5; i += 1) assert.equal((await app.at(5)).active, true);
  assert.match((await app.at(5)).message, /does not answer/);
});

test("can be cancelled during the countdown, or by leaving Prime Video", async (t) => {
  const app = setup(t);
  await watching(app);
  await app.at(2480, { seconds: LENGTH });
  assert.equal((await app.at(5, { state: "close" })).phase, "countdown");
  app.autoplay.stop();
  assert.equal((await app.at(60)).active, false);
  assert.deepEqual(app.tv.launched, []);

  const left = setup(t);
  await watching(left);
  await left.at(2480, { seconds: LENGTH });
  await left.at(5, { state: "close" });
  assert.match((await left.at(20, { app: "12", state: "close" })).message, /was not opened/);
  assert.deepEqual(left.tv.launched, []);
});

test("stops with the reason when the next episode has no link, and after four in a row", async (t) => {
  const app = setup(t, { linked: 1 });
  await watching(app);
  await app.at(2480, { seconds: LENGTH });
  assert.match((await app.at(5, { state: "close" })).message, /S01E02 has no Prime Video link/);

  const long = setup(t);
  await watching(long);
  for (let n = 1; n <= 3; n += 1) {
    await long.at(2480, { seconds: LENGTH });
    await long.at(5, { state: "close" });
    await long.at(20);
    await long.at(30, { state: "play", seconds: 10 });
  }
  await long.at(2480, { seconds: LENGTH });
  assert.match((await long.at(5, { state: "close" })).message, /Still there\? 4 episodes/);
  assert.deepEqual(long.tv.launched, [gti(2), gti(3), gti(4)]);
  assert.deepEqual(long.watched(), [1, 2, 3, 4]);
});

test("accepts the highlighted profile once, only after an automatic launch", async (t) => {
  const app = setup(t);
  app.autoplay.start(app.episodes()[0]);
  await app.at(30);
  await app.at(30);
  assert.deepEqual(app.tv.keys, []); // launched by hand: somebody chooses
  await app.at(30, { state: "play", seconds: 10 });
  await app.at(2480, { seconds: LENGTH });
  await app.at(5, { state: "close" });
  await app.at(20);
  await app.at(5);
  assert.deepEqual(app.tv.keys, []); // too early
  await app.at(20, { state: "open" });
  assert.deepEqual(app.tv.keys, []); // already loading
  await app.at(5, { state: "close" });
  await app.at(5);
  assert.deepEqual(app.tv.keys, ["/keypress/Select"]);
  assert.equal((await app.at(5, { state: "play", seconds: 3 })).phase, "watching");
  await app.at(5);
  assert.equal(app.tv.keys.length, 1);
});

test("the TV's own menu does not stop it", async (t) => {
  const app = setup(t);
  await watching(app);
  await app.at(1000, { seconds: 1000 });
  await app.at(5, { app: "menu", state: "close" });
  assert.equal((await app.at(5, { app: "13", state: "play", seconds: 1002 })).phase, "watching");
});

test("gives up when the episode never starts", async (t) => {
  const app = setup(t);
  app.autoplay.start(app.episodes()[0]);
  assert.equal((await app.at(300)).phase, "starting");
  assert.match((await app.at(400)).message, /did not start/);
});
