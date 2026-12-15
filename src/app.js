import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { createAutoplay } from "./autoplay.js";
import { getProgress, listOrderedEpisodes, SERIES, setPosition } from "./catalog.js";
import { createDatabase, defaultDatabasePath } from "./database.js";
import { authzMetrics, identityFromRequest, recordDenied } from "./identity.js";
import { listPrimeSeasons, parsePrimeSeason, parsePrimeVideoId, savePrimeSeason } from "./prime-video.js";
import {
  createRokuConfig,
  escapePrometheusLabel,
  launchRokuChannel,
  pressRokuPlayPause,
  pollRoku
} from "./roku.js";

const MAX_BODY_BYTES = 4096;
const MAX_SEASON_BYTES = 16384;
const ROKU_METRICS_CACHE_MS = 15000;
const PUBLIC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../public");
const STATIC_FILES = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/prime-page.js", ["prime-page.js", "text/javascript; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/favicon.svg", ["favicon.svg", "image/svg+xml"]],
  ["/icon-192.png", ["icon-192.png", "image/png"]],
  ["/icon-512.png", ["icon-512.png", "image/png"]],
  ["/icon-maskable.png", ["icon-maskable.png", "image/png"]],
  ["/apple-touch-icon.png", ["apple-touch-icon.png", "image/png"]],
  ["/manifest.webmanifest", ["manifest.webmanifest", "application/manifest+json; charset=utf-8"]]
]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function logError(event, error, request) {
  console.error(JSON.stringify({
    level: "error",
    event,
    method: request.method,
    path: new URL(request.url, "http://localhost").pathname,
    message: error.message
  }));
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(JSON.stringify(value));
}

// Static files are small and immutable per image: keep them in memory with a gzip copy and a
// content ETag, so browsers revalidate with a 304 instead of downloading them on every load.
// Outside production they are re-read on each request, so edits show up without a restart.
const staticCache = new Map();

function loadStatic(filename) {
  let entry = staticCache.get(filename);
  if (!entry || process.env.NODE_ENV !== "production") {
    const body = readFileSync(join(PUBLIC_DIR, filename));
    entry = {
      body,
      gzip: gzipSync(body),
      etag: `"${createHash("sha256").update(body).digest("base64url").slice(0, 27)}"`
    };
    staticCache.set(filename, entry);
  }
  return entry;
}

function sendStatic(response, pathname, request) {
  const file = STATIC_FILES.get(pathname);
  if (!file) {
    return false;
  }
  const [filename, contentType] = file;
  const { body, gzip, etag } = loadStatic(filename);
  const headers = {
    "Content-Type": contentType,
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    "ETag": etag,
    "Vary": "Accept-Encoding"
  };
  if (request?.headers["if-none-match"] === etag) {
    response.writeHead(304, headers);
    response.end();
    return true;
  }
  const useGzip = /\bgzip\b/.test(request?.headers["accept-encoding"] ?? "");
  if (useGzip) {
    headers["Content-Encoding"] = "gzip";
  }
  headers["Content-Length"] = (useGzip ? gzip : body).length;
  response.writeHead(200, headers);
  response.end(useGzip ? gzip : body);
  return true;
}

function readJson(request, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolveBody, rejectBody) => {
    const contentType = request.headers["content-type"] ?? "";
    if (!contentType.toLowerCase().startsWith("application/json")) {
      request.resume();
      rejectBody(new HttpError(415, "Content-Type must be application/json."));
      return;
    }

    const declaredLength = Number(request.headers["content-length"] ?? 0);
    if (declaredLength > maxBytes) {
      request.resume();
      rejectBody(new HttpError(413, "Request body is too large."));
      return;
    }

    const chunks = [];
    let length = 0;
    let oversized = false;
    request.on("data", (chunk) => {
      length += chunk.length;
      if (length > maxBytes) {
        if (!oversized) {
          oversized = true;
          request.resume();
          rejectBody(new HttpError(413, "Request body is too large."));
        }
        return;
      }
      if (!oversized) {
        chunks.push(chunk);
      }
    });
    request.on("end", () => {
      if (oversized) {
        return;
      }
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        rejectBody(new HttpError(400, "Request body must contain valid JSON."));
      }
    });
    request.on("error", rejectBody);
  });
}

// The person is the name on their lab certificate (identity.js, homelab-docs app-identity.md).
// The watch list is the household's: admin and members mark episodes and open the Roku channel
// alike; only the admin may reset everyone's progress.
function requireIdentity(request, env, action, pathname) {
  const identity = identityFromRequest(request, env);
  if (!identity) {
    recordDenied({ reason: "unauthenticated", action, path: pathname });
    throw new HttpError(401, "Open this page with your personal lab certificate.");
  }
  return identity;
}

function requireAdmin(identity, action, pathname) {
  if (identity.role !== "admin") {
    recordDenied({ reason: "forbidden", action, identity, path: pathname });
    throw new HttpError(403, "Only the admin can reset everyone's progress.");
  }
}

function requireBrowserAction(request) {
  if (request.headers["x-one-chicago-action"] !== "1") {
    throw new HttpError(403, "This action must be initiated from the One Chicago app.");
  }
}

function parseEpisodeRoute(pathname) {
  const match = pathname.match(/^\/api\/episodes\/(\d+)\/(progress|prime-video)$/);
  const episodeId = Number(match?.[1]);
  return match && Number.isSafeInteger(episodeId) ? { episodeId, resource: match[2] } : null;
}

function findEpisode(database, episodeId) {
  const episode = listOrderedEpisodes(database).find((item) => item.id === episodeId);
  if (!episode) {
    throw new HttpError(404, "Episode not found.");
  }
  return episode;
}

function fileSizeOrZero(path) {
  try {
    return statSync(path).size;
  } catch (error) {
    if (error.code === "ENOENT") {
      return 0;
    }
    throw error;
  }
}

function prometheusMetrics(database, dbPath, roku) {
  const queryStart = performance.now();
  database.prepare("SELECT 1").get();
  const queryDuration = (performance.now() - queryStart) / 1000;
  const seriesCounts = database.prepare(`
    SELECT series_key, COUNT(*) AS total,
      SUM(CASE WHEN watched_at IS NOT NULL THEN 1 ELSE 0 END) AS watched
    FROM episodes
    WHERE active = 1
    GROUP BY series_key
  `).all();
  const total = seriesCounts.reduce((sum, row) => sum + row.total, 0);
  const watched = seriesCounts.reduce((sum, row) => sum + row.watched, 0);
  const importedAt = Date.parse(database.prepare("SELECT imported_at FROM catalog_state WHERE id = 1").get()?.imported_at ?? "");
  const dbSize = dbPath === ":memory:" ? 0 : fileSizeOrZero(resolve(dbPath));
  const walSize = dbPath === ":memory:" ? 0 : fileSizeOrZero(resolve(`${dbPath}-wal`));
  const lines = [
    "# HELP homelab_one_chicago_episodes_total Imported aired episodes by series.",
    "# TYPE homelab_one_chicago_episodes_total gauge"
  ];
  for (const series of SERIES) {
    const row = seriesCounts.find((entry) => entry.series_key === series);
    lines.push(`homelab_one_chicago_episodes_total{series="${series}"} ${row?.total ?? 0}`);
  }
  lines.push(
    "# HELP homelab_one_chicago_episodes_watched_total Watched episodes by series.",
    "# TYPE homelab_one_chicago_episodes_watched_total gauge"
  );
  for (const series of SERIES) {
    const row = seriesCounts.find((entry) => entry.series_key === series);
    lines.push(`homelab_one_chicago_episodes_watched_total{series="${series}"} ${row?.watched ?? 0}`);
  }
  lines.push(
    "# HELP homelab_one_chicago_episodes_all_total Total imported aired episodes.",
    "# TYPE homelab_one_chicago_episodes_all_total gauge",
    `homelab_one_chicago_episodes_all_total ${total}`,
    "# HELP homelab_one_chicago_episodes_all_watched_total Total watched episodes.",
    "# TYPE homelab_one_chicago_episodes_all_watched_total gauge",
    `homelab_one_chicago_episodes_all_watched_total ${watched}`,
    "# HELP homelab_one_chicago_catalog_sync_timestamp_seconds Last import of the episodes from TVMaze; 0 if never.",
    "# TYPE homelab_one_chicago_catalog_sync_timestamp_seconds gauge",
    `homelab_one_chicago_catalog_sync_timestamp_seconds ${(importedAt || 0) / 1000}`,
    "# HELP homelab_one_chicago_db_up Whether the SQLite database can answer a query.",
    "# TYPE homelab_one_chicago_db_up gauge",
    "homelab_one_chicago_db_up 1",
    "# HELP homelab_one_chicago_db_size_bytes Size of the SQLite database file.",
    "# TYPE homelab_one_chicago_db_size_bytes gauge",
    `homelab_one_chicago_db_size_bytes ${dbSize}`,
    "# HELP homelab_one_chicago_db_wal_size_bytes Size of the SQLite write-ahead log.",
    "# TYPE homelab_one_chicago_db_wal_size_bytes gauge",
    `homelab_one_chicago_db_wal_size_bytes ${walSize}`,
    "# HELP homelab_one_chicago_db_query_duration_seconds Duration of a simple SQLite health query.",
    "# TYPE homelab_one_chicago_db_query_duration_seconds gauge",
    `homelab_one_chicago_db_query_duration_seconds ${queryDuration}`,
    "# HELP homelab_one_chicago_roku_configured Whether Roku ECP launch is configured.",
    "# TYPE homelab_one_chicago_roku_configured gauge",
    `homelab_one_chicago_roku_configured ${roku.configured ? 1 : 0}`,
    "# HELP homelab_one_chicago_roku_up Whether the Roku ECP endpoint responds.",
    "# TYPE homelab_one_chicago_roku_up gauge",
    `homelab_one_chicago_roku_up ${roku.up ? 1 : 0}`,
    "# HELP homelab_one_chicago_roku_power_on Roku power state; -1 means unknown.",
    "# TYPE homelab_one_chicago_roku_power_on gauge",
    `homelab_one_chicago_roku_power_on ${roku.powerOn === null ? -1 : Number(roku.powerOn)}`,
    "# HELP homelab_one_chicago_roku_wifi_signal_quality_percent Roku Wi-Fi signal; -1 means unknown.",
    "# TYPE homelab_one_chicago_roku_wifi_signal_quality_percent gauge",
    `homelab_one_chicago_roku_wifi_signal_quality_percent ${roku.wifiSignalQuality ?? -1}`
  );
  if (roku.activeApp) {
    lines.push(
      "# HELP homelab_one_chicago_roku_active_app_info The active Roku app.",
      "# TYPE homelab_one_chicago_roku_active_app_info gauge",
      `homelab_one_chicago_roku_active_app_info{id="${escapePrometheusLabel(roku.activeApp.id)}",name="${escapePrometheusLabel(roku.activeApp.name)}"} 1`
    );
  }
  lines.push("");
  return `${lines.join("\n")}${authzMetrics()}`;
}

function sendMetrics(response, body) {
  response.writeHead(200, {
    "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(body);
}

export function createApp({
  dbPath = defaultDatabasePath(),
  fetchImpl = fetch,
  rokuConfig = createRokuConfig(),
  clock = () => new Date(),
  env = process.env
} = {}) {
  const database = createDatabase(dbPath);
  // With METRICS_PORT set, /metrics is served only there (createMetricsServer): the app port is
  // reachable through the ingress.
  const separateMetrics = Boolean(env.METRICS_PORT);
  let cachedRokuState = null;
  let cachedRokuAt = 0;
  let rokuPollInFlight = null;
  const autoplay = createAutoplay({
    database,
    rokuConfig,
    fetchImpl,
    clock,
    onError: (error) => console.error(JSON.stringify({
      level: "error", event: "autoplay_failed", message: error.message
    }))
  });

  async function getRokuState() {
    if (cachedRokuState && Date.now() - cachedRokuAt < ROKU_METRICS_CACHE_MS) {
      return cachedRokuState;
    }
    if (!rokuPollInFlight) {
      rokuPollInFlight = pollRoku(rokuConfig, fetchImpl)
        .then((state) => {
          cachedRokuState = state;
          cachedRokuAt = Date.now();
          return state;
        })
        .finally(() => {
          rokuPollInFlight = null;
        });
    }
    return rokuPollInFlight;
  }

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://localhost");
      const { pathname } = url;

      if (request.method === "GET" && pathname === "/healthz") {
        database.prepare("SELECT 1").get();
        return sendJson(response, 200, { status: "ok" });
      }
      if (request.method === "GET" && pathname === "/metrics") {
        if (separateMetrics) {
          return sendJson(response, 404, { error: "Not found." });
        }
        return sendMetrics(response, await server.metrics());
      }
      let identity = null;
      if (pathname === "/api" || pathname.startsWith("/api/")) {
        const action = pathname === "/api/me" ? "me.read"
          : pathname === "/api/progress/reset" ? "progress.reset" : "one-chicago.api";
        identity = requireIdentity(request, env, action, pathname);
      }
      if (request.method === "GET" && pathname === "/api/me") {
        return sendJson(response, 200, { user: { username: identity.user, role: identity.role } });
      }
      if (request.method === "GET" && pathname === "/api/episodes") {
        const show = url.searchParams.get("show") ?? "all";
        const status = url.searchParams.get("status") ?? "all";
        const query = (url.searchParams.get("q") ?? "").trim().toLocaleLowerCase();
        if (!["all", ...SERIES].includes(show) ||
            !["all", "watched", "unwatched"].includes(status) || query.length > 100) {
          throw new HttpError(400, "Choose a valid series, watch status, and search query.");
        }
        const episodes = listOrderedEpisodes(database).filter((episode) => {
          if (show !== "all" && episode.series !== show) {
            return false;
          }
          if (status === "watched" && episode.watchedAt === null) {
            return false;
          }
          if (status === "unwatched" && episode.watchedAt !== null) {
            return false;
          }
          return !query || `${episode.seriesName} ${episode.name} S${episode.season}E${episode.number}`
            .toLocaleLowerCase().includes(query);
        });
        return sendJson(response, 200, { episodes });
      }
      if (request.method === "GET" && pathname === "/api/progress") {
        return sendJson(response, 200, getProgress(database));
      }
      if (request.method === "GET" && pathname === "/api/roku/config") {
        return sendJson(response, 200, {
          configured: rokuConfig.configured,
          channelName: rokuConfig.channelName,
          episodeLaunch: rokuConfig.episodeLaunch
        });
      }
      if (request.method === "PUT" && pathname === "/api/progress/position") {
        requireBrowserAction(request);
        const payload = await readJson(request);
        if (!["series", "all"].includes(payload?.scope)) {
          throw new HttpError(400, "scope must be series or all.");
        }
        setPosition(database, findEpisode(database, payload.episodeId), payload.scope, clock().toISOString());
        return sendJson(response, 200, { progress: getProgress(database) });
      }
      if (request.method === "POST" && pathname === "/api/progress/reset") {
        requireBrowserAction(request);
        requireAdmin(identity, "progress.reset", pathname);
        database.prepare("UPDATE episodes SET watched_at = NULL WHERE active = 1").run();
        return sendJson(response, 200, { reset: true, progress: getProgress(database) });
      }
      if (request.method === "POST" && pathname === "/api/roku/launch") {
        requireBrowserAction(request);
        // Without a body, or for an episode with no saved link, only the channel opens.
        const payload = request.headers["content-type"] ? await readJson(request) : null;
        const episode = payload?.episodeId === undefined ? null : findEpisode(database, payload.episodeId);
        const result = await launchRokuChannel(rokuConfig, fetchImpl, episode?.primeVideoId);
        // Only an episode opened by its ID can be followed. Any other launch ends what was followed.
        if (payload?.autoplay === true && result.episodeRequested) autoplay.start(episode);
        else autoplay.stop();
        return sendJson(response, 200, result);
      }
      if (request.method === "POST" && pathname === "/api/roku/play-pause") {
        requireBrowserAction(request);
        return sendJson(response, 200, await pressRokuPlayPause(rokuConfig, fetchImpl));
      }
      if (request.method === "GET" && pathname === "/api/roku/autoplay") {
        return sendJson(response, 200, autoplay.status());
      }
      if (request.method === "POST" && pathname === "/api/roku/autoplay/stop") {
        requireBrowserAction(request);
        autoplay.stop();
        return sendJson(response, 200, autoplay.status());
      }
      if (request.method === "GET" && pathname === "/api/prime-video/seasons") {
        return sendJson(response, 200, { seasons: listPrimeSeasons(database) });
      }
      if (request.method === "PUT" && pathname === "/api/prime-video/season") {
        requireBrowserAction(request);
        const season = parsePrimeSeason(await readJson(request, MAX_SEASON_BYTES), SERIES);
        if (!season) {
          throw new HttpError(400, "This season page could not be read.");
        }
        return sendJson(response, 200, savePrimeSeason(database, season));
      }

      const route = parseEpisodeRoute(pathname);
      if (route?.resource === "prime-video" && request.method === "PUT") {
        requireBrowserAction(request);
        const payload = await readJson(request);
        findEpisode(database, route.episodeId);
        if (payload?.link === null) {
          database.prepare("DELETE FROM prime_video_ids WHERE episode_id = ?").run(route.episodeId);
        } else {
          const contentId = parsePrimeVideoId(payload?.link);
          if (!contentId) {
            throw new HttpError(400, "Paste the episode's Prime Video link (primevideo.com or Amazon).");
          }
          database.prepare(`
            INSERT INTO prime_video_ids(episode_id, content_id) VALUES (?, ?)
            ON CONFLICT(episode_id) DO UPDATE SET content_id = excluded.content_id, seconds = NULL
          `).run(route.episodeId, contentId);
        }
        return sendJson(response, 200, { episode: findEpisode(database, route.episodeId) });
      }
      if (route?.resource === "progress" && request.method === "PUT") {
        const { episodeId } = route;
        requireBrowserAction(request);
        const payload = await readJson(request);
        if (typeof payload?.watched !== "boolean") {
          throw new HttpError(400, "watched must be true or false.");
        }
        const result = database.prepare(`
          UPDATE episodes SET watched_at = ?
          WHERE tvmaze_id = ? AND active = 1
        `).run(payload.watched ? clock().toISOString() : null, episodeId);
        if (result.changes === 0) {
          throw new HttpError(404, "Episode not found.");
        }
        const episode = listOrderedEpisodes(database).find((item) => item.id === episodeId);
        return sendJson(response, 200, { episode, progress: getProgress(database) });
      }
      if (request.method === "GET" && sendStatic(response, pathname, request)) {
        return;
      }
      return sendJson(response, 404, { error: "Not found." });
    } catch (error) {
      const status = Number.isInteger(error.status) ? error.status : 500;
      if (status >= 500) {
        logError("request_failed", error, request);
      }
      sendJson(response, status, {
        error: status === 500 ? "Internal server error." : error.message
      });
    }
  });

  server.on("close", () => {
    autoplay.stop();
    database.close();
  });
  server.autoplay = autoplay;
  server.database = database;
  server.metrics = async () => prometheusMetrics(database, dbPath, await getRokuState());
  return server;
}

// /metrics alone, on METRICS_PORT: only vmagent and the host may reach it (homelab-app chart).
export function createMetricsServer(app) {
  return createServer(async (request, response) => {
    try {
      const { pathname } = new URL(request.url, "http://localhost");
      if (request.method === "GET" && pathname === "/metrics") {
        return sendMetrics(response, await app.metrics());
      }
      return sendJson(response, 404, { error: "Not found." });
    } catch (error) {
      logError("metrics_failed", error, request);
      if (!response.headersSent) {
        sendJson(response, 500, { error: "Internal server error." });
      }
    }
  });
}
