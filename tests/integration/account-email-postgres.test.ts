import test from "node:test";
import assert from "node:assert/strict";
import { buildApp } from "../../apps/api/src/app";
import { bootstrapOwner } from "../../src/modules/access/sql";
import { KaixContentConnector } from "../../src/connectors/reddit/kaix-content.connector";
import { redCrawler } from "../../src/connectors/reddit/red-crawler";
import { testDatabase } from "../helpers/database";

const origin = "https://accounts.example.test";
const secret = "fixture-account-email-session-secret";
const initialPassword = "a-long-unique-initial-password";
const nextPassword = "another-long-unique-test-password";

test("PG16 email ownership, password reset, invitation binding, and atomic challenge consumption", async (t) => {
  const db = await testDatabase();
  await bootstrapOwner(db.pool, initialPassword, "owner@example.test");
  const sent = new Map<string, { token: string; purpose: string }>();
  const app = await buildApp({
    pool: db.pool, sessionSecret: secret, origin, publicRead: true,
    accountEmail: {
      publicRegistration: false,
      provider: {
        siteKey: "fixture-site-key",
        verify: async (proof, purpose) => proof === "fixture-" + purpose,
        send: async (email, purpose, token) => { sent.set(email, { token, purpose }); return true; },
      },
    },
  });
  t.after(() => app.close());
  t.after(db.close);
  const post = (url: string, payload: object, cookie?: string, remoteAddress?: string) =>
    app.inject({ method: "POST", url, payload, headers: { origin, ...(cookie ? { cookie } : {}) }, remoteAddress });
  const login = (email: string, password: string) => post("/v1/auth/login", { email, password });
  const owner = await login("owner@example.test", initialPassword);
  assert.equal(owner.statusCode, 200);
  const ownerCookie = String(owner.headers["set-cookie"]).split(";")[0];
  const email = "viewer@example.test";
  const invite = await post("/v1/access/invites", { role: "viewer", email }, ownerCookie);
  assert.equal(invite.statusCode, 200);
  const invitations = await app.inject({ url: "/v1/access/invites", headers: { cookie: ownerCookie } });
  assert.equal(invitations.statusCode, 200);
  assert.equal(invitations.json().invites[0].emailBound, true);
  assert.equal(invitations.json().invites[0].status, "active");
  assert.equal(invitations.body.includes(email), false);
  const code = invite.json().code;
  const start = (recipient: string, proof = "fixture-register") =>
    post("/v1/auth/email/register/start", { email: recipient, invite: code, proof });
  assert.equal((await start(email, "bad")).statusCode, 422);
  const rejected = await start("other@example.test");
  assert.equal(rejected.statusCode, 202);
  assert.equal(rejected.json().accepted, true);
  assert.match(rejected.json().challengeId, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(sent.size, 0);
  assert.equal((await post("/v1/auth/register", { email, password: initialPassword, invite: code })).statusCode, 403);
  const accepted = await start(email);
  assert.equal(accepted.statusCode, 202);
  assert.equal(accepted.json().accepted, true);
  assert.equal((await db.pool.query("SELECT 1 FROM app_user WHERE email=$1", [email])).rowCount, 0);
  const registration = sent.get(email)!;
  assert.equal(registration.purpose, "register");
  const stored = await db.pool.query("SELECT token_hash FROM app_auth_challenge WHERE email=$1", [email]);
  assert.match(stored.rows[0].token_hash, /^[a-f0-9]{64}$/);
  assert.notEqual(stored.rows[0].token_hash, registration.token);
  assert.match(registration.token, /^[0-9]{6}$/);
  const finish = (password: string) => post("/v1/auth/email/register/finish", {
    challengeId: accepted.json().challengeId, code: registration.token, password,
  });
  assert.equal((await finish("passwordpassword")).statusCode, 422);
  const results = await Promise.all([finish(initialPassword), finish(initialPassword)]);
  assert.deepEqual(results.map((response) => response.statusCode).sort(), [200, 422]);
  assert.ok(results.every((response) => response.headers["set-cookie"] === undefined));
  const viewer = await login(email, initialPassword);
  assert.equal(viewer.statusCode, 200);
  const cookie = String(viewer.headers["set-cookie"]).split(";")[0];
  const reset = (recipient: string) => post("/v1/auth/email/reset/start", { email: recipient, proof: "fixture-reset" });
  assert.deepEqual((await reset("owner@example.test")).json(), { accepted: true });
  assert.equal(sent.has("owner@example.test"), false);
  await db.pool.query("UPDATE app_auth_challenge SET created_at=created_at-interval '3 minutes' WHERE email=$1", [email]);
  assert.deepEqual((await reset(email)).json(), { accepted: true });
  const resetToken = sent.get(email)!.token;
  const complete = () => post("/v1/auth/email/reset/finish", { token: resetToken, password: nextPassword });
  assert.equal((await complete()).statusCode, 200);
  assert.equal((await complete()).statusCode, 422);
  assert.equal((await app.inject({ url: "/v1/auth/session", headers: { cookie } })).json().user, null);
  const auth = await post("/v1/auth/login", { email, password: nextPassword }, undefined, "192.0.2.44");
  assert.equal(auth.statusCode, 200);
  const viewerAudit = await db.pool.query("SELECT action FROM app_audit_log WHERE actor_user_id=$1", [auth.json().user.userId]);
  assert.ok(viewerAudit.rows.some((entry) => entry.action === "auth.password_reset"));
});

test("PG16 public email signup grants bounded self-service without granting operations access", async (t) => {
  const db = await testDatabase();
  const sent = new Map<string, string>();
  const kaix = new KaixContentConnector({ networkEnabled: true, apiToken: "fixture-only" }, async () => {
    throw new Error("This signup fixture must not contact a supplier");
  });
  const app = await buildApp({
    pool: db.pool, sessionSecret: secret, origin, providers: [kaix, redCrawler({ SOURCE_NETWORK_ENABLED: "false" })],
    accountEmail: {
      publicRegistration: true,
      provider: {
        siteKey: "fixture-site-key",
        verify: async (proof) => proof === "fixture-register",
        send: async (email, _purpose, token) => { sent.set(email, token); return true; },
      },
    },
  });
  t.after(() => app.close());
  t.after(db.close);
  const post = (url: string, payload: object, cookie?: string) => app.inject({
    method: "POST", url, payload, headers: { origin, ...(cookie ? { cookie } : {}) },
  });
  const session = await app.inject({ url: "/v1/auth/session" });
  assert.equal(session.json().publicRegistration, true);
  const email = "self-service@example.test";
  const start = await post("/v1/auth/email/register/start", { email, proof: "fixture-register" });
  assert.equal(start.statusCode, 202, start.body);
  assert.ok(sent.has(email));
  assert.equal((await db.pool.query("SELECT id FROM app_user WHERE email=$1", [email])).rowCount, 0);
  const finish = await post("/v1/auth/email/register/finish", {
    challengeId: start.json().challengeId, code: sent.get(email), password: initialPassword,
  });
  assert.equal(finish.statusCode, 200, finish.body);
  const login = await post("/v1/auth/login", { email, password: initialPassword });
  assert.equal(login.statusCode, 200, login.body);
  const { user } = login.json();
  assert.equal(user.role, "viewer");
  assert.equal(user.planTier, "free");
  assert.equal((await db.pool.query("SELECT email_verified_at IS NOT NULL AS verified FROM app_user WHERE id=$1", [user.userId])).rows[0].verified, true);
  const cookie = String(login.headers["set-cookie"]).split(";")[0];
  const quotas = await app.inject({ url: "/v1/quotas/summary", headers: { cookie } });
  assert.equal(quotas.json().effectivePolicy.manualCollectEnabled, true);
  assert.equal(quotas.json().effectivePolicy.hasOverride, false);
  assert.equal(quotas.json().effectiveCapabilities.canManageSources, false);
  for (const url of ["/v1/access/users", "/v1/sources/budgets"]) {
    assert.equal((await app.inject({ url, headers: { cookie } })).statusCode, 403, url);
  }
  const project = await post("/v1/projects", { name: "My research", datasetMode: "batch", sourceIds: [] }, cookie);
  assert.equal(project.statusCode, 200, project.body);
  assert.equal(project.json().visibility, "private");
  for (let i = 0; i < 3; i++) {
    const monitor = await post("/v1/intelligence/monitors", {
      kind: "keyword", name: `My monitor ${i}`, config: { platforms: ["reddit"], keywords: [`email-signup-${i}`] },
    }, cookie);
    assert.equal(monitor.statusCode, i < 2 ? 200 : 403, monitor.body);
    if (i < 2) assert.equal(monitor.json().monitor.scheduleIntervalHours, 24);
  }
  assert.equal((await db.pool.query("SELECT id FROM source_collection_job")).rowCount, 0);
  await db.pool.query("UPDATE source_provider_budget SET enabled=true WHERE provider='kaix'");
  const collect = () => app.inject({
    method: "POST", url: "/v1/research/collection-plans/collect",
    headers: { origin, cookie, "idempotency-key": "email-signup-collect" },
    payload: { platform: "reddit", targetType: "search", targetValue: "email-self-service",
      from: "2026-11-01T00:00:00Z", to: "2026-11-02T00:00:00Z", limit: 10,
      includeComments: true, maxCommentsPerPost: 10 },
  });
  const collected = await collect();
  assert.equal(collected.statusCode, 200, collected.body);
  const replay = await collect();
  assert.equal(replay.statusCode, 200, replay.body);
  assert.equal(replay.json().jobId, collected.json().jobId);
  const usage = (await db.pool.query(
    "SELECT requests_reserved,resources_reserved FROM user_provider_usage WHERE user_id=$1", [user.userId],
  )).rows;
  assert.equal(usage.length, 1);
  assert.equal(usage[0].requests_reserved, 1);
  assert.ok(usage[0].resources_reserved > 10, "Attached comments also consume the personal resource budget");
  assert.equal((await db.pool.query("SELECT id FROM source_collection_job WHERE requested_by_user_id=$1", [user.userId])).rowCount, 1);
});
