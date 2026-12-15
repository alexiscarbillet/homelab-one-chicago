# homelab-one-chicago

A private chronological watch tracker for *Chicago Fire*, *Chicago P.D.*,
*Chicago Med* and *Chicago Justice*. The app combines aired episode metadata from TVMaze with a
locally maintained map of crossover events.

## Features

- Browse all imported aired, numbered episodes in the household's viewing order
  (see "Viewing order"), with a reminder where a crossover part of another show
  (Law & Order: SVU, FBI) comes first.
- Filter by series and watch status, or search episode titles and numbers.
- Track watched episodes per series and across the full chronology. Correct
  individual marks, or (admin only) reset all progress.
- Say where you are ("Where are you?"): choose the last episode watched in a
  series, and everything before it is marked as watched, in that series or in all
  of them up to that date. Amazon has no API for the watch history and the Roku
  only tells which app is open, so the app cannot read it from Prime Video.
- Launch a configured Roku streaming channel with an explicit button. On Prime
  Video, an episode with a saved link is opened directly (see "Prime Video
  episodes"); otherwise select the listed episode on the TV. A Pause / resume
  button sends the Roku Play key.
- Play the next episodes automatically, in the household's order (see
  "Autoplay").
- Expose application, database, and Roku ECP health at `/metrics` (on
  `METRICS_PORT` when set), and
  `/healthz` for the HTTP/database health check.
- Emit structured JSON operational/error logs without episode progress or
  Roku address data.

## Episode catalog

Episode metadata comes from the [TVMaze API](https://www.tvmaze.com/api),
which is credited in the UI. The app imports it at its first start, then once a
day (`src/sync.js`); after a failure it tries again an hour later. The
import includes aired regular-season episodes with a valid airdate; unaired
episodes and season-zero specials are excluded. It stores episode titles,
season/number, airdate/time, and TVMaze links, not descriptions or images.

To import right away, for example after changing the crossovers:

```sh
npm run sync
```

The importer checks the expected TVMaze show records and validates all manual
crossover references before applying an atomic update. Existing watch progress
is preserved. A failed import leaves the prior catalog intact.

## Viewing order

[`data/watch-order.json`](data/watch-order.json) is the order we watch in: the
in-universe timeline of
[this post](https://petitcartonvert.tumblr.com/post/158289265736/chicago-franchise-episodes-timeline)
(630 entries, last updated 2023-10-02, up to Chicago Fire 11x22). Each
`episode` entry (`"fire 2x20"`) takes its place in the list; each `other` entry
(7 parts of Law & Order: SVU and FBI) is shown as "Watch first" on the next
episode. An episode the list does not have, such as every episode aired after
it, comes right after the last listed episode aired before it, so new seasons
follow in air-date order. Titles in the file are for reading only. Checked
against TVMaze on 2026-12-15: every listed episode exists, none aired up to the
end of the list is missing.

Edit [`data/crossovers.json`](data/crossovers.json) to curate crossover event
parts and their labels. Each entry identifies series, season, episode
number, expected TVMaze title, and its position, with a source link. The
current map includes the April 2014 and March 2017 events and *Infection*; add verified events
to this file as needed. If TVMaze changes a referenced title or episode
number, sync stops and requires the map to be reviewed first.

## Run locally

Requires Node.js 24 or newer. The app has no npm dependencies.

```sh
DEV_IDENTITY=admin:alice npm start   # signed in as alice, admin
```

Open [http://localhost:8080](http://localhost:8080). The default SQLite
database is `./data/one-chicago.sqlite`; set `DB_PATH` to use another file.
`LAST_SEASONS` sets the last season to show of some series, such as
`fire=11,justice=0`; 0 hides the series, and a series that is not named is shown
whole. Nothing is deleted: remove the limit and the episodes come back with their
links and watched dates.

Run `npm test` for the API, ordering, import-validation, and Roku tests.

## Roku configuration

Set these variables in the app's local environment; do not commit a real
device address:

- `ROKU_HOST`: private IPv4 address or trusted local hostname such as
  `roku-tv.home.arpa`.
- `ROKU_CHANNEL_ID`: the channel identifier used by Roku ECP.
- `ROKU_CHANNEL_NAME`: optional friendly name shown in the UI.

The app only accepts private IPv4 addresses or local hostname suffixes
(`.local`, `.lan`, `.internal`, `.home.arpa`). Roku ECP uses HTTP on port 8060.
If the variables are unset, watch tracking works and Roku metrics report the
integration as unconfigured.

The Roku must accept local control: *Settings > System > Advanced system
settings > Control by mobile apps*.

### Prime Video episodes

With `ROKU_CHANNEL_ID=13` (Prime Video; check it with
`curl http://<roku>:8060/query/apps`), "Prime Video links" imports a whole
season at once: open the season on primevideo.com, scroll to its last episode,
save the page (Ctrl+S, "HTML only") and choose the file. The browser reads it
(`public/prime-page.js`) and sends only the episode numbers, Amazon IDs and
lengths. Once a show has one imported season, the app links to its other ones.

`node scripts/import-season-pages.js`, on a Windows laptop with a lab
certificate, saves the clicks: it opens the next season page in your browser,
waits for the file you save in Downloads, adds its links to the app and opens
the next page. Press Enter to skip a season that Prime Video does not have.
Saving stays yours to do; the script downloads nothing from
Prime Video.

A single link can also be pasted with "Add Prime Video link". "Play on Roku" sends
`/launch/13?contentID=<id>&mediaType=episode`. Without a link, the button opens
the channel as before.

- TVMaze does not know Amazon's IDs and Amazon has no public catalog API, so
  the app never fetches anything from Prime Video: you save the pages. The links
  survive `npm run sync`.
- Episodes are matched by season and number, not title (the page is in your
  language). The import says when Prime and TVMaze count differently.
- Amazon does not document this launch. Roku answers "OK" even when the channel
  ignores the ID, so the app cannot tell whether the episode started. A link to a season
  opens the season at best.
- An ID from another country's catalog, or an episode outside the
  subscription, does not play.

### Autoplay

With "Then play the next ones automatically", the app follows the episode it
launched (`src/autoplay.js`, a request to the Roku every 5 seconds). At its end
it marks the episode as watched and opens the next one after a 15-second
countdown that can be cancelled.

- The Roku reports a position but no episode and no length. An episode has ended
  when the player closes or starts another video in its last 5% (the length
  comes from the imported page; without one, after 35 minutes). The position
  alone is not enough: it can run past the listed length.
- Prime Video asks "Who's watching?" at every launch, with the last profile
  highlighted. After an automatic launch the app presses OK once, about 20
  seconds later and only if nothing is playing or loading. After "Play on Roku",
  choose the profile yourself.
- A pause waits as long as needed. Leaving Prime Video, starting another video
  or turning the TV off ends autoplay, and nothing opens.
- It also stops, and says why, before an episode without a link, before a
  crossover part of another show, and after four episodes in a row.
- It runs on the server, in memory: closing the page does not stop it,
  restarting the app does.

## Sign-in

There are no passwords: the person is the name on their lab client certificate
(`src/identity.js`, homelab-docs `docs/app-identity.md`). Traefik checks the
certificate and passes its name and role in `X-Forwarded-Tls-Client-Cert-Info`;
the app trusts that header only when `IDENTITY_REQUIRED=true`, which the
homelab-app chart sets together with a network policy that lets only Traefik
reach the app port. Locally, `DEV_IDENTITY=<admin|member>:<name>` stands in for
the certificate. `GET /api/me` returns the name and role.

Progress is one shared household list. Admin and members mark episodes, save
Prime Video links and launch on the Roku alike; only the admin can reset all progress (members do not
see the button, and a hand-made request gets 403). A request without a personal
certificate gets 401. Both refusals count in `homelab_authz_denied_total`.

With `METRICS_PORT` set (the chart uses 9464), `/metrics` is served only on that
port, which only vmagent and the host can reach; the app port answers it with
404.

## Operations and privacy

Progress is shared household data. Keep it behind the trusted homelab network
and mTLS ingress, and restrict app egress to the configured Roku host on TCP port 8060. The optional TVMaze
catalog import requires outbound access to `api.tvmaze.com`.

The container runs as UID/GID `1000:1000`, listens on port 8080, and stores the
SQLite database under `/data`. Mount persistent storage at `/data`; back it up
with a SQLite-consistent method (such as stopping the app before copying the
database and WAL files). Metrics include aggregate episode totals, database
size/WAL/query health, Roku power state, active app, and Wi-Fi signal quality;
they do not label individual episodes or expose the Roku address.

## Tracing

The image starts with `node --import ./tracing.mjs server.js`. `tracing.mjs` (the same file in
every homelab app) loads OpenTelemetry only when `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` is set,
which the `homelab-app` chart does (`tracing.enabled`, on by default). It then traces every
incoming request except `/healthz` and `/metrics` as a child of Traefik's span, and every outgoing
`fetch()`, and sends the spans to VictoriaTraces (OTLP/protobuf). Without the variable, for
example with `npm start` on a laptop, it does nothing. The OpenTelemetry packages are the only
runtime dependencies (`package-lock.json`); CI scans them and the image with Trivy. Details:
homelab-docs `docs/observability.md#traces`.
