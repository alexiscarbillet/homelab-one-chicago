import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApp, createMetricsServer } from "../src/app.js";
import { resetAuthzMetrics } from "../src/identity.js";
import { createRokuConfig } from "../src/roku.js";

// Traefik's passTLSClientCert header (src/identity.js); a device certificate has no OU.
const CERT_HEADER = "X-Forwarded-Tls-Client-Cert-Info";
const personal = (role, name) => encodeURIComponent(`Subject="OU=${role},CN=${name}"`);
const device = (name) => encodeURIComponent(`Subject="CN=${name}"`);

function closeServer(server) {
  if (!server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections();
  });
}

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

async function startApp(t, env = { IDENTITY_REQUIRED: "true" }) {
  const directory = await mkdtemp(join(tmpdir(), "one-chicago-identity-"));
  const server = createApp({ dbPath: join(directory, "one-chicago.sqlite"), rokuConfig: createRokuConfig({}), env });
  t.after(async () => {
    await closeServer(server);
    await rm(directory, { recursive: true, force: true });
  });
  return { server, base: await listen(server) };
}

function as(base, header) {
  return async (path, { method = "GET", body } = {}) => {
    const headers = header ? { [CERT_HEADER]: header } : {};
    if (["POST", "PUT"].includes(method)) headers["X-One-Chicago-Action"] = "1";
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(`${base}${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body)
    });
    const type = response.headers.get("content-type") ?? "";
    return { status: response.status, body: type.includes("json") ? await response.json() : await response.text() };
  };
}

test("admin and member share the watch list; only the admin resets it", async (t) => {
  resetAuthzMetrics();
  const { base } = await startApp(t);
  const admin = as(base, personal("admin", "alice"));
  const member = as(base, personal("member", "bob"));

  assert.deepEqual((await admin("/api/me")).body.user, { username: "alice", role: "admin" });
  assert.deepEqual((await member("/api/me")).body.user, { username: "bob", role: "member" });
  for (const call of [admin, member]) {
    assert.equal((await call("/api/progress")).status, 200);
    assert.equal((await call("/api/episodes")).status, 200);
    assert.equal((await call("/api/roku/config")).status, 200);
    // Marking an episode is open to both (404 here only because the catalog is empty).
    assert.equal((await call("/api/episodes/1/progress", { method: "PUT", body: { watched: true } })).status, 404);
  }

  const refused = await member("/api/progress/reset", { method: "POST" });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error, "Only the admin can reset everyone's progress.");
  assert.equal((await admin("/api/progress/reset", { method: "POST" })).status, 200);

  const metrics = (await admin("/metrics")).body;
  assert.match(metrics, /homelab_authz_denied_total\{reason="forbidden",action="progress.reset",user="bob",role="member"\} 1/);
});

test("no personal certificate: 401 on the API, the page still loads", async (t) => {
  resetAuthzMetrics();
  const { base } = await startApp(t);
  for (const call of [as(base, null), as(base, device("phone"))]) {
    const refused = await call("/api/progress");
    assert.equal(refused.status, 401);
    assert.equal(refused.body.error, "Open this page with your personal lab certificate.");
    assert.equal((await call("/api/roku/launch", { method: "POST" })).status, 401);
    assert.equal((await call("/")).status, 200);
  }
  const metrics = (await as(base, null)("/metrics")).body;
  assert.match(metrics, /homelab_authz_denied_total\{reason="unauthenticated",action="one-chicago.api",user="",role=""\} 4/);
});

test("DEV_IDENTITY stands in for the certificate only outside the cluster", async (t) => {
  const local = await startApp(t, { DEV_IDENTITY: "member:bob" });
  assert.equal((await as(local.base, null)("/api/me")).body.user.username, "bob");
  const cluster = await startApp(t, { IDENTITY_REQUIRED: "true", DEV_IDENTITY: "member:bob" });
  assert.equal((await as(cluster.base, null)("/api/me")).status, 401);
});

test("with METRICS_PORT, /metrics is served only by the metrics server", async (t) => {
  const { server, base } = await startApp(t, { IDENTITY_REQUIRED: "true", METRICS_PORT: "9464" });
  const metricsServer = createMetricsServer(server);
  t.after(() => closeServer(metricsServer));
  const metricsBase = await listen(metricsServer);

  assert.equal((await as(base, personal("admin", "alice"))("/metrics")).status, 404);
  const scraped = await fetch(`${metricsBase}/metrics`);
  assert.equal(scraped.status, 200);
  const text = await scraped.text();
  assert.match(text, /^homelab_one_chicago_db_up 1$/m);
  assert.match(text, /# TYPE homelab_authz_denied_total counter/);
  assert.equal((await fetch(`${metricsBase}/api/progress`)).status, 404);
});
