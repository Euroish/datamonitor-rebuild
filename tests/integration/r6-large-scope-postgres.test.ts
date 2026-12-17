import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import type { Actor } from "../../packages/contracts/src/access";
import { createSession } from "../../src/modules/access/sql";
import { analyzeResearchDiscovery, type DiscoveryAnalysisJob } from "../../src/modules/research/discovery-analysis";
import { runMonitorResearchDiscovery, runResearchDiscovery } from "../../src/modules/research/discovery";
import type { CpuExecutor } from "../../src/platform/cpu-executor";
import { testDatabase } from "../helpers/database";

test("R6 counts the complete scope above 100,000 records with bounded text input and detects membership changes", async (t) => {
  const db = await testDatabase();
  t.after(db.close);
  const userId = randomUUID(), sourceId = randomUUID(), monitorId = randomUUID(), projectId = randomUUID();
  await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'r6-large@example.test','owner','active')", [userId]);
  const session = await createSession(db.pool, userId, "browser", [], null, 1);
  const actor: Actor = { sessionId: session.id, userId, email: "r6-large@example.test", role: "owner",
    clientKind: "browser", scopes: [], allowedSourceIds: null };
  const { rows: [platform] } = await db.pool.query<{ id: string }>("SELECT id FROM source WHERE code='reddit'");
  await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,state,created_at,updated_at)
    VALUES($1,$2,'kaix','large R6 fixture','{"type":"community","community":"fixture"}','post','pull','active',NOW(),NOW())`, [sourceId, platform.id]);
  await db.pool.query("INSERT INTO intel_monitor(id,owner_user_id,kind,name,config) VALUES($1,$2,'keyword','large fixture','{}')", [monitorId, userId]);
  await db.pool.query("INSERT INTO intel_monitor_source(monitor_id,collection_source_id) VALUES($1,$2)", [monitorId, sourceId]);
  await db.pool.query(`INSERT INTO monitor_project(id,name,owner_user_id,visibility,dataset_mode,created_at,updated_at)
    VALUES($1,'large fixture',$2,'private','source_filter',NOW(),NOW())`, [projectId, userId]);
  await db.pool.query("INSERT INTO monitor_project_source(project_id,collection_source_id) VALUES($1,$2)", [projectId, sourceId]);
  await db.pool.query(`INSERT INTO content(id,source_id,kind,external_id,body_text,created_at_source,first_seen_at,last_seen_at,
    availability,engagement_score,content_evidence_key,content_version_fetched_at,has_text,eligible_text)
    SELECT gen_random_uuid(),$1,'post','r6-large-' || i,
      CASE WHEN i % 20 = 0 THEN repeat('Portable grinder battery works. ',180) ELSE 'Portable grinder battery works' END,
      TIMESTAMPTZ '2026-01-01' + (i % 90) * INTERVAL '1 day',NOW(),NOW(),'available',i % 100,'fixture',NOW(),true,true
    FROM generate_series(1,50001) i`, [platform.id]);
  async function discover(prefix: string, count: number) {
    for (let first = 1; first <= count; first += 5000) {
      await db.pool.query(`INSERT INTO content_discovery(collection_source_id,content_id,first_fetched_at,last_fetched_at)
        SELECT $1,c.id,NOW(),NOW() FROM generate_series($3::int,$4::int) n
        JOIN content c ON c.external_id=$2::text||n::text AND c.source_id=$5 AND c.kind='post'`,
      [sourceId, prefix, first, Math.min(first + 4999, count), platform.id]);
    }
  }
  await discover('r6-large-', 50001);
  await db.pool.query(`INSERT INTO content(id,source_id,kind,external_id,body_text,created_at_source,first_seen_at,last_seen_at,
    availability,engagement_score,content_evidence_key,content_version_fetched_at,has_text,eligible_text)
    VALUES(gen_random_uuid(),$1,'post','r6-outside','replacement',NOW(),NOW(),NOW(),'available',0,'fixture',NOW(),true,true)`, [platform.id]);

  const executor = (change?: () => Promise<unknown>): CpuExecutor => ({
    async run<T>(job: Parameters<CpuExecutor["run"]>[0]): Promise<T> {
      const ready = job;
      const result = analyzeResearchDiscovery(ready.workerData as DiscoveryAnalysisJob);
      if (change) await change();
      return result as T;
    },
    async stop() {},
  });
  const result = await runMonitorResearchDiscovery(db.pool, actor, monitorId, {}, executor());
  assert.equal(result.sampling.totalInScope, 50001);
  assert.equal(result.sampling.sampledCount, 5000);
  assert.equal(result.sampling.methodVersion, "utc-day-community-engagement-v3");
  assert.ok(result.sampling.bodyTruncatedCount > 0, "long bodies remain bounded after full-range text eligibility checks");
  assert.equal(result.sampling.scopeLimit, null);
  assert.equal(result.statistics.totalCount, 50001);
  assert.equal(result.statistics.availableTextCount, 50001);
  assert.equal(result.statistics.byPlatform[0].totalCount, 50001);
  assert.equal(result.statistics.byTime.reduce((n, row) => n + row.totalCount, 0), 50001);
  assert.deepEqual(result.sampling.shortfallReasons, []);
  assert.equal(result.sampling.includesAllScopeRecords, false);
  assert.equal(result.keywords.find((row) => row.term === "grinder")?.contentCount, 5000);
  assert.equal(result.sampling.strata.reduce((sum, row) => sum + row.scopeCount, 0), 50001);
  const { rows: [unsampled] } = await db.pool.query<{ id: string }>(
    "SELECT id FROM content WHERE external_id LIKE 'r6-large-%' AND NOT (id=ANY($1::uuid[])) LIMIT 1",
    [result.sampling.sampledContentIds],
  );
  await assert.rejects(runMonitorResearchDiscovery(db.pool, actor, monitorId, {}, executor(() =>
    db.pool.query(`WITH removed AS (
      DELETE FROM content_discovery WHERE collection_source_id=$1 AND content_id=$2 RETURNING content_id
    ) INSERT INTO content_discovery(collection_source_id,content_id,first_fetched_at,last_fetched_at)
      SELECT $1,id,NOW(),NOW() FROM content WHERE external_id='r6-outside' AND EXISTS(SELECT 1 FROM removed)`, [sourceId, unsampled.id]))), { statusCode: 409 });

  await db.pool.query(`INSERT INTO content(id,source_id,kind,external_id,body_text,created_at_source,first_seen_at,last_seen_at,
    availability,engagement_score,content_evidence_key,content_version_fetched_at,has_text,eligible_text)
    SELECT gen_random_uuid(),$1,'post','r6-boundary-' || i,'Solar battery charging',
      TIMESTAMPTZ '2026-01-01' + (i % 90) * INTERVAL '1 day',NOW(),NOW(),'available',i % 100,'fixture',NOW(),true,true
    FROM generate_series(1,50000) i`, [platform.id]);
  await discover('r6-boundary-', 49999);
  const atLimit = await runMonitorResearchDiscovery(db.pool, actor, monitorId, {}, executor());
  assert.equal(atLimit.sampling.totalInScope, 100000);
  assert.equal(atLimit.sampling.sampledCount, 5000);
  await db.pool.query(`INSERT INTO content_discovery(collection_source_id,content_id,first_fetched_at,last_fetched_at)
    SELECT $1,id,NOW(),NOW() FROM content WHERE external_id='r6-boundary-50000'`, [sourceId]);
  const aboveOldLimit = await runMonitorResearchDiscovery(db.pool, actor, monitorId, { scope: { timeBasis: "published" } }, executor());
  assert.equal(aboveOldLimit.statistics.totalCount, 100001);
  assert.equal(aboveOldLimit.sampling.sampledCount, 5000);
  const projectResult = await runResearchDiscovery(db.pool, actor, projectId, {}, executor());
  assert.deepEqual(projectResult.statistics, aboveOldLimit.statistics);
  assert.equal(projectResult.sampling.sampledCount, 5000);
});
