// The Prime Video channel on Roku (GET http://<roku>:8060/query/apps lists the installed ones).
export const PRIME_VIDEO_CHANNEL_ID = "13";

const CONTENT_ID = new RegExp(
  "^(?:B0[A-Z0-9]{8}" + // ASIN, in amazon.* links
  "|0[A-Z0-9]{25}" + // in primevideo.com/detail links
  "|amzn1\\.dv\\.gti\\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$" // in the app's share links
);
const AMAZON_HOST = /^(?:www\.)?amazon\.(?:com|ca|fr|de|es|it|co\.uk|co\.jp|com\.br|com\.mx|com\.au)$/;

// Amazon has no public catalog API, so the ID comes from a link the user copies from Prime Video.
// Returns null when the text is not a Prime Video link or ID. The link itself is never fetched.
export function parsePrimeVideoId(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length === 0 || text.length > 2000) {
    return null;
  }
  if (CONTENT_ID.test(text)) {
    return text;
  }
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const primeHost = url.hostname === "primevideo.com" || url.hostname.endsWith(".primevideo.com");
  if (url.protocol !== "https:" || (!primeHost && !AMAZON_HOST.test(url.hostname))) {
    return null;
  }
  const candidate = url.searchParams.get("gti") ??
    url.pathname.match(/\/(?:detail|dp)\/(?:[^/]+\/)?([A-Z0-9]+)(?:\/|$)/)?.[1] ?? "";
  return CONTENT_ID.test(candidate) ? candidate : null;
}

const isCount = (value, max) => Number.isInteger(value) && value > 0 && value <= max;

// A season read from a saved page (public/prime-page.js). Returns null when anything in it is off.
export function parsePrimeSeason(payload, seriesKeys) {
  const { series, season, episodes, seasons = [] } = payload ?? {};
  const valid = seriesKeys.includes(series) && isCount(season, 99) &&
    Array.isArray(episodes) && episodes.length > 0 && episodes.length <= 60 &&
    episodes.every((episode) => isCount(episode?.number, 99) && CONTENT_ID.test(episode.contentId) &&
      (episode.seconds === null || isCount(episode.seconds, 20000))) &&
    new Set(episodes.map(({ number }) => number)).size === episodes.length &&
    Array.isArray(seasons) && seasons.length <= 60 &&
    seasons.every((item) => isCount(item?.season, 99) && CONTENT_ID.test(item.contentId));
  return valid ? { series, season, episodes, seasons } : null;
}

// Saves the IDs of one season. Numbers the catalog does not have are reported, not guessed.
export function savePrimeSeason(database, { series, season, episodes, seasons }) {
  const find = database.prepare(
    "SELECT tvmaze_id FROM episodes WHERE series_key = ? AND season = ? AND number = ? AND active = 1"
  );
  const saveEpisode = database.prepare(`
    INSERT INTO prime_video_ids(episode_id, content_id, seconds) VALUES (?, ?, ?)
    ON CONFLICT(episode_id) DO UPDATE SET content_id = excluded.content_id, seconds = excluded.seconds
  `);
  const saveSeason = database.prepare(`
    INSERT INTO prime_video_seasons(series_key, season, content_id) VALUES (?, ?, ?)
    ON CONFLICT(series_key, season) DO UPDATE SET content_id = excluded.content_id
  `);
  const unknown = [];
  database.exec("BEGIN IMMEDIATE");
  try {
    for (const { number, contentId, seconds } of episodes) {
      const id = find.get(series, season, number)?.tvmaze_id;
      if (id === undefined) unknown.push(number);
      else saveEpisode.run(id, contentId, seconds);
    }
    if (unknown.length < episodes.length) {
      for (const item of seasons) saveSeason.run(series, item.season, item.contentId);
    }
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
  const inCatalog = database.prepare(
    "SELECT COUNT(*) AS n FROM episodes WHERE series_key = ? AND season = ? AND active = 1"
  ).get(series, season).n;
  return { saved: episodes.length - unknown.length, unknown, inCatalog };
}

export function listPrimeSeasons(database) {
  return database.prepare(`
    SELECT series_key AS series, season, content_id AS contentId
    FROM prime_video_seasons ORDER BY series_key, season
  `).all();
}
