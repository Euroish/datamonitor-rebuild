import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Pool } from "pg";
import type { Actor } from "../../packages/contracts/src/access";
import { createSession } from "../../src/modules/access/sql";
import { analyzeResearchDiscovery, type DiscoveryAnalysisJob } from "../../src/modules/research/discovery-analysis";
import { runResearchDiscovery } from "../../src/modules/research/discovery";
import { createResearchTask, createResearchTaskRuntime, getResearchTaskResult } from "../../src/modules/research/tasks";
import type { CpuExecutor } from "../../src/platform/cpu-executor";
import { testDatabase } from "../helpers/database";

test("research shutdown leaves unfinished local work recoverable", async (t) => {
  const db = await testDatabase();
  t.after(db.close);
  const userId = randomUUID(), projectId = randomUUID(), sourceId = randomUUID();
  await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'rfix-recovery@example.test','owner','active')", [userId]);
  const { rows: [platform] } = await db.pool.query<{ id: string }>("SELECT id FROM source WHERE code='reddit'");
  await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,state,created_at,updated_at)
    VALUES($1,$2,'external_ingest','recovery source','{"type":"search","query":"recovery"}','post','push','active',NOW(),NOW())`, [sourceId, platform.id]);
  await db.pool.query(`INSERT INTO monitor_project(id,name,owner_user_id,visibility,dataset_mode,created_at,updated_at)
    VALUES($1,'Recovery',$2,'private','source_filter',NOW(),NOW())`, [projectId, userId]);
  await db.pool.query("INSERT INTO monitor_project_source(project_id,collection_source_id) VALUES($1,$2)", [projectId, sourceId]);
  const session = await createSession(db.pool, userId, "browser", [], null, 1);
  const actor: Actor = { sessionId: session.id, userId, email: "rfix-recovery@example.test", role: "owner", clientKind: "browser", scopes: [], allowedSourceIds: null };
  let markStarted!: () => void;
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  const cpu: CpuExecutor = {
    async run<T>(job: Parameters<CpuExecutor["run"]>[0]): Promise<T> {
      const ready = typeof job === "function" ? await job() : job;
      markStarted();
      await new Promise<void>((resolve) => ready.signal!.addEventListener("abort", () => resolve(), { once: true }));
      throw new Error("Task cancelled");
    },
    async stop() {},
  };
  const runtime = createResearchTaskRuntime(db.pool, cpu);
  runtime.start();
  const input = { taskType: "sentiment" as const, scope: {}, config: {} };
  const key = randomUUID();
  const requests = await Promise.all(Array.from({ length: 6 }, () => createResearchTask(db.pool, actor, projectId, input, key, runtime)));
  const task = requests[0];
  assert.ok(requests.every(request => request.id === task.id));
  await assert.rejects(createResearchTask(db.pool, actor, projectId, { ...input, taskType: "topic_modeling" }, key, runtime), { statusCode: 409 });
  await started;
  await runtime.stop();
  const { rows: [row] } = await db.pool.query<{ status: string }>("SELECT status FROM intel_research_task WHERE id=$1", [task.id]);
  assert.equal(row.status, "queued");

  let releaseOld!: () => void, markResumed!: () => void;
  const oldGate = new Promise<void>(resolve => { releaseOld = resolve; });
  const resumed = new Promise<void>(resolve => { markResumed = resolve; });
  const oldCpu: CpuExecutor = {
    async run<T>(job: Parameters<CpuExecutor["run"]>[0]): Promise<T> {
      if (typeof job === "function") await job();
      markResumed();
      await oldGate;
      return { summary: { executor: "old" }, items: [] } as T;
    },
    async stop() {},
  };
  const newCpu: CpuExecutor = {
    async run<T>(job: Parameters<CpuExecutor["run"]>[0]): Promise<T> {
      if (typeof job === "function") await job();
      return { summary: { executor: "new" }, items: [] } as T;
    },
    async stop() {},
  };
  let markFenceChecked!: () => void;
  const fenceChecked = new Promise<void>(resolve => { markFenceChecked = resolve; });
  const observedPool = new Proxy(db.pool, {
    get(target, property) {
      if (property === "connect") return async () => {
        const client = await target.connect();
        return new Proxy(client, { get(inner, key) {
          if (key === "query") return (...args: unknown[]) => {
            const result = Reflect.apply(inner.query, inner, args) as Promise<unknown>;
            if (typeof args[0] === "string" && args[0].includes("SELECT status, retry_count, lease_token")) {
              return result.then(value => { markFenceChecked(); return value; });
            }
            return result;
          };
          const value: unknown = Reflect.get(inner, key, inner);
          return typeof value === "function" ? value.bind(inner) : value;
        } });
      };
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as Pool;
  const oldRuntime = createResearchTaskRuntime(observedPool, oldCpu);
  const newRuntime = createResearchTaskRuntime(db.pool, newCpu);
  oldRuntime.start();
  try {
    await resumed;
    await db.pool.query("UPDATE intel_research_task SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1", [task.id]);
    newRuntime.start();
    let result: { status: string; summary_json: { executor?: string } | null } | undefined;
    for (let i = 0; i < 100; i++) {
      result = (await db.pool.query<{ status: string; summary_json: { executor?: string } | null }>(
        "SELECT status,summary_json FROM intel_research_task WHERE id=$1", [task.id])).rows[0];
      if (result.status === "succeeded" || result.status === "failed") break;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.equal(result?.status, "succeeded");
    assert.equal(result?.summary_json?.executor, "new");
    releaseOld();
    await fenceChecked;
    await oldRuntime.stop();
    const current = await db.pool.query<{ summary_json: { executor: string } }>("SELECT summary_json FROM intel_research_task WHERE id=$1", [task.id]);
    assert.equal(current.rows[0].summary_json.executor, "new");
    const machineSession = await createSession(db.pool, userId, "machine", ["read"], null, 1);
    const machine: Actor = { ...actor, clientKind: "machine", sessionId: machineSession.id, scopes: ["read"] };
    assert.equal((await getResearchTaskResult(db.pool, machine, projectId, task.id)).task.resultAvailable, true);
    await db.pool.query("DELETE FROM app_session WHERE id=$1", [machineSession.id]);
    await assert.rejects(getResearchTaskResult(db.pool, machine, projectId, task.id), { statusCode: 401 });
  } finally {
    releaseOld();
    await Promise.all([oldRuntime.stop(), newRuntime.stop()]);
  }

  await db.pool.query(`INSERT INTO intel_research_analysis_result(owner_user_id,project_id,kind,slot,fingerprint,request_hash,
    scope_json,dependencies_json,response_json,stored_bytes,expires_at)
    SELECT $1,$2,'discovery',n,'fixture','fixture','{}','{}','{}',0,NOW()+interval '1 hour'
    FROM generate_series(0,30) n`, [userId, projectId]);
  const discoveryCpu: CpuExecutor = {
    async run<T>(job: Parameters<CpuExecutor["run"]>[0]): Promise<T> {
      const ready = typeof job === "function" ? await job() : job;
      return analyzeResearchDiscovery(ready.workerData as DiscoveryAnalysisJob) as T;
    },
    async stop() {},
  };
  const competing = await Promise.allSettled([
    runResearchDiscovery(db.pool, actor, projectId, {}, discoveryCpu),
    runResearchDiscovery(db.pool, actor, projectId, {}, discoveryCpu),
  ]);
  assert.equal(competing.filter((result) => result.status === "fulfilled").length, 1);
  const rejected = competing.find((result) => result.status === "rejected");
  assert.ok(rejected?.status === "rejected" && [429, 503].includes(rejected.reason.statusCode));
  assert.equal(Number((await db.pool.query("SELECT COUNT(*) FROM intel_research_analysis_result WHERE owner_user_id=$1 AND slot IS NOT NULL", [userId])).rows[0].count), 32);
  await db.pool.query("UPDATE intel_research_analysis_result SET expires_at=NOW()-interval '1 second' WHERE owner_user_id=$1 AND slot=0", [userId]);
  const replacement = await runResearchDiscovery(db.pool, actor, projectId, {}, discoveryCpu);
  assert.ok(replacement.resultId);
  assert.equal(Number((await db.pool.query("SELECT COUNT(*) FROM intel_research_analysis_result WHERE owner_user_id=$1 AND slot IS NOT NULL", [userId])).rows[0].count), 32);
});
