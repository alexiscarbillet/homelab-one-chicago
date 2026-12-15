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

export function readPrimeSeasonPage(html) {
  const json = /<script[^>]*\bid="dv-web-page-hydration-data"[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1];
  let body;
  try {
    body = JSON.parse(json).init.preparations.body;
  } catch {
    throw new Error("This is not a saved Prime Video season page.");
  }
  const header = Object.values(body.atf?.state?.detail?.headerDetail ?? {})
    .find(({ titleType }) => titleType === "season");
  const series = SHOWS.find(([, name]) => name.test(`${header?.parentTitle ?? ""} ${header?.title ?? ""}`))?.[0];
  if (!series || !Number.isInteger(header.seasonNumber)) {
    throw new Error("This page is not a season of a One Chicago show.");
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
  if (episodes.length === 0) {
    throw new Error("No episodes in this page. Scroll to the last episode before saving it.");
  }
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
