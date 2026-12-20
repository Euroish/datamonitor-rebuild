import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { buildApp } from "../../apps/api/src/app";
import { refreshBrowserActor } from "../../src/modules/access/index";
import { createSession } from "../../src/modules/access/sql";
import type { Actor } from "../../packages/contracts/src/access";
import { cancelResearchTask, createResearchTask, createResearchTaskRuntime, getResearchTask, getResearchTaskEvidence, getResearchTaskResult, listResearchTasks, retryResearchTask, type ResearchTaskRuntime } from "../../src/modules/research/tasks";
import { withResearchRead } from "../../src/modules/research/read-gate";
import { canonical } from "../../src/shared/canonical";
import { runCpuJob } from "../../src/modules/research/worker";
import type { CpuExecutor } from "../../src/platform/cpu-executor";
import { afterFirstCommit, testDatabase } from "../helpers/database";
import { transaction } from "../../src/storage/db";
import { validateResearchTranslationReference } from "../../src/modules/research/translations";
import { createContentTranslationRuntime, startContentTranslationWorker } from "../../src/modules/content/index";
import { exportResearchEvidence } from "../../src/modules/research/evidence-export";
import type { ResearchEvidencePack } from "../../packages/contracts/src/research";

async function fixture(t: TestContext, cpuExecutor?: CpuExecutor, polling: { intervalMs: number; timeoutMs?: number } = { intervalMs: 25 }) {
  const db = await testDatabase();
  const origin = "http://r61-tasks.test", secret = "r61-monitor-task-fixture-secret".repeat(2);
  const translations = createContentTranslationRuntime({ provider: "fixture", enabled: true,
    async translateTexts(input) { return input.texts.map(text => `中文:${text}`); } }, refreshBrowserActor, undefined, {validateResearch:validateResearchTranslationReference});
  const app = await buildApp({ pool: db.pool, origin, sessionSecret: secret, secureCookies: false, providers: [], cpuExecutor, translationRuntime: translations });
  const worker = startContentTranslationWorker(db.pool, translations, error => { throw error; });
  t.after(async () => { await app.close(); await worker.stop(); await db.close(); });
  const userId = randomUUID(), otherId = randomUUID();
  await db.pool.query(`INSERT INTO app_user(id,email,role,status) VALUES
    ($1,'r61-owner@example.test','viewer','active'),($2,'r61-other@example.test','viewer','active')`, [userId, otherId]);
  const session = await createSession(db.pool, userId, "browser", [], null, 1);
  const other = await createSession(db.pool, otherId, "browser", [], null, 1);
  const machine = await createSession(db.pool, userId, "machine", ["read"], null, 1);
  const headers = (token: string) => ({ origin, cookie: `app_session=${token}.${createHmac("sha256", secret).update(token).digest("hex")}` });
  const sources = [randomUUID(), randomUUID(), randomUUID()];
  const { rows: [platform] } = await db.pool.query<{ id: string }>("SELECT id FROM source WHERE code='reddit'");
  for (const [i, sourceId] of sources.entries()) {
    await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,state,created_at,updated_at)
      VALUES($1,$2,'external_ingest',$3,$4,'post',$5,'active',NOW(),NOW())`,
    [sourceId, platform.id, `Task source ${i}`, { type: "search", query: `r61-${i}` }, i === 1 ? "push" : "pull"]);
  }
  const monitorId = randomUUID(), peerId = randomUUID();
  await db.pool.query(`INSERT INTO intel_monitor(id,owner_user_id,kind,name,config,enabled) VALUES
    ($1,$3,'keyword','Task monitor','{"platforms":["reddit"]}',false),
    ($2,$3,'keyword','Peer monitor','{"platforms":["reddit"]}',false)`, [monitorId, peerId, userId]);
  await db.pool.query("INSERT INTO intel_monitor_source(monitor_id,collection_source_id) VALUES($1,$3),($1,$4),($2,$3)",
    [monitorId, peerId, sources[0], sources[1]]);
  const ids = Array.from({ length: 5 }, () => randomUUID());
  const texts = ["love this reliable fast tool", "terrible expensive broken monthly subscription", "coffee price feature subscription guide", "private secret complaint", "outside monitor complaint"];
  for (const [i, id] of ids.entries()) {
    await db.pool.query(`INSERT INTO content(id,source_id,kind,external_id,body_text,created_at_source,first_seen_at,last_seen_at,
      availability,engagement_score,has_text,eligible_text)
      VALUES($1,$2,'post',$3,$4,$5,'2026-01-03T12:00:00Z',NOW(),'available',$6,true,true)`,
    [id, platform.id, `r61-content-${i}`, texts[i], i === 2 ? null : i === 0 ? "2026-01-01T00:00:00Z" : "2026-01-03T00:00:00Z", i]);
    await db.pool.query("INSERT INTO content_discovery(collection_source_id,content_id,first_fetched_at,last_fetched_at) VALUES($1,$2,NOW(),NOW())",
      [i === 4 ? sources[2] : i === 1 ? sources[1] : sources[0], id]);
  }
  await db.pool.query("INSERT INTO content_discovery(collection_source_id,content_id,first_fetched_at,last_fetched_at) VALUES($1,$2,NOW(),NOW())", [sources[1], ids[0]]);
  const batchId = randomUUID();
  await db.pool.query("INSERT INTO collection_batch(id,collection_source_id,created_by_user_id,label,item_count,visibility) VALUES($1,$2,$3,'Private fixture',1,'private')", [batchId, sources[0], otherId]);
  await db.pool.query("INSERT INTO collection_batch_item(batch_id,content_id) VALUES($1,$2)", [batchId, ids[3]]);
  const url = `/v1/intelligence/monitors/${monitorId}/research/tasks`;
  const ownHeaders = headers(session.token);
  const poll = async (taskId: string, base = url) => {
    const { intervalMs, timeoutMs } = polling;
    const deadline = timeoutMs === undefined ? Infinity : performance.now() + timeoutMs;
    const maxAttempts = (timeoutMs ?? 5_000) / intervalMs;
    for (let i = 0; i < maxAttempts && performance.now() < deadline; i++) {
      const response = await app.inject({ url: `${base}/${taskId}`, headers: ownHeaders });
      assert.equal(response.statusCode, 200, response.body);
      const task = response.json().task;
      if (["succeeded", "failed", "cancelled"].includes(task.status)) return task;
      await new Promise(resolve => setTimeout(resolve, Math.min(intervalMs, deadline - performance.now())));
    }
    assert.fail("Monitor task did not reach a terminal state");
  };
  const actor: Actor = { sessionId: session.id, userId, email: "r61-owner@example.test", role: "viewer", clientKind: "browser", scopes: [], allowedSourceIds: null };
  const waitForStatus = async (id: string, status: string) => {
    for (let i = 0; i < 200; i++) {
      const { rows: [row] } = await db.pool.query<{ status: string; summary_json: unknown; lease_token: string | null }>(
        "SELECT status,summary_json,lease_token FROM intel_research_task WHERE id=$1", [id]);
      if (row.status === status) return row;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.fail(`Monitor task did not reach ${status}`);
  };
  return { db, app, userId, otherId, monitorId, peerId, sources, ids, url, ownHeaders, headers, other, machine, poll, actor, waitForStatus, batchId };
}

test("monitor sentiment and NMF tasks reuse the durable lifecycle without projects, private evidence or collection", async t => {
  // Three task polls share the HTTP rate limit with the lifecycle assertions.
  const f = await fixture(t, undefined, { intervalMs: 200 });
  const { app, db, url, ownHeaders } = f;
  const input = { taskType: "sentiment", scope: {} };
  const key = randomUUID();
  const post = () => app.inject({ method: "POST", url, headers: { ...ownHeaders, "idempotency-key": key }, payload: input });
  const submitted = await post();
  assert.equal(submitted.statusCode, 202, submitted.body);
  const taskId = submitted.json().task.id;
  assert.equal(submitted.json().task.scopeKind, "monitor");
  assert.equal(submitted.json().task.monitorId, f.monitorId);
  assert.equal(submitted.json().task.projectId, undefined);
  assert.equal((await post()).json().task.id, taskId);
  const conflict = await app.inject({ method: "POST", url, headers: { ...ownHeaders, "idempotency-key": key }, payload: { taskType: "topic_modeling", scope: {} } });
  assert.equal(conflict.statusCode, 409, conflict.body);
  const task = await f.poll(taskId);
  assert.equal(task.status, "succeeded", JSON.stringify(task));
  assert.equal(task.resultAvailable, true);
  assert.equal(task.sampleCount, 3);
  const result = await app.inject({ url: `${url}/${taskId}/result`, headers: ownHeaders });
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().result.scope.timeBasis, "published_at_or_first_seen");
  assert.equal(result.json().result.summary.sampleCount, 3);
  const trend = result.json().result.summary.trend as Array<{ positive: number; negative: number; neutral: number; unclassified: number }>;
  assert.equal(trend.reduce((sum, row) => sum + row.positive + row.negative + row.neutral + row.unclassified, 0), 3);
  const evidence = await app.inject({ url: `${url}/${taskId}/evidence`, headers: ownHeaders });
  assert.equal(evidence.statusCode, 200, evidence.body);
  assert.equal(evidence.json().total, 3);
  assert.deepEqual(new Set(evidence.json().items.map((row: { id: string }) => row.id)), new Set(f.ids.slice(0, 3)));
  const translationUrl = `${url}/${taskId}/translations`;
  const coldTranslation = await app.inject({ url: translationUrl, headers: ownHeaders });
  assert.equal(coldTranslation.statusCode, 200, coldTranslation.body);
  const coldPage = coldTranslation.json();
  assert.ok(coldPage.fragments.length > 0);
  const translationInput = { generation: coldPage.generation, fingerprint: coldPage.fingerprint,
    fragmentIds: coldPage.fragments.filter((f: { status: string }) => f.status === "deferred").slice(0, 8).map((f: { id: string }) => f.id) };
  const submittedTranslation = await app.inject({ method: "POST", url: translationUrl, headers: ownHeaders, payload: translationInput });
  assert.equal(submittedTranslation.statusCode, 202, submittedTranslation.body);
  let readyPage = coldPage;
  for (let i = 0; i < 25; i++) {
    const response = await app.inject({ url: translationUrl, headers: ownHeaders });
    assert.equal(response.statusCode, 200, response.body);
    readyPage = response.json();
    if (readyPage.fragments.some((f: { status: string }) => f.status === "ready")) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.ok(readyPage.fragments.some((f: { translation: string | null }) => f.translation?.startsWith("中文:")));
  assert.equal((await app.inject({ url: translationUrl, headers: f.headers(f.other.token) })).statusCode, 404);
  assert.equal((await app.inject({ url: translationUrl, headers: { authorization: `Bearer ${f.machine.token}` } })).statusCode, 200);
  assert.equal((await app.inject({ method: "POST", url: translationUrl, headers: { authorization: `Bearer ${f.machine.token}` }, payload: translationInput })).statusCode, 403);
  const list = await app.inject({ url, headers: ownHeaders });
  assert.equal(list.statusCode, 200, list.body);
  assert.ok(list.json().tasks.some((row: { id: string }) => row.id === taskId));
  assert.equal((await app.inject({ url: `${url}/${taskId}/result`, headers: f.headers(f.other.token) })).statusCode, 404);
  assert.equal((await app.inject({ url: `${url}/${taskId}`, headers: { authorization: `Bearer ${f.machine.token}` } })).statusCode, 200);
  assert.equal((await app.inject({ method: "POST", url, headers: { authorization: `Bearer ${f.machine.token}`, "idempotency-key": randomUUID() }, payload: input })).statusCode, 403);
  const peerUrl = `/v1/intelligence/monitors/${f.peerId}/research/tasks/${taskId}`;
  assert.equal((await app.inject({ method: "POST", url: `${peerUrl}/cancel`, headers: ownHeaders, payload: {} })).statusCode, 404);
  assert.equal((await app.inject({ method: "DELETE", url: peerUrl, headers: ownHeaders })).statusCode, 404);
  const nmf = await app.inject({ method: "POST", url, headers: { ...ownHeaders, "idempotency-key": randomUUID() },
    payload: { taskType: "topic_modeling", config: { numTopics: 2 } } });
  assert.equal(nmf.statusCode, 202, nmf.body);
  assert.equal((await f.poll(nmf.json().task.id)).status, "succeeded");
  const nmfResult = await app.inject({ url: `${url}/${nmf.json().task.id}/result`, headers: ownHeaders });
  assert.equal(nmfResult.statusCode, 200, nmfResult.body);
  assert.equal(nmfResult.json().result.summary.taskType, "topic_modeling");
  assert.equal(nmfResult.json().result.summary.sampleCount, 3);
  const invalid = await app.inject({ method: "POST", url, headers: { ...ownHeaders, "idempotency-key": randomUUID() }, payload: { taskType: "sentiment", scope: { batchIds: [] } } });
  assert.equal(invalid.statusCode, 400);
  await db.pool.query("UPDATE content SET body_text='changed input' WHERE id=$1", [f.ids[0]]);
  const stale = await app.inject({ url: `${url}/${taskId}/result`, headers: ownHeaders });
  assert.equal(stale.statusCode, 409, stale.body);
  assert.equal((await app.inject({ url: `${url}/${taskId}/evidence`, headers: ownHeaders })).statusCode, 409);
  assert.equal((await app.inject({ url: translationUrl, headers: ownHeaders })).statusCode, 409);
  assert.equal((await app.inject({ url: `${url}/${taskId}`, headers: ownHeaders })).json().task.sampleCount, null);
  const retried = await app.inject({ method: "POST", url: `${url}/${taskId}/retry`, headers: ownHeaders, payload: {} });
  assert.equal(retried.statusCode, 200, retried.body);
  assert.equal((await f.poll(taskId)).status, "succeeded");
  assert.equal((await app.inject({ method: "POST", url: translationUrl, headers: ownHeaders, payload: translationInput })).statusCode, 409);
  assert.equal((await app.inject({ method: "DELETE", url: `${url}/${taskId}`, headers: ownHeaders })).statusCode, 200);
  assert.equal((await app.inject({ url: `${url}/${taskId}`, headers: ownHeaders })).statusCode, 404);
  assert.equal((await app.inject({ url: translationUrl, headers: ownHeaders })).statusCode, 404);
  const counts = (await db.pool.query("SELECT (SELECT count(*) FROM monitor_project)::int AS projects,(SELECT count(*) FROM source_collection_job)::int AS jobs")).rows[0];
  assert.deepEqual(counts, { projects: 0, jobs: 0 });
});

test("monitor admission is atomic and independent from a project with the same UUID", async t => {
  const f = await fixture(t);
  const source = { monitorId: f.monitorId };
  let wakes = 0;
  const runtime: ResearchTaskRuntime = { start() {}, wake() { wakes++; }, cancel() {}, async stop() {} };
  const input = { taskType: "sentiment" as const, scope: {} };
  const key = randomUUID();
  const replays = await Promise.all(Array.from({ length: 6 }, () => createResearchTask(f.db.pool, f.actor, source, input, key, runtime)));
  assert.ok(replays.every(task => task.id === replays[0].id));
  assert.equal(wakes, 1);
  await cancelResearchTask(f.db.pool, f.actor, source, replays[0].id, runtime);
  const attempts = await Promise.allSettled(Array.from({ length: 12 }, () => createResearchTask(f.db.pool, f.actor, source, input, randomUUID(), runtime)));
  const admitted = attempts.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
  assert.equal(admitted.length, 5);
  assert.equal(attempts.filter(result => result.status === "rejected" && result.reason.statusCode === 429).length, 7);
  await assert.rejects(retryResearchTask(f.db.pool, f.actor, source, replays[0].id, runtime), { statusCode: 429 });
  await cancelResearchTask(f.db.pool, f.actor, source, admitted[0].id, runtime);
  const retries = await Promise.all(Array.from({ length: 6 }, () => retryResearchTask(f.db.pool, f.actor, source, replays[0].id, runtime)));
  assert.ok(retries.every(task => task.retryCount === 1 && task.status === "queued"));
  assert.equal(wakes, 7);
  await f.db.pool.query("INSERT INTO monitor_project(id,name,owner_user_id,visibility,dataset_mode) VALUES($1,'UUID peer',$2,'private','source_filter')", [f.monitorId, f.userId]);
  await f.db.pool.query("INSERT INTO monitor_project_source(project_id,collection_source_id) VALUES($1,$2)", [f.monitorId, f.sources[0]]);
  const projectTask = await createResearchTask(f.db.pool, f.actor, f.monitorId, input, key, runtime);
  assert.equal(projectTask.scopeKind, "project");
  assert.notEqual(projectTask.id, replays[0].id);
  await assert.rejects(cancelResearchTask(f.db.pool, f.actor, f.monitorId, replays[0].id, runtime), { statusCode: 404 });
  await assert.rejects(cancelResearchTask(f.db.pool, f.actor, source, projectTask.id, runtime), { statusCode: 404 });
  await f.db.pool.query("DELETE FROM intel_monitor WHERE id=$1", [f.monitorId]);
  assert.equal((await f.db.pool.query("SELECT count(*)::int AS count FROM intel_research_task WHERE monitor_id=$1", [f.monitorId])).rows[0].count, 0);
  assert.equal((await f.db.pool.query("SELECT id FROM intel_research_task WHERE id=$1", [projectTask.id])).rowCount, 1);
});

test("staff may queue and retry more than five research tasks while viewer scope limits remain", async t => {
  const f=await fixture(t);
  await f.db.pool.query("UPDATE app_user SET role='owner' WHERE id=$1",[f.userId]);
  const staff={...f.actor,role:'owner' as const};
  const source={monitorId:f.monitorId};
  const runtime: ResearchTaskRuntime={start(){},wake(){},cancel(){},async stop(){}};
  const input={taskType:'sentiment' as const,scope:{}};
  const tasks=[];
  for(let i=0;i<6;i++) tasks.push(await createResearchTask(f.db.pool,staff,source,input,randomUUID(),runtime));
  await cancelResearchTask(f.db.pool,staff,source,tasks[0].id,runtime);
  assert.equal((await retryResearchTask(f.db.pool,staff,source,tasks[0].id,runtime)).status,'queued');
  await f.db.pool.query("UPDATE app_user SET role='viewer' WHERE id=$1",[f.userId]);
  await assert.rejects(createResearchTask(f.db.pool,f.actor,source,input,randomUUID(),runtime),{statusCode:429});
});

function gate() {
  let start!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const waiting = new Promise<void>(resolve => { release = resolve; });
  return { started, waiting, start: () => start(), release: () => release() };
}

test("monitor cancellation fences retries, publication rechecks ownership and shutdown resumes durable work", { timeout: 30_000 }, async t => {
  let pause = gate(), signal: AbortSignal | undefined;
  t.after(() => pause.release());
  const cpu: CpuExecutor = {
    async run<T>(job: Parameters<CpuExecutor["run"]>[0]): Promise<T> {
      const current = pause;
      signal = job.signal;
      current.start();
      await current.waiting;
      if (job.signal?.aborted) throw new Error("Task cancelled");
      return await runCpuJob(job.workerData as Parameters<typeof runCpuJob>[0]) as T;
    },
    async stop() {},
  };
  const f = await fixture(t, cpu);
  const submit = async () => {
    const response = await f.app.inject({ method: "POST", url: f.url, headers: { ...f.ownHeaders, "idempotency-key": randomUUID() }, payload: { taskType: "sentiment" } });
    assert.equal(response.statusCode, 202, response.body);
    return response.json().task.id as string;
  };
  const taskId = await submit();
  await pause.started;
  const cancelled = await f.app.inject({ method: "POST", url: `${f.url}/${taskId}/cancel`, headers: f.ownHeaders, payload: {} });
  assert.equal(cancelled.statusCode, 200, cancelled.body);
  assert.equal(cancelled.json().task.status, "cancelled");
  const retried = await f.app.inject({ method: "POST", url: `${f.url}/${taskId}/retry`, headers: f.ownHeaders, payload: {} });
  assert.equal(retried.statusCode, 200, retried.body);
  assert.equal(retried.json().task.retryCount, 1);
  pause.release();
  assert.equal((await f.poll(taskId)).status, "succeeded");
  pause = gate();
  const revokedId = await submit();
  await pause.started;
  await f.db.pool.query("UPDATE intel_monitor SET owner_user_id=$2 WHERE id=$1", [f.monitorId, f.otherId]);
  assert.equal((await f.app.inject({ url: `${f.url}/${taskId}/result`, headers: f.ownHeaders })).statusCode, 404);
  assert.equal((await f.app.inject({ url: `${f.url}/${taskId}/evidence`, headers: f.ownHeaders })).statusCode, 404);
  pause.release();
  assert.equal((await f.waitForStatus(revokedId, "failed")).summary_json, null);
  assert.equal((await f.db.pool.query("SELECT content_id FROM intel_research_task_item WHERE task_id=$1", [revokedId])).rowCount, 0);
  await f.db.pool.query("UPDATE intel_monitor SET owner_user_id=$2 WHERE id=$1", [f.monitorId, f.userId]);
  pause = gate();
  const recoverId = await submit();
  await pause.started;
  const closing = f.app.close();
  while (!signal?.aborted) await new Promise(resolve => setTimeout(resolve, 5));
  pause.release();
  await closing;
  assert.equal((await f.waitForStatus(recoverId, "queued")).lease_token, null);
  const resumed = createResearchTaskRuntime(f.db.pool, cpu);
  try {
    resumed.start();
    await f.waitForStatus(recoverId, "succeeded");
    assert.equal((await getResearchTaskResult(f.db.pool, f.actor, { monitorId: f.monitorId }, recoverId)).task.resultAvailable, true);
  } finally {
    await resumed.stop();
  }
});

test("unified monitor discovery keeps authorized parent context and revalidates observations and context withdrawal", async t => {
  const f = await fixture(t);
  await f.db.pool.query(`UPDATE content SET kind='comment',body_text='I am looking for a tool, an alternative to Foo: too expensive and broken.',
    author_handle='same',content_references='[{"kind":"post","externalId":"r61-content-3","relation":"reply_to"}]',
    metric_score=5,metric_comments=20,upvote_ratio=0.5 WHERE id=$1`, [f.ids[0]]);
  await f.db.pool.query(`UPDATE content SET title='Root tool question',body_text='looking for a tool: https://example.org/tools',author_handle='same' WHERE id=$1`, [f.ids[1]]);
  await f.db.pool.query(`UPDATE content SET kind='comment',body_text='Try https://github.com/acme/tool.',
    content_references='[{"kind":"post","externalId":"r61-content-1","relation":"reply_to"}]' WHERE id=$1`, [f.ids[2]]);
  await f.db.pool.query(`INSERT INTO content_observation(content_id,collection_source_id,provider,source_observed_at,fetched_at,time_basis,maturity,metrics,evidence_key)
    VALUES($1,$2,'fixture','2026-01-01T00:00:00Z',NOW(),'provider_snapshot','initial','{"reddit.score":5}','one'),
      ($1,$2,'fixture','2026-01-02T00:00:00Z',NOW(),'provider_snapshot','refreshed','{"reddit.score":10}','two')`, [f.ids[0], f.sources[0]]);
  const body = { scope: { kinds: ["comment"] } };
  const previewUrl = `/v1/intelligence/monitors/${f.monitorId}/research/discovery/preview`;
  const preview = await f.app.inject({ method: "POST", url: previewUrl, headers: f.ownHeaders, payload: body });
  assert.equal(preview.statusCode, 200, preview.body);
  assert.equal(preview.json().totalScopedCount, 2);
  assert.equal(preview.json().reusableTask, null);
  assert.equal(preview.json().collection.automaticCollection, false);
  const submitted = await f.app.inject({ method: "POST", url: f.url, headers: { ...f.ownHeaders, "idempotency-key": randomUUID() }, payload: { taskType: "discovery", ...body } });
  assert.equal(submitted.statusCode, 202, submitted.body);
  const id = submitted.json().task.id;
  const task = await f.poll(id);
  assert.equal(task.status, "succeeded", JSON.stringify(task));
  const result = await f.app.inject({ url: `${f.url}/${id}/result`, headers: f.ownHeaders });
  assert.equal(result.statusCode, 200, result.body);
  const summary = result.json().result.summary;
  assert.equal(summary.totalScopedCount, 2);
  assert.equal(summary.selectedCount, 2);
  assert.equal(summary.exploration.confidence.contextMissingCount, 1);
  assert.ok(summary.exploration.adjacent.domains.some((d: { domain: string }) => d.domain === "github.com"));
  assert.ok(summary.radar.find((r: { contentId: string }) => r.contentId === f.ids[0]).growth.length);
  assert.ok(!result.body.includes("private secret complaint"));
  const evidence = await f.app.inject({ url: `${f.url}/${id}/evidence?needBucket=switching`, headers: f.ownHeaders });
  assert.equal(evidence.statusCode, 200, evidence.body);
  assert.equal(evidence.json().total, 1);
  assert.equal(evidence.json().items[0].context.parent, null);
  const warm = await f.app.inject({ method: "POST", url: previewUrl, headers: f.ownHeaders, payload: body });
  assert.equal(warm.statusCode, 200, warm.body);
  assert.equal(warm.json().reusableTask.id, id);
  await f.db.pool.query(`UPDATE content_observation SET metrics='{"reddit.score":11}' WHERE content_id=$1 AND evidence_key='two'`, [f.ids[0]]);
  assert.equal((await f.app.inject({ url: `${f.url}/${id}/result`, headers: f.ownHeaders })).statusCode, 409);
  assert.equal((await f.app.inject({ method: "POST", url: `${f.url}/${id}/retry`, headers: f.ownHeaders, payload: {} })).statusCode, 200);
  assert.equal((await f.poll(id)).status, "succeeded");
  const privateParent = randomUUID();
  await f.db.pool.query("INSERT INTO collection_batch(id,collection_source_id,created_by_user_id,label,item_count,visibility) VALUES($1,$2,$3,'Private parent',1,'private')", [privateParent, f.sources[1], f.otherId]);
  await f.db.pool.query("INSERT INTO collection_batch_item(batch_id,content_id) VALUES($1,$2)", [privateParent, f.ids[1]]);
  assert.equal((await f.app.inject({ url: `${f.url}/${id}/result`, headers: f.ownHeaders })).statusCode, 409);
  assert.equal((await f.app.inject({ url: `${f.url}/${id}/evidence`, headers: f.ownHeaders })).statusCode, 409);
  assert.equal((await f.app.inject({ method: "POST", url: `${f.url}/${id}/retry`, headers: f.ownHeaders, payload: {} })).statusCode, 200);
  assert.equal((await f.poll(id)).status, "succeeded");
  const revised = await f.app.inject({ url: `${f.url}/${id}/result`, headers: f.ownHeaders });
  assert.equal(revised.statusCode, 200, revised.body);
  assert.deepEqual(revised.json().result.summary.exploration.adjacent.domains, []);
  assert.equal((await f.db.pool.query("SELECT id FROM source_collection_job")).rowCount, 0);
});

test("independent query and private batch discovery use explicit ownership, not implicit projects or monitors", async t => {
  const f = await fixture(t);
  const url = "/v1/research/tasks", batchId = randomUUID();
  await f.db.pool.query("INSERT INTO collection_batch(id,collection_source_id,created_by_user_id,label,item_count,visibility) VALUES($1,$2,$3,'Own',1,'private')", [batchId, f.sources[0], f.userId]);
  await f.db.pool.query("INSERT INTO collection_batch_item(batch_id,content_id) VALUES($1,$2)", [batchId, f.ids[0]]);
  await f.db.pool.query(`INSERT INTO public_content_search_document(content_id,format_version,text_present,indexed_at,fingerprint,search_text,title_length)
    SELECT id,1,true,NOW(),repeat('0',64),chr(31)||lower(body_text),0 FROM content`);
  const payload = { taskType: "discovery", scope: { batchIds: [batchId] } };
  const key = randomUUID();
  const replays = await Promise.all(Array.from({ length: 6 }, () => f.app.inject({ method: "POST", url, headers: { ...f.ownHeaders, "idempotency-key": key }, payload })));
  for (const replay of replays) assert.equal(replay.statusCode, 202, replay.body);
  const id = replays[0].json().task.id;
  assert.ok(replays.every(r => r.json().task.id === id));
  assert.equal((await f.poll(id, url)).status, "succeeded");
  const result = await f.app.inject({ url: `${url}/${id}/result`, headers: f.ownHeaders });
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().result.task.scopeKind, "adhoc");
  assert.equal(result.json().result.summary.selectedCount, 1);
  assert.equal((await f.app.inject({ url: `${url}/${id}/result`, headers: f.headers(f.other.token) })).statusCode, 404);
  const privateRequest = await f.app.inject({ method: "POST", url, headers: { ...f.ownHeaders, "idempotency-key": randomUUID() }, payload: { taskType: "discovery", scope: { batchIds: [f.batchId] } } });
  assert.equal(privateRequest.statusCode, 404, privateRequest.body);
  const query = await f.app.inject({ method: "POST", url: "/v1/research/discovery/preview", headers: f.ownHeaders,
    payload: { scope: { query: "tool", sourceIds: [f.sources[0]] } } });
  assert.equal(query.statusCode, 200, query.body);
  assert.equal(query.json().totalScopedCount, 1);
  assert.equal(query.json().freshness.needsCollection, false);
  await f.db.pool.query("UPDATE content_discovery SET first_fetched_at='2000-01-01',last_fetched_at='2000-01-01' WHERE collection_source_id=$1", [f.sources[0]]);
  await f.db.pool.query("UPDATE content SET last_seen_at='2099-01-01' WHERE id=$1", [f.ids[0]]);
  const stale = await f.app.inject({ method: "POST", url: "/v1/research/discovery/preview", headers: f.ownHeaders,
    payload: { scope: { query: "tool", sourceIds: [f.sources[0]] } } });
  assert.equal(stale.statusCode, 200, stale.body);
  assert.equal(stale.json().latestStoredAt, "2000-01-01T00:00:00.000Z");
  assert.equal(stale.json().freshness.needsCollection, true);
  const hidden = await f.app.inject({ method: "POST", url: "/v1/research/discovery/preview", headers: f.ownHeaders,
    payload: { scope: { query: "private", sourceIds: [f.sources[0]] } } });
  assert.equal(hidden.statusCode, 200, hidden.body);
  assert.equal(hidden.json().totalScopedCount, 0);
  await f.db.pool.query("UPDATE collection_batch SET discarded_at=NOW() WHERE id=$1", [batchId]);
  assert.equal((await f.app.inject({ url: `${url}/${id}/result`, headers: f.ownHeaders })).statusCode, 409);
  assert.equal((await f.app.inject({ url, headers: f.ownHeaders })).json().tasks[0].resultAvailable, false);
  assert.equal((await f.db.pool.query("SELECT id FROM monitor_project")).rowCount, 0);
  assert.equal((await f.db.pool.query("SELECT count(*)::int AS n FROM intel_monitor")).rows[0].n, 2);
});

test("confirmed collection analysis waits for committed batches and wakes without paid replay", async t => {
  const f = await fixture(t), jobId = randomUUID(), url = "/v1/research/tasks";
  await f.db.pool.query(`INSERT INTO source_collection_job(id,collection_source_id,status,purpose,operation,provider,from_at,to_at,
    page_size,max_pages,next_run_at,created_at,requested_by_user_id,requested_by_client_kind)
    VALUES($1,$2,'queued','collect','radar','external_ingest','2026-01-01','2026-01-04',15,1,NOW(),NOW(),$3,'browser')`, [jobId, f.sources[0], f.userId]);
  const submitted = await f.app.inject({ method: "POST", url, headers: { ...f.ownHeaders, "idempotency-key": randomUUID() },
    payload: { taskType: "discovery", scope: { collectionJobId: jobId } } });
  assert.equal(submitted.statusCode, 202, submitted.body);
  const id = submitted.json().task.id;
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal((await f.app.inject({ url: `${url}/${id}`, headers: f.ownHeaders })).json().task.status, "queued");
  const batchId = randomUUID();
  await transaction(f.db.pool, async client => {
    await client.query("INSERT INTO collection_batch(id,job_id,collection_source_id,created_by_user_id,label,item_count,visibility) VALUES($1,$2,$3,$4,'Completed',1,'private')", [batchId, jobId, f.sources[0], f.userId]);
    await client.query("INSERT INTO collection_batch_item(batch_id,content_id) VALUES($1,$2)", [batchId, f.ids[0]]);
    await client.query("UPDATE source_collection_job SET status='succeeded',finished_at=NOW() WHERE id=$1", [jobId]);
    await client.query("SELECT pg_notify('research_tasks_ready','')");
  });
  const task = await f.poll(id, url);
  assert.equal(task.status, "succeeded", JSON.stringify(task));
  const result = await f.app.inject({ url: `${url}/${id}/result`, headers: f.ownHeaders });
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().result.summary.totalScopedCount, 1);
  assert.equal(result.json().result.scope.collectionJobId, jobId);
  const warm = await f.app.inject({ method: "POST", url: "/v1/research/discovery/preview", headers: f.ownHeaders,
    payload: { scope: { collectionJobId: jobId } } });
  assert.equal(warm.statusCode, 200, warm.body);
  assert.equal(warm.json().reusableTask?.id, id);
  assert.equal((await f.db.pool.query("SELECT page_request_attempts FROM source_collection_job WHERE id=$1", [jobId])).rows[0].page_request_attempts, 0);
});

function holdAllButOneResearchRead() {
  let release!: () => void, started = 0;
  const held = new Promise<void>(resolve => { release = resolve; });
  // Two active reads and seven waiters leave the eighth queue slot for the operation under test.
  const holders = Array.from({ length: 2 + 7 }, () => withResearchRead(() => {
    started++;
    return held;
  }));
  return {
    async assertFull() {
      assert.equal(started, 2);
      const overflow = new AbortController();
      const full = withResearchRead(async () => {}, overflow.signal);
      overflow.abort(); // An unexpectedly admitted waiter would return 499 instead of 503.
      await assert.rejects(full, { statusCode: 503 });
    },
    async release() {
      release();
      await Promise.all(holders);
    },
  };
}

test("task input reads share SQL admission and queued cancellation", async t => {
  const f = await fixture(t), source = { monitorId: f.monitorId }, id = randomUUID();
  const actions = {
    list: (signal: AbortSignal) => listResearchTasks(f.db.pool, f.actor, source, signal),
    status: (signal: AbortSignal) => getResearchTask(f.db.pool, f.actor, source, id, signal),
    result: (signal: AbortSignal) => getResearchTaskResult(f.db.pool, f.actor, source, id, signal),
    evidence: (signal: AbortSignal) => getResearchTaskEvidence(f.db.pool, f.actor, source, id, {}, signal),
    export: (signal: AbortSignal) => exportResearchEvidence(f.db.pool, f.actor, source, id, {}, async () => {}, signal),
  };
  for (const [name, action] of Object.entries(actions)) await t.test(name, async () => {
    const gate = holdAllButOneResearchRead();
    const controller = new AbortController();
    const reading = action(controller.signal);
    void reading.catch(() => {});
    try {
      await gate.assertFull();
      controller.abort();
      await assert.rejects(reading, { statusCode: 499 });
    } finally {
      controller.abort();
      await gate.release();
    }
  });
});

test("publication revalidation shares SQL admission with interactive reads", async t => {
  let entered!: () => void, finish!: () => void;
  const running = new Promise<void>(resolve => { entered = resolve; });
  const cpu: CpuExecutor = {
    async run<T>(job: Parameters<CpuExecutor["run"]>[0], signal?: AbortSignal): Promise<T> {
      await new Promise<void>(resolve => {
        finish = resolve;
        signal?.addEventListener("abort", () => resolve(), { once: true });
        entered();
      });
      return runCpuJob(job.workerData as Parameters<typeof runCpuJob>[0]) as T;
    },
    async stop() {},
  };
  const f = await fixture(t, cpu);
  const submitted = await f.app.inject({ method: "POST", url: f.url, headers: { ...f.ownHeaders, "idempotency-key": randomUUID() },
    payload: { taskType: "sentiment", scope: {} } });
  assert.equal(submitted.statusCode, 202, submitted.body);
  await running;
  const gate = holdAllButOneResearchRead();
  try {
    finish();
    await new Promise<void>(resolve => setImmediate(resolve));
    await gate.assertFull();
  } finally {
    await gate.release();
  }
  assert.equal((await f.poll(submitted.json().task.id)).status, "succeeded");
});

test("evidence export streams a full 5000-record task and requires export rather than read scope", async t => {
  // Leave room for the export and authorization checks under the shared 120 requests/minute limit.
  const f = await fixture(t, undefined, { intervalMs: 200, timeoutMs: 20_000 });
  // Source-bound keys can only access enabled monitors under the existing monitor policy.
  await f.db.pool.query("UPDATE intel_monitor SET enabled=true WHERE id=$1", [f.monitorId]);
  await f.db.pool.query(`WITH inserted AS (
    INSERT INTO content(id,source_id,kind,external_id,body_text,author_handle,url,created_at_source,first_seen_at,last_seen_at,
      availability,has_text,eligible_text)
    SELECT gen_random_uuid(),source_id,'post','r62-'||n,'😀 looking for a tool: too expensive.','one-author',
      'https://example.org/'||n,'2026-01-01T00:00:00Z',NOW(),NOW(),'available',true,true
    FROM content CROSS JOIN generate_series(1,4997) n WHERE id=$1 RETURNING id
  ) INSERT INTO content_discovery(collection_source_id,content_id,first_fetched_at,last_fetched_at)
    SELECT $2,id,NOW(),NOW() FROM inserted`, [f.ids[0], f.sources[0]]);
  const submitted = await f.app.inject({ method: "POST", url: f.url, headers: { ...f.ownHeaders, "idempotency-key": randomUUID() }, payload: { taskType: "discovery" } });
  assert.equal(submitted.statusCode, 202, submitted.body);
  const id = submitted.json().task.id;
  const completed = await f.poll(id);
  assert.equal(completed.status, "succeeded", JSON.stringify(completed));
  const url = `${f.url}/${id}/export`;
  assert.equal((await f.app.inject({ url })).statusCode, 401);
  assert.equal((await f.app.inject({ url, headers: { authorization: `Bearer ${f.machine.token}` } })).statusCode, 403);
  assert.equal((await f.app.inject({ url, headers: f.headers(f.other.token) })).statusCode, 404);
  assert.equal((await f.app.inject({ url: `${url}?limit=300`, headers: f.ownHeaders })).statusCode, 400);
  assert.equal((await f.app.inject({ url: `${url}?format=pdf`, headers: f.ownHeaders })).statusCode, 400);
  const machine = await createSession(f.db.pool, f.userId, "machine", ["export"], [f.sources[0], f.sources[1]], 1);
  const response = await f.app.inject({ url, headers: { authorization: `Bearer ${machine.token}` } });
  assert.equal(response.statusCode, 200, response.body);
  assert.match(response.headers["content-disposition"]!, /attachment; filename="pain-evidence-.*\.json"/);
  assert.equal(response.headers["cache-control"], "no-store");
  const pack = response.json<ResearchEvidencePack>();
  assert.ok(pack.items.length > 400);
  assert.equal(pack.analysis.selectedCount, 5000);
  assert.equal(pack.items.filter(item => item.authorHandle === "one-author").length, 4997);
  assert.ok(pack.items.some(item => item.findings.some(finding => finding.duplicateOf !== null)));
  assert.equal(pack.items.length, pack.analysis.needs.rawMatchedCount);
  assert.equal(pack.items.flatMap(item => item.findings).length, pack.coverage.findingCount);
  assert.equal(pack.coverage.truncated, false);
  assert.equal(pack.complete, true);
  assert.ok(pack.items.every(item => item.publishedAt === null || item.publishedAt.endsWith("Z")));
  assert.ok(pack.items.filter(item => item.authorHandle === "one-author").every(item => item.metrics.score === null));
  assert.ok(!response.body.includes("private secret complaint"));
  assert.ok(!response.body.includes("outside monitor complaint"));
  assert.ok(!response.body.includes("execution_session_id"));
  assert.ok(!response.body.includes("allowed_source_ids"));
  assert.equal((await f.app.inject({ url: `${f.url}/${id}/result`, headers: { authorization: `Bearer ${machine.token}` } })).statusCode, 403);
  const md = await f.app.inject({ url: `${url}?format=markdown`, headers: f.ownHeaders });
  assert.equal(md.statusCode, 200, md.body);
  assert.match(md.headers["content-disposition"]!, /\.md"$/);
  assert.match(md.headers["content-type"]!, /^text\/markdown/);
  assert.equal((md.body.match(/^## \d+\./gm) ?? []).length, pack.items.length);
  const checks: string[] = [];
  await exportResearchEvidence(afterFirstCommit(f.db.pool, async () => {}, sql => checks.push(sql)), f.actor,
    { monitorId: f.monitorId }, id, {}, async chunks => { for await (const _chunk of chunks) { /* drain */ } });
  assert.equal(checks.filter(sql => sql.includes("AS scope_fingerprint")).length, 1, "export must not repeat full-scope validation per page");
  const exportSql = checks.find(sql => sql.includes("jsonb_array_length(ti.findings_json)>0"));
  assert.ok(exportSql);
  const explained = await f.db.pool.query("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + exportSql,
    [id, pack.items.slice(0, 50).map(item => item.contentId)]);
  const plan = explained.rows[0]["QUERY PLAN"][0];
  assert.equal(plan.Plan["Actual Rows"], 50);
  assert.equal(plan.Plan["Temp Read Blocks"], 0);
  assert.equal(plan.Plan["Temp Written Blocks"], 0);
  t.diagnostic(`5000-record export, 50-row hydration: ${plan["Execution Time"]} ms; shared hits ${plan.Plan["Shared Hit Blocks"]}; no temporary I/O`);
  await f.db.pool.query("UPDATE plan_collection_policy SET export_enabled=false WHERE plan_tier='free'");
  assert.equal((await f.app.inject({ url, headers: f.ownHeaders })).statusCode, 403);
  assert.equal((await f.app.inject({ url, headers: { authorization: `Bearer ${machine.token}` } })).statusCode, 200);
  const origin = await f.app.listen({ host: "127.0.0.1", port: 0 });
  const aborted = new AbortController();
  const downloading = await fetch(origin + url, { headers: { authorization: `Bearer ${machine.token}` }, signal: aborted.signal });
  assert.equal(downloading.status, 200);
  const reader = downloading.body!.getReader();
  assert.equal((await reader.read()).done, false);
  aborted.abort();
  await reader.cancel().catch(() => {});
  for (let i = 0; i < 200 && f.db.pool.idleCount !== f.db.pool.totalCount; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(f.db.pool.idleCount, f.db.pool.totalCount, "disconnect must stop the export and release the research connection");
  await f.db.pool.query("UPDATE app_session SET allowed_source_ids=$2 WHERE id=$1", [machine.id, [f.sources[0]]]);
  assert.equal((await f.app.inject({ url, headers: { authorization: `Bearer ${machine.token}` } })).statusCode, 404);
  assert.equal((await f.db.pool.query("SELECT id FROM source_collection_job")).rowCount, 0);
});

test("project and independent evidence downloads share ownership checks and do not admit other task types", async t => {
  const f = await fixture(t), projectId = randomUUID();
  await f.db.pool.query("UPDATE content SET body_text='looking for a tool: too expensive' WHERE id=$1", [f.ids[0]]);
  await f.db.pool.query("INSERT INTO monitor_project(id,name,owner_user_id,visibility,dataset_mode) VALUES($1,'Export project',$2,'private','source_filter')", [projectId, f.userId]);
  await f.db.pool.query("INSERT INTO monitor_project_source(project_id,collection_source_id) VALUES($1,$2)", [projectId, f.sources[0]]);
  for (const base of [`/v1/projects/${projectId}/research/tasks`, "/v1/research/tasks"]) {
    const submitted = await f.app.inject({ method: "POST", url: base, headers: { ...f.ownHeaders, "idempotency-key": randomUUID() },
      payload: { taskType: "discovery", scope: { sourceIds: [f.sources[0]] } } });
    assert.equal(submitted.statusCode, 202, submitted.body);
    const id = submitted.json().task.id;
    assert.equal((await f.poll(id, base)).status, "succeeded");
    const exported = await f.app.inject({ url: `${base}/${id}/export`, headers: f.ownHeaders });
    assert.equal(exported.statusCode, 200, exported.body);
    assert.ok(exported.json().items.some((item: { contentId: string }) => item.contentId === f.ids[0]));
    assert.equal((await f.app.inject({ url: `${base}/${id}/export`, headers: f.headers(f.other.token) })).statusCode, 404);
    assert.equal((await f.app.inject({ url: `${f.url}/${id}/export`, headers: f.ownHeaders })).statusCode, 404);
    await f.db.pool.query("UPDATE intel_research_task SET expires_at=NOW()-interval '1 second' WHERE id=$1", [id]);
    assert.equal((await f.app.inject({ url: `${base}/${id}/export`, headers: f.ownHeaders })).statusCode, 410);
  }
  const submitted = await f.app.inject({ method: "POST", url: f.url, headers: { ...f.ownHeaders, "idempotency-key": randomUUID() }, payload: { taskType: "sentiment" } });
  const id = submitted.json().task.id;
  assert.equal((await f.poll(id)).status, "succeeded");
  assert.equal((await f.app.inject({ url: `${f.url}/${id}/export`, headers: f.ownHeaders })).statusCode, 422);
});

test("export revalidates parent access, original text and behavior inputs before any download", async t => {
  const f = await fixture(t);
  await f.db.pool.query(`UPDATE content SET kind='comment',body_text='looking for a tool: too expensive',
    content_references='[{"kind":"post","externalId":"r61-content-1","relation":"reply_to"}]' WHERE id=$1`, [f.ids[0]]);
  const submitted = await f.app.inject({ method: "POST", url: f.url, headers: { ...f.ownHeaders, "idempotency-key": randomUUID() },
    payload: { taskType: "discovery", scope: { kinds: ["comment"] } } });
  const id = submitted.json().task.id;
  assert.equal((await f.poll(id)).status, "succeeded");
  const get = () => f.app.inject({ url: `${f.url}/${id}/export`, headers: f.ownHeaders });
  const original = await get();
  assert.equal(original.statusCode, 200, original.body);
  assert.equal(original.json().items[0].findings[0].context.parent.contentId, f.ids[1]);
  const batch = randomUUID();
  await f.db.pool.query("INSERT INTO collection_batch(id,collection_source_id,created_by_user_id,label,item_count,visibility) VALUES($1,$2,$3,'Withdraw parent',1,'private')", [batch, f.sources[1], f.otherId]);
  await f.db.pool.query("INSERT INTO collection_batch_item(batch_id,content_id) VALUES($1,$2)", [batch, f.ids[1]]);
  const revoked = await get();
  assert.equal(revoked.statusCode, 409, revoked.body);
  assert.equal(revoked.headers["content-disposition"], undefined);
  await f.db.pool.query("DELETE FROM collection_batch WHERE id=$1", [batch]);
  assert.equal((await get()).statusCode, 200);
  await f.db.pool.query("UPDATE content SET metric_bookmarks=42 WHERE id=$1", [f.ids[0]]);
  assert.equal((await get()).statusCode, 409);
  await f.db.pool.query("UPDATE content SET metric_bookmarks=NULL,body_text='changed input' WHERE id=$1", [f.ids[0]]);
  assert.equal((await get()).statusCode, 409);
  await f.db.pool.query("UPDATE intel_research_task SET status='queued' WHERE id=$1", [id]);
  assert.equal((await get()).statusCode, 409);
});

test("task lists reuse input checks only within their repeatable-read snapshot", async t => {
  const f = await fixture(t), source = { monitorId: f.monitorId };
  const submitted = await f.app.inject({ method: "POST", url: f.url, headers: { ...f.ownHeaders, "idempotency-key": randomUUID() },
    payload: { taskType: "discovery", scope: {} } });
  assert.equal(submitted.statusCode, 202, submitted.body);
  const id = submitted.json().task.id;
  assert.equal((await f.poll(id)).status, "succeeded");
  const copies = await f.db.pool.query<{ id: string }>(`INSERT INTO intel_research_task(id,scope_kind,monitor_id,task_type,status,
    scope_json,scope_hash,config_json,data_version,algorithm_version,sample_limit,sample_count,summary_json,input_fingerprint,dependencies_json,created_by_user_id)
    SELECT gen_random_uuid(),scope_kind,monitor_id,task_type,status,scope_json,scope_hash,config_json,data_version,algorithm_version,
      sample_limit,sample_count,summary_json,input_fingerprint,dependencies_json,created_by_user_id
    FROM intel_research_task CROSS JOIN generate_series(1,29) WHERE id=$1 RETURNING id`, [id]);
  await f.db.pool.query(`INSERT INTO intel_research_task_item(task_id,content_id,findings_json)
    SELECT copy,content_id,findings_json FROM intel_research_task_item CROSS JOIN unnest($2::uuid[]) copy WHERE task_id=$1`, [id, copies.rows.map(r => r.id)]);
  const queries: string[] = [];
  const pool = afterFirstCommit(f.db.pool, async () => {
    await f.db.pool.query("UPDATE content SET body_text='Changed after the first list snapshot' WHERE id=$1", [f.ids[0]]);
  }, sql => queries.push(sql));
  const first = await listResearchTasks(pool, f.actor, source);
  assert.equal(first.tasks.length, 30);
  assert.ok(first.tasks.every(task => task.resultAvailable));
  assert.equal(queries.filter(sql => sql.includes("AS scope_fingerprint")).length, 1);
  queries.length = 0;
  const second = await listResearchTasks(pool, f.actor, source);
  assert.ok(second.tasks.every(task => !task.resultAvailable));
  assert.equal(queries.filter(sql => sql.includes("AS scope_fingerprint")).length, 1);
  const { rows: [original] } = await f.db.pool.query("SELECT dependencies_json FROM intel_research_task WHERE id=$1", [id]);
  for (const [i, copy] of copies.rows.entries()) {
    const dependencies = structuredClone(original.dependencies_json);
    dependencies.sample.scopeFingerprint = `${i + 10}:0:0`;
    await f.db.pool.query("UPDATE intel_research_task SET dependencies_json=$2,input_fingerprint=$3 WHERE id=$1",
      [copy.id, dependencies, createHash("sha256").update(canonical(dependencies)).digest("hex")]);
  }
  queries.length = 0;
  const stale = await listResearchTasks(pool, f.actor, source);
  assert.ok(stale.tasks.every(task => !task.resultAvailable));
  assert.equal(queries.filter(sql => sql.includes("AS scope_fingerprint")).length, 1);
});
