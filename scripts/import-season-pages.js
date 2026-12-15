// Run on a Windows laptop that has a lab certificate, not on the server:
//
//   node scripts/import-season-pages.js [folder]        (default: Downloads)
//   node scripts/import-season-pages.js --no-open       (prints the links instead of opening them)
//
// Opens the next season page to save in the normal browser, waits for it to be saved (Ctrl+S), adds
// its links to the app, then opens the next one. It never downloads anything from Prime Video: each
// page is loaded and saved by the person at the browser. Ctrl+C stops it; run it again to continue.
// Enter skips the season shown, for this run: Prime Video may not have it.
//
// ONE_CHICAGO_URL    the app, default https://one-chicago.lab.internal
// ONE_CHICAGO_CERT   certificate thumbprint, default: the one issued by homelab-client-ca
import { spawn, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { importNotes, readPrimeSeasonPage, seasonsToSave } from "../public/prime-page.js";

const POLL_MS = 1000;
const DETAIL_ID = /^(?:0[A-Z0-9]{25}|B0[A-Z0-9]{8})$/;
const keyOf = ({ series, season }) => `${series} ${season}`;

// New or changed .html files of a folder. A file counts once its size has stopped changing, because
// the browser may still be writing it.
export function createFolderWatch(folder) {
  const sizes = new Map();
  const read = new Set();
  return function changed() {
    const ready = [];
    for (const name of readdirSync(folder)) {
      if (!/\.html?$/i.test(name)) continue;
      const path = join(folder, name);
      let info;
      try {
        info = statSync(path);
      } catch {
        continue; // renamed or removed meanwhile
      }
      const version = `${path} ${info.size} ${info.mtimeMs}`;
      if (!read.has(version) && info.size > 0 && sizes.get(path) === version) {
        read.add(version);
        ready.push({ name, path });
      }
      sizes.set(path, version);
    }
    return ready;
  };
}

// Imports one file. Without a page, the file is something else and the reason says so: Downloads
// holds other things too.
export function importFile(path, api) {
  let page;
  try {
    page = readPrimeSeasonPage(readFileSync(path, "utf8"));
  } catch (error) {
    return { page: null, reason: error.message };
  }
  const { listed, ...season } = page;
  const result = api("PUT", "/api/prime-video/season", season);
  return { page, complete: listed <= page.episodes.length, saved: result.saved, notes: importNotes(page, result) };
}

// The page to open for a season. Until a first page of a show is imported, only a search can find it.
export function pageToOpen({ series, seriesName, season }, known) {
  const id = known.find((item) => item.series === series && item.season === season)?.contentId;
  return id && DETAIL_ID.test(id)
    ? { url: `https://www.primevideo.com/detail/${id}`, direct: true }
    : { url: `https://www.primevideo.com/search?${new URLSearchParams({ phrase: seriesName })}`, direct: false };
}

function findCertificate() {
  const { stdout } = spawnSync("powershell.exe", ["-NoProfile", "-Command",
    "Get-ChildItem Cert:\\CurrentUser\\My | Where-Object { $_.HasPrivateKey -and $_.Issuer -match 'CN=homelab-client-ca' -and $_.NotAfter -gt (Get-Date) } | ForEach-Object Thumbprint"
  ], { encoding: "utf8" });
  const found = (stdout ?? "").split(/\s+/).filter(Boolean);
  if (found.length !== 1) {
    throw new Error(`${found.length} lab certificates found: set ONE_CHICAGO_CERT to the thumbprint to use.`);
  }
  return found[0];
}

// Node cannot use a key of the Windows certificate store; the curl of Windows can.
function createApi(base, thumbprint) {
  return (method, path, body) => {
    const { status, stdout, stderr } = spawnSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "curl.exe"), [
      "--silent", "--show-error", "--max-time", "20",
      "--ssl-no-revoke", // the lab's own CA publishes no revocation list
      "--cert", `CurrentUser\\MY\\${thumbprint}`,
      "--request", method,
      "--write-out", "\n%{http_code}",
      ...(body ? ["--header", "Content-Type: application/json", "--header", "X-One-Chicago-Action: 1", "--data-binary", "@-"] : []),
      `${base}${path}`
    ], { encoding: "utf8", input: body ? JSON.stringify(body) : "", maxBuffer: 16 * 1024 * 1024 });
    if (status !== 0) throw new Error(`The app could not be reached: ${stderr?.trim() || "curl.exe failed"}`);
    const end = stdout.lastIndexOf("\n");
    const code = stdout.slice(end + 1).trim();
    let answer = null;
    try {
      answer = JSON.parse(stdout.slice(0, end));
    } catch { /* an error page */ }
    if (code !== "200" || !answer) throw new Error(`The app answered ${code}: ${answer?.error ?? "no details"}`);
    return answer;
  };
}

const openInBrowser = (url) => spawn("rundll32.exe", ["url.dll,FileProtocolHandler", url], { stdio: "ignore", detached: true }).unref();

async function main() {
  if (process.platform !== "win32") throw new Error("This script needs Windows: it uses its certificate store.");
  const open = !process.argv.includes("--no-open");
  const folder = resolve(process.argv.slice(2).find((value) => !value.startsWith("--")) ?? join(homedir(), "Downloads"));
  const base = (process.env.ONE_CHICAGO_URL ?? "https://one-chicago.lab.internal").replace(/\/+$/, "");
  const thumbprint = process.env.ONE_CHICAGO_CERT?.trim() || findCertificate();
  if (!/^[0-9a-f]{40}$/i.test(thumbprint)) throw new Error("ONE_CHICAGO_CERT must be a certificate thumbprint.");
  const api = createApi(base, thumbprint);
  const changed = createFolderWatch(folder);
  const done = new Set(); // imported now, even if Prime Video misses some of the episodes
  let opened = null;
  let skip = false;
  process.stdin.on("data", () => { skip = true; });

  const importNew = (first = false) => {
    for (const { name, path } of changed()) {
      const { page, reason, complete, saved, notes } = importFile(path, api);
      if (!page) {
        if (!first) console.log(`  ${name}: ${reason}`);
        continue;
      }
      if (complete) done.add(keyOf(page));
      else opened = null; // shows the instructions again
      console.log(`  ✓ ${page.series} season ${page.season}: ${saved} links saved${notes.length ? ` (${notes.join("; ")})` : ""}`);
    }
  };

  console.log(`Watching ${folder}. Enter skips a season, Ctrl+C stops.`);
  changed();
  await wait(POLL_MS);
  importNew(true);

  for (;;) {
    const wanted = seasonsToSave(api("GET", "/api/episodes").episodes).filter((season) => !done.has(keyOf(season)));
    if (wanted.length === 0) {
      console.log("\nNo other season to save.");
      process.stdin.destroy(); // it would keep the script running
      return;
    }
    const [next] = wanted;
    if (opened !== keyOf(next)) {
      opened = keyOf(next);
      const { url, direct } = pageToOpen(next, api("GET", "/api/prime-video/seasons").seasons);
      console.log(`\n${next.seriesName} season ${next.season} (${wanted.length} seasons left)`);
      console.log(direct
        ? "  Scroll to the last episode, then Ctrl+S, \"HTML only\"."
        : `  Open the show, choose season ${next.season}, scroll to the last episode, then Ctrl+S, "Webpage, Complete".`);
      if (open) openInBrowser(url);
      else console.log(`  ${url}`);
    }
    const before = done.size;
    skip = false;
    while (done.size === before && opened !== null && !skip) {
      await wait(POLL_MS);
      importNew();
    }
    if (skip && done.size === before) {
      done.add(keyOf(next));
      console.log(`  ${next.seriesName} season ${next.season} skipped.`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
