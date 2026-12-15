import { readPrimeSeasonPage } from "/prime-page.js";

const pageError = document.querySelector("#page-error");
const nextHeading = document.querySelector("#next-heading");
const nextDetails = document.querySelector("#next-details");
const markNextButton = document.querySelector("#mark-next");
const launchRokuButton = document.querySelector("#launch-roku");
const rokuPlayPauseButton = document.querySelector("#roku-play-pause");
const rokuMessage = document.querySelector("#roku-message");
const rokuNote = document.querySelector("#roku-note");
const autoplayBox = document.querySelector("#autoplay");
const autoplayOn = document.querySelector("#autoplay-on");
const autoplayStatus = document.querySelector("#autoplay-status");
const autoplayStop = document.querySelector("#autoplay-stop");
const primeImport = document.querySelector("#prime-import");
const primeImportCount = document.querySelector("#prime-import-count");
const primeImportFiles = document.querySelector("#prime-import-files");
const primeImportResults = document.querySelector("#prime-import-results");
const primeImportNext = document.querySelector("#prime-import-next");
const overallCount = document.querySelector("#overall-count");
const overallBar = document.querySelector("#overall-bar");
const seriesProgress = document.querySelector("#series-progress");
const catalogStatus = document.querySelector("#catalog-status");
const episodeList = document.querySelector("#episode-list");
const emptyState = document.querySelector("#empty-state");
const resultCount = document.querySelector("#result-count");
const seriesFilter = document.querySelector("#series-filter");
const statusFilter = document.querySelector("#status-filter");
const searchFilter = document.querySelector("#search-filter");
const resetButton = document.querySelector("#reset-progress");

const positionForm = document.querySelector("#position-form");
const positionSeries = document.querySelector("#position-series");
const positionSeason = document.querySelector("#position-season");
const positionEpisode = document.querySelector("#position-episode");
const positionAll = document.querySelector("#position-all");

let episodes = [];
let progress = null;
let nextEpisode = null;
let roku = { configured: false, episodeLaunch: false };

async function request(path, options = {}) {
  const method = options.method ?? "GET";
  const headers = {
    ...(options.body ? { "Content-Type": "application/json" } : {}),
    ...(["POST", "PUT"].includes(method) ? { "X-One-Chicago-Action": "1" } : {}),
    ...options.headers
  };
  const response = await fetch(path, { ...options, headers, credentials: "same-origin" });
  const body = response.headers.get("content-type")?.includes("application/json")
    ? await response.json()
    : null;
  if (!response.ok) {
    throw new Error(body?.error ?? `Request failed (${response.status}).`);
  }
  return body;
}

// Only the admin may reset everyone's progress: members do not see the button.
request("/api/me").then(({ user }) => {
  resetButton.hidden = user.role !== "admin";
}).catch(() => {});

function makeElement(tag, className = "", text = "") {
  const element = document.createElement(tag);
  if (className) {
    element.className = className;
  }
  if (text) {
    element.textContent = text;
  }
  return element;
}

function episodeCode(episode) {
  return `S${String(episode.season).padStart(2, "0")} · E${String(episode.number).padStart(2, "0")}`;
}

function dateLabel(value) {
  if (!value) {
    return "Airdate unknown";
  }
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeZone: "UTC"
  }).format(new Date(`${value}T12:00:00Z`));
}

function updateNextEpisode() {
  nextEpisode = progress?.nextEpisode ?? null;
  if (!nextEpisode) {
    nextHeading.textContent = progress?.overall.total
      ? "You’re all caught up."
      : "Episode catalog not loaded.";
    nextDetails.textContent = progress?.overall.total
      ? "Every imported episode is marked as watched."
      : "The episode list is being imported.";
    markNextButton.disabled = true;
    return;
  }
  nextHeading.textContent = `${nextEpisode.seriesName} — ${nextEpisode.name}`;
  nextDetails.textContent =
    `${episodeCode(nextEpisode)} · ${dateLabel(nextEpisode.airdate)} · Overall #${nextEpisode.overallPosition}`;
  // A crossover part from another show comes first (it is not tracked here).
  if (nextEpisode.watchBefore?.length) {
    nextDetails.append(document.createElement("br"),
      makeElement("strong", "watch-before", `Watch first: ${nextEpisode.watchBefore.join(", then ")}`));
  }
  markNextButton.disabled = false;
}

function renderProgress() {
  if (!progress) {
    return;
  }
  overallCount.textContent = `${progress.overall.watched} / ${progress.overall.total}`;
  overallBar.setAttribute("aria-valuenow", String(progress.overall.percent));
  overallBar.setAttribute("aria-valuetext", `${progress.overall.percent}% complete`);
  overallBar.querySelector("span").style.width = `${progress.overall.percent}%`;
  seriesProgress.replaceChildren();
  for (const series of progress.series) {
    const item = makeElement("article", "series-card");
    const heading = makeElement("div", "series-card-heading");
    heading.append(
      makeElement("h3", "", series.name),
      makeElement("span", "series-count", `${series.watched} / ${series.total}`)
    );
    const bar = makeElement("div", "series-track");
    const fill = makeElement("span");
    fill.style.width = `${series.percent}%`;
    bar.append(fill);
    item.append(heading, bar, makeElement("p", "series-percent", `${series.percent}% watched`));
    seriesProgress.append(item);
  }
  updateNextEpisode();
  catalogStatus.textContent = progress.importedAt
    ? `Catalog synced ${dateLabel(progress.importedAt.slice(0, 10))}`
    : "Catalog not synced";
}

// The "Where are you?" form

function fillSelect(select, entries, selected) {
  select.replaceChildren(...entries.map(([value, label]) => new Option(label, value)));
  if (entries.some(([value]) => String(value) === String(selected))) select.value = selected;
}

const inSeries = () => episodes.filter(({ series }) => series === positionSeries.value)
  .sort((a, b) => a.season - b.season || a.number - b.number);

function fillEpisodes(selected) {
  const season = inSeries().filter((episode) => episode.season === Number(positionSeason.value));
  fillSelect(positionEpisode, season.map((episode) => [episode.id, `${episode.number}. ${episode.name}`]), selected);
}

// Starts at the last watched episode of the series, or at its first one.
function fillSeasons() {
  const all = inSeries();
  const last = all.findLast(({ watchedAt }) => watchedAt) ?? all[0];
  fillSelect(positionSeason, [...new Set(all.map(({ season }) => season))].map((season) => [season, `Season ${season}`]), last?.season);
  fillEpisodes(last?.id);
}

function renderPosition() {
  positionForm.hidden = episodes.length === 0;
  fillSelect(positionSeries, progress.series.filter(({ total }) => total > 0).map(({ key, name }) => [key, name]), positionSeries.value);
  fillSeasons();
}

positionSeries.addEventListener("change", fillSeasons);
positionSeason.addEventListener("change", () => fillEpisodes());
positionForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const episode = episodes.find(({ id }) => id === Number(positionEpisode.value));
  const scope = positionAll.checked ? "all" : "series";
  const list = scope === "all" ? episodes : inSeries();
  const end = list.indexOf(episode);
  const added = list.filter(({ watchedAt }, index) => index <= end && !watchedAt).length;
  const removed = list.filter(({ watchedAt }, index) => index > end && watchedAt).length;
  const changes = [
    added ? `${added} more ${added === 1 ? "episode" : "episodes"} marked as watched` : "",
    removed ? `${removed} later ${removed === 1 ? "episode" : "episodes"} no longer watched` : ""
  ].filter(Boolean);
  if (changes.length === 0) return;
  const what = scope === "all" ? "All series" : episode.seriesName;
  if (!window.confirm(`${what}, up to ${episode.seriesName} ${episodeCode(episode)} “${episode.name}”: ${changes.join(", ")}.`)) return;
  try {
    await request("/api/progress/position", {
      method: "PUT",
      body: JSON.stringify({ episodeId: episode.id, scope })
    });
    await refresh();
  } catch (error) {
    pageError.textContent = error.message;
  }
});

async function launchOnRoku(button, episode) {
  button.disabled = true;
  rokuMessage.textContent = "Contacting Roku…";
  rokuMessage.className = "roku-message";
  try {
    const result = await request("/api/roku/launch", {
      method: "POST",
      body: JSON.stringify({ episodeId: episode.id, autoplay: autoplayOn.checked })
    });
    await updateAutoplay();
    rokuMessage.textContent = result.episodeRequested
      ? `Asked ${result.channelName} to open ${episode.seriesName} ${episodeCode(episode)}. If it stays on its home screen, select the episode on your TV.`
      : `${result.channelName} opened on Roku. Select the episode on your TV.`;
    rokuMessage.classList.add("is-success");
  } catch (error) {
    rokuMessage.textContent = error.message;
    rokuMessage.classList.add("is-error");
  } finally {
    button.disabled = false;
  }
}

// Autoplay runs on the server: closing this page does not stop it.

let autoplayTimer = null;
let followed = null;

const minutes = (seconds) => `${Math.floor(seconds / 60)} min`;

function autoplayText(state) {
  if (!state.active) return state.message ?? "";
  const { label } = state.episode;
  if (state.phase === "starting") return `Waiting for ${label} to start on the TV…`;
  if (state.phase === "countdown") return `${label} is finished. ${state.next.label} starts in ${state.nextInSeconds} s.`;
  const place = state.length ? `${minutes(state.seconds ?? 0)} of ${minutes(state.length)}` : minutes(state.seconds ?? 0);
  return `${state.paused ? "Paused" : "Playing"}: ${label}, ${place}.`;
}

async function updateAutoplay() {
  clearTimeout(autoplayTimer);
  if (!roku.episodeLaunch) return;
  const state = await request("/api/roku/autoplay");
  const text = autoplayText(state);
  if (autoplayStatus.textContent !== text) autoplayStatus.textContent = text;
  autoplayStop.hidden = !state.active;
  if (state.active) {
    autoplayTimer = setTimeout(() => updateAutoplay().catch(() => {}), state.phase === "countdown" ? 1000 : 5000);
  }
  // An episode just ended: it is now marked as watched.
  const current = state.active ? `${state.episode.id} ${state.phase === "countdown"}` : null;
  const changed = followed !== null && followed !== current;
  followed = current;
  if (changed) await refresh();
}

autoplayOn.checked = localStorage.getItem("autoplay") === "1";
autoplayOn.addEventListener("change", () => {
  localStorage.setItem("autoplay", autoplayOn.checked ? "1" : "0");
});

autoplayStop.addEventListener("click", async () => {
  try {
    await request("/api/roku/autoplay/stop", { method: "POST" });
    await updateAutoplay();
  } catch (error) {
    pageError.textContent = error.message;
  }
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) updateAutoplay().catch(() => {});
});

// Prime Video season pages

const seriesName = (key) => progress.series.find((series) => series.key === key)?.name ?? key;

async function importSeasonPage(file) {
  const { listed, ...season } = readPrimeSeasonPage(await file.text());
  const result = await request("/api/prime-video/season", { method: "PUT", body: JSON.stringify(season) });
  const notes = [];
  if (listed > season.episodes.length) {
    notes.push(`the page lists ${listed} episodes but only ${season.episodes.length} were loaded: scroll to the end and save it again`);
  }
  if (result.unknown.length > 0) notes.push(`not in this list: episode ${result.unknown.join(", ")}`);
  if (listed !== result.inCatalog) {
    notes.push(`Prime has ${listed} episodes and this app ${result.inCatalog}: check that the numbers match`);
  }
  return `${seriesName(season.series)} season ${season.season}: ${result.saved} links saved${notes.length ? ` (${notes.join("; ")})` : ""}.`;
}

primeImportFiles.addEventListener("change", async () => {
  primeImportResults.replaceChildren();
  primeImportFiles.disabled = true;
  for (const file of primeImportFiles.files) {
    const line = makeElement("li", "", `${file.name}…`);
    primeImportResults.append(line);
    try {
      line.textContent = await importSeasonPage(file);
    } catch (error) {
      line.textContent = `${file.name}: ${error.message}`;
      line.className = "is-error";
    }
  }
  primeImportFiles.value = "";
  primeImportFiles.disabled = false;
  await refresh().catch((error) => { pageError.textContent = error.message; });
});

// The seasons to save next, in viewing order. An imported page links to its show's other seasons.
async function renderPrimeImport() {
  primeImport.hidden = !roku.episodeLaunch;
  if (!roku.episodeLaunch) return;
  const left = episodes.filter(({ watchedAt }) => !watchedAt);
  const missing = left.filter(({ primeVideoId }) => !primeVideoId);
  primeImportCount.textContent = `· ${left.length - missing.length} of ${left.length} episodes left to watch`;
  const { seasons } = await request("/api/prime-video/seasons");
  const wanted = [...new Map(missing.map(({ series, season }) => [`${series} ${season}`, { series, season }])).values()];
  primeImportNext.replaceChildren(wanted.length ? "Next seasons to save: " : "Every episode left to watch has its link.");
  wanted.slice(0, 6).forEach(({ series, season }, index) => {
    const text = `${seriesName(series)} ${season}`;
    const known = seasons.find((item) => item.series === series && item.season === season);
    const item = makeElement(known ? "a" : "span", "", text);
    if (known) {
      item.href = `https://www.primevideo.com/detail/${known.contentId}`;
      item.target = "_blank";
      item.rel = "noopener noreferrer";
    }
    primeImportNext.append(index ? ", " : "", item);
  });
  if (wanted.length > 6) primeImportNext.append(` and ${wanted.length - 6} more`);
}

async function editPrimeVideoLink(episode) {
  const answer = window.prompt(
    `Prime Video link for ${episode.seriesName} ${episodeCode(episode)} (leave empty to remove it):`,
    episode.primeVideoId ?? ""
  );
  if (answer === null) {
    return;
  }
  try {
    await request(`/api/episodes/${episode.id}/prime-video`, {
      method: "PUT",
      body: JSON.stringify({ link: answer.trim() || null })
    });
    await refresh();
  } catch (error) {
    pageError.textContent = error.message;
  }
}

function makeEpisodeButton(text, episode, onClick) {
  const button = makeElement("button", "episode-action", text);
  button.type = "button";
  button.setAttribute("aria-label", `${text}: ${episode.seriesName}, ${episode.name}`);
  button.addEventListener("click", () => onClick(button));
  return button;
}

function renderEpisode(episode) {
  const isNext = episode.id === nextEpisode?.id;
  const card = makeElement("article", `episode-card${episode.watchedAt ? " is-watched" : ""}${isNext ? " is-next" : ""}`);
  const main = makeElement("div", "episode-main");
  const meta = makeElement("div", "episode-meta");
  meta.append(
    makeElement("span", `series-tag series-${episode.series}`, episode.seriesName),
    makeElement("span", "episode-code", episodeCode(episode)),
    makeElement("span", "episode-date", dateLabel(episode.airdate))
  );
  if (isNext) meta.prepend(makeElement("span", "next-tag", "Up next"));
  const title = makeElement("h4", "", episode.name);
  const details = makeElement("div", "episode-links");
  details.append(
    makeElement("span", "overall-position", `#${episode.overallPosition} in order`),
    (() => {
      const link = makeElement("a", "", "TVMaze details");
      link.href = episode.tvmazeUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      return link;
    })()
  );
  if (roku.episodeLaunch) {
    if (episode.primeVideoId) {
      details.append(makeEpisodeButton("Play on Roku", episode, (button) => launchOnRoku(button, episode)));
    }
    details.append(makeEpisodeButton(
      episode.primeVideoId ? "Edit Prime Video link" : "Add Prime Video link",
      episode,
      () => editPrimeVideoLink(episode)
    ));
  }
  if (episode.crossover) {
    const crossover = makeElement(
      "a",
      "crossover-tag",
      `${episode.crossover.title} · Part ${episode.crossover.position}`
    );
    crossover.href = episode.crossover.sourceUrl;
    crossover.target = "_blank";
    crossover.rel = "noopener noreferrer";
    crossover.title = `Part ${episode.crossover.position} of ${episode.crossover.title}`;
    meta.append(crossover);
  }
  main.append(meta, title, details);
  if (episode.watchBefore?.length) {
    main.insertBefore(makeElement("p", "watch-before", `Watch first: ${episode.watchBefore.join(", then ")} (another show, not tracked here)`), title);
  }

  const watchedLabel = makeElement("label", "watched-control");
  const checkbox = makeElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = Boolean(episode.watchedAt);
  checkbox.setAttribute("aria-label", `${episode.watchedAt ? "Mark unwatched" : "Mark watched"}: ${episode.seriesName}, ${episode.name}`);
  checkbox.addEventListener("change", async () => {
    checkbox.disabled = true;
    try {
      await request(`/api/episodes/${episode.id}/progress`, {
        method: "PUT",
        body: JSON.stringify({ watched: checkbox.checked })
      });
      await refresh();
    } catch (error) {
      checkbox.checked = !checkbox.checked;
      pageError.textContent = error.message;
      checkbox.disabled = false;
    }
  });
  watchedLabel.append(checkbox, makeElement("span", "", "Watched"));
  card.append(main, watchedLabel);
  return card;
}

// Episodes are grouped by TV year (September to summer), because the series share a chronology but
// not their season numbers. Only the year of the next episode is open at first: drawing hundreds
// of episodes is slow, and nobody scrolls through them.
const OPEN_ALL_UP_TO = 40;
const openYears = new Set();
let shownNextYear = null;
let showSeen = false;

function tvYear({ airdate }) {
  if (!airdate) return "Date unknown";
  const [year, month] = airdate.split("-").map(Number);
  const first = month >= 8 ? year : year - 1;
  return `${first}–${String(first + 1).slice(2)}`;
}

function renderYear(year, list, open) {
  const group = makeElement("details", "season");
  const summary = makeElement("summary");
  const seasons = progress.series.flatMap(({ key, name }) => {
    const numbers = [...new Set(list.filter(({ series }) => series === key).map(({ season }) => season))];
    return numbers.length ? [`${name.replace("Chicago ", "")} ${numbers.join(", ")}`] : [];
  });
  const watched = list.filter(({ watchedAt }) => watchedAt).length;
  summary.append(
    makeElement("h3", "", year),
    makeElement("span", "season-numbers", `Season: ${seasons.join(" · ")}`),
    makeElement("span", "season-count", watched === list.length ? `✓ ${watched}` : `${watched} / ${list.length}`)
  );
  const cards = makeElement("div", "episode-list");
  const fill = () => {
    if (cards.children.length > 0) return;
    // In the year being watched, what comes before the next episode is one click away.
    const next = list.findIndex(({ id }) => id === nextEpisode?.id);
    const seen = showSeen || next < 3 ? 0 : next;
    if (seen > 0) {
      const button = makeElement("button", "button button-quiet", `Show the ${seen} earlier episodes`);
      button.type = "button";
      button.addEventListener("click", () => {
        showSeen = true;
        button.replaceWith(...list.slice(0, seen).map(renderEpisode));
      });
      cards.append(button);
    }
    cards.append(...list.slice(seen).map(renderEpisode));
  };
  group.append(summary, cards);
  group.open = open;
  if (open) fill();
  summary.addEventListener("click", () => {
    // The click comes before the change.
    if (group.open) openYears.delete(year);
    else {
      openYears.add(year);
      fill();
    }
  });
  return group;
}

function renderEpisodes() {
  const series = seriesFilter.value;
  const status = statusFilter.value;
  const query = searchFilter.value.trim().toLocaleLowerCase();
  const visible = episodes.filter((episode) => {
    if (series !== "all" && episode.series !== series) {
      return false;
    }
    if (status === "watched" && !episode.watchedAt) {
      return false;
    }
    if (status === "unwatched" && episode.watchedAt) {
      return false;
    }
    const searchable = `${episode.seriesName} ${episode.name} ${episodeCode(episode)}`
      .toLocaleLowerCase();
    return !query || searchable.includes(query);
  });
  const nextYear = nextEpisode ? tvYear(nextEpisode) : null;
  if (nextYear !== shownNextYear) {
    openYears.delete(shownNextYear);
    showSeen = false;
    if (nextYear) openYears.add(nextYear);
    shownNextYear = nextYear;
  }
  const years = Map.groupBy(visible, tvYear);
  const few = visible.length <= OPEN_ALL_UP_TO;
  episodeList.replaceChildren(...[...years].map(([year, list]) =>
    renderYear(year, list, few || years.size === 1 || openYears.has(year))));
  resultCount.textContent = `${visible.length} ${visible.length === 1 ? "episode" : "episodes"}`;
  emptyState.hidden = episodes.length > 0;
  if (episodes.length === 0) {
    episodeList.replaceChildren();
  } else if (visible.length === 0) {
    episodeList.append(makeElement("p", "no-results", "No episodes match these filters."));
  }
}

async function refresh() {
  pageError.textContent = "";
  const [progressResult, episodeResult, rokuConfig] = await Promise.all([
    request("/api/progress"),
    request("/api/episodes"),
    request("/api/roku/config")
  ]);
  progress = progressResult;
  episodes = episodeResult.episodes;
  roku = rokuConfig;
  renderProgress();
  renderEpisodes();
  renderPosition();
  launchRokuButton.disabled = !rokuConfig.configured || !progress.nextEpisode;
  rokuPlayPauseButton.hidden = !rokuConfig.configured;
  autoplayBox.hidden = !rokuConfig.episodeLaunch;
  await renderPrimeImport();
  const opensEpisode = rokuConfig.episodeLaunch && Boolean(progress.nextEpisode?.primeVideoId);
  if (!rokuConfig.configured) {
    launchRokuButton.textContent = "Configure Roku to launch";
    launchRokuButton.title = "Set ROKU_HOST and ROKU_CHANNEL_ID in the app environment.";
  } else if (opensEpisode) {
    launchRokuButton.textContent = "Play on Roku";
    launchRokuButton.title = `Ask ${rokuConfig.channelName} to open this episode.`;
  } else {
    launchRokuButton.textContent = `Open ${rokuConfig.channelName} on Roku`;
    launchRokuButton.title = "Open the configured channel on your Roku. Select the episode on the TV.";
  }
  rokuNote.textContent = opensEpisode
    ? `Roku asks ${rokuConfig.channelName} to open this episode.`
    : rokuConfig.episodeLaunch
      ? "Roku opens the channel. Import this season under Prime Video links, below, to open the episode directly."
      : "Roku opens the configured channel; choose the episode on your TV.";
}

markNextButton.addEventListener("click", async () => {
  if (!nextEpisode) {
    return;
  }
  markNextButton.disabled = true;
  try {
    await request(`/api/episodes/${nextEpisode.id}/progress`, {
      method: "PUT",
      body: JSON.stringify({ watched: true })
    });
    await refresh();
  } catch (error) {
    pageError.textContent = error.message;
    markNextButton.disabled = false;
  }
});

launchRokuButton.addEventListener("click", () => {
  if (nextEpisode) {
    launchOnRoku(launchRokuButton, nextEpisode);
  }
});

rokuPlayPauseButton.addEventListener("click", async () => {
  rokuPlayPauseButton.disabled = true;
  rokuMessage.className = "roku-message";
  try {
    await request("/api/roku/play-pause", { method: "POST" });
    rokuMessage.textContent = "Pause / resume sent to Roku.";
    rokuMessage.classList.add("is-success");
  } catch (error) {
    rokuMessage.textContent = error.message;
    rokuMessage.classList.add("is-error");
  } finally {
    rokuPlayPauseButton.disabled = false;
  }
});

resetButton.addEventListener("click", async () => {
  if (!window.confirm("Reset all episode progress? This cannot be undone.")) {
    return;
  }
  resetButton.disabled = true;
  try {
    await request("/api/progress/reset", { method: "POST" });
    await refresh();
  } catch (error) {
    pageError.textContent = error.message;
  } finally {
    resetButton.disabled = false;
  }
});

for (const filter of [seriesFilter, statusFilter]) {
  filter.addEventListener("change", renderEpisodes);
}
searchFilter.addEventListener("input", renderEpisodes);

refresh().then(updateAutoplay).catch((error) => {
  pageError.textContent = `Unable to load the watch list: ${error.message}`;
  catalogStatus.textContent = "Unable to load catalog";
});
