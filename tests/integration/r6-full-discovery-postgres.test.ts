import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import test from "node:test";
import { buildApp } from "../../apps/api/src/app";
import type { Actor } from "../../packages/contracts/src/access";
import { createSession } from "../../src/modules/access/sql";
import { analyzeResearchDiscovery, type DiscoveryAnalysisJob } from "../../src/modules/research/discovery-analysis";
import { runResearchDiscovery } from "../../src/modules/research/discovery";
import type { CpuExecutor } from "../../src/platform/cpu-executor";
import { testDatabase } from "../helpers/database";

test("R6 full discovery uses all authorized records while reporting the per-content token limit", async (t) => {
  const db = await testDatabase();
  const userId = randomUUID(), sourceId = randomUUID(), projectId = randomUUID();
  await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'r6-discovery-full@example.test','owner','active')", [userId]);
  const session = await createSession(db.pool, userId, "browser", [], null, 1);
  const actor: Actor = { sessionId: session.id, userId, email: "r6-discovery-full@example.test", role: "owner",
    clientKind: "browser", scopes: [], allowedSourceIds: null };
  const { rows: [platform] } = await db.pool.query<{ id: string }>("SELECT id FROM source WHERE code='reddit'");
  await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,state,created_at,updated_at)
    VALUES($1,$2,'external_ingest','Full discovery','{"type":"search","query":"coffee"}','post','pull','active',NOW(),NOW())`, [sourceId, platform.id]);
  await db.pool.query(`INSERT INTO monitor_project(id,name,owner_user_id,visibility,dataset_mode,created_at,updated_at)
    VALUES($1,'Full discovery',$2,'private','source_filter',NOW(),NOW())`, [projectId, userId]);
  await db.pool.query("INSERT INTO monitor_project_source(project_id,collection_source_id) VALUES($1,$2)", [projectId, sourceId]);
  await db.pool.query(`WITH inserted AS (
    INSERT INTO content(id,source_id,kind,external_id,body_text,created_at_source,first_seen_at,last_seen_at,
      availability,engagement_score,content_evidence_key,content_version_fetched_at,has_text,eligible_text)
    SELECT gen_random_uuid(),$1,'post','full-discovery-' || n,
      CASE WHEN n=1 THEN repeat(' ',4105) || 'uniquequartz coffee grinder.'
           WHEN n=2 THEN repeat('coffee ',241) || 'secrettoken.'
           ELSE 'coffee grinder.' END,
      NOW(),NOW(),NOW(),'available',0,'fixture',NOW(), true, n<>1
    FROM generate_series(1,705) n RETURNING id
  ) INSERT INTO content_discovery(collection_source_id,content_id,first_fetched_at,last_fetched_at)
    SELECT $2,id,NOW(),NOW() FROM inserted`, [platform.id, sourceId]);

  const origin = "http://full-discovery.test", secret = "full-discovery-session-secret".repeat(2);
  const app = await buildApp({ pool: db.pool, sessionSecret: secret, origin, secureCookies: false });
  t.after(() => app.close());
  t.after(db.close);
  const signature = createHmac("sha256", secret).update(session.token).digest("hex");
  const headers = { origin, cookie: `app_session=${session.token}.${signature}` };
  const url = `/v1/projects/${projectId}/research/discovery`;
  const post = (payload: object) => app.inject({ method: "POST", url, headers, payload });
  const sampledResponse = await post({});
  assert.equal(sampledResponse.statusCode, 200, sampledResponse.body);
  const sampled = sampledResponse.json();
  assert.equal(sampled.sampling.sampledCount, 704);
  assert.equal(sampled.statistics.totalCount, 705);
  assert.equal(sampled.statistics.availableTextCount, 705);
  assert.equal(sampled.sampling.eligibleTextCount, 704);
  assert.deepEqual(sampled.sampling.shortfallReasons, ["text_population_exhausted", "projection_without_text"]);
  assert.equal(sampled.method.projection, "postgres_left_title_512_body_4000_codepoints_v1");
  assert.equal(sampled.keywords.find((row: { term: string }) => row.term === "uniquequartz"), undefined);
  const explicitSample = await post({ analysisMode: "sampled" });
  assert.equal(explicitSample.statusCode, 200, explicitSample.body);
  assert.equal(explicitSample.json().analysisFingerprint, sampled.analysisFingerprint);

  const fullResponse = await post({ analysisMode: "all" });
  assert.equal(fullResponse.statusCode, 200, fullResponse.body);
  const full = fullResponse.json();
  assert.equal(full.sampling.strategy, "all_scoped_records");
  assert.equal(full.sampling.totalInScope, 705);
  assert.equal(full.sampling.sampledCount, 705);
  assert.equal(full.sampling.includesAllScopeRecords, true);
  assert.equal(full.sampling.bodyTruncatedCount, 0);
  assert.equal(full.method.projection, "postgres_full_title_body_v1");
  assert.equal(full.method.tokenLimitPerContent, 240);
  assert.equal(full.tokenLimitReachedCount, 1);
  assert.equal(full.keywords.find((row: { term: string }) => row.term === "coffee").contentCount, 705);
  assert.equal(full.keywords.find((row: { term: string }) => row.term === "secrettoken"), undefined);
  const unique = full.keywords.find((row: { term: string }) => row.term === "uniquequartz");
  assert.equal(unique.contentCount, 1);
  assert.equal(unique.evidence[0].fieldTruncated, false);
  assert.ok(unique.evidence[0].sentenceEnd > 4000);
  assert.ok(unique.evidence[0].excerptEnd - unique.evidence[0].excerptStart <= 512);
  assert.equal(unique.evidence[0].excerptTruncated, true);
  assert.notEqual(full.analysisFingerprint, sampled.analysisFingerprint);

  const pageRequest = { analysisMode: "all", evidence: { kind: "keyword", key: "coffee", offset: 650, limit: 20,
    resultId: full.resultId, expectedFingerprint: full.analysisFingerprint } };
  const page = await post(pageRequest);
  assert.equal(page.statusCode, 200, page.body);
  assert.equal(page.json().evidencePage.hasMore, true);
  assert.deepEqual(page.json().keywords.find((row: { term: string }) => row.term === "coffee").evidence
    .map((item: { contentId: string }) => item.contentId), full.sampling.sampledContentIds.slice(650, 670));
  const mixedMode = await post({ ...pageRequest, analysisMode: "sampled" });
  assert.equal(mixedMode.statusCode, 409, mixedMode.body);

  const changing: CpuExecutor = {
    async run<T>(job: Parameters<CpuExecutor["run"]>[0]): Promise<T> {
      const ready = job;
      const output = analyzeResearchDiscovery(ready.workerData as DiscoveryAnalysisJob);
      await db.pool.query("UPDATE content SET body_text=body_text || ' modified' WHERE external_id='full-discovery-1'");
      return output as T;
    },
    async stop() {},
  };
  await assert.rejects(runResearchDiscovery(db.pool, actor, projectId, { analysisMode: "all" }, changing), { statusCode: 409 });
  const stale = await post(pageRequest);
  assert.equal(stale.statusCode, 409, stale.body);

  await db.pool.query("UPDATE content SET body_text=repeat('x',262145) WHERE external_id='full-discovery-1'");
  const oversized = await post({ analysisMode: "all" });
  assert.equal(oversized.statusCode, 422, oversized.body);
  assert.match(oversized.body, /262144 bytes per document/);

  await db.pool.query("UPDATE content SET body_text='coffee grinder.' WHERE external_id='full-discovery-1'");
  await db.pool.query(`WITH inserted AS (
    INSERT INTO content(id,source_id,kind,external_id,body_text,created_at_source,first_seen_at,last_seen_at,
      availability,engagement_score,content_evidence_key,content_version_fetched_at,has_text,eligible_text)
    SELECT gen_random_uuid(),$1,'post','full-discovery-extra-' || n,'coffee grinder.',NOW(),NOW(),NOW(),'available',0,'fixture',NOW(),true,true
    FROM generate_series(1,9296) n RETURNING id,external_id
  ) INSERT INTO content_discovery(collection_source_id,content_id,first_fetched_at,last_fetched_at)
    SELECT $2,id,NOW(),NOW() FROM inserted WHERE external_id <> 'full-discovery-extra-9296'`, [platform.id, sourceId]);
  await db.pool.query(`UPDATE content SET author_handle=external_id,
    content_references=jsonb_build_array(jsonb_build_object('kind','post','externalId',external_id,'relation','thread_root'))
    WHERE external_id LIKE 'full-discovery-%'`);
  const atLimit = await post({ analysisMode: "all" });
  assert.equal(atLimit.statusCode, 200, atLimit.body);
  assert.equal(atLimit.json().sampling.totalInScope, 10000);
  assert.equal(atLimit.json().sampling.sampledCount, 10000);
  const coffee = atLimit.json().keywords.find((row: { term: string }) => row.term === "coffee");
  assert.equal(coffee.contentCount, 10000);
  assert.equal(coffee.distinctPlatformHandles, 10000);
  assert.equal(coffee.distinctExplicitThreads, 10000);
  await db.pool.query(`INSERT INTO content_discovery(collection_source_id,content_id,first_fetched_at,last_fetched_at)
    SELECT $1,id,NOW(),NOW() FROM content WHERE external_id='full-discovery-extra-9296'`, [sourceId]);
  const overLimit = await post({ analysisMode: "all" });
  assert.equal(overLimit.statusCode, 422, overLimit.body);
  assert.match(overLimit.body, /limited to 10000 scoped records/);
});
