import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { buildApp } from "../../apps/api/src/app";
import { bootstrapOwner, createSession } from "../../src/modules/access/sql";
import { analyzeMentionMatrix, type MentionAnalysisJob } from "../../src/modules/research/mention-analysis";
import { runMentionMatrix } from "../../src/modules/research/mention-matrix";
import { analyzeResearchDiscovery, type DiscoveryAnalysisJob } from "../../src/modules/research/discovery-analysis";
import { runResearchDiscovery } from "../../src/modules/research/discovery";
import { runL2ResearchComparison } from "../../src/modules/research/comparison";
import { runL1ResearchOverview } from "../../src/modules/research/overview";
import { analyzeL2, type L2AnalysisJob } from "../../src/modules/research/comparison-analysis";
import { cancelResearchTask, createResearchTask, createResearchTaskRuntime, getResearchTaskEvidence, pruneResearchArtifacts, retryResearchTask } from "../../src/modules/research/tasks";
import { CpuExecutorBusyError, createCpuExecutor, type CpuExecutor, type CpuJob } from "../../src/platform/cpu-executor";
import type { Actor } from "../../packages/contracts/src/access";
import type { L2ComparisonResponse, MentionMatrixRequest } from "../../packages/contracts/src/research";
import { afterFirstCommit, testDatabase } from "../helpers/database";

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

test("project analysis scopes and deduplicates batches, recomputes comparisons, and exposes task evidence", async (t) => {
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
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  assert.ok(address && typeof address === "object");
  const networkL1 = await fetch(`http://127.0.0.1:${address.port}${l1Url}`, {
    method: "POST", headers: { ...ownerHeaders, "content-type": "application/json" }, body: "{}",
  });
  assert.equal(networkL1.status, 200, await networkL1.text());
  const locker = await db.pool.connect();
  const disconnected = new AbortController();
  try {
    await locker.query("BEGIN");
    await locker.query("LOCK TABLE content IN ACCESS EXCLUSIVE MODE");
    const pending = fetch(`http://127.0.0.1:${address.port}${l1Url}`, {
      method: "POST", headers: { ...ownerHeaders, "content-type": "application/json" }, body: "{}", signal: disconnected.signal,
    }).then((response) => ({ status: response.status }), (error: unknown) => ({ error }));
    const waiting = async () => Number((await db.pool.query(
      "SELECT count(*) FROM pg_locks WHERE relation='content'::regclass AND NOT granted",
    )).rows[0].count);
    const blockDeadline = Date.now() + 5000;
    while (!await waiting() && Date.now() < blockDeadline) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(await waiting(), "HTTP research query did not reach the lock");
    disconnected.abort();
    const outcome = await pending;
    assert.ok("error" in outcome && (outcome.error as Error).name === "AbortError");
    const cancelDeadline = Date.now() + 5000;
    while (await waiting() && Date.now() < cancelDeadline) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(await waiting(), 0, "disconnected request left SQL waiting for a lock");
  } finally {
    disconnected.abort();
    await locker.query("ROLLBACK");
    locker.release();
  }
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
  assert.equal((l2Second.json() as { cacheStatus: string }).cacheStatus, "miss");

  const { rows: [removed] } = await db.pool.query<{ id: string }>("SELECT id FROM content WHERE external_id='t3_res2'");
  await db.pool.query("UPDATE content SET availability='deleted' WHERE id=$1", [removed.id]);
  try {
    assert.equal((await overview(fullSelection)).scale.data.deduplicatedContentCount, 4, "L1 must not reuse unavailable content");
    const afterRemoval = await app.inject({ method: "POST", url: `/v1/projects/${projectId}/research/l2`, headers: ownerHeaders, payload: l2Payload });
    assert.equal(afterRemoval.statusCode, 200, afterRemoval.body);
    assert.equal(afterRemoval.json().sampledCount, 4, "L2 must not reuse unavailable content");
  } finally {
    await db.pool.query("UPDATE content SET availability='available' WHERE id=$1", [removed.id]);
  }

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

  await t.test("R6 automatic discovery needs no definitions and pages evidence on the same authorized sample", async () => {
    const url = `/v1/projects/${projectId}/research/discovery`;
    assert.equal((await app.inject({ method: "POST", url, headers: { origin }, payload: {} })).statusCode, 401);
    const response = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: {} });
    assert.equal(response.statusCode, 200, response.body);
    const discovery = response.json();
    assert.equal(discovery.status, "ready");
    assert.equal(discovery.sampling.totalInScope, 5);
    assert.equal(discovery.sampling.sampledWithTextCount, 5);
    assert.equal(discovery.recognizedTextCount, 5);
    const cursor = discovery.keywords.find((row: { term: string }) => row.term === "cursor");
    assert.deepEqual([cursor.contentCount, cursor.occurrences, cursor.sampleSharePct], [2, 3, 40]);
    assert.deepEqual(cursor.byPlatform, [{ platform: "reddit", sampleTextCount: 5, contentCount: 2, sharePct: 40 }]);
    assert.equal(cursor.distinctPlatformHandles, 2);
    assert.equal(cursor.unknownThreadCount, 2);
    assert.equal(discovery.phrases.find((row: { phrase: string }) => row.phrase === "cursor agent").contentCount, 1);
    const repeated = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: {} });
    assert.equal(repeated.json().analysisFingerprint, discovery.analysisFingerprint);
    assert.notEqual(repeated.json().resultId, discovery.resultId, "an explicit rerun creates a distinct result");
    const pageRequest = { evidence: { kind: "keyword", key: "cursor", offset: 1, limit: 1,
      resultId: discovery.resultId, expectedFingerprint: discovery.analysisFingerprint } };
    const page = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: pageRequest });
    assert.equal(page.statusCode, 200, page.body);
    assert.equal(page.json().resultId, discovery.resultId);
    assert.equal(page.json().generatedAt, discovery.generatedAt);
    assert.equal(page.json().evidencePage.hasMore, false);
    assert.equal(page.json().keywords.find((row: { term: string }) => row.term === "cursor").evidence[0].contentId,
      cursor.evidence[1].contentId);
    const phrasePage = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: { evidence: {
      kind: "phrase", key: "cursor agent", offset: 0, limit: 1, resultId: discovery.resultId, expectedFingerprint: discovery.analysisFingerprint,
    } } });
    assert.equal(phrasePage.statusCode, 200, phrasePage.body);
    assert.equal(phrasePage.json().evidencePage.hasMore, false);
    assert.equal(phrasePage.json().phrases.find((row: { phrase: string }) => row.phrase === "cursor agent").evidence.length, 1);
    const invalidKey = await app.inject({ method: "POST", url, headers: ownerHeaders,
      payload: { evidence: { ...pageRequest.evidence, key: "not-a-discovered-key" } } });
    assert.equal(invalidKey.statusCode, 422, invalidKey.body);
    const empty = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: { scope: { batchIds: [] } } });
    assert.equal(empty.statusCode, 200, empty.body);
    assert.equal(empty.json().status, "empty_scope");
    assert.deepEqual(empty.json().keywords, []);
    const { rows: [item] } = await db.pool.query<{ id: string; title: string | null; body_text: string | null }>(
      "SELECT id, title, body_text FROM content WHERE external_id='t3_res4'");
    try {
      await db.pool.query("UPDATE content SET title=NULL, body_text=NULL WHERE id=$1", [item.id]);
      const noText = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: { scope: { batchIds: [bA2] } } });
      assert.equal(noText.statusCode, 200, noText.body);
      assert.equal(noText.json().status, "no_text");
      await db.pool.query("UPDATE content SET body_text='الطاقة الشمسية ممتازة' WHERE id=$1", [item.id]);
      const unsupported = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: { scope: { batchIds: [bA2] } } });
      assert.equal(unsupported.statusCode, 200, unsupported.body);
      assert.equal(unsupported.json().status, "no_recognized_tokens");
      const stale = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: pageRequest });
      assert.equal(stale.statusCode, 409, stale.body);
    } finally {
      await db.pool.query("UPDATE content SET title=$2, body_text=$3 WHERE id=$1", [item.id, item.title, item.body_text]);
    }
    await db.pool.query("UPDATE intel_research_analysis_result SET expires_at=NOW()-interval '1 second' WHERE id=$1", [discovery.resultId]);
    assert.equal((await app.inject({ method: "POST", url, headers: ownerHeaders, payload: pageRequest })).statusCode, 410);
    assert.ok((await pruneResearchArtifacts(db.pool)).analyses >= 1);
    assert.equal((await db.pool.query("SELECT 1 FROM intel_research_analysis_evidence WHERE result_id=$1", [discovery.resultId])).rowCount, 0);
    assert.equal((await app.inject({ method: "POST", url, headers: ownerHeaders, payload: pageRequest })).statusCode, 410);
  });

  await t.test("R6 candidate matrix uses the authorized sample and locates the exact input", async () => {
    const url = `/v1/projects/${projectId}/research/mention-matrix`;
    const payload: MentionMatrixRequest = {
      scope: {}, objects: [{ label: "Cursor", aliases: ["Cursor"] }],
      attributes: [{ label: "pricing", aliases: ["billing", "price"] }],
    };
    assert.equal((await app.inject({ method: "POST", url, headers: { origin }, payload })).statusCode, 401);
    const res = await app.inject({ method: "POST", url, headers: ownerHeaders, payload });
    assert.equal(res.statusCode, 200, res.body);
    const matrix = res.json();
    assert.equal(matrix.sampling.totalInScope, 5);
    assert.equal(matrix.sampling.sampledCount, 5);
    assert.equal(matrix.sampling.sampledWithTextCount, 5);
    assert.equal(matrix.sampling.sampledWithoutTextCount, 0);
    assert.equal(matrix.sampling.includesAllScopeRecords, true);
    assert.equal(new Set(matrix.sampling.sampledContentIds).size, 5);
    assert.equal(matrix.cells[0].contentCount, 1);
    assert.equal(matrix.cells[0].sampleSharePct, 20);
    const evidence = matrix.cells[0].evidence[0];
    assert.equal(evidence.field, "title");
    assert.equal(evidence.excerpt.slice(evidence.objectMatch.start - evidence.excerptStart, evidence.objectMatch.end - evidence.excerptStart), "Cursor");
    assert.equal(matrix.method.offsetUnit, "utf16_code_units_half_open");
    assert.equal(matrix.method.version, "literal-sentence-cooccurrence-v2");
    const comparisonResult = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: {
      ...payload,
      objects: [{ label: "Cursor", aliases: ["Cursor"] }, { label: "Release", aliases: ["Release"] }],
      attributes: [{ label: "pricing", aliases: ["price"] }],
    } });
    assert.equal(comparisonResult.statusCode, 200, comparisonResult.body);
    const compared = comparisonResult.json();
    const cursor = compared.cells.find((cell: { objectLabel: string }) => cell.objectLabel === "Cursor");
    const release = compared.cells.find((cell: { objectLabel: string }) => cell.objectLabel === "Release");
    assert.deepEqual([cursor.objectMentionCount, cursor.contentCount, cursor.shareOfObjectMentionsPct], [2, 1, 50]);
    assert.deepEqual([release.objectMentionCount, release.contentCount, release.shareOfObjectMentionsPct], [1, 0, 0]);
    assert.deepEqual(compared.comparisons[0].leadingObjectLabels, ["Cursor"]);
    assert.equal(compared.comparisons[0].minimumObjectMentionCount, 1);
    assert.equal(cursor.sensitivity.withoutLargestKnownAuthor.tiedLargestGroups, 2);
    assert.equal(cursor.sensitivity.withoutLargestKnownAuthor.remainingSharePctMin, 0);
    assert.equal(cursor.sensitivity.withoutLargestKnownAuthor.remainingSharePctMax, 100);
    assert.equal(cursor.sensitivity.withoutLargestExplicitThread, null);
    const ambiguous = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: {
      ...payload, objects: [{ label: "one", aliases: ["Cursor"] }, { label: "two", aliases: ["Cursor"] }],
    } });
    assert.equal(ambiguous.statusCode, 200, ambiguous.body);
    assert.equal(ambiguous.json().comparisons[0].status, "ambiguous_aliases");
    assert.deepEqual(ambiguous.json().comparisons[0].leadingObjectLabels, []);

    const reviewBase: MentionMatrixRequest = { ...payload, attributes: [{ label: "feedback", aliases: ["agent", "price"] }] };
    const reviewSample = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: reviewBase });
    assert.equal(reviewSample.statusCode, 200, reviewSample.body);
    const reviewMatrix = reviewSample.json();
    assert.equal(reviewMatrix.cells[0].contentCount, 2);
    const entries: NonNullable<MentionMatrixRequest["review"]>["entries"] = reviewMatrix.cells[0].evidence.map(
      (item: typeof evidence, index: number) => ({
        objectLabel: "Cursor", attributeLabel: "feedback", verdict: index === 0 ? "supports" : "contradicts",
        reference: { contentId: item.contentId, field: item.field, projectionSha256: item.projectionSha256,
          objectStart: item.objectMatch.start, objectEnd: item.objectMatch.end,
          attributeStart: item.attributeMatch.start, attributeEnd: item.attributeMatch.end },
      }));
    const reviewRequest: MentionMatrixRequest = { ...reviewBase, review: {
      claim: "A user-provided research hypothesis", resultId: reviewMatrix.resultId, expectedFingerprint: reviewMatrix.analysisFingerprint, entries,
    } };
    const reviewedResponse = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: reviewRequest });
    assert.equal(reviewedResponse.statusCode, 200, reviewedResponse.body);
    const reviewed = reviewedResponse.json();
    assert.equal(reviewed.review.method, "user_provided_assessments");
    assert.equal(reviewed.review.reviewedCount, 2);
    assert.equal(reviewed.review.unreviewedCandidateCount, 0);
    assert.deepEqual([reviewed.cells[0].review.supports, reviewed.cells[0].review.contradicts,
      reviewed.cells[0].review.unreviewed], [1, 1, 0]);
    assert.equal(reviewed.cells[0].review.evidence.length, 2);
    assert.equal(reviewed.analysisFingerprint, reviewMatrix.analysisFingerprint);
    const reordered = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: {
      ...reviewRequest, review: { ...reviewRequest.review!, entries: [...entries].reverse() },
    } });
    assert.equal(reordered.statusCode, 200, reordered.body);
    assert.equal(reordered.json().review.reviewFingerprint, reviewed.review.reviewFingerprint);
    const partialReview = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: {
      ...reviewRequest, review: { ...reviewRequest.review!, entries: [entries[0]] },
    } });
    assert.equal(partialReview.statusCode, 200, partialReview.body);
    assert.equal(partialReview.json().review.unreviewedCandidateCount, 1);
    assert.equal(partialReview.json().cells[0].review.unreviewed, 1);
    assert.notEqual(partialReview.json().review.reviewFingerprint, reviewed.review.reviewFingerprint);
    const tampered = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: {
      ...reviewRequest, review: { ...reviewRequest.review!, entries: [
        { ...entries[0], reference: { ...entries[0].reference, objectStart: entries[0].reference.objectStart + 1 } }, entries[1],
      ] },
    } });
    assert.equal(tampered.statusCode, 422, tampered.body);
    const wrongContent = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: {
      ...reviewRequest, review: { ...reviewRequest.review!, entries: [
        { ...entries[0], reference: { ...entries[0].reference, contentId: randomUUID() } }, entries[1],
      ] },
    } });
    assert.equal(wrongContent.statusCode, 422, wrongContent.body);
    const duplicateReview = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: {
      ...reviewRequest, review: { ...reviewRequest.review!, entries: [entries[0], entries[0]] },
    } });
    assert.equal(duplicateReview.statusCode, 422, duplicateReview.body);
    const staleReview = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: {
      ...reviewRequest, review: { ...reviewRequest.review!, expectedFingerprint: "0".repeat(64) },
    } });
    assert.equal(staleReview.statusCode, 409, staleReview.body);

    const again = await app.inject({ method: "POST", url, headers: ownerHeaders, payload });
    assert.deepEqual(again.json().sampling.sampledContentIds, matrix.sampling.sampledContentIds);
    assert.equal(again.json().analysisFingerprint, matrix.analysisFingerprint);
    const pageRequest = { ...payload, evidence: { objectLabel: "Cursor", attributeLabel: "pricing",
      offset: 0, limit: 1, resultId: matrix.resultId, expectedFingerprint: matrix.analysisFingerprint } };
    const page = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: pageRequest });
    assert.equal(page.statusCode, 200, page.body);
    assert.equal(page.json().cells[0].evidence[0].contentId, evidence.contentId);
    assert.equal(page.json().evidencePage.hasMore, false);
    const { rows: [original] } = await db.pool.query<{ title: string }>("SELECT title FROM content WHERE id=$1", [evidence.contentId]);
    try {
      await db.pool.query("UPDATE content SET title='Cursor billing price revised' WHERE id=$1", [evidence.contentId]);
      const stalePage = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: pageRequest });
      assert.equal(stalePage.statusCode, 409, stalePage.body);
    } finally {
      await db.pool.query("UPDATE content SET title=$2 WHERE id=$1", [evidence.contentId, original.title]);
    }
    const changed = await app.inject({ method: "POST", url, headers: ownerHeaders,
      payload: { ...pageRequest, attributes: [{ label: "pricing", aliases: ["cost"] }] } });
    assert.equal(changed.statusCode, 409, changed.body);
    const unknownLabel = await app.inject({ method: "POST", url, headers: ownerHeaders,
      payload: { ...pageRequest, evidence: { ...pageRequest.evidence, attributeLabel: "unknown" } } });
    assert.equal(unknownLabel.statusCode, 422, unknownLabel.body);
    const empty = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: { ...payload, scope: { batchIds: [] } } });
    assert.equal(empty.statusCode, 200, empty.body);
    assert.equal(empty.json().sampling.totalInScope, 0);
    assert.equal(empty.json().cells[0].contentCount, 0);
    assert.equal(empty.json().cells[0].sampleSharePct, null);
    const noImages = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: { ...payload, scope: { kinds: ["image"] } } });
    assert.equal(noImages.statusCode, 200, noImages.body);
    assert.deepEqual(noImages.json().scope.kinds, ["image"]);
    assert.equal(noImages.json().sampling.sampledCount, 0);
    const invalid = await app.inject({ method: "POST", url, headers: ownerHeaders, payload: { ...payload, objects: [{ label: " ", aliases: ["x"] }] } });
    assert.equal(invalid.statusCode, 422);
    const { rows: [missingText] } = await db.pool.query<{ id: string; title: string; body_text: string }>(
      "SELECT id,title,body_text FROM content WHERE external_id='t3_res4'");
    try {
      await db.pool.query("UPDATE content SET title=NULL,body_text=NULL WHERE id=$1", [missingText.id]);
      const missing = await app.inject({ method: "POST", url, headers: ownerHeaders, payload });
      assert.equal(missing.statusCode, 200, missing.body);
      assert.equal(missing.json().sampling.sampledWithTextCount, 4);
      assert.equal(missing.json().sampling.sampledWithoutTextCount, 0);
      assert.equal(missing.json().statistics.totalCount, 5);
      assert.equal(missing.json().statistics.withoutTextCount, 1);
      assert.equal(missing.json().cells[0].sampleSharePct, 25);
    } finally {
      await db.pool.query("UPDATE content SET title=$2,body_text=$3 WHERE id=$1", [missingText.id, missingText.title, missingText.body_text]);
    }

    const register = await app.inject({ method: "POST", url: "/v1/auth/register", headers: { origin },
      payload: { email: "viewer@research.test", password: "viewer-password-123" } });
    assert.equal(register.statusCode, 200, register.body);
    const viewerHeaders = await loginAs(app, origin, "viewer@research.test", "viewer-password-123");
    const { rows: [batch] } = await db.pool.query<{ visibility: string; created_by_user_id: string | null }>(
      "SELECT visibility, created_by_user_id FROM collection_batch WHERE id=$1", [bA1]);
    const { rows: [owner] } = await db.pool.query<{ id: string }>("SELECT id FROM app_user WHERE email='owner@research.test'");
    await db.pool.query("UPDATE collection_batch SET visibility='private', created_by_user_id=$2 WHERE id=$1", [bA1, owner.id]);
    try {
      const restricted = await app.inject({ method: "POST", url, headers: viewerHeaders, payload: { ...payload, scope: { batchIds: [bA1] } } });
      assert.equal(restricted.statusCode, 200, restricted.body);
      assert.equal(restricted.json().sampling.totalInScope, 0);
      assert.equal(restricted.json().cells[0].evidence.length, 0);
      const shared = await app.inject({ method: "POST", url, headers: viewerHeaders, payload });
      assert.equal(shared.statusCode, 200, shared.body);
      assert.equal(shared.json().cells[0].contentCount, 0);
      assert.ok(!JSON.stringify(shared.json()).includes("Cursor billing price"));
      const privateReview = await app.inject({ method: "POST", url, headers: viewerHeaders, payload: reviewRequest });
      assert.equal(privateReview.statusCode, 409, privateReview.body);
      assert.ok(!privateReview.body.includes("Cursor billing price"));
      const discoveryUrl = `/v1/projects/${projectId}/research/discovery`;
      const privateDiscovery = await app.inject({ method: "POST", url: discoveryUrl, headers: viewerHeaders,
        payload: { scope: { batchIds: [bA1] } } });
      assert.equal(privateDiscovery.statusCode, 200, privateDiscovery.body);
      assert.equal(privateDiscovery.json().status, "empty_scope");
      assert.deepEqual(privateDiscovery.json().keywords, []);
      const ownerDiscovery = await app.inject({ method: "POST", url: discoveryUrl, headers: ownerHeaders, payload: {} });
      assert.equal(ownerDiscovery.statusCode, 200, ownerDiscovery.body);
      const otherUserPage = await app.inject({ method: "POST", url: discoveryUrl, headers: viewerHeaders, payload: {
        evidence: { kind: "keyword", key: "cursor", offset: 0, limit: 1, resultId: ownerDiscovery.json().resultId, expectedFingerprint: ownerDiscovery.json().analysisFingerprint },
      } });
      assert.equal(otherUserPage.statusCode, 409, otherUserPage.body);
      assert.ok(!otherUserPage.body.includes("Cursor billing price"));
      const filteredProject = randomUUID();
      await db.pool.query(
        `INSERT INTO monitor_project(id,name,owner_user_id,visibility,dataset_mode,include_push_in_trends)
         VALUES($1,'Shared source filter',$2,'shared','source_filter',true)`, [filteredProject, owner.id]);
      await db.pool.query("INSERT INTO monitor_project_source(project_id,collection_source_id) VALUES($1,$2)", [filteredProject, srcA]);
      const filtered = await app.inject({ method: "POST", url: `/v1/projects/${filteredProject}/research/mention-matrix`, headers: viewerHeaders, payload });
      assert.equal(filtered.statusCode, 200, filtered.body);
      assert.equal(filtered.json().cells[0].contentCount, 0);
      assert.ok(!JSON.stringify(filtered.json()).includes("Cursor billing price"));
    } finally {
      await db.pool.query("UPDATE collection_batch SET visibility=$2, created_by_user_id=$3 WHERE id=$1", [bA1, batch.visibility, batch.created_by_user_id]);
    }
  });

  await t.test("R6 refuses publication after input, batch, or session revocation during calculation", async () => {
    const { rows: [owner] } = await db.pool.query<{ id: string }>("SELECT id FROM app_user WHERE email='owner@research.test'");
    const session = await createSession(db.pool, owner.id, "browser", [], null, 1);
    const actor: Actor = { userId: owner.id, email: "owner@research.test", role: "owner", clientKind: "browser",
      sessionId: session.id, scopes: [], allowedSourceIds: null };
    const payload: MentionMatrixRequest = {
      scope: {}, objects: [{ label: "Cursor", aliases: ["Cursor"] }],
      attributes: [{ label: "pricing", aliases: ["price"] }],
    };
    const executor = (change: () => Promise<unknown>): CpuExecutor => ({
      async run<T>(job: Parameters<CpuExecutor["run"]>[0]): Promise<T> {
        const ready = typeof job === "function" ? await job() : job;
        const result = analyzeMentionMatrix(ready.workerData as MentionAnalysisJob);
        await change();
        return result as T;
      },
      async stop() {},
    });
    const { rows: [item] } = await db.pool.query<{ id: string; body_text: string }>(
      "SELECT id, body_text FROM content WHERE external_id='t3_res2'");
    const discoveryExecutor = (change: () => Promise<unknown>): CpuExecutor => ({
      async run<T>(job: Parameters<CpuExecutor["run"]>[0]): Promise<T> {
        const ready = typeof job === "function" ? await job() : job;
        const result = analyzeResearchDiscovery(ready.workerData as DiscoveryAnalysisJob);
        await change();
        return result as T;
      },
      async stop() {},
    });
    try {
      await assert.rejects(runResearchDiscovery(db.pool, actor, projectId, {}, discoveryExecutor(() =>
        db.pool.query("UPDATE content SET body_text='Changed during discovery' WHERE id=$1", [item.id]))), { statusCode: 409 });
    } finally {
      await db.pool.query("UPDATE content SET body_text=$2 WHERE id=$1", [item.id, item.body_text]);
    }
    const discoverySession = await createSession(db.pool, owner.id, "browser", [], null, 1);
    await assert.rejects(runResearchDiscovery(db.pool, { ...actor, sessionId: discoverySession.id }, projectId, {}, discoveryExecutor(() =>
      db.pool.query("DELETE FROM app_session WHERE id=$1", [discoverySession.id]))), { statusCode: 401 });
    const initial = await runMentionMatrix(db.pool, actor, projectId, payload, executor(async () => {}));
    const initialEvidence = initial.cells[0].evidence[0];
    const reviewPayload: MentionMatrixRequest = { ...payload, review: {
      claim: "A user-provided hypothesis", resultId: initial.resultId, expectedFingerprint: initial.analysisFingerprint, entries: [{
        objectLabel: "Cursor", attributeLabel: "pricing", verdict: "supports", reference: {
          contentId: initialEvidence.contentId, field: initialEvidence.field, projectionSha256: initialEvidence.projectionSha256,
          objectStart: initialEvidence.objectMatch.start, objectEnd: initialEvidence.objectMatch.end,
          attributeStart: initialEvidence.attributeMatch.start, attributeEnd: initialEvidence.attributeMatch.end,
        },
      }],
    } };
    const noAnalysis: CpuExecutor = { async run() { throw new Error("Evidence and review must not run the analysis again"); }, async stop() {} };
    const statements: string[] = [];
    const readPool = afterFirstCommit(db.pool, async () => {}, (sql) => statements.push(sql));
    const page = await runMentionMatrix(readPool, actor, projectId, { ...payload, evidence: {
      objectLabel: "Cursor", attributeLabel: "pricing", offset: 0, limit: 1,
      resultId: initial.resultId, expectedFingerprint: initial.analysisFingerprint,
    } }, noAnalysis);
    assert.equal(page.cells[0].evidence[0].contentId, initialEvidence.contentId);
    const reviewed = await runMentionMatrix(readPool, actor, projectId, reviewPayload, noAnalysis);
    assert.equal(reviewed.review?.reviewedCount, 1);
    assert.equal(reviewed.resultId, initial.resultId);
    assert.ok(statements.length > 0 && statements.every((sql) => !/candidate_documents|stratum_rank/i.test(sql)),
      "evidence and review must not execute the sampling/analysis SQL");
    try {
      const revokedDuringRead = afterFirstCommit(db.pool, () =>
        db.pool.query("UPDATE monitor_project_batch SET status='disabled' WHERE project_id=$1 AND batch_id=$2", [projectId, bA1]));
      await assert.rejects(runMentionMatrix(revokedDuringRead, actor, projectId, reviewPayload, noAnalysis), { statusCode: 409 });
    } finally {
      await db.pool.query("UPDATE monitor_project_batch SET status='enabled' WHERE project_id=$1 AND batch_id=$2", [projectId, bA1]);
    }
    try {
      await assert.rejects(runMentionMatrix(db.pool, actor, projectId, payload, executor(() =>
        db.pool.query("UPDATE content SET body_text='Changed during analysis' WHERE id=$1", [item.id]))), { statusCode: 409 });
    } finally {
      await db.pool.query("UPDATE content SET body_text=$2 WHERE id=$1", [item.id, item.body_text]);
    }
    try {
      await assert.rejects(runMentionMatrix(db.pool, actor, projectId, payload, executor(() =>
        db.pool.query("UPDATE content SET availability='deleted' WHERE id=$1", [item.id]))), { statusCode: 409 });
    } finally {
      await db.pool.query("UPDATE content SET availability='available' WHERE id=$1", [item.id]);
    }
    try {
      await assert.rejects(runMentionMatrix(db.pool, actor, projectId, payload, executor(() =>
        db.pool.query("UPDATE monitor_project_batch SET status='disabled' WHERE project_id=$1 AND batch_id=$2", [projectId, bA1]))), { statusCode: 409 });
    } finally {
      await db.pool.query("UPDATE monitor_project_batch SET status='enabled' WHERE project_id=$1 AND batch_id=$2", [projectId, bA1]);
    }
    try {
      const withdrawnDuringL1 = afterFirstCommit(db.pool, () =>
        db.pool.query("UPDATE content SET availability='deleted' WHERE id=$1", [item.id]));
      await assert.rejects(runL1ResearchOverview(withdrawnDuringL1, actor, projectId), { statusCode: 409 });
    } finally {
      await db.pool.query("UPDATE content SET availability='available' WHERE id=$1", [item.id]);
    }
    const changingL2: CpuExecutor = {
      async run<T>(job: Parameters<CpuExecutor["run"]>[0]): Promise<T> {
        const ready = typeof job === "function" ? await job() : job;
        const result = analyzeL2(ready.workerData as L2AnalysisJob);
        await db.pool.query("UPDATE content SET body_text='Changed during L2' WHERE id=$1", [item.id]);
        return result as T;
      },
      async stop() {},
    };
    try {
      await assert.rejects(runL2ResearchComparison(db.pool, actor, projectId, {}, changingL2), { statusCode: 409 });
    } finally {
      await db.pool.query("UPDATE content SET body_text=$2 WHERE id=$1", [item.id, item.body_text]);
    }
    try {
      await assert.rejects(runMentionMatrix(db.pool, actor, projectId, payload, executor(() =>
        db.pool.query("UPDATE app_session SET allowed_source_ids='{}'::uuid[] WHERE id=$1", [session.id]))), { statusCode: 404 });
    } finally {
      await db.pool.query("UPDATE app_session SET allowed_source_ids=NULL WHERE id=$1", [session.id]);
    }
    await assert.rejects(runMentionMatrix(db.pool, actor, projectId, payload, executor(() =>
      db.pool.query("DELETE FROM app_session WHERE id=$1", [session.id]))), { statusCode: 401 });
  });

  // L3 Sentiment task queue -> poll to completion -> inspect evidence -> delete
  const taskRequest = {
    method: "POST" as const, url: `/v1/projects/${projectId}/research/tasks`,
    headers: { ...ownerHeaders, "idempotency-key": randomUUID() },
    payload: { taskType: "sentiment", scope: { lang: "zh" }, config: { sampleLimit: 50_000 } },
  };
  const taskCreate = await app.inject(taskRequest);
  assert.equal(taskCreate.statusCode, 202, taskCreate.body);
  const createdId = (taskCreate.json() as { task: { id: string } }).task.id;
  const replay = await app.inject(taskRequest);
  assert.equal(replay.statusCode, 202, replay.body);
  assert.equal(replay.json().task.id, createdId);
  const conflict = await app.inject({ ...taskRequest, payload: { ...taskRequest.payload, taskType: "topic_modeling" } });
  assert.equal(conflict.statusCode, 409, conflict.body);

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
  await db.pool.query("UPDATE content SET availability='deleted' WHERE id=$1", [removed.id]);
  try {
    const staleResult = await app.inject({ url: `/v1/projects/${projectId}/research/tasks/${createdId}/result`, headers: ownerHeaders });
    assert.equal(staleResult.statusCode, 409, staleResult.body);
    const staleEvidence = await app.inject({ url: `/v1/projects/${projectId}/research/tasks/${createdId}/evidence`, headers: ownerHeaders });
    assert.equal(staleEvidence.statusCode, 409, staleEvidence.body);
    const staleStatus = await app.inject({ url: `/v1/projects/${projectId}/research/tasks/${createdId}`, headers: ownerHeaders });
    assert.equal(staleStatus.json().task.resultAvailable, false);
    assert.equal(staleStatus.json().task.sampleCount, null);
  } finally {
    await db.pool.query("UPDATE content SET availability='available' WHERE id=$1", [removed.id]);
  }

  const resultUrl = `/v1/projects/${projectId}/research/tasks/${createdId}/result`;
  const evidenceUrl = `/v1/projects/${projectId}/research/tasks/${createdId}/evidence`;
  const { rows: [original] } = await db.pool.query<{ input_fingerprint: string; expires_at: Date }>(
    "SELECT input_fingerprint,expires_at FROM intel_research_task WHERE id=$1", [createdId]);
  await db.pool.query("UPDATE intel_research_task SET input_fingerprint=NULL WHERE id=$1", [createdId]);
  assert.equal((await app.inject({ url: resultUrl, headers: ownerHeaders })).statusCode, 409, "legacy results without dependencies fail closed");
  await db.pool.query("UPDATE intel_research_task SET input_fingerprint=$2,expires_at=NOW()-interval '1 second' WHERE id=$1", [createdId, original.input_fingerprint]);
  assert.equal((await app.inject({ url: resultUrl, headers: ownerHeaders })).statusCode, 410);
  assert.equal((await app.inject({ url: evidenceUrl, headers: ownerHeaders })).statusCode, 410);
  await db.pool.query("UPDATE intel_research_task SET expires_at=$2 WHERE id=$1", [createdId, original.expires_at]);
  await db.pool.query("UPDATE content SET body_text='changed canonical text' WHERE id=$1", [removed.id]);
  assert.equal((await app.inject({ url: resultUrl, headers: ownerHeaders })).statusCode, 409);
  await db.pool.query("UPDATE content SET body_text='Monthly subscription cost is too expensive' WHERE id=$1", [removed.id]);
  assert.equal((await app.inject({ url: resultUrl, headers: ownerHeaders })).statusCode, 200);
  await db.pool.query("UPDATE monitor_project_batch SET status='disabled' WHERE project_id=$1 AND batch_id=$2", [projectId, bA1]);
  assert.equal((await app.inject({ url: resultUrl, headers: ownerHeaders })).statusCode, 409, "batch loss invalidates the whole summary");
  assert.equal((await app.inject({ url: evidenceUrl, headers: ownerHeaders })).statusCode, 409);
  await db.pool.query("UPDATE monitor_project_batch SET status='enabled' WHERE project_id=$1 AND batch_id=$2", [projectId, bA1]);

  const { rows: [raceOwner] } = await db.pool.query<{ id: string }>("SELECT id FROM app_user WHERE email='owner@research.test'");
  const raceSession = await createSession(db.pool, raceOwner.id, "browser", [], null, 1);
  const raceActor: Actor = { userId: raceOwner.id, email: "owner@research.test", role: "owner", clientKind: "browser",
    sessionId: raceSession.id, scopes: [], allowedSourceIds: null };
  let changedDuringEvidence = false;
  let interleave = async () => {
    await db.pool.query("UPDATE monitor_project_batch SET status='disabled' WHERE project_id=$1 AND batch_id=$2", [projectId, bA1]);
  };
  const intercept = <T extends object>(target: T): T => new Proxy(target, { get(inner, property) {
    if (property === "query") return (...args: unknown[]) => {
      const result = Reflect.apply(Reflect.get(inner, property, inner) as (...params: unknown[]) => unknown, inner, args) as Promise<unknown>;
      if (typeof args[0] === "string" && args[0].includes("FROM selected s JOIN content c ON c.id=s.id")) {
        return result.then(async (value) => {
          if (!changedDuringEvidence) {
            changedDuringEvidence = true;
            await interleave();
          }
          return value;
        });
      }
      return result;
    };
    if (property === "connect" && inner === db.pool) return async () => intercept(await db.pool.connect());
    const value: unknown = Reflect.get(inner, property, inner);
    return typeof value === "function" ? value.bind(inner) : value;
  } });
  try {
    await assert.rejects(getResearchTaskEvidence(intercept(db.pool), raceActor, projectId, createdId, {}), { statusCode: 409 });
    assert.equal(changedDuringEvidence, true);
  } finally {
    await db.pool.query("UPDATE monitor_project_batch SET status='enabled' WHERE project_id=$1 AND batch_id=$2", [projectId, bA1]);
  }
  const retryCpu = createCpuExecutor();
  const retryRuntime = createResearchTaskRuntime(db.pool, retryCpu);
  retryRuntime.start();
  changedDuringEvidence = false;
  interleave = async () => {
    await retryResearchTask(db.pool, raceActor, projectId, createdId, retryRuntime);
    const deadline = Date.now() + 10_000;
    let state = "";
    while (Date.now() < deadline) {
      state = (await db.pool.query<{ status: string }>("SELECT status FROM intel_research_task WHERE id=$1", [createdId])).rows[0].status;
      if (state === "succeeded" || state === "failed") break;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    assert.equal(state, "succeeded");
  };
  try {
    await assert.rejects(getResearchTaskEvidence(intercept(db.pool), raceActor, projectId, createdId, {}), { statusCode: 409 });
    assert.equal(changedDuringEvidence, true);
  } finally {
    await retryRuntime.stop();
    await retryCpu.stop();
  }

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
  const ownerSession = await createSession(db.pool, owner.id, "browser", [], null, 1);
  const actor = { userId: owner.id, email: "owner@research.test", role: "owner" as const,
    clientKind: "browser" as const, sessionId: ownerSession.id, scopes: [], allowedSourceIds: null };
  const disabled = await app.inject({ method: "PATCH", url: `/v1/projects/${projectId}/batches/${bA2}`,
    headers: ownerHeaders, payload: { status: "disabled" } });
  assert.equal(disabled.statusCode, 200, disabled.body);
  await app.close();
  await t.test("accepted tasks wait for shared CPU capacity and can be cancelled while waiting", async () => {
    const executor = createCpuExecutor({ concurrency: 1, maxQueued: 0 });
    const runtime = createResearchTaskRuntime(db.pool, executor);
    runtime.start();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const occupant = executor.run(async () => {
      await gate;
      throw new Error("fixture released the CPU slot without running a worker");
    }).catch(() => {});
    const create = () => createResearchTask(db.pool, actor, projectId,
      { taskType: "sentiment", scope: { lang: "en" }, config: { sampleLimit: 500 } }, randomUUID(), runtime);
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

  await t.test("L2 drops a stale scope and recovers from rejected admission", async () => {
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
    // An old membership must not bypass admission for the new one.
    await assert.rejects(compare(), CpuExecutorBusyError);
    const [changed, peer] = await Promise.all([compare(), compare()]);
    assert.equal(admissions, 3, "unsafe results must not be shared between requests");
    assert.notEqual(changed.dataVersion, l2FirstJson.dataVersion);
    assert.equal(changed.cacheStatus, "miss");
    assert.equal(changed.sampledCount, 4);
    assert.deepEqual(peer.analyses.overlapMatrix.data, changed.analyses.overlapMatrix.data);
  });
});
