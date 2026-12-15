// Reads a season page saved from primevideo.com (Ctrl+S). The file stays in the browser: only the
// episode numbers, Amazon IDs and lengths are sent to the app. Titles are not compared, because the
// page is in the viewer's language.
const SHOWS = [
  ["fire", /chicago\s+fire/i],
  ["pd", /chicago\s+(?:p\.?\s?d\b|police)/i],
  ["med", /chicago\s+med/i],
  ["justice", /chicago\s+justice/i]
];

const compactId = (link) => /\/detail\/(0[A-Z0-9]{25})(?:[/?]|$)/.exec(link ?? "")?.[1];

// The data Prime Video puts in the page. It describes the first page that was opened: after going from
// a search, or from another season, to this one without a reload, it still describes that other page.
function readPageData(html) {
  const json = /<script[^>]*\bid="dv-web-page-hydration-data"[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1];
  let body;
  try {
    body = JSON.parse(json).init.preparations.body;
  } catch {
    return null;
  }
  const header = Object.values(body.atf?.state?.detail?.headerDetail ?? {})
    .find(({ titleType }) => titleType === "season");
  const series = SHOWS.find(([, name]) => name.test(`${header?.parentTitle ?? ""} ${header?.title ?? ""}`))?.[0];
  if (!series || !Number.isInteger(header.seasonNumber)) {
    return null;
  }
  const below = body.btf?.state ?? {};
  const episodes = Object.entries(below.detail?.detail ?? {})
    .filter(([, { titleType, episodeNumber }]) => titleType === "episode" && Number.isInteger(episodeNumber) && episodeNumber > 0)
    .map(([contentId, { episodeNumber, duration }]) => ({
      number: episodeNumber,
      contentId,
      seconds: Number.isInteger(duration) && duration > 0 ? duration : null
    }))
    .sort((a, b) => a.number - b.number);
  const seasons = Object.values(body.atf?.state?.seasons ?? {}).flat()
    .map(({ sequenceNumber, seasonLink }) => ({ season: sequenceNumber, contentId: compactId(seasonLink) }))
    .filter(({ season, contentId }) => Number.isInteger(season) && season > 0 && contentId);
  return {
    series,
    season: header.seasonNumber,
    episodes,
    // More than episodes.length when the page was saved before its whole list was loaded.
    listed: below.episodeList?.totalCardSize ?? episodes.length,
    seasons
  };
}

// The season as the page shows it.
function readPageScreen(html) {
  const visible = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "").replace(/&nbsp;|\u00a0/g, " ");
  // "Prime Video: Chicago Med - Saison 2"
  const title = /<title[^>]*>\s*(Prime Video[^<]*)/.exec(visible)?.[1].trim() ?? "";
  const series = SHOWS.find(([, name]) => name.test(title))?.[0];
  const season = Number(/(\d+)$/.exec(title)?.[1]);
  if (!series || !season) return null;
  const episodes = visible.split(/<li\b[^>]*\bid="av-ep-episode-\d+"/).slice(1).flatMap((item) => {
    const number = Number(/<h3\b[^>]*>(?:\s*<span\b[^>]*>)*\s*(\d+)\. /.exec(item)?.[1]);
    const contentId = /="(?:selector|synopsis)-(amzn1\.dv\.gti\.[0-9a-f-]+)"/.exec(item)?.[1];
    if (!number || !contentId) return [];
    const runtime = /data-testid="episode-runtime"[^>]*>([^<]*)/.exec(item)?.[1] ?? ""; // "1 h 2 min"
    const minutes = Number(/(\d+)\s*h/.exec(runtime)?.[1] ?? 0) * 60 + Number(/(\d+)\s*min/.exec(runtime)?.[1] ?? 0);
    return [{ number, contentId, seconds: minutes > 0 ? minutes * 60 : null }];
  }).sort((a, b) => a.number - b.number);
  const links = visible.matchAll(/href="([^"]*\/detail\/[^"]*\bref_=atv_dp_season_select_s(\d+)[^"]*)"/g);
  const seasons = [...new Map([...links].map(([, link, number]) => [Number(number), compactId(link)]))]
    .filter(([number, contentId]) => number > 0 && contentId)
    .map(([number, contentId]) => ({ season: number, contentId }));
  const listed = Number(/>\s*(\d+) [^<\d]*pisod[^<\d]*</i.exec(visible)?.[1] ?? 0); // "23 episodes"
  return { series, season, episodes, listed: Math.max(listed, episodes.length), seasons };
}

export function readPrimeSeasonPage(html) {
  const data = readPageData(html);
  const screen = readPageScreen(html);
  let page = screen ?? data;
  if (!page) {
    throw new Error(html.includes("dv-web-page-hydration-data")
      ? "This page is not a season of a One Chicago show. If it is one, reload it (F5) and save it again."
      : "This is not a saved Prime Video season page.");
  }
  if (screen && data && data.series === screen.series && data.season === screen.season) {
    // The same season twice: the data has the lengths to the second, the screen may have more episodes.
    const episodes = new Map([...screen.episodes, ...data.episodes].map((episode) => [episode.number, episode]));
    page = {
      ...data,
      episodes: [...episodes.values()].sort((a, b) => a.number - b.number),
      listed: Math.max(data.listed, screen.listed),
      seasons: data.seasons.length > 0 ? data.seasons : screen.seasons
    };
  }
  if (page.episodes.length === 0) {
    throw new Error("No episodes in this page. Scroll to the last episode before saving it.");
  }
  return page;
}

// The seasons whose page is still to save, in viewing order: one episode left to watch has no link.
export function seasonsToSave(episodes) {
  const missing = episodes.filter(({ watchedAt, primeVideoId }) => !watchedAt && !primeVideoId);
  return [...new Map(missing.map(({ series, seriesName, season }) =>
    [`${series} ${season}`, { series, seriesName, season }])).values()];
}

// What to say about an import, from the page and the app's answer.
export function importNotes({ listed, episodes }, { unknown, inCatalog }) {
  const notes = [];
  if (listed > episodes.length) {
    notes.push(`the page lists ${listed} episodes but only ${episodes.length} were loaded: scroll to the end and save it again`);
  }
  if (unknown.length > 0) notes.push(`not in this list: episode ${unknown.join(", ")}`);
  if (listed !== inCatalog) {
    notes.push(`Prime has ${listed} episodes and this app ${inCatalog}: check that the numbers match`);
  }
  return notes;
}
