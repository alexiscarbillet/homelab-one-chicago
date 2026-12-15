import { isIP } from "node:net";
import { PRIME_VIDEO_CHANNEL_ID } from "./prime-video.js";

const ECP_PORT = 8060;
const REQUEST_TIMEOUT_MS = 2500;

export class RokuError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function isPrivateIpv4(host) {
  if (isIP(host) !== 4) {
    return false;
  }
  const [first, second] = host.split(".").map(Number);
  return first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168);
}

function isPrivateHostname(host) {
  if (host.length > 253 || !/^[a-z0-9.-]+$/i.test(host)) {
    return false;
  }
  const labels = host.split(".");
  if (labels.some((label) => label.length < 1 || label.length > 63 ||
      !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label))) {
    return false;
  }
  return [".local", ".lan", ".internal", ".home.arpa"]
    .some((suffix) => host.toLowerCase().endsWith(suffix));
}

export function createRokuConfig(environment = process.env) {
  const hostValue = environment.ROKU_HOST?.trim() || "";
  const host = hostValue || null;
  if (host && !isPrivateIpv4(host) && !isPrivateHostname(host)) {
    throw new Error("ROKU_HOST must be a private IPv4 address or a trusted local hostname.");
  }

  const channelIdValue = environment.ROKU_CHANNEL_ID?.trim() || "";
  const channelId = channelIdValue || null;
  if (channelId && (!/^[a-z0-9._-]{1,40}$/i.test(channelId) ||
      channelId === "." || channelId === "..")) {
    throw new Error("ROKU_CHANNEL_ID contains unsupported characters.");
  }
  if (Boolean(host) !== Boolean(channelId)) {
    throw new Error("Set both ROKU_HOST and ROKU_CHANNEL_ID to enable Roku launch.");
  }

  const channelName = environment.ROKU_CHANNEL_NAME?.trim() || "streaming channel";
  if (channelName.length > 60) {
    throw new Error("ROKU_CHANNEL_NAME must be 60 characters or fewer.");
  }

  return {
    host,
    channelId,
    channelName,
    configured: Boolean(host && channelId),
    // Saved episode IDs are Amazon's: they mean nothing to another channel.
    episodeLaunch: Boolean(host) && channelId === PRIME_VIDEO_CHANNEL_ID
  };
}

async function fetchXml(url, fetchImpl) {
  const response = await fetchImpl(url, {
    headers: { Accept: "application/xml, text/xml" },
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  if (!response.ok) {
    throw new Error(`Roku ECP returned HTTP ${response.status}.`);
  }
  const body = await response.text();
  if (Buffer.byteLength(body, "utf8") > 32768) {
    throw new Error("Roku ECP returned an oversized response.");
  }
  return body;
}

function decodeXml(value) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'");
}

function elementText(xml, name) {
  const match = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([^<]*)<\\/${name}>`, "i"));
  return match ? decodeXml(match[1].trim()) : null;
}

function activeApp(xml) {
  const match = xml.match(/<app\b([^>]*)>([^<]*)<\/app>/i);
  if (!match) {
    return null;
  }
  const id = match[1].match(/\bid=["']([^"']*)["']/i)?.[1] ?? "";
  const name = decodeXml(match[2].trim())
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .slice(0, 100);
  return name ? { id: decodeXml(id).slice(0, 40), name } : null;
}

// With a contentId, the channel is asked to open that episode. Roku answers 200 either way: the
// channel decides what to do with the ID, and one it does not know opens its home screen.
export async function launchRokuChannel(config, fetchImpl = fetch, contentId = null) {
  if (!config.configured) {
    throw new RokuError(503, "Configure ROKU_HOST and ROKU_CHANNEL_ID to enable Roku launch.");
  }
  const episodeRequested = Boolean(config.episodeLaunch && contentId);
  const query = episodeRequested
    ? `?${new URLSearchParams({ contentID: contentId, mediaType: "episode" })}`
    : "";
  const url = `http://${config.host}:${ECP_PORT}/launch/${encodeURIComponent(config.channelId)}${query}`;
  let response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  } catch {
    throw new RokuError(502, "The Roku device could not be reached.");
  }
  if (!response.ok) {
    throw new RokuError(502, `Roku ECP returned HTTP ${response.status}.`);
  }
  return { launched: true, channelName: config.channelName, episodeRequested };
}

// Play toggles play and pause on Roku, in any channel.
export const pressRokuPlayPause = (config, fetchImpl) => pressRokuKey(config, fetchImpl, "Play");

// OK on the remote: accepts the profile Prime Video highlights after an automatic launch.
export const pressRokuOk = (config, fetchImpl) => pressRokuKey(config, fetchImpl, "Select");

async function pressRokuKey(config, fetchImpl = fetch, key) {
  if (!config.configured) {
    throw new RokuError(503, "Configure ROKU_HOST and ROKU_CHANNEL_ID to enable Roku launch.");
  }
  let response;
  try {
    response = await fetchImpl(`http://${config.host}:${ECP_PORT}/keypress/${key}`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  } catch {
    throw new RokuError(502, "The Roku device could not be reached.");
  }
  if (!response.ok) {
    throw new RokuError(502, `Roku ECP returned HTTP ${response.status}.`);
  }
  return { pressed: true };
}

// What the configured channel plays. The Roku reports no episode and, on Prime Video, no length.
export async function queryRokuPlayer(config, fetchImpl = fetch) {
  const root = `http://${config.host}:${ECP_PORT}`;
  let playerXml;
  let app;
  try {
    [playerXml, app] = await Promise.all([
      fetchXml(`${root}/query/media-player`, fetchImpl),
      fetchXml(`${root}/query/active-app`, fetchImpl).then(activeApp)
    ]);
  } catch {
    return { reachable: false, inChannel: false, idle: false, playing: false, paused: false, seconds: null };
  }
  const state = playerXml.match(/<player\b[^>]*\bstate=["']([^"']*)["']/i)?.[1] ?? "";
  const plugin = playerXml.match(/<plugin\b[^>]*\bid=["']([^"']*)["']/i)?.[1] ?? "";
  const position = Number.parseInt(elementText(playerXml, "position") ?? "", 10);
  const playing = plugin === config.channelId && ["play", "pause", "buffer"].includes(state);
  return {
    reachable: true,
    inChannel: app?.id === config.channelId,
    // Nothing plays or loads ("open", "startup"): the channel shows one of its own screens.
    idle: ["", "none", "close", "stop"].includes(state),
    playing,
    paused: playing && state === "pause",
    seconds: playing && Number.isInteger(position) ? Math.floor(position / 1000) : null
  };
}

export async function pollRoku(config, fetchImpl = fetch) {
  if (!config.configured) {
    return {
      configured: false,
      up: false,
      powerOn: null,
      activeApp: null,
      wifiSignalQuality: null
    };
  }

  const root = `http://${config.host}:${ECP_PORT}`;
  let deviceXml;
  try {
    deviceXml = await fetchXml(`${root}/query/device-info`, fetchImpl);
  } catch {
    return {
      configured: true,
      up: false,
      powerOn: null,
      activeApp: null,
      wifiSignalQuality: null
    };
  }

  const [appResult, wifiResult] = await Promise.allSettled([
    fetchXml(`${root}/query/active-app`, fetchImpl),
    fetchXml(`${root}/query/wifi-interfaces`, fetchImpl)
  ]);
  const signalText = wifiResult.status === "fulfilled"
    ? elementText(wifiResult.value, "signal-quality")
    : null;
  const signalQuality = signalText === null ? null : Number(signalText);

  return {
    configured: true,
    up: true,
    powerOn: elementText(deviceXml, "power-mode") === "PowerOn",
    activeApp: appResult.status === "fulfilled" ? activeApp(appResult.value) : null,
    wifiSignalQuality: Number.isInteger(signalQuality) &&
      signalQuality >= 0 && signalQuality <= 100 ? signalQuality : null
  };
}

export function escapePrometheusLabel(value) {
  return String(value)
    .replace(/\\/g, "\\\\")
    .replace(/[\r\n]/g, "\\n")
    .replace(/"/g, "\\\"");
}
