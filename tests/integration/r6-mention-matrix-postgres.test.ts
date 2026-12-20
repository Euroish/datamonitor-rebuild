import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Actor } from "../../packages/contracts/src/access";
import { bootstrapOwner, createSession, refreshBrowserActor } from "../../src/modules/access/sql";
import { runMentionMatrix } from "../../src/modules/research/mention-matrix";
import { runResearchDiscovery } from "../../src/modules/research/discovery";
import { loadResearchSample } from "../../src/modules/research/sample-snapshot";
import { createCpuExecutor, type CpuExecutor } from "../../src/platform/cpu-executor";
import { testDatabase } from "../helpers/database";
import { contentVisibility } from '../../src/modules/collection/index';
import { createContentTranslationRuntime, startContentTranslationWorker } from "../../src/modules/content/index";
import { readResearchTranslations, submitResearchTranslations, validateResearchTranslationReference } from "../../src/modules/research/translations";

test("R6 stratifies a bounded sample across platforms, time and engagement and enforces the byte budget", async (t) => {
  const db = await testDatabase();
  const cleanup: { worker?: ReturnType<typeof startContentTranslationWorker> } = {};
  t.after(async () => { await cleanup.worker?.stop(); await db.close(); });
  await bootstrapOwner(db.pool, "fixture-password-123", "r6-sample@example.test");
  const { rows: [owner] } = await db.pool.query<{ id: string }>("SELECT id FROM app_user WHERE email='r6-sample@example.test'");
  const { rows: platforms } = await db.pool.query<{ id: string; code: string }>("SELECT id,code FROM source WHERE code IN ('reddit','x')");
  const reddit = platforms.find((platform) => platform.code === "reddit")!.id;
  const x = platforms.find((platform) => platform.code === "x")!.id;
  const srcA = randomUUID();
  const srcB = randomUUID();
  const projectId = randomUUID();
  await db.pool.query(
    `INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,usage_domain,state,created_at,updated_at)
     VALUES ($1,$2,'external_ingest','Reddit fixtures','{"type":"search","query":"coffee"}','post','pull','research','active',NOW(),NOW()),
            ($3,$4,'external_ingest','X fixtures','{"type":"search","query":"coffee"}','post','pull','research','active',NOW(),NOW())`,
    [srcA, reddit, srcB, x],
  );
  await db.pool.query(
    `INSERT INTO monitor_project(id,name,owner_user_id,visibility,dataset_mode,created_at,updated_at)
     VALUES ($1,'Sample limits',$2,'private','source_filter',NOW(),NOW())`,
    [projectId, owner.id],
  );
  await db.pool.query("INSERT INTO monitor_project_source(project_id,collection_source_id) VALUES ($1,$2),($1,$3)",
    [projectId, srcA, srcB]);
  await db.pool.query(
    `WITH inserted AS (
       INSERT INTO content(id,source_id,kind,external_id,title,body_text,created_at_source,first_seen_at,last_seen_at,
         availability,engagement_score,content_evidence_key,content_version_fetched_at,has_text,eligible_text)
       SELECT gen_random_uuid(), CASE WHEN n%2=0 THEN $1::uuid ELSE $2::uuid END,
         'post', 'r6-sample-' || n, NULL, 'Cursor price ' || repeat('💧', 4000),
         CASE WHEN n%50=0 THEN NULL ELSE NOW() - make_interval(days => n) END,
         NOW(), NOW(), 'available', (n*17)%101, 'r6-sample-ev-' || n, NOW(), true, true
       FROM generate_series(1,1100) AS n RETURNING id,source_id
     )
     INSERT INTO content_discovery(collection_source_id,content_id,first_fetched_at,last_fetched_at)
     SELECT CASE WHEN source_id=$1::uuid THEN $3::uuid ELSE $4::uuid END,id,NOW(),NOW() FROM inserted`,
    [reddit, x, srcA, srcB],
  );
  const session = await createSession(db.pool, owner.id, "browser", [], null, 1);
  const actor: Actor = { sessionId: session.id, userId: owner.id, email: "r6-sample@example.test", role: "owner",
    clientKind: "browser", scopes: [], allowedSourceIds: null };
  const cpu = createCpuExecutor();
  t.after(() => cpu.stop());
  const input = { scope: {}, objects: [{ label: "Cursor", aliases: ["Cursor"] }],
    attributes: [{ label: "price", aliases: ["price"] }] };
  const first = await runMentionMatrix(db.pool, actor, projectId, input, cpu);
  const second = await runMentionMatrix(db.pool, actor, projectId, { ...input,
    evidence: { objectLabel: "Cursor", attributeLabel: "price", offset: 4, limit: 25, resultId: first.resultId, expectedFingerprint: first.analysisFingerprint },
  }, cpu);
  assert.equal(first.sampling.totalInScope, 1100);
  assert.equal(first.statistics.totalCount, 1100);
  assert.equal(first.statistics.availableTextCount, 1100);
  assert.equal(first.sampling.candidateCount, 1100);
  assert.equal(first.sampling.sampleLimit, 5000);
  assert.equal(first.sampling.byteBudget, 16 * 1024 * 1024);
  assert.equal(first.sampling.includesAllScopeRecords, false);
  assert.ok(first.sampling.sampledCount > 0 && first.sampling.sampledCount < 1100);
  assert.equal(first.sampling.truncatedByByteBudget, true);
  assert.deepEqual(first.sampling.shortfallReasons, ["text_population_exhausted", "byte_budget"]);
  assert.ok(first.sampling.estimatedInputBytes <= first.sampling.byteBudget);
  assert.equal(first.sampling.bodyTruncatedCount, first.sampling.sampledCount);
  assert.equal(first.cells[0].contentCount, first.sampling.sampledCount);
  assert.equal(first.cells[0].evidenceTruncated, true);
  assert.equal(second.cells[0].contentCount, first.cells[0].contentCount);
  assert.equal(second.cells[0].evidence.length, 25);
  assert.equal(second.evidencePage?.hasMore, true);
  assert.deepEqual(second.cells[0].evidence.map((item) => item.contentId), first.sampling.sampledContentIds.slice(4, 29));
  assert.deepEqual(first.sampling.sampledContentIds, second.sampling.sampledContentIds);
  assert.equal(first.analysisFingerprint, second.analysisFingerprint);
  const later = second.cells[0].evidence[0];
  const translations = createContentTranslationRuntime({ provider: "fixture", enabled: true,
    async translateTexts(input) { return input.texts.map(text => `中文:${text}`); } }, refreshBrowserActor,undefined,{visibility:contentVisibility,validateResearch:validateResearchTranslationReference});
  cleanup.worker = startContentTranslationWorker(db.pool,translations,error=>{throw error;});
  const translationTarget = { source: projectId, id: first.resultId, result: true };
  const translationQuery = { kind: "mention_matrix" as const, fingerprint: first.analysisFingerprint,
    section: "evidence" as const, bucket: 0, offset: 4, evidenceLimit: 1 };
  const translationPage = await readResearchTranslations(db.pool, translations, actor, translationTarget, translationQuery);
  assert.equal(translationPage.fragments[0].contentId, later.contentId);
  assert.equal(translationPage.fragments[0].start, later.excerptStart);
  assert.equal(translationPage.fragments[0].projectionSha256, later.projectionSha256);
  const admitted = await submitResearchTranslations(db.pool, translations, actor, translationTarget, { ...translationQuery,
    generation: 0, fragmentIds: translationPage.fragments.filter(f => f.status === "deferred").slice(0, 8).map(f => f.id) });
  assert.equal(admitted.accepted, true);
  // Publication revalidates the large sample asynchronously; this is not a one-second latency assertion.
  for (let i = 0; i < 500 && (await db.pool.query("SELECT 1 FROM content_translation_work WHERE status IN ('queued','running') LIMIT 1")).rowCount; i++) await new Promise(resolve => setTimeout(resolve, 10));
  const translatedPage = await readResearchTranslations(db.pool, translations, actor, translationTarget, translationQuery);
  assert.ok(translatedPage.fragments.some(f => f.status === "ready"));
  const reviewed = await runMentionMatrix(db.pool, actor, projectId, { ...input, review: {
    claim: "Later-page evidence", resultId: first.resultId, expectedFingerprint: first.analysisFingerprint,
    entries: [{ objectLabel: "Cursor", attributeLabel: "price", verdict: "supports", reference: {
      contentId: later.contentId, field: later.field, projectionSha256: later.projectionSha256,
      objectStart: later.objectMatch.start, objectEnd: later.objectMatch.end,
      attributeStart: later.attributeMatch.start, attributeEnd: later.attributeMatch.end,
    } }],
  } }, cpu);
  assert.equal(reviewed.review?.reviewedCount, 1);
  assert.equal(reviewed.cells[0].review?.supports, 1);
  assert.equal(reviewed.cells[0].review?.evidence[0].evidence.contentId, later.contentId);
  assert.ok(first.sampling.earliestSampleAt && first.sampling.latestSampleAt);
  assert.equal(first.sampling.undatedSampleCount, first.sampling.strata.filter((row) => row.timeTier === 0).reduce((n, row) => n + row.sampledCount, 0));
  assert.equal(first.sampling.strata.reduce((n, row) => n + row.scopeCount, 0), 1100);
  assert.equal(first.sampling.strata.reduce((n, row) => n + row.sampledCount, 0), first.sampling.sampledCount);
  assert.deepEqual(new Set(first.sampling.strata.map((row) => row.platform)), new Set(["reddit", "x"]));
  assert.ok(first.sampling.strata.some((row) => row.timeTier === 0));
  assert.ok(first.sampling.strata.filter((row) => row.sampledCount > 0).length > 4);
  const discovery = await runResearchDiscovery(db.pool, actor, projectId, {}, cpu);
  assert.deepEqual(discovery.sampling.sampledContentIds, first.sampling.sampledContentIds);
  assert.equal(discovery.sampling.truncatedByByteBudget, true);
  assert.equal(discovery.keywords.find((row) => row.term === "cursor")?.contentCount, discovery.sampling.sampledCount);
  assert.deepEqual(new Set(discovery.keywords.find((row) => row.term === "cursor")?.byPlatform.map((row) => row.platform)), new Set(["reddit", "x"]));

});

test("R6 separates complete-scope statistics from eligible texts, samples and bounded time distributions", async (t) => {
  const db = await testDatabase();
  t.after(db.close);
  const userId = randomUUID(), projectId = randomUUID(), sourceA = randomUUID(), sourceB = randomUUID();
  await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'r6-statistics@example.test','owner','active')", [userId]);
  const session = await createSession(db.pool, userId, "browser", [], null, 1);
  const actor: Actor = { sessionId: session.id, userId, email: "r6-statistics@example.test", role: "owner",
    clientKind: "browser", scopes: [], allowedSourceIds: null };
  const { rows: [platform] } = await db.pool.query<{ id: string }>("SELECT id FROM source WHERE code='reddit'");
  await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,state,created_at,updated_at)
    SELECT id,$1,'external_ingest','R6 statistics',jsonb_build_object('type','search','query',id::text),'post','pull','active',NOW(),NOW()
    FROM unnest($2::uuid[]) id`, [platform.id, [sourceA, sourceB]]);
  await db.pool.query(`INSERT INTO monitor_project(id,name,owner_user_id,visibility,dataset_mode)
    VALUES($1,'R6 statistics',$2,'private','source_filter')`, [projectId, userId]);
  await db.pool.query("INSERT INTO monitor_project_source(project_id,collection_source_id) VALUES($1,$2),($1,$3)",
    [projectId, sourceA, sourceB]);
  const blankTexts = [null, "", " \t\n\r\f\v", "\u00a0\ufeff", "\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a", "\u2028\u2029\u202f\u205f\u3000"];
  await db.pool.query(`WITH inserted AS (
    INSERT INTO content(id,source_id,kind,external_id,body_text,community_name,created_at_source,first_seen_at,last_seen_at,
      availability,engagement_score,content_evidence_key,content_version_fetched_at,has_text,eligible_text)
    SELECT gen_random_uuid(),$1,'post','r6-statistics-' || n,
      CASE WHEN n<=6 THEN ($3::text[])[n] WHEN n=7 THEN repeat(' ',4100) || 'coffee grinder.' ELSE 'coffee grinder works.' END,
      CASE WHEN n<=6 THEN 'blank' ELSE 'text' END,
      CASE WHEN n=5208 THEN NULL ELSE TIMESTAMPTZ '2026-01-01' + (n % 400) * interval '1 day' END,
      NOW(),NOW(),'available',n%100,'fixture',NOW(), n>6, n>7
    FROM generate_series(1,5208) n RETURNING id
  ) INSERT INTO content_discovery(collection_source_id,content_id,first_fetched_at,last_fetched_at)
    SELECT source_id,id,NOW(),NOW() FROM inserted CROSS JOIN unnest($2::uuid[]) source_id`,
    [platform.id, [sourceA, sourceB], blankTexts]);
  const cpu = createCpuExecutor();
  t.after(() => cpu.stop());
  const result = await runResearchDiscovery(db.pool, actor, projectId, {}, cpu);
  assert.equal(result.statistics.totalCount, 5208, "multiple source discoveries do not multiply canonical records");
  assert.equal(result.statistics.availableTextCount, 5202);
  assert.equal(result.statistics.withoutTextCount, 6);
  assert.equal(result.statistics.undatedCount, 1);
  assert.deepEqual(result.statistics.byPlatform, [{ platform: "reddit", totalCount: 5208, availableTextCount: 5202 }]);
  assert.equal(result.statistics.byTime.length, 366);
  assert.equal(result.statistics.omittedTimeBucketCount, 34);
  assert.equal(result.statistics.missingBuckets, "unknown_coverage");
  assert.ok(Date.parse(result.statistics.byTime[0].bucket) < Date.parse(result.statistics.byTime[365].bucket));
  assert.equal(result.sampling.eligibleTextCount, 5201);
  assert.equal(result.sampling.sampledCount, 5000);
  assert.equal(result.sampling.sampledWithoutTextCount, 0);
  assert.equal(result.sampling.strata.reduce((sum, row) => sum + row.scopeCount, 0), 5201);
  assert.equal(result.keywords.find((row) => row.term === "coffee")?.contentCount, 5000);
  assert.deepEqual(result.sampling.shortfallReasons, []);
  await t.test("statistics and text selection retain one snapshot across a concurrent text change", async () => {
    const selectedId = result.sampling.sampledContentIds[0];
    const { rows: [original] } = await db.pool.query<{ body_text: string }>("SELECT body_text FROM content WHERE id=$1", [selectedId]);
    const client = await db.pool.connect();
    let interleaved = false;
    try {
      await client.query("BEGIN");
      const reading = new Proxy(client, { get(inner, key) {
        if (key === "query") return async (...args: unknown[]) => {
          const value = await Reflect.apply(inner.query, inner, args);
          if (typeof args[0] === "string" && args[0].includes("time_counts AS MATERIALIZED")) {
            await db.pool.query("UPDATE content SET body_text=NULL,has_text=false,eligible_text=false WHERE id=$1", [selectedId]);
            interleaved = true;
          }
          return value;
        };
        const value: unknown = Reflect.get(inner, key, inner);
        return typeof value === "function" ? value.bind(inner) : value;
      } });
      const snapshot = await loadResearchSample(reading, actor, projectId, {});
      assert.equal(interleaved, true);
      assert.equal(snapshot.statistics.availableTextCount, result.statistics.availableTextCount);
      assert.deepEqual(snapshot.documents.map(document => document.id), result.sampling.sampledContentIds);
      assert.equal(snapshot.documents.find(document => document.id === selectedId)?.body_text, original.body_text);
    } finally {
      await client.query("ROLLBACK");
      client.release();
      await db.pool.query("UPDATE content SET body_text=$2,has_text=true,eligible_text=true WHERE id=$1", [selectedId, original.body_text]);
    }
  });
  const noText = await runResearchDiscovery(db.pool, actor, projectId, { scope: { communities: ["blank"], bucket: "6h" } }, cpu);
  assert.equal(noText.status, "no_text");
  assert.equal(noText.statistics.totalCount, 6);
  assert.equal(noText.statistics.bucket, "6h");
  assert.equal(noText.statistics.byTime.length, 6);
  assert.equal(noText.statistics.byTime.reduce((sum, row) => sum + row.totalCount, 0), 6);
  assert.equal(noText.sampling.sampledCount, 0);
  assert.ok(noText.sampling.shortfallReasons.includes("no_text"));
  const empty = await runResearchDiscovery(db.pool, actor, projectId, { scope: { sourceIds: [] } }, cpu);
  assert.equal(empty.status, "empty_scope");
  assert.equal(empty.statistics.totalCount, 0);
  assert.deepEqual(empty.statistics.byPlatform, []);
  const changing: CpuExecutor = {
    async run<T>(job: Parameters<CpuExecutor["run"]>[0]): Promise<T> {
      const output = await cpu.run<T>(job);
      await db.pool.query("UPDATE content SET body_text='now usable text',has_text=true,eligible_text=true WHERE external_id='r6-statistics-1'");
      return output;
    },
    async stop() {},
  };
  await assert.rejects(runResearchDiscovery(db.pool, actor, projectId, {}, changing), { statusCode: 409 });
  await assert.rejects(runResearchDiscovery(db.pool, actor, projectId, { evidence: {
    kind: "keyword", key: "coffee", offset: 0, limit: 1, resultId: result.resultId, expectedFingerprint: result.analysisFingerprint,
  } }, cpu), { statusCode: 409 });
});
