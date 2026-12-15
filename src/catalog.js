import WATCH_ORDER from "../data/watch-order.json" with { type: "json" };
import { TVMAZE_SHOWS } from "./tvmaze.js";

export const SERIES = TVMAZE_SHOWS.map(({ key }) => key);

// Between episodes aired at the same time.
const SERIES_ORDER = new Map([
  ["med", 0],
  ["fire", 1],
  ["pd", 2],
  ["justice", 3]
]);

// The household's viewing order (data/watch-order.json, from an in-universe timeline): the place of
// each listed episode, and the crossover parts of other shows to watch just before it.
export function indexWatchOrder(order) {
  const positions = new Map();
  const notes = new Map();
  let pending = [];
  for (const item of order) {
    if (typeof item?.other === "string") {
      pending.push(item.title ? `${item.other} \u201c${item.title}\u201d` : item.other);
      continue;
    }
    const match = /^(fire|pd|med|justice) (\d+)x(\d+)$/.exec(item?.episode ?? "");
    const key = match && `${match[1]} ${Number(match[2])}x${Number(match[3])}`;
    if (!key || positions.has(key)) {
      throw new Error(`watch-order.json: invalid or repeated entry "${item?.episode}".`);
    }
    positions.set(key, positions.size);
    if (pending.length) {
      notes.set(key, pending);
      pending = [];
    }
  }
  return { positions, notes };
}

const HOUSEHOLD_ORDER = indexWatchOrder(WATCH_ORDER.order);

// LAST_SEASONS="fire=11,justice=0": the last season to show of a series, 0 to hide it. The others are
// shown whole. Nothing is deleted: hidden episodes keep their links and watched dates.
export function parseLastSeasons(value = "") {
  const limits = new Map();
  for (const item of value.split(",").map((part) => part.trim()).filter(Boolean)) {
    const [, series, season] = /^([a-z]+)=(\d{1,2})$/.exec(item) ?? [];
    if (!SERIES.includes(series) || limits.has(series)) {
      throw new Error(`LAST_SEASONS: invalid or repeated entry "${item}".`);
    }
    limits.set(series, Number(season));
  }
  return limits;
}

const HOUSEHOLD_LAST_SEASONS = parseLastSeasons(process.env.LAST_SEASONS);

function validateCrossovers(crossovers, episodesByKey) {
  if (!Array.isArray(crossovers)) {
    throw new Error("The crossover map must be an array.");
  }

  const eventIds = new Set();
  const mappedEpisodes = new Set();
  return crossovers.map((event) => {
    if (!event || typeof event.id !== "string" ||
        !/^[a-z0-9][a-z0-9-]{0,79}$/.test(event.id) ||
        eventIds.has(event.id) || typeof event.title !== "string" ||
        event.title.trim().length === 0 || event.title.length > 120 ||
        typeof event.sourceUrl !== "string" ||
        new URL(event.sourceUrl).hostname !== "en.wikipedia.org" ||
        !event.sourceUrl.startsWith("https://") ||
        !Array.isArray(event.episodes) || event.episodes.length < 2) {
      throw new Error("The crossover map contains an invalid event.");
    }
    eventIds.add(event.id);

    const positions = new Set();
    const entries = event.episodes.map((reference) => {
      if (!reference || typeof reference.series !== "string" ||
          !Number.isSafeInteger(reference.season) || reference.season < 1 ||
          !Number.isSafeInteger(reference.number) || reference.number < 1 ||
          typeof reference.title !== "string" ||
          !Number.isSafeInteger(reference.position) || reference.position < 1 ||
          positions.has(reference.position)) {
        throw new Error(`Crossover "${event.id}" contains an invalid episode reference.`);
      }
      positions.add(reference.position);
      const key = `${reference.series}:${reference.season}:${reference.number}`;
      const episode = episodesByKey.get(key);
      if (!episode || episode.name !== reference.title) {
        throw new Error(`Crossover "${event.id}" could not match ${key} "${reference.title}".`);
      }
      if (mappedEpisodes.has(episode.tvmazeId)) {
        throw new Error(`Episode ${key} appears in multiple crossover positions.`);
      }
      mappedEpisodes.add(episode.tvmazeId);
      return { episodeId: episode.tvmazeId, position: reference.position };
    });
    const orderedPositions = [...positions].sort((a, b) => a - b);
    if (orderedPositions.length !== entries.length ||
        orderedPositions.some((position, index) => position !== index + 1)) {
      throw new Error(`Crossover "${event.id}" positions must be consecutive, starting at 1.`);
    }
    return { id: event.id, title: event.title.trim(), sourceUrl: event.sourceUrl, episodes: entries };
  });
}

export function replaceEpisodeCatalog(database, shows, crossovers, importedAt = new Date()) {
  const seriesKeys = new Set(Array.isArray(shows) ? shows.map((show) => show.key) : []);
  if (shows?.length !== SERIES.length || !SERIES.every((key) => seriesKeys.has(key))) {
    throw new Error(`The catalog must contain exactly ${TVMAZE_SHOWS.map(({ name }) => name).join(", ")}.`);
  }
  const episodes = shows.flatMap((show) => show.episodes);
  const episodesByKey = new Map();
  const tvmazeIds = new Set();
  for (const episode of episodes) {
    const key = `${episode.series}:${episode.season}:${episode.number}`;
    if (!SERIES_ORDER.has(episode.series) || episodesByKey.has(key) ||
        tvmazeIds.has(episode.tvmazeId)) {
      throw new Error(`The episode catalog contains a duplicate or unknown episode: ${key}.`);
    }
    episodesByKey.set(key, episode);
    tvmazeIds.add(episode.tvmazeId);
  }
  const validatedCrossovers = validateCrossovers(crossovers, episodesByKey);
  const timestamp = importedAt.toISOString();

  database.exec("BEGIN IMMEDIATE");
  try {
    const upsertShow = database.prepare(`
      INSERT INTO shows(series_key, tvmaze_id, name, url, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(series_key) DO UPDATE SET
        tvmaze_id = excluded.tvmaze_id,
        name = excluded.name,
        url = excluded.url,
        updated_at = excluded.updated_at
    `);
    const deactivateEpisodes = database.prepare("UPDATE episodes SET active = 0");
    deactivateEpisodes.run();

    for (const show of shows) {
      upsertShow.run(show.key, show.id, show.name, show.url, timestamp);
    }

    const upsertEpisode = database.prepare(`
      INSERT INTO episodes(
        tvmaze_id, series_key, season, number, name, airdate, airtime,
        airstamp, runtime, url, active
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(tvmaze_id) DO UPDATE SET
        series_key = excluded.series_key,
        season = excluded.season,
        number = excluded.number,
        name = excluded.name,
        airdate = excluded.airdate,
        airtime = excluded.airtime,
        airstamp = excluded.airstamp,
        runtime = excluded.runtime,
        url = excluded.url,
        active = 1
    `);
    for (const episode of episodes) {
      upsertEpisode.run(
        episode.tvmazeId,
        episode.series,
        episode.season,
        episode.number,
        episode.name,
        episode.airdate,
        episode.airtime,
        episode.airstamp,
        episode.runtime,
        episode.url
      );
    }

    database.prepare("DELETE FROM crossover_events").run();
    const addEvent = database.prepare(
      "INSERT INTO crossover_events(id, title, source_url) VALUES (?, ?, ?)"
    );
    const addEventEpisode = database.prepare(`
      INSERT INTO crossover_episodes(event_id, episode_id, position)
      VALUES (?, ?, ?)
    `);
    for (const event of validatedCrossovers) {
      addEvent.run(event.id, event.title, event.sourceUrl);
      for (const episode of event.episodes) {
        addEventEpisode.run(event.id, episode.episodeId, episode.position);
      }
    }

    database.prepare(`
      INSERT INTO catalog_state(id, imported_at, episode_count)
      VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        imported_at = excluded.imported_at,
        episode_count = excluded.episode_count
    `).run(timestamp, episodes.length);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }

  return { episodeCount: episodes.length, crossoverCount: validatedCrossovers.length };
}

export function listOrderedEpisodes(database, watchOrder = HOUSEHOLD_ORDER, lastSeasons = HOUSEHOLD_LAST_SEASONS) {
  const rows = database.prepare(`
    SELECT
      e.tvmaze_id, e.series_key, s.name AS series_name, e.season, e.number,
      e.name, e.airdate, e.airtime, e.airstamp, e.url, e.watched_at,
      ce.id AS crossover_id, ce.title AS crossover_title,
      ce.source_url AS crossover_source_url, cep.position AS crossover_position,
      pv.content_id AS prime_video_id, pv.seconds AS prime_video_seconds
    FROM episodes e
    JOIN shows s ON s.series_key = e.series_key
    LEFT JOIN crossover_episodes cep ON cep.episode_id = e.tvmaze_id
    LEFT JOIN crossover_events ce ON ce.id = cep.event_id
    LEFT JOIN prime_video_ids pv ON pv.episode_id = e.tvmaze_id
    WHERE e.active = 1
  `).all();

  rows.sort((a, b) => {
    const airdateOrder = a.airdate.localeCompare(b.airdate);
    if (airdateOrder !== 0) {
      return airdateOrder;
    }
    if (a.crossover_id && a.crossover_id === b.crossover_id) {
      return a.crossover_position - b.crossover_position;
    }
    const timeA = a.airstamp ?? `${a.airdate}T${a.airtime ?? "23:59"}:00`;
    const timeB = b.airstamp ?? `${b.airdate}T${b.airtime ?? "23:59"}:00`;
    const timeOrder = timeA.localeCompare(timeB);
    if (timeOrder !== 0) {
      return timeOrder;
    }
    const seriesOrder = SERIES_ORDER.get(a.series_key) - SERIES_ORDER.get(b.series_key);
    return seriesOrder || a.season - b.season || a.number - b.number;
  });

  // Then the household's order: a listed episode takes its place in the list; one that is not
  // listed (aired after the list was written) comes right after the last listed episode that aired
  // before it. The sort is stable, so unlisted episodes keep their air order.
  const keyOf = (row) => `${row.series_key} ${row.season}x${row.number}`;
  let lastListed = -1;
  const rank = new Map(rows.map((row) => {
    const position = watchOrder.positions.get(keyOf(row));
    if (position !== undefined) {
      lastListed = Math.max(lastListed, position);
      return [row, position];
    }
    return [row, lastListed + 0.5];
  }));
  rows.sort((a, b) => rank.get(a) - rank.get(b));

  const shown = rows.filter((row) => row.season <= (lastSeasons.get(row.series_key) ?? Infinity));
  return shown.map((row, index) => ({
    id: row.tvmaze_id,
    series: row.series_key,
    seriesName: row.series_name,
    season: row.season,
    number: row.number,
    name: row.name,
    airdate: row.airdate,
    airtime: row.airtime,
    tvmazeUrl: row.url,
    watchedAt: row.watched_at,
    primeVideoId: row.prime_video_id,
    primeVideoSeconds: row.prime_video_seconds,
    overallPosition: index + 1,
    watchBefore: watchOrder.notes.get(keyOf(row)) ?? [],
    crossover: row.crossover_id ? {
      id: row.crossover_id,
      title: row.crossover_title,
      sourceUrl: row.crossover_source_url,
      position: row.crossover_position
    } : null
  }));
}

// "We are here": the episode and everything before it are watched, everything after it is not. In
// one series ("series") or in the whole chronology ("all"). Keeps the dates of those already watched.
export function setPosition(database, episode, scope, watchedAt) {
  const inScope = listOrderedEpisodes(database)
    .filter(({ series }) => scope === "all" || series === episode.series);
  // Within a series the numbers decide: a few episodes aired out of order.
  const reached = scope === "all"
    ? ({ overallPosition }) => overallPosition <= episode.overallPosition
    : ({ season, number }) => season < episode.season || (season === episode.season && number <= episode.number);
  const mark = database.prepare("UPDATE episodes SET watched_at = ? WHERE tvmaze_id = ?");
  database.exec("BEGIN IMMEDIATE");
  try {
    for (const item of inScope) {
      if (reached(item) !== (item.watchedAt !== null)) mark.run(reached(item) ? watchedAt : null, item.id);
    }
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function getProgress(database, lastSeasons = HOUSEHOLD_LAST_SEASONS) {
  const episodes = listOrderedEpisodes(database, HOUSEHOLD_ORDER, lastSeasons);
  const series = TVMAZE_SHOWS.filter(({ key }) => lastSeasons.get(key) !== 0).map(({ key, name }) => {
    const matching = episodes.filter((episode) => episode.series === key);
    const watched = matching.filter((episode) => episode.watchedAt !== null).length;
    return {
      key,
      name,
      watched,
      total: matching.length,
      percent: matching.length === 0 ? 0 : Math.round((watched / matching.length) * 100)
    };
  });
  const watched = episodes.filter((episode) => episode.watchedAt !== null).length;
  const state = database.prepare(
    "SELECT imported_at, episode_count FROM catalog_state WHERE id = 1"
  ).get();
  return {
    overall: {
      watched,
      total: episodes.length,
      percent: episodes.length === 0 ? 0 : Math.round((watched / episodes.length) * 100)
    },
    series,
    nextEpisode: episodes.find((episode) => episode.watchedAt === null) ?? null,
    importedAt: state?.imported_at ?? null,
    importedEpisodeCount: state?.episode_count ?? 0
  };
}
