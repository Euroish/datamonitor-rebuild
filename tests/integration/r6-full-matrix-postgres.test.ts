import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import test from "node:test";
import { buildApp } from "../../apps/api/src/app";
import type { Actor } from "../../packages/contracts/src/access";
import { createSession } from "../../src/modules/access/sql";
import { analyzeMentionMatrix, type MentionAnalysisJob } from "../../src/modules/research/mention-analysis";
import { runMentionMatrix } from "../../src/modules/research/mention-matrix";
import { createCpuExecutor, type CpuExecutor } from "../../src/platform/cpu-executor";
import { afterFirstCommit, testDatabase } from "../helpers/database";

test("R6 can analyze all records and full stored text within explicit bounds", async (t) => {
  const db = await testDatabase();
  t.after(db.close);
  const userId = randomUUID(), sourceId = randomUUID(), projectId = randomUUID(), monitorId = randomUUID();
  await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'r6-full@example.test','owner','active')", [userId]);
  const session = await createSession(db.pool, userId, "browser", [], null, 1);
  const actor: Actor = { sessionId: session.id, userId, email: "r6-full@example.test", role: "owner",
    clientKind: "browser", scopes: [], allowedSourceIds: null };
  const { rows: [platform] } = await db.pool.query<{ id: string }>("SELECT id FROM source WHERE code='reddit'");
  await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,state,created_at,updated_at)
    VALUES($1,$2,'external_ingest','R6 full fixture','{"type":"search","query":"power"}','post','pull','active',NOW(),NOW())`, [sourceId, platform.id]);
  await db.pool.query(`INSERT INTO monitor_project(id,name,owner_user_id,visibility,dataset_mode,created_at,updated_at)
    VALUES($1,'Full matrix',$2,'private','source_filter',NOW(),NOW())`, [projectId, userId]);
  await db.pool.query("INSERT INTO monitor_project_source(project_id,collection_source_id) VALUES($1,$2)", [projectId, sourceId]);
  await db.pool.query("INSERT INTO intel_monitor(id,owner_user_id,kind,name,config) VALUES($1,$2,'keyword','full fixture','{}')", [monitorId, userId]);
  await db.pool.query("INSERT INTO intel_monitor_source(monitor_id,collection_source_id) VALUES($1,$2)", [monitorId, sourceId]);
  await db.pool.query(`WITH inserted AS (
    INSERT INTO content(id,source_id,kind,external_id,body_text,created_at_source,first_seen_at,last_seen_at,
      availability,engagement_score,content_evidence_key,content_version_fetched_at)
    SELECT gen_random_uuid(),$1,'post','r6-full-' || n,
      CASE WHEN n=705 THEN repeat('x',4100) || '. I contacted Jackery support.'
           WHEN n=4 THEN 'Jackery support was responsive. I need Jackery support to answer.'
           WHEN n%4=0 THEN 'Jackery support was responsive.'
           WHEN n%4=1 THEN 'Jackery support did not reply.'
           WHEN n%4=2 THEN 'Jackery works. Support was helpful.'
           ELSE 'Goal Zero support was unhelpful, so I bought a Jackery.' END,
      TIMESTAMPTZ '2026-01-01' + (n % 360) * INTERVAL '1 day', NOW(),NOW(),'available',n%100,'fixture',NOW()
    FROM generate_series(1,705) n RETURNING id
  ) INSERT INTO content_discovery(collection_source_id,content_id,first_fetched_at,last_fetched_at)
    SELECT $2,id,NOW(),NOW() FROM inserted`, [platform.id, sourceId]);
  const cpu = createCpuExecutor();
  t.after(() => cpu.stop());
  const input = { analysisMode: "all" as const, scope: {}, objects: [{ label: "Jackery", aliases: ["Jackery"] }],
    attributes: [{ label: "support", aliases: ["support"] }] };
  const result = await runMentionMatrix(db.pool, actor, projectId, input, cpu);
  assert.equal(result.sampling.totalInScope, 705);
  assert.equal(result.sampling.sampledCount, 705);
  assert.equal(result.sampling.strategy, "all_scoped_records");
  assert.equal(result.method.projection, "postgres_full_title_body_v1");
  assert.equal(result.sampling.includesAllScopeRecords, true);
  assert.equal(result.sampling.bodyTruncatedCount, 0);
  assert.equal(result.cells[0].objectMentionCount, 705);
  assert.equal(result.cells[0].contentCount, 529, "same sentence is a candidate, not an attribution or verdict");
  const page = await runMentionMatrix(db.pool, actor, projectId, { ...input,
    evidence: { objectLabel: "Jackery", attributeLabel: "support", offset: 300, limit: 50, resultId: result.resultId, expectedFingerprint: result.analysisFingerprint },
  }, cpu);
  assert.equal(page.cells[0].evidence.length, 50);
  assert.equal(page.evidencePage?.hasMore, true);
  assert.equal(page.analysisFingerprint, result.analysisFingerprint);
  const origin = "http://r6-full.test", sessionSecret = "r6-full-session-secret-".repeat(2);
  const app = await buildApp({ pool: db.pool, sessionSecret, origin, secureCookies: false });
  t.after(() => app.close());
  const signature = createHmac("sha256", sessionSecret).update(session.token).digest("hex");
  const headers = { origin, cookie: `app_session=${session.token}.${signature}` };
  const projectApi = await app.inject({ method: "POST", url: `/v1/projects/${projectId}/research/mention-matrix`,
    headers, payload: { ...input, evidence: { objectLabel: "Jackery", attributeLabel: "support", offset: 300, limit: 5,
      resultId: result.resultId, expectedFingerprint: result.analysisFingerprint } } });
  assert.equal(projectApi.statusCode, 200, projectApi.body);
  assert.equal(projectApi.json().cells[0].evidence.length, 5);
  assert.equal(projectApi.json().method.projection, "postgres_full_title_body_v1");
  const needsInput = { ...input, identifyNeedExpressions: true };
  const needs = await runMentionMatrix(db.pool, actor, projectId, needsInput, cpu);
  const candidate = needs.cells[0].needExpressionCandidates!;
  assert.equal(candidate.contentCount, 1);
  const evidence = candidate.evidence[0];
  const needsPage = await app.inject({ method: "POST", url: `/v1/projects/${projectId}/research/mention-matrix`, headers,
    payload: { ...needsInput, evidence: { objectLabel: "Jackery", attributeLabel: "support", offset: 0, limit: 5,
      needExpressionsOnly: true, resultId: needs.resultId, expectedFingerprint: needs.analysisFingerprint } } });
  assert.equal(needsPage.statusCode, 200, needsPage.body);
  assert.deepEqual(needsPage.json().cells[0].needExpressionCandidates.evidence[0], evidence);
  const reviewInput = { claim: "The user needs support", resultId: needs.resultId,
    expectedFingerprint: needs.analysisFingerprint, entries: [{ objectLabel: "Jackery", attributeLabel: "support", verdict: "supports" as const,
      reference: { contentId: evidence.contentId, field: evidence.field, projectionSha256: evidence.projectionSha256,
        objectStart: evidence.objectMatch.start, objectEnd: evidence.objectMatch.end,
        attributeStart: evidence.attributeMatch.start, attributeEnd: evidence.attributeMatch.end } }] };
  const review = await app.inject({ method: "POST", url: `/v1/projects/${projectId}/research/mention-matrix`, headers,
    payload: { ...needsInput, review: reviewInput } });
  assert.equal(review.statusCode, 200, review.body);
  assert.deepEqual(review.json().cells[0].review.evidence[0].evidence, evidence);
  assert.equal(review.json().review.population, "co_mentions");
  const ref = reviewInput.entries[0].reference;
  const existingFingerprint = createHash("sha256").update(JSON.stringify({ resultId: needs.resultId,
    analysisFingerprint: needs.analysisFingerprint, reviewer: userId, claim: reviewInput.claim,
    entries: [JSON.stringify([0, 0, "supports", ref.contentId, ref.field, ref.projectionSha256,
      ref.objectStart, ref.objectEnd, ref.attributeStart, ref.attributeEnd])] })).digest("hex");
  assert.equal(review.json().review.reviewFingerprint, existingFingerprint);
  assert.equal(review.json().review.candidateCount, 529);
  assert.equal(review.json().review.unreviewedCandidateCount, 528);
  const needsReview = await app.inject({ method: "POST", url: `/v1/projects/${projectId}/research/mention-matrix`, headers,
    payload: { ...needsInput, review: { ...reviewInput, population: "need_expressions" } } });
  assert.equal(needsReview.statusCode, 200, needsReview.body);
  assert.deepEqual([needsReview.json().review.candidateCount, needsReview.json().review.reviewedCount,
    needsReview.json().review.unreviewedCandidateCount], [1, 1, 0]);
  assert.equal(needsReview.json().cells[0].review.candidateCount, 1);
  assert.notEqual(needsReview.json().review.reviewFingerprint, review.json().review.reviewFingerprint);
  const emptyReview = await app.inject({ method: "POST", url: `/v1/projects/${projectId}/research/mention-matrix`, headers,
    payload: { ...needsInput, review: { ...reviewInput, population: "need_expressions", entries: [] } } });
  assert.equal(emptyReview.statusCode, 200, emptyReview.body);
  assert.deepEqual([emptyReview.json().review.candidateCount, emptyReview.json().review.unreviewedCandidateCount], [1, 1]);
  const other = needs.cells[0].evidence.find((item) => item.contentId !== evidence.contentId)!;
  const invalidReview = await app.inject({ method: "POST", url: `/v1/projects/${projectId}/research/mention-matrix`, headers,
    payload: { ...needsInput, review: { ...reviewInput, population: "need_expressions", entries: [{ ...reviewInput.entries[0],
      reference: { contentId: other.contentId, field: other.field, projectionSha256: other.projectionSha256,
        objectStart: other.objectMatch.start, objectEnd: other.objectMatch.end,
        attributeStart: other.attributeMatch.start, attributeEnd: other.attributeMatch.end } }] } } });
  assert.equal(invalidReview.statusCode, 422, invalidReview.body);
  const monitorApi = await app.inject({ method: "POST", url: `/v1/intelligence/monitors/${monitorId}/research/mention-matrix`,
    headers, payload: input });
  assert.equal(monitorApi.statusCode, 200, monitorApi.body);
  assert.equal(monitorApi.json().sampling.sampledCount, 705);
  assert.equal(monitorApi.json().cells[0].contentCount, 529);

  const changing: CpuExecutor = {
    async run<T>(job: Parameters<CpuExecutor["run"]>[0]): Promise<T> {
      const ready = typeof job === "function" ? await job() : job;
      const analysis = analyzeMentionMatrix(ready.workerData as MentionAnalysisJob);
      await db.pool.query("UPDATE content SET body_text=replace(body_text,'support','service') WHERE external_id='r6-full-705'");
      return analysis as T;
    },
    async stop() {},
  };
  await assert.rejects(runMentionMatrix(db.pool, actor, projectId, input, changing), { statusCode: 409 });
  await db.pool.query("UPDATE content SET body_text=repeat('x',4100) || '. I contacted Jackery support.' WHERE external_id='r6-full-705'");

  const rejectAfter = async (change: () => Promise<unknown>, restore: () => Promise<unknown>,
    run: (executor: CpuExecutor) => Promise<unknown>, statusCode: number) => {
    const executor: CpuExecutor = {
      async run<T>(job: Parameters<CpuExecutor["run"]>[0]): Promise<T> {
        const ready = typeof job === "function" ? await job() : job;
        const analysis = analyzeMentionMatrix(ready.workerData as MentionAnalysisJob);
        await change();
        return analysis as T;
      },
      async stop() {},
    };
    try {
      await assert.rejects(run(executor), { statusCode });
    } finally {
      await restore();
    }
  };
  const projectEvidence = { ...input, evidence: { objectLabel: "Jackery", attributeLabel: "support", offset: 300, limit: 50,
    resultId: result.resultId, expectedFingerprint: result.analysisFingerprint } };
  const noAnalysis: CpuExecutor = { async run() { throw new Error("Evidence must not rerun the analysis"); }, async stop() {} };
  const rejectSaved = async (change: () => Promise<unknown>, restore: () => Promise<unknown>, statusCode: number) => {
    try {
      await assert.rejects(runMentionMatrix(afterFirstCommit(db.pool, change), actor, projectId, projectEvidence, noAnalysis), { statusCode });
    } finally {
      await restore();
    }
  };
  await rejectSaved(
    () => db.pool.query("UPDATE app_session SET expires_at=NOW()-interval '1 minute' WHERE id=$1", [session.id]),
    () => db.pool.query("UPDATE app_session SET expires_at=NOW()+interval '1 day' WHERE id=$1", [session.id]), 401,
  );
  await rejectSaved(
    () => db.pool.query("UPDATE app_session SET allowed_source_ids='{}' WHERE id=$1", [session.id]),
    () => db.pool.query("UPDATE app_session SET allowed_source_ids=NULL WHERE id=$1", [session.id]), 404,
  );
  await rejectSaved(
    () => db.pool.query("DELETE FROM monitor_project_source WHERE project_id=$1 AND collection_source_id=$2", [projectId, sourceId]),
    () => db.pool.query("INSERT INTO monitor_project_source(project_id,collection_source_id) VALUES($1,$2)", [projectId, sourceId]), 409,
  );
  const batchProjectId = randomUUID(), batchId = randomUUID();
  await db.pool.query(`INSERT INTO monitor_project(id,name,owner_user_id,visibility,dataset_mode)
    VALUES($1,'Batch full matrix',$2,'private','batch')`, [batchProjectId, userId]);
  await db.pool.query(`INSERT INTO collection_batch(id,collection_source_id,created_by_user_id,label,item_count,visibility)
    VALUES($1,$2,$3,'R6 fixture',100,'private')`, [batchId, sourceId, userId]);
  await db.pool.query("INSERT INTO monitor_project_batch(project_id,batch_id) VALUES($1,$2)", [batchProjectId, batchId]);
  await db.pool.query(`INSERT INTO collection_batch_item(batch_id,content_id)
    SELECT $1,c.id FROM content c JOIN generate_series(1,100) n ON c.external_id='r6-full-' || n`, [batchId]);
  const batchResult = await runMentionMatrix(db.pool, actor, batchProjectId, input, cpu);
  assert.equal(batchResult.sampling.sampledCount, 100);
  const swap = async (removed: number, added: number) => {
    await db.pool.query(`DELETE FROM collection_batch_item WHERE batch_id=$1 AND content_id=(SELECT id FROM content WHERE external_id=$2)`,
      [batchId, `r6-full-${removed}`]);
    await db.pool.query(`INSERT INTO collection_batch_item(batch_id,content_id) SELECT $1,id FROM content WHERE external_id=$2`,
      [batchId, `r6-full-${added}`]);
  };
  await rejectAfter(() => swap(1, 101), () => swap(101, 1),
    (executor) => runMentionMatrix(db.pool, actor, batchProjectId, input, executor), 409);
  await rejectAfter(
    () => db.pool.query("DELETE FROM monitor_project WHERE id=$1", [batchProjectId]),
    async () => {},
    (executor) => runMentionMatrix(db.pool, actor, batchProjectId, input, executor), 404,
  );

  await db.pool.query(`WITH inserted AS (
    INSERT INTO content(id,source_id,kind,external_id,body_text,created_at_source,first_seen_at,last_seen_at,
      availability,engagement_score,content_evidence_key,content_version_fetched_at)
    SELECT gen_random_uuid(),$1,'post','r6-sample-extra-' || n,'Jackery support.',NOW(),NOW(),NOW(),'available',0,'fixture',NOW()
    FROM generate_series(1,4300) n RETURNING id
  ) INSERT INTO content_discovery(collection_source_id,content_id,first_fetched_at,last_fetched_at)
    SELECT $2,id,NOW(),NOW() FROM inserted`, [platform.id, sourceId]);
  const sampled = await runMentionMatrix(db.pool, actor, projectId, { ...input, analysisMode: "sampled" }, cpu);
  assert.equal(sampled.sampling.sampledCount, 5000);
  const { rows: [outside] } = await db.pool.query<{ id: string; engagement_score: number }>(
    "SELECT id,engagement_score FROM content WHERE (external_id LIKE 'r6-full-%' OR external_id LIKE 'r6-sample-extra-%') AND NOT (id=ANY($1::uuid[])) LIMIT 1",
    [sampled.sampling.sampledContentIds],
  );
  const changingRank: CpuExecutor = {
    async run<T>(job: Parameters<CpuExecutor["run"]>[0]): Promise<T> {
      const ready = typeof job === "function" ? await job() : job;
      const analysis = analyzeMentionMatrix(ready.workerData as MentionAnalysisJob);
      await db.pool.query("UPDATE content SET engagement_score=-1 WHERE id=$1", [outside.id]);
      return analysis as T;
    },
    async stop() {},
  };
  try {
    await assert.rejects(runMentionMatrix(db.pool, actor, projectId, { ...input, analysisMode: "sampled" }, changingRank), { statusCode: 409 });
  } finally {
    await db.pool.query("UPDATE content SET engagement_score=$2 WHERE id=$1", [outside.id, outside.engagement_score]);
  }
  await assert.rejects(runMentionMatrix(db.pool, actor, projectId, { ...input, analysisMode: "sampled",
    evidence: { objectLabel: "Jackery", attributeLabel: "support", offset: 0, limit: 5, resultId: result.resultId, expectedFingerprint: result.analysisFingerprint },
  }, cpu), { statusCode: 409 });

  await db.pool.query("DELETE FROM content_discovery WHERE collection_source_id=$1 AND content_id IN (SELECT id FROM content WHERE external_id LIKE 'r6-sample-extra-%')", [sourceId]);
  const captureLarge: CpuExecutor = {
    async run<T>(job: Parameters<CpuExecutor["run"]>[0]): Promise<T> {
      const ready = typeof job === "function" ? await job() : job;
      assert.equal((ready.workerData as MentionAnalysisJob).documents.length, 705);
      return Object.assign([], { evidenceIndex: [] }) as T;
    },
    async stop() {},
  };
  await db.pool.query("UPDATE content SET body_text=repeat('x',100000) WHERE external_id=ANY($1::text[])",
    [Array.from({ length: 100 }, (_, i) => `r6-full-${i + 1}`)]);
  const largerInput = await runMentionMatrix(db.pool, actor, projectId, input, captureLarge);
  assert.ok(largerInput.sampling.estimatedInputBytes > 8 * 1024 * 1024);
  assert.ok(largerInput.sampling.estimatedInputBytes <= 16 * 1024 * 1024);
  assert.equal(largerInput.sampling.includesAllScopeRecords, true);

  let executions = 0;
  const noWorker: CpuExecutor = {
    async run<T>(job: Parameters<CpuExecutor["run"]>[0]): Promise<T> {
      if (typeof job === "function") await job();
      executions++;
      throw new Error("the full analysis should not have started");
    },
    async stop() {},
  };
  await db.pool.query("UPDATE content SET body_text=repeat('x',262145) WHERE external_id='r6-full-1'");
  await assert.rejects(runMentionMatrix(db.pool, actor, projectId, input, noWorker), { statusCode: 422, message: /262144 bytes per document/ });
  await db.pool.query("UPDATE content SET body_text=repeat('x',200000) WHERE external_id=ANY($1::text[])",
    [Array.from({ length: 100 }, (_, i) => `r6-full-${i + 1}`)]);
  await assert.rejects(runMentionMatrix(db.pool, actor, projectId, input, noWorker), { statusCode: 422, message: /16777216 input bytes/ });
  await db.pool.query("UPDATE content SET body_text=repeat(chr(10),90000) WHERE external_id=ANY($1::text[])",
    [Array.from({ length: 100 }, (_, i) => `r6-full-${i + 1}`)]);
  await assert.rejects(runMentionMatrix(db.pool, actor, projectId, input, noWorker), { statusCode: 422, message: /16777216 input bytes/ });
  assert.equal(executions, 0);
  await db.pool.query("UPDATE content SET body_text='Jackery support was responsive.' WHERE external_id=ANY($1::text[])",
    [Array.from({ length: 100 }, (_, i) => `r6-full-${i + 1}`)]);
  await db.pool.query(`WITH inserted AS (
    INSERT INTO content(id,source_id,kind,external_id,body_text,created_at_source,first_seen_at,last_seen_at,
      availability,engagement_score,content_evidence_key,content_version_fetched_at)
    SELECT gen_random_uuid(),$1,'post','r6-full-extra-' || n,'Jackery support',NOW(),NOW(),NOW(),'available',0,'fixture',NOW()
    FROM generate_series(1,9296) n RETURNING id,external_id
  ) INSERT INTO content_discovery(collection_source_id,content_id,first_fetched_at,last_fetched_at)
    SELECT $2,id,NOW(),NOW() FROM inserted WHERE external_id <> 'r6-full-extra-9296'`, [platform.id, sourceId]);
  await db.pool.query(`UPDATE content SET author_handle=external_id,
    content_references=jsonb_build_array(jsonb_build_object('kind','post','externalId',external_id,'relation','thread_root'))
    WHERE external_id LIKE 'r6-full-%'`);
  const denseInput = { ...input,
    objects: Array.from({ length: 6 }, (_, i) => ({ label: `object${i}`, aliases: ["Jackery"] })),
    attributes: Array.from({ length: 8 }, (_, i) => ({ label: `attribute${i}`, aliases: ["support"] })),
  };
  const atLimit = await runMentionMatrix(db.pool, actor, projectId, denseInput, cpu);
  assert.equal(atLimit.sampling.totalInScope, 10000);
  assert.equal(atLimit.sampling.sampledCount, 10000);
  assert.equal(atLimit.cells.length, 48);
  // The first 100 updates add 25 matches to the original 529, followed by 9,295 matching records.
  assert.ok(atLimit.cells.every((cell) => cell.objectMentionCount === 10000 && cell.contentCount === 9849));
  assert.ok(atLimit.cells.every((cell) => cell.unknownAuthorCount === 0 && cell.unknownThreadCount === 0));
  const deepPage = await app.inject({ method: "POST", url: `/v1/projects/${projectId}/research/mention-matrix`, headers,
    payload: { ...denseInput, evidence: { objectLabel: "object0", attributeLabel: "attribute0", offset: 9000, limit: 5,
      resultId: atLimit.resultId, expectedFingerprint: atLimit.analysisFingerprint } } });
  assert.equal(deepPage.statusCode, 200, deepPage.body);
  assert.equal(deepPage.json().cells[0].evidence.length, 5);
  await db.pool.query(`INSERT INTO content_discovery(collection_source_id,content_id,first_fetched_at,last_fetched_at)
    SELECT $1,id,NOW(),NOW() FROM content WHERE external_id='r6-full-extra-9296'`, [sourceId]);
  await assert.rejects(runMentionMatrix(db.pool, actor, projectId, input, noWorker), { statusCode: 422, message: /limited to 10000 scoped records/ });
});
