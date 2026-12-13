export const TVMAZE_SHOWS = [
  { key: "fire", id: 59, name: "Chicago Fire" },
  { key: "pd", id: 56, name: "Chicago P.D." },
  { key: "med", id: 2246, name: "Chicago Med" },
  { key: "justice", id: 12327, name: "Chicago Justice" }
];

const API_BASE = "https://api.tvmaze.com";
const REQUEST_TIMEOUT_MS = 10000;

async function fetchJson(url, fetchImpl) {
  const response = await fetchImpl(url, {
    headers: { Accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  if (!response.ok) {
    throw new Error(`TVMaze returned HTTP ${response.status}.`);
  }
  return response.json();
}

function isValidAirdate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isValidAirtime(value) {
  return value === null ||
    (typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value));
}

function normalizeEpisode(episode, show, today) {
  if (!episode || !Number.isSafeInteger(episode.id)) {
    throw new Error(`TVMaze returned an invalid episode ID for ${show.name}.`);
  }
  if (!Number.isSafeInteger(episode.season) || episode.season < 1 ||
      !Number.isSafeInteger(episode.number) || episode.number < 1) {
    return null;
  }
  if (episode.type !== "regular") {
    return null;
  }
  if (typeof episode.name !== "string" || episode.name.trim() === "") {
    throw new Error(`TVMaze returned an invalid episode title for ${show.name}.`);
  }
  if (episode.airdate === null || episode.airdate === undefined) {
    return null;
  }
  if (!isValidAirdate(episode.airdate)) {
    throw new Error(`TVMaze returned an invalid airdate for ${show.name} ${episode.name}.`);
  }
  if (episode.airdate > today) {
    return null;
  }
  if (!isValidAirtime(episode.airtime ?? null)) {
    throw new Error(`TVMaze returned invalid airtime for ${show.name} ${episode.name}.`);
  }
  if (typeof episode.url !== "string" ||
      new URL(episode.url).hostname !== "www.tvmaze.com" ||
      !episode.url.startsWith("https://")) {
    throw new Error(`TVMaze returned an invalid episode URL for ${show.name}.`);
  }

  const airstamp = episode.airstamp === null || episode.airstamp === undefined
    ? null
    : new Date(episode.airstamp).toISOString();
  const runtime = episode.runtime === null || episode.runtime === undefined
    ? null
    : episode.runtime;
  if (runtime !== null && (!Number.isSafeInteger(runtime) || runtime <= 0)) {
    throw new Error(`TVMaze returned an invalid runtime for ${show.name} ${episode.name}.`);
  }

  return {
    tvmazeId: episode.id,
    series: show.key,
    season: episode.season,
    number: episode.number,
    name: episode.name.trim(),
    airdate: episode.airdate,
    airtime: episode.airtime ?? null,
    airstamp,
    runtime,
    url: episode.url
  };
}

export async function fetchEpisodeCatalog({
  fetchImpl = fetch,
  today = new Date().toISOString().slice(0, 10)
} = {}) {
  const importedShows = await Promise.all(TVMAZE_SHOWS.map(async (show) => {
    const showData = await fetchJson(`${API_BASE}/shows/${show.id}`, fetchImpl);
    if (showData.id !== show.id || showData.name !== show.name ||
        typeof showData.url !== "string" || !showData.url.startsWith("https://www.tvmaze.com/")) {
      throw new Error(`TVMaze show ${show.id} did not match the expected ${show.name} record.`);
    }

    const episodesData = await fetchJson(`${API_BASE}/shows/${show.id}/episodes`, fetchImpl);
    if (!Array.isArray(episodesData)) {
      throw new Error(`TVMaze returned an invalid episode list for ${show.name}.`);
    }
    const episodes = episodesData
      .map((episode) => normalizeEpisode(episode, show, today))
      .filter((episode) => episode !== null);
    if (episodes.length === 0) {
      throw new Error(`TVMaze returned no aired regular episodes for ${show.name}.`);
    }

    return { ...show, url: showData.url, episodes };
  }));
  return importedShows;
}
