# homelab-one-chicago

A private chronological watch tracker for *Chicago Fire*, *Chicago P.D.*, and
*Chicago Med*. The app combines aired episode metadata from TVMaze with a
locally maintained map of crossover events.

## Features

- Browse all imported aired, numbered episodes in original airdate/time order.
- Filter by series and watch status, or search episode titles and numbers.
- Track watched episodes per series and across the full chronology. Correct
  individual marks or reset all progress.
- Launch a configured Roku streaming channel with an explicit button. The
  button opens the channel only; select the listed episode on the TV.
- Expose application, database, and Roku ECP health at `/metrics`, and
  `/healthz` for the HTTP/database health check.
- Emit structured JSON operational/error logs without episode progress or
  Roku address data.

## Episode catalog

Episode metadata is imported on demand from the
[TVMaze API](https://www.tvmaze.com/api), which is credited in the UI. The
import includes aired regular-season episodes with a valid airdate; unaired
episodes and season-zero specials are excluded. It stores episode titles,
season/number, airdate/time, and TVMaze links, not descriptions or images.

Run the initial import and repeat it when updating the catalog:

```sh
npm run sync
```

The importer checks the expected TVMaze show records and validates all manual
crossover references before applying an atomic update. Existing watch progress
is preserved. A failed import leaves the prior catalog intact.

Edit [`data/crossovers.json`](data/crossovers.json) to curate crossover event
parts and their viewing order. Each entry identifies series, season, episode
number, expected TVMaze title, and its position, with a source link. The
current map includes the April 2014 event and *Infection*; add verified events
to this file as needed. If TVMaze changes a referenced title or episode
number, sync stops and requires the map to be reviewed first.

## Run locally

Requires Node.js 24 or newer. The app has no npm dependencies.

```sh
npm run sync
npm start
```

Open [http://localhost:8080](http://localhost:8080). The default SQLite
database is `./data/one-chicago.sqlite`; set `DB_PATH` to use another file.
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

Launching a channel cannot select an episode from TVMaze metadata. The
streaming provider and its episode-specific deep links are not inferred or
stored by this app.

## Operations and privacy

The app has no account system; treat progress as shared household data. Keep
it behind the trusted homelab network and mTLS ingress, and restrict app
egress to the configured Roku host on TCP port 8060. The optional TVMaze
catalog import requires outbound access to `api.tvmaze.com` only when
`npm run sync` is run.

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
