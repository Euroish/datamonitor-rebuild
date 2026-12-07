import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readdir } from "node:fs/promises";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Piscina from "piscina";
import { createTestDatabase } from "../tests/helpers/database";

async function main() {
  const migrations = async (dir: string) =>
    (await readdir(dir)).filter(file => /^\d{3}_[a-z0-9_]+\.sql$/.test(file)).sort();
  const expected = await migrations("src/storage/schema");
  assert.deepEqual(await migrations("dist/src/storage/schema"), expected, "Compiled SQL chain differs from source");
  const db = await createTestDatabase();
  try {
    // Do not inherit application configuration, credentials, or Node preload flags.
    const env = {
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      DATABASE_URL: db.url,
      NODE_ENV: "production",
      SOURCE_NETWORK_ENABLED: "false",
    };
    const migrate = spawn(process.execPath, ["dist/src/storage/schema/run-migrations.js"], { env, stdio: "inherit" });
    assert.equal((await once(migrate, "close"))[0], 0, "Compiled migration failed");

    const preparation = new Piscina({ filename: resolve("dist/src/platform/cpu-worker.js"), name: "run", minThreads: 1, maxThreads: 1 });
    const preparedWork = preparation.run({ entry: resolve("dist/src/modules/collection/prepare-page-worker.js"),
      data: { items: [], acceptedItems: [], rawCapture: { kind: "x_page", requestKey: "smoke", rowOffset: 0,
        rowCount: 0, normalizerVersion: "smoke", fetchedAt: "2026-01-01T00:00:00.000Z", payload: [] } },
    });
    try {
      const { value: prepared } = await preparedWork as { value: { ok: boolean; page?: { raw: { compressed: Uint8Array } } } };
      assert.equal(prepared.ok, true);
      assert.ok(prepared.page?.raw.compressed instanceof Uint8Array);
    } finally {
      await preparation.destroy();
    }

    const socket = createServer();
    socket.listen(0, "127.0.0.1");
    await once(socket, "listening");
    const address = socket.address();
    assert.ok(address && typeof address === "object");
    await new Promise<void>((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
    const origin = `http://127.0.0.1:${address.port}`;
    const publicOrigin = "https://compiled-fixture.example.test";
    const server = spawn(process.execPath, ["dist/apps/api/src/server.js"], {
      env: { ...env, PORT: String(address.port), HOST: "127.0.0.1", APP_ORIGIN: publicOrigin,
        PUBLIC_REGISTRATION_ENABLED: "true", SESSION_SECRET: "compiled-smoke-fixture-secret".repeat(2),
        ADMIN_BOOTSTRAP_EMAIL: "compiled@example.test", ADMIN_BOOTSTRAP_PASSWORD: "compiled-fixture-password" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const worker = spawn(process.execPath, ["dist/apps/worker/src/main.js"], {
      env: { ...env, SESSION_SECRET: "compiled-smoke-fixture-secret".repeat(2) }, stdio: ["ignore", "pipe", "pipe"],
    });
    let workerLogs = "";
    worker.stdout.on("data", data => { workerLogs += data; });
    worker.stderr.on("data", data => { workerLogs += data; });
    const workerClosed = once(worker, "close");
    let logs = "";
    server.stdout.on("data", data => { logs += data; });
    server.stderr.on("data", data => { logs += data; });
    const closed = once(server, "close");
    void closed.catch(() => {}); // Await after cleanup even if spawn fails during readiness polling.
    const request = (path: string, init?: RequestInit) =>
      fetch(`${origin}${path}`, { ...init, signal: AbortSignal.timeout(3000) });
    let passed = false;
    try {
      let ready = false;
      const deadline = Date.now() + 15_000;
      while (!ready && Date.now() < deadline && server.exitCode === null && server.signalCode === null && server.pid) {
        ready = await request("/readyz").then(r => r.ok, () => false);
        if (!ready) await delay(100);
      }
      assert.ok(ready, logs);
      const session = await request("/v1/auth/session");
      assert.equal(session.headers.get("cache-control"), "no-store");
      assert.equal((await session.json()).publicRegistration, false);
      const response = await request("/v1/auth/login", {
        method: "POST", headers: { origin: publicOrigin, "content-type": "application/json" },
        body: JSON.stringify({ email: "compiled@example.test", password: "compiled-fixture-password" }),
      });
      assert.equal(response.status, 200, await response.clone().text());
      const cookie = response.headers.get("set-cookie")?.split(";")[0];
      assert.ok(cookie);
      assert.equal((await request("/v1/sources", { headers: { cookie } })).status, 200);
      let insights = await request("/v1/content/stories/insights");
      assert.equal(insights.status, 202, await insights.clone().text());
      const insightDeadline = Date.now() + 10_000;
      while (insights.status === 202 && Date.now() < insightDeadline) {
        await delay(100);
        insights = await request("/v1/content/stories/insights");
      }
      assert.equal(insights.status, 200, await insights.clone().text());
      assert.equal((await insights.json()).sample.analyzedCount, 0);

      // A bind failure occurs after the background runtimes have started; it must release them and exit.
      const conflict = spawn(process.execPath, ["dist/apps/api/src/server.js"], {
        env: { ...env, PORT: String(address.port), HOST: "127.0.0.1", APP_ORIGIN: publicOrigin,
          SESSION_SECRET: "compiled-smoke-fixture-secret".repeat(2) }, stdio: ["ignore", "pipe", "pipe"],
      });
      let conflictLogs = "";
      conflict.stdout.on("data", data => { conflictLogs += data; });
      conflict.stderr.on("data", data => { conflictLogs += data; });
      const conflictTimer = setTimeout(() => conflict.kill("SIGKILL"), 16_000);
      try {
        const [code, signal] = await once(conflict, "close");
        assert.equal(code, 1, `Failed startup did not cleanly exit (${signal}): ${conflictLogs}`);
        assert.match(conflictLogs, /EADDRINUSE/);
      } finally {
        clearTimeout(conflictTimer);
      }

      // Interrupt a real blocked research load, then restart the same compiled service and recover the task.
      if (process.platform !== "win32") {
        const ownerId = (await db.pool.query<{ id: string }>("SELECT id FROM app_user WHERE email='compiled@example.test'")).rows[0].id;
        const sourceId = randomUUID(), projectId = randomUUID();
        await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,state,created_at,updated_at)
          SELECT $1,id,'external_ingest','compiled recovery','{"type":"search","query":"compiled"}','post','push','active',NOW(),NOW()
          FROM source WHERE code='reddit'`, [sourceId]);
        await db.pool.query(`INSERT INTO monitor_project(id,name,owner_user_id,visibility,dataset_mode,created_at,updated_at)
          VALUES($1,'compiled recovery',$2,'private','source_filter',NOW(),NOW())`, [projectId, ownerId]);
        await db.pool.query("INSERT INTO monitor_project_source(project_id,collection_source_id) VALUES($1,$2)", [projectId, sourceId]);
        const locker = await db.pool.connect();
        let taskId = "";
        try {
          await locker.query("BEGIN");
          await locker.query("LOCK TABLE content IN ACCESS EXCLUSIVE MODE");
          const created = await request(`/v1/projects/${projectId}/research/tasks`, {
            method: "POST", headers: { origin: publicOrigin, cookie, "content-type": "application/json", "idempotency-key": "compiled-recovery" },
            body: JSON.stringify({ taskType: "sentiment", scope: {}, config: {} }),
          });
          assert.equal(created.status, 202, await created.clone().text());
          taskId = (await created.json() as { task: { id: string } }).task.id;
          let blocked = false;
          const blockDeadline = Date.now() + 2500;
          while (!blocked && Date.now() < blockDeadline) {
            blocked = Number((await db.pool.query(`SELECT count(*) FROM pg_locks WHERE relation='content'::regclass AND NOT granted`)).rows[0].count) > 0;
            if (!blocked) await delay(20);
          }
          assert.ok(blocked, "Research load did not reach the database lock");
          worker.kill("SIGTERM");
          const stopTimer = setTimeout(() => worker.kill("SIGKILL"), 16_000);
          try {
            const [code, signal] = await workerClosed;
            assert.equal(code, 0, `In-flight shutdown failed (${signal}): ${workerLogs}`);
          } finally { clearTimeout(stopTimer); }
          const saved = (await db.pool.query<{ status: string; lease_token: string | null }>(
            "SELECT status,lease_token FROM intel_research_task WHERE id=$1", [taskId])).rows[0];
          assert.deepEqual(saved, { status: "queued", lease_token: null });
        } finally {
          await locker.query("ROLLBACK");
          locker.release();
        }
        const restarted = spawn(process.execPath, ["dist/apps/worker/src/main.js"], {
          env: { ...env, PORT: String(address.port), HOST: "127.0.0.1", APP_ORIGIN: publicOrigin,
            SESSION_SECRET: "compiled-smoke-fixture-secret".repeat(2) }, stdio: ["ignore", "pipe", "pipe"],
        });
        let restartLogs = "";
        restarted.stdout.on("data", data => { restartLogs += data; });
        restarted.stderr.on("data", data => { restartLogs += data; });
        const restartClosed = once(restarted, "close");
        try {
          const recoveryDeadline = Date.now() + 15_000;
          let state = "";
          while (Date.now() < recoveryDeadline && restarted.exitCode === null && restarted.signalCode === null) {
            state = (await db.pool.query<{ status: string }>("SELECT status FROM intel_research_task WHERE id=$1", [taskId])).rows[0].status;
            if (state === "succeeded" || state === "failed") break;
            await delay(100);
          }
          assert.equal(state, "succeeded", `Task did not recover: ${restartLogs}`);
        } finally {
          restarted.kill("SIGTERM");
          const timer = setTimeout(() => restarted.kill("SIGKILL"), 16_000);
          try {
            const [code, signal] = await restartClosed;
            assert.equal(code, 0, `Restarted service did not stop (${signal}): ${restartLogs}`);
          } finally { clearTimeout(timer); }
        }
      }
      passed = true;
    } finally {
      worker.kill("SIGTERM");
      const workerTimer = setTimeout(() => worker.kill("SIGKILL"), 16_000);
      try { await workerClosed; } finally { clearTimeout(workerTimer); }
      server.kill("SIGTERM");
      const timer = setTimeout(() => server.kill("SIGKILL"), 16_000);
      try {
        const [code, signal] = await closed;
        // Node signals terminate the Windows child directly rather than invoking its handler.
        if (passed && process.platform !== "win32") assert.equal(code, 0, `Shutdown failed (${signal}): ${logs}`);
      } finally {
        clearTimeout(timer);
      }
    }
    console.log(`Compiled PG16 smoke passed: ${expected.length} migrations, readyz, login, authenticated read, collection/story workers, startup-failure cleanup and in-flight task recovery${process.platform === "win32" ? " (graceful shutdown checked on Linux only)" : " and graceful shutdown"}`);
  } finally {
    await db.close();
  }
}

void main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
