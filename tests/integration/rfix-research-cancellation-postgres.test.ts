import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Pool } from "pg";
import { buildApp } from "../../apps/api/src/app";
import type { Actor } from "../../packages/contracts/src/access";
import { bootstrapOwner } from "../../src/modules/access/sql";
import { runL1ResearchOverview } from "../../src/modules/research/overview";
import type { CpuExecutor } from "../../src/platform/cpu-executor";
import { AppError } from "../../src/shared/errors";
import { transaction } from "../../src/storage/db";
import { testDatabase } from "../helpers/database";

test("cancelled research DB work releases pool waiters and stops active SQL", async (t) => {
  const db = await testDatabase();
  const pool = new Pool({ connectionString: db.url, max: 1, statement_timeout: 10_000 });
  t.after(async () => { await pool.end(); await db.close(); });
  let markStarted!: (pid: number) => void;
  const started = new Promise<number>(resolve => { markStarted = resolve; });
  const controller = new AbortController();
  const active = transaction(pool, async client => {
    const { rows: [row] } = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
    const sleeping = client.query("SELECT pg_sleep(8)");
    markStarted(row.pid);
    await sleeping;
  }, controller.signal);
  const pid = await started;
  const waitingController = new AbortController();
  const waiting = transaction(pool, async () => {}, waitingController.signal);
  waitingController.abort();
  await assert.rejects(waiting, { statusCode: 499 });
  controller.abort();
  await assert.rejects(active, { statusCode: 499 });
  assert.equal((await pool.query("SELECT 1 AS value")).rows[0].value, 1);
  let running = true;
  for (let i = 0; i < 50; i++) {
    running = Boolean((await db.pool.query("SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND state='active'", [pid])).rowCount);
    if (!running) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(running, false, "client disconnect must actually terminate the PostgreSQL statement");

  let release!: () => void, bothStarted!: () => void, entered = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const startedBoth = new Promise<void>(resolve => { bothStarted = resolve; });
  const blockedPool = new Proxy(db.pool, { get(target, property) {
    if (property === "connect") return async () => {
      const client = await target.connect();
      return new Proxy(client, { get(inner, key) {
        if (key === "query") return async (...args: unknown[]) => {
          const result = await Reflect.apply(inner.query, inner, args);
          if (args[0] === "BEGIN") { if (++entered === 2) bothStarted(); await gate; }
          return result;
        };
        const value: unknown = Reflect.get(inner, key, inner);
        return typeof value === "function" ? value.bind(inner) : value;
      } });
    };
    const value: unknown = Reflect.get(target, property, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const actor: Actor = { userId: randomUUID(), sessionId: randomUUID(), email: "fixture@example.test",
    role: "owner", clientKind: "browser", scopes: [], allowedSourceIds: null };
  const projectId = randomUUID();
  const activeOverviews = Promise.allSettled([runL1ResearchOverview(blockedPool, actor, projectId), runL1ResearchOverview(blockedPool, actor, projectId)]);
  try {
    await startedBoth;
    await assert.rejects(runL1ResearchOverview(blockedPool, actor, projectId), { statusCode: 503 });
  } finally {
    release();
    await activeOverviews;
  }
  await assert.rejects(runL1ResearchOverview(db.pool, actor, projectId), { statusCode: 404 });

  await t.test("a live HTTP request times out and aborts admitted work", { timeout: 40_000 }, async (subtest) => {
    await bootstrapOwner(db.pool, "fixture-password-123", "deadline@example.test");
    let markEntered!: (signal: AbortSignal) => void;
    const entered = new Promise<AbortSignal>(resolve => { markEntered = resolve; });
    const cpu: CpuExecutor = {
      async run<T>(_job: Parameters<CpuExecutor["run"]>[0], signal?: AbortSignal): Promise<T> {
        assert.ok(signal);
        markEntered(signal);
        await new Promise<void>(resolve => {
          if (signal.aborted) resolve();
          else signal.addEventListener("abort", () => resolve(), { once: true });
        });
        throw new AppError(499, "CPU work cancelled");
      },
      async stop() {},
    };
    const origin = "http://deadline.test";
    const app = await buildApp({ pool: db.pool, cpuExecutor: cpu, origin, secureCookies: false,
      sessionSecret: "deadline-fixture-secret".repeat(2), providers: [] });
    subtest.after(() => app.close());
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;
    const login = await fetch(`${base}/v1/auth/login`, { method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ email: "deadline@example.test", password: "fixture-password-123" }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);
    subtest.mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const response = fetch(`${base}/v1/projects/${randomUUID()}/research/discovery`, {
        method: "POST", headers: { origin, cookie, "content-type": "application/json" }, body: "{}",
        signal: AbortSignal.timeout(35_000),
      });
      const signal = await entered;
      assert.equal(signal.aborted, false, "reading the complete request body must not cancel its handler");
      subtest.mock.timers.tick(24_999);
      assert.equal(signal.aborted, false, "the deadline must not expire early");
      subtest.mock.timers.tick(1);
      const timedOut = await response;
      assert.equal(timedOut.status, 503, await timedOut.text());
      assert.equal(signal.aborted, true);
    } finally {
      subtest.mock.timers.tick(25_000);
      subtest.mock.timers.reset();
    }
  });
});
