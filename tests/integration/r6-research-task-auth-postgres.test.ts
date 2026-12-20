import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Pool } from "pg";
import type { Actor } from "../../packages/contracts/src/access";
import { createSession } from "../../src/modules/access/sql";
import { cancelResearchTask, createResearchTask, createResearchTaskRuntime, deleteResearchTask, pruneResearchArtifacts, retryResearchTask, type ResearchTaskRuntime } from "../../src/modules/research/tasks";
import type { CpuExecutor } from "../../src/platform/cpu-executor";
import { testDatabase } from "../helpers/database";

function withCommitHook(pool: Pool, hook: (commit: () => Promise<unknown>) => Promise<unknown>): Pool {
  return new Proxy(pool, {
    get(target, property) {
      if (property === "connect") return async () => {
        const client = await target.connect();
        return new Proxy(client, {
          get(inner, key) {
            if (key === "query") return (...args: unknown[]) => {
              const query = () => Reflect.apply(inner.query, inner, args) as Promise<unknown>;
              return args[0] === "COMMIT" ? hook(query) : query();
            };
            const value: unknown = Reflect.get(inner, key, inner);
            return typeof value === "function" ? value.bind(inner) : value;
          },
        });
      };
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

test("research task cancellation and deletion cannot signal a task from another project", async (t) => {
  const db = await testDatabase();
  t.after(db.close);
  const userId = randomUUID(), projectA = randomUUID(), projectB = randomUUID(), taskId = randomUUID();
  await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'r6-task-auth@example.test','owner','active')", [userId]);
  await db.pool.query(`INSERT INTO monitor_project(id,name,owner_user_id,visibility,dataset_mode,created_at,updated_at)
    VALUES($1,'Project A',$3,'private','source_filter',NOW(),NOW()),($2,'Project B',$3,'private','source_filter',NOW(),NOW())`,
  [projectA, projectB, userId]);
  await db.pool.query(`INSERT INTO intel_research_task(id,project_id,created_by_user_id,task_type,status,scope_hash,scope_json,data_version,algorithm_version)
    VALUES($1,$2,$3,'sentiment','running','fixture','{}','fixture','fixture')`, [taskId, projectB, userId]);
  const actor: Actor = { sessionId: randomUUID(), userId, email: "r6-task-auth@example.test", role: "owner",
    clientKind: "browser", scopes: [], allowedSourceIds: null };
  const signalled: string[] = [];
  const runtime: ResearchTaskRuntime = { start() {}, wake() {}, cancel(id) { signalled.push(id); }, async stop() {} };

  await assert.rejects(cancelResearchTask(db.pool, actor, projectA, taskId, runtime), { statusCode: 404 });
  await assert.rejects(deleteResearchTask(db.pool, actor, projectA, taskId, runtime), { statusCode: 404 });
  assert.deepEqual(signalled, []);
  const failingCommit = withCommitHook(db.pool, async () => { throw new Error("fixture commit failure"); });
  await assert.rejects(cancelResearchTask(failingCommit, actor, projectB, taskId, runtime), /fixture commit failure/);
  await assert.rejects(deleteResearchTask(failingCommit, actor, projectB, taskId, runtime), /fixture commit failure/);
  assert.deepEqual(signalled, [], "rolled-back changes must not cancel or remove runtime work");
  assert.equal((await db.pool.query("SELECT status FROM intel_research_task WHERE id=$1", [taskId])).rows[0].status, "running");
  const cancelled = await cancelResearchTask(db.pool, actor, projectB, taskId, runtime);
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(signalled, [taskId]);
  await deleteResearchTask(db.pool, actor, projectB, taskId, runtime);
  assert.deepEqual(signalled, [taskId, taskId]);
});

test("research cleanup removes expired terminal tasks but not active or unexpired work", async (t) => {
  const db = await testDatabase();
  t.after(db.close);
  const userId = randomUUID(), projectId = randomUUID();
  await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'cleanup@example.test','owner','active')", [userId]);
  await db.pool.query("INSERT INTO monitor_project(id,name,owner_user_id,visibility,dataset_mode) VALUES($1,'cleanup',$2,'private','batch')", [projectId, userId]);
  const expired = randomUUID(), active = randomUUID(), current = randomUUID();
  await db.pool.query(`INSERT INTO intel_research_task(id,project_id,created_by_user_id,task_type,status,scope_hash,scope_json,data_version,algorithm_version,expires_at)
    VALUES($1,$4,$5,'sentiment','succeeded','fixture','{}','v','v',NOW()-interval '1 second'),
          ($2,$4,$5,'sentiment','running','fixture','{}','v','v',NOW()-interval '1 second'),
          ($3,$4,$5,'sentiment','succeeded','fixture','{}','v','v',NOW()+interval '1 day')`,
  [expired, active, current, projectId, userId]);
  assert.deepEqual(await pruneResearchArtifacts(db.pool), { tasks: 1, analyses: 0 });
  assert.deepEqual((await db.pool.query("SELECT id FROM intel_research_task ORDER BY id")).rows.map(row => row.id), [active, current].sort());
  assert.deepEqual(await pruneResearchArtifacts(db.pool), { tasks: 0, analyses: 0 });
});

test("research task backlog admission is atomic under concurrent requests", async (t) => {
  const db = await testDatabase();
  t.after(db.close);
  const userId = randomUUID(), projectId = randomUUID(), sourceId = randomUUID();
  await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'r6-backlog@example.test','viewer','active')", [userId]);
  const { rows: [platform] } = await db.pool.query<{ id: string }>("SELECT id FROM source WHERE code='reddit'");
  await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,state,created_at,updated_at)
    VALUES($1,$2,'external_ingest','backlog source','{"type":"search","query":"backlog"}','post','push','active',NOW(),NOW())`, [sourceId, platform.id]);
  await db.pool.query(`INSERT INTO monitor_project(id,name,owner_user_id,visibility,dataset_mode,created_at,updated_at)
    VALUES($1,'Backlog',$2,'private','source_filter',NOW(),NOW())`, [projectId, userId]);
  await db.pool.query("INSERT INTO monitor_project_source(project_id,collection_source_id) VALUES($1,$2)", [projectId, sourceId]);
  const session = await createSession(db.pool, userId, "browser", [], null, 1);
  const actor: Actor = { sessionId: session.id, userId, email: "r6-backlog@example.test", role: "viewer",
    clientKind: "browser", scopes: [], allowedSourceIds: null };
  let wakes = 0;
  const runtime: ResearchTaskRuntime = { start() {}, wake() { wakes++; }, cancel() {}, async stop() {} };
  const submit = (requester: Actor) => createResearchTask(db.pool, requester, projectId,
    { taskType: "sentiment", scope: {}, config: {} }, randomUUID(), runtime);
  const attempts = await Promise.allSettled(Array.from({ length: 12 }, () => submit(actor)));
  assert.equal(attempts.filter((result) => result.status === "fulfilled").length, 5);
  assert.equal(attempts.filter((result) => result.status === "rejected" && result.reason.statusCode === 429).length, 7);
  assert.equal(wakes, 5);
  const queued = attempts.flatMap(result => result.status === "fulfilled" ? [result.value.id] : []);
  const { rows: [count] } = await db.pool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM intel_research_task WHERE project_id=$1", [projectId]);
  assert.equal(count.count, 5);

  const failedId = randomUUID();
  await db.pool.query(`INSERT INTO intel_research_task(id,project_id,created_by_user_id,task_type,status,scope_hash,scope_json,data_version,algorithm_version)
    VALUES($1,$2,$3,'sentiment','failed','fixture','{}','fixture','fixture')`, [failedId, projectId, userId]);
  await assert.rejects(retryResearchTask(db.pool, actor, projectId, failedId, runtime), { statusCode: 429 });
  await db.pool.query("UPDATE intel_research_task SET status='cancelled' WHERE id=$1", [queued[0]]);
  const retries = await Promise.all(Array.from({ length: 12 }, () => retryResearchTask(db.pool, actor, projectId, failedId, runtime)));
  assert.ok(retries.every((result) => result.status === "queued"));
  assert.equal(wakes, 6);
  const { rows: [retried] } = await db.pool.query<{ retry_count: number }>("SELECT retry_count FROM intel_research_task WHERE id=$1", [failedId]);
  assert.equal(retried.retry_count, 1);

  // Only a revalidated staff session can exceed the viewer's five active tasks.
  const ownerId = randomUUID();
  await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'r6-staff@example.test','owner','active')", [ownerId]);
  const owner: Actor = { ...actor, userId: ownerId, email: "r6-staff@example.test", role: "owner", sessionId: randomUUID() };
  await assert.rejects(submit(owner), { statusCode: 401 });
  const ownerSession = await createSession(db.pool, ownerId, "browser", [], null, 1);
  assert.equal((await submit({ ...owner, sessionId: ownerSession.id })).status, "queued");
  assert.equal(wakes, 7);
});

test("a cancelled execution cannot cancel or publish over its retry", async (t) => {
  const db = await testDatabase();
  t.after(db.close);
  const userId = randomUUID(), projectId = randomUUID(), sourceId = randomUUID();
  await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'r6-retry@example.test','owner','active')", [userId]);
  const { rows: [platform] } = await db.pool.query<{ id: string }>("SELECT id FROM source WHERE code='reddit'");
  await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,state,created_at,updated_at)
    VALUES($1,$2,'external_ingest','retry source','{"type":"search","query":"retry"}','post','push','active',NOW(),NOW())`, [sourceId, platform.id]);
  await db.pool.query(`INSERT INTO monitor_project(id,name,owner_user_id,visibility,dataset_mode,created_at,updated_at)
    VALUES($1,'Retry',$2,'private','source_filter',NOW(),NOW())`, [projectId, userId]);
  await db.pool.query("INSERT INTO monitor_project_source(project_id,collection_source_id) VALUES($1,$2)", [projectId, sourceId]);
  const session = await createSession(db.pool, userId, "browser", [], null, 1);
  const actor: Actor = { sessionId: session.id, userId, email: "r6-retry@example.test", role: "owner",
    clientKind: "browser", scopes: [], allowedSourceIds: null };
  let release!: () => void, firstStarted!: () => void;
  const firstGate = new Promise<void>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { firstStarted = resolve; });
  let calls = 0;
  const cpu: CpuExecutor = {
    async run<T>(job: Parameters<CpuExecutor["run"]>[0]): Promise<T> {
      const input = job;
      if (++calls === 1) {
        firstStarted();
        await firstGate;
        if (input.signal?.aborted) throw new Error("Task cancelled");
      }
      return { summary: {}, items: [] } as T;
    },
    async stop() {},
  };
  const runtime = createResearchTaskRuntime(db.pool, cpu);
  runtime.start();
  try {
    const task = await createResearchTask(db.pool, actor, projectId, { taskType: "sentiment", scope: {}, config: {} }, randomUUID(), runtime);
    await started;
    let commitDone!: () => void, continueCancel!: () => void;
    const committed = new Promise<void>((resolve) => { commitDone = resolve; });
    const cancelGate = new Promise<void>((resolve) => { continueCancel = resolve; });
    const delayedCancelPool = withCommitHook(db.pool, async (commit) => {
      const result = await commit();
      commitDone();
      await cancelGate;
      return result;
    });
    const cancel = cancelResearchTask(delayedCancelPool, actor, projectId, task.id, runtime);
    await committed;
    try {
      await retryResearchTask(db.pool, actor, projectId, task.id, runtime);
    } finally {
      continueCancel();
    }
    await cancel;
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(calls, 1, "the retry must wait for the previous execution to exit");
    release();
    let status = "";
    for (let i = 0; i < 100; i++) {
      status = (await db.pool.query<{ status: string }>("SELECT status FROM intel_research_task WHERE id=$1", [task.id])).rows[0].status;
      if (status === "succeeded" || status === "failed" || status === "cancelled") break;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    assert.equal(calls, 2);
    assert.equal(status, "succeeded");

    await runtime.stop();
    let releaseRevoked!: () => void, markLoaded!: () => void;
    const revokedGate = new Promise<void>((resolve) => { releaseRevoked = resolve; });
    const loaded = new Promise<void>((resolve) => { markLoaded = resolve; });
    const pausedCpu: CpuExecutor = {
      async run<T>(_job: Parameters<CpuExecutor["run"]>[0]): Promise<T> {
        markLoaded();
        await revokedGate;
        return { summary: { sensitive: "must not publish" }, items: [] } as T;
      },
      async stop() {},
    };
    const pausedRuntime = createResearchTaskRuntime(db.pool, pausedCpu);
    pausedRuntime.start();
    t.after(() => { releaseRevoked(); return pausedRuntime.stop(); });
    const revoked = await createResearchTask(db.pool, actor, projectId,
      { taskType: "sentiment", scope: {}, config: {} }, randomUUID(), pausedRuntime);
    await loaded;
    await db.pool.query("DELETE FROM app_session WHERE id=$1", [session.id]);
    releaseRevoked();
    let revokedRow: { status: string; summary_json: unknown } | undefined;
    for (let i = 0; i < 100; i++) {
      revokedRow = (await db.pool.query<{ status: string; summary_json: unknown }>(
        "SELECT status,summary_json FROM intel_research_task WHERE id=$1", [revoked.id])).rows[0];
      if (revokedRow.status === "failed") break;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    assert.equal(revokedRow?.status, "failed");
    assert.equal(revokedRow?.summary_json, null, "a revoked session must not publish its old result");
    await pausedRuntime.stop();
  } finally {
    release();
    await runtime.stop();
  }
});
