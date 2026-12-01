import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { buildApp } from "../../apps/api/src/app";
import { bootstrapOwner } from "../../src/modules/access/sql";
import { runL2ResearchComparison } from "../../src/modules/research/comparison";
import { analyzeL2, type L2AnalysisJob } from "../../src/modules/research/comparison-analysis";
import { cancelResearchTask, createResearchTask, createResearchTaskRuntime } from "../../src/modules/research/tasks";
import { CpuExecutorBusyError, createCpuExecutor, type CpuExecutor, type CpuJob } from "../../src/platform/cpu-executor";
import type { L2ComparisonResponse } from "../../packages/contracts/src/research";
import { testDatabase } from "../helpers/database";

async function loginAs(
  app: Awaited<ReturnType<typeof buildApp>>,
  origin: string,
  email: string,
  password: string,
) {
  const res = await app.inject({
    method: "POST",
    url: "/v1/auth/login",
    headers: { origin },
    payload: { email, password },
  });
  assert.equal(res.statusCode, 200, res.body);
  return { origin, cookie: res.headers["set-cookie"]!.toString().split(";")[0] };
}

test("project analysis scopes and deduplicates batches, caches comparisons, and exposes task evidence", async (t) => {
  const db = await testDatabase();
  t.after(db.close);
  await bootstrapOwner(db.pool, "fixture-password-123", "owner@research.test");
  const origin = "http://research.test";
  const app = await buildApp({
    pool: db.pool,
    origin,
    secureCookies: false,
    sessionSecret: "research-pg-fixture".repeat(3),
    providers: [],
    publicRead: true,
    publicRegistration: true,
  });
  t.after(() => app.close());

  const ownerHeaders = await loginAs(app, origin, "owner@research.test", "fixture-password-123");

  const { rows: platRows } = await db.pool.query<{ id: string; code: string }>(
    `SELECT id, code FROM source WHERE code IN ('reddit', 'x')`,
  );
  const redditPlat = platRows.find((r) => r.code === "reddit")!.id;
  const _xPlat = platRows.find((r) => r.code === "x")!.id;

  const srcA = randomUUID();
  const srcB = randomUUID();
  await db.pool.query(
    `INSERT INTO collection_source(id, platform_id, primary_provider, delivery_mode, label, target, content_kind, state, created_at, updated_at)
     VALUES ($1, $2, 'external_ingest', 'push', 'Keyword A', '{"type":"search","query":"Keyword A"}'::jsonb, 'post', 'active', now(), now()),
            ($3, $4, 'external_ingest', 'push', 'Keyword B', '{"type":"search","query":"Keyword B"}'::jsonb, 'post', 'active', now(), now())`,
    [srcA, redditPlat, srcB, redditPlat],
  );

  const mkItem = (
    sourceId: string,
    platform: "reddit" | "x",
    kind: "post" | "comment",
    externalId: string,
    title: string | null,
    text: string,
    publishedAt: string,
  ) => ({
    platform,
    kind,
    externalId,
    title,
    text,
    url: `https://${platform === "reddit" ? "reddit.com/r/LocalLLaMA" : "x.com"}/${externalId}`,
    language: "en",
    author: {
      externalId: `uid_${externalId}`,
      handle: `user_${externalId}`,
      displayName: `User ${externalId}`,
      url: null,
    },
    publishedAt,
    fetchedAt: publishedAt,
    availability: "available" as const,
    references: [],
    media: [],
    platformDetails:
      platform === "reddit"
        ? { platform: "reddit" as const, community: "LocalLLaMA", flair: null, nsfw: false }
        : { platform: "x" as const, conversationId: null, isReply: false, isRepost: false, isQuote: false, sensitive: false },
    observation: {
      provider: "external_ingest",
      sourceId,
      sourceObservedAt: publishedAt,
      fetchedAt: publishedAt,
      timeBasis: "provider_snapshot" as const,
      maturity: "unknown" as const,
      metrics: platform === "reddit" ? { "reddit.score": 42, "reddit.num_comments": 7 } : { "x.likes": 12, "x.replies": 2 },
      evidenceKey: `ev-${sourceId}-${externalId}`,
    },
  });

  // Five distinct items across three batches, with one item shared across targets.
  const ingA1 = await app.inject({
    method: "POST",
    url: `/v1/sources/${srcA}/ingest`,
    headers: { ...ownerHeaders, "idempotency-key": "res-a1" },
    payload: {
      items: [
        mkItem(srcA, "reddit", "post", "t3_res1", "Cursor agent fast workflow", "Cursor agent works super well despite minor bug", "2026-11-20T10:00:00.000Z"),
        mkItem(srcA, "reddit", "post", "t3_res2", "Cursor billing price", "Monthly subscription cost is too expensive", "2026-11-21T10:00:00.000Z"),
        mkItem(srcA, "reddit", "comment", "t1_res3", null, "Great latency improvement on local setup!", "2026-11-21T12:00:00.000Z"),
      ],
    },
  });
  assert.equal(ingA1.statusCode, 201, ingA1.body);
  const bA1 = (ingA1.json() as { batchId: string }).batchId;

  const ingA2 = await app.inject({
    method: "POST",
    url: `/v1/sources/${srcA}/ingest`,
    headers: { ...ownerHeaders, "idempotency-key": "res-a2" },
    payload: {
      items: [
        mkItem(srcA, "reddit", "post", "t3_res4", "Release v2.1 docs", "Released v2.1 documentation today.", "2026-11-22T09:00:00.000Z"),
      ],
    },
  });
  assert.equal(ingA2.statusCode, 201, ingA2.body);
  const bA2 = (ingA2.json() as { batchId: string }).batchId;

  const ingB1 = await app.inject({
    method: "POST",
    url: `/v1/sources/${srcB}/ingest`,
    headers: { ...ownerHeaders, "idempotency-key": "res-b1" },
    payload: {
      items: [
        mkItem(srcB, "reddit", "post", "t3_res1", "Cursor agent fast workflow", "Cursor agent works super well despite minor bug", "2026-11-20T10:00:00.000Z"),
        mkItem(srcB, "reddit", "comment", "t1_res5", null, "Terrible crash and outage today", "2026-11-23T08:00:00.000Z"),
      ],
    },
  });
  assert.equal(ingB1.statusCode, 201, ingB1.body);
  const bB1 = (ingB1.json() as { batchId: string }).batchId;

  const projRes = await app.inject({
    method: "POST",
    url: "/v1/projects",
    headers: ownerHeaders,
    payload: { name: "PG Research Project", sourceIds: [srcA, srcB], datasetMode: "batch", visibility: "shared" },
  });
  assert.equal(projRes.statusCode, 200, projRes.body);
  const projectId = (projRes.json() as { id: string }).id;

  for (const batchId of [bA1, bA2, bB1]) {
    const att = await app.inject({
      method: "POST",
      url: `/v1/projects/${projectId}/batches`,
      headers: ownerHeaders,
      payload: { batchId },
    });
    assert.equal(att.statusCode, 200, att.body);
  }

  const l1Url = `/v1/projects/${projectId}/research/l1`;
  assert.equal((await app.inject({ method: "POST", url: l1Url, headers: { origin }, payload: {} })).statusCode, 401);
  assert.equal((await app.inject({ url: `/v1/projects/${projectId}/research/scope` })).statusCode, 401);
  const overview = async (batchIds: string[]) => {
    const res = await app.inject({ method: "POST", url: l1Url, headers: ownerHeaders, payload: { batchIds, lang: "zh" } });
    assert.equal(res.statusCode, 200, res.body);
    return res.json<{
      analyses: {
        scale: { data: { deduplicatedContentCount: number; multiTargetOverlapCount: number; postsCount: number; commentsCount: number } };
        keywords: { data: { rows: Array<{ label: string; contentCount: number; overlapCount: number }> } };
      };
    }>().analyses;
  };
  const fullSelection = [bA1, bA2, bB1];
  const [full, concurrent] = await Promise.all([overview(fullSelection), overview(fullSelection)]);
  assert.deepEqual(full.scale.data, concurrent.scale.data);
  const { deduplicatedContentCount, multiTargetOverlapCount, postsCount, commentsCount } = full.scale.data;
  assert.deepEqual({ deduplicatedContentCount, multiTargetOverlapCount, postsCount, commentsCount }, {
    deduplicatedContentCount: 5, multiTargetOverlapCount: 1, postsCount: 3, commentsCount: 2,
  });
  for (const [label, count] of [["Keyword A", 4], ["Keyword B", 2]] as const) {
    const keyword = full.keywords.data.rows.find(row => row.label === label);
    assert.equal(keyword?.contentCount, count);
    assert.equal(keyword?.overlapCount, 1);
  }
  assert.equal((await overview([bA1, bB1])).scale.data.deduplicatedContentCount, 4);
  assert.equal((await overview([])).scale.data.deduplicatedContentCount, 0);

  const l2Payload = { lang: "zh", windowSplitAt: "2026-11-22T00:00:00.000Z" } as const;
  const l2First = await app.inject({
    method: "POST",
    url: `/v1/projects/${projectId}/research/l2`,
    headers: ownerHeaders,
    payload: l2Payload,
  });
  assert.equal(l2First.statusCode, 200, l2First.body);
  const l2FirstJson = l2First.json<L2ComparisonResponse>();
  assert.equal(l2FirstJson.cacheStatus, "miss");
  const ab = l2FirstJson.analyses.overlapMatrix.data.cells.find(
    (c) => c.rowLabel === "Keyword A" && c.colLabel === "Keyword B",
  );
  assert.deepEqual([ab?.intersectionCount, ab?.unionCount, ab?.jaccardPct], [1, 5, 20]);
  const { beforeSampleCount, afterSampleCount, rising } = l2First.json().analyses.windowTermShifts.data;
  assert.deepEqual([beforeSampleCount, afterSampleCount], [3, 2]);
  assert.ok(rising.some((row: { afterEvidenceIds: string[] }) => row.afterEvidenceIds.length > 0));

  const l2Second = await app.inject({
    method: "POST",
    url: `/v1/projects/${projectId}/research/l2`,
    headers: ownerHeaders,
    payload: l2Payload,
  });
  assert.equal(l2Second.statusCode, 200);
  assert.equal((l2Second.json() as { cacheStatus: string }).cacheStatus, "hit");

  const byBatch = await app.inject({
    method: "POST",
    url: `/v1/projects/${projectId}/research/l2`,
    headers: ownerHeaders,
    payload: { lang: "zh", compareMode: "batch" },
  });
  assert.equal(byBatch.statusCode, 200, byBatch.body);
  const batchCells = (byBatch.json() as typeof l2FirstJson).analyses.overlapMatrix.data.cells;
  assert.equal(batchCells.length, 9);
  assert.ok(batchCells.some((cell) => cell.rowLabel !== cell.colLabel && cell.jaccardPct === 25));

  // L3 Sentiment task queue -> poll to completion -> inspect evidence -> delete
  const taskCreate = await app.inject({
    method: "POST",
    url: `/v1/projects/${projectId}/research/tasks`,
    headers: ownerHeaders,
    payload: { taskType: "sentiment", scope: { lang: "zh" }, config: { sampleLimit: 50_000 } },
  });
  assert.equal(taskCreate.statusCode, 202, taskCreate.body);
  const createdId = (taskCreate.json() as { task: { id: string } }).task.id;

  let finalStatus = "queued";
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 100));
    const pollRes = await app.inject({
      method: "GET",
      url: `/v1/projects/${projectId}/research/tasks/${createdId}`,
      headers: ownerHeaders,
    });
    assert.equal(pollRes.statusCode, 200);
    finalStatus = (pollRes.json() as { task: { status: string } }).task.status;
    if (finalStatus === "succeeded" || finalStatus === "failed") break;
  }
  assert.equal(finalStatus, "succeeded");
  const resultRes = await app.inject({
    url: `/v1/projects/${projectId}/research/tasks/${createdId}/result`, headers: ownerHeaders,
  });
  assert.equal(resultRes.statusCode, 200, resultRes.body);
  const { result } = resultRes.json();
  assert.equal(result.task.sampleLimit, 50_000);
  assert.equal(result.task.sampleCount, 5);
  assert.equal(result.summary.inputLimits.byteBudgetReached, false);

  const evRes = await app.inject({
    method: "GET",
    url: `/v1/projects/${projectId}/research/tasks/${createdId}/evidence?sentiment=unclassified`,
    headers: ownerHeaders,
  });
  assert.equal(evRes.statusCode, 200, evRes.body);
  const evJson = evRes.json() as { items: Array<{ externalId: string }> };
  assert.ok(evJson.items.some((x) => x.externalId === "t3_res4"), "Objective release note belongs in unclassified evidence slice");

  const delRes = await app.inject({
    method: "DELETE",
    url: `/v1/projects/${projectId}/research/tasks/${createdId}`,
    headers: ownerHeaders,
  });
  assert.equal(delRes.statusCode, 200);

  const { rows: [owner] } = await db.pool.query<{ id: string }>("SELECT id FROM app_user WHERE email='owner@research.test'");
  const actor = { userId: owner.id, email: "owner@research.test", role: "owner" as const,
    clientKind: "browser" as const, sessionId: randomUUID(), scopes: [], allowedSourceIds: null };
  await t.test("accepted tasks wait for shared CPU capacity and can be cancelled while waiting", async () => {
    const executor = createCpuExecutor({ concurrency: 1, maxQueued: 0 });
    const runtime = createResearchTaskRuntime();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const occupant = executor.run(async () => {
      await gate;
      throw new Error("fixture released the CPU slot without running a worker");
    }).catch(() => {});
    const create = () => createResearchTask(db.pool, actor, projectId,
      { taskType: "sentiment", scope: { lang: "en" }, config: { sampleLimit: 500 } }, executor, runtime);
    const readTask = async (id: string) => (await db.pool.query<{ status: string; progress_stage: string; sample_count: number }>(
      "SELECT status,progress_stage,sample_count FROM intel_research_task WHERE id=$1", [id])).rows[0];
    try {
      const first = await create();
      for (let i = 0; i < 30 && (await readTask(first.id)).status === "queued"; i++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
      assert.equal((await readTask(first.id)).status, "running", "temporary CPU contention must not fail an accepted task");
      const second = await create();
      for (let i = 0; i < 30 && (await readTask(second.id)).status === "queued"; i++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.equal((await readTask(second.id)).status, "running");
      await cancelResearchTask(db.pool, actor, projectId, second.id, runtime);
      release();
      await occupant;
      for (let i = 0; i < 300; i++) {
        const task = await readTask(first.id);
        if (task.status === "succeeded" || task.status === "failed") break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const completed = await readTask(first.id);
      assert.equal(completed.status, "succeeded");
      assert.ok(completed.sample_count > 0);
      assert.equal((await readTask(second.id)).status, "cancelled");
    } finally {
      release();
      await occupant;
      await runtime.stop();
      await executor.stop();
    }
  });

  await t.test("L2 drops a stale scope, recovers from rejected admission, and shares cold work", async () => {
    const disabled = await app.inject({ method: "PATCH", url: `/v1/projects/${projectId}/batches/${bA2}`,
      headers: ownerHeaders, payload: { status: "disabled" } });
    assert.equal(disabled.statusCode, 200, disabled.body);
    let admissions = 0;
    const executor: CpuExecutor = {
      async run<T>(job: CpuJob<T> | (() => Promise<CpuJob<T>>)): Promise<T> {
        if (++admissions === 1) throw new CpuExecutorBusyError();
        const { workerData } = typeof job === "function" ? await job() : job;
        return analyzeL2(workerData as L2AnalysisJob) as T;
      },
      async stop() {},
    };
    const compare = () => runL2ResearchComparison(db.pool, actor, projectId, l2Payload, executor);
    // A warm result from the old membership must not bypass admission for the new one.
    await assert.rejects(compare(), CpuExecutorBusyError);
    const [changed, peer] = await Promise.all([compare(), compare()]);
    assert.equal(admissions, 2, "the two cold requests should share one admission");
    assert.notEqual(changed.dataVersion, l2FirstJson.dataVersion);
    assert.equal(changed.cacheStatus, "miss");
    assert.equal(changed.sampledCount, 4);
    assert.deepEqual(peer.analyses.overlapMatrix.data, changed.analyses.overlapMatrix.data);
  });
});
