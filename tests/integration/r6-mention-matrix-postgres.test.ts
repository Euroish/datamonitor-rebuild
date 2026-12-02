import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Actor } from "../../packages/contracts/src/access";
import { bootstrapOwner, createSession } from "../../src/modules/access/sql";
import { runMentionMatrix } from "../../src/modules/research/mention-matrix";
import { runResearchDiscovery } from "../../src/modules/research/discovery";
import { createCpuExecutor } from "../../src/platform/cpu-executor";
import { testDatabase } from "../helpers/database";

test("R6 stratifies a bounded sample across platforms, time and engagement and enforces the byte budget", async (t) => {
  const db = await testDatabase();
  t.after(db.close);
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
         availability,engagement_score,content_evidence_key,content_version_fetched_at)
       SELECT gen_random_uuid(), CASE WHEN n%2=0 THEN $1::uuid ELSE $2::uuid END,
         'post', 'r6-sample-' || n, NULL, 'Cursor price ' || repeat('💧', 4000),
         CASE WHEN n%50=0 THEN NULL ELSE NOW() - make_interval(days => n) END,
         NOW(), NOW(), 'available', (n*17)%101, 'r6-sample-ev-' || n, NOW()
       FROM generate_series(1,720) AS n RETURNING id,source_id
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
    evidence: { objectLabel: "Cursor", attributeLabel: "price", offset: 4, limit: 25, expectedFingerprint: first.analysisFingerprint },
  }, cpu);
  assert.equal(first.sampling.totalInScope, 720);
  assert.equal(first.sampling.candidateCount, 600);
  assert.equal(first.sampling.sampleLimit, 600);
  assert.equal(first.sampling.includesAllScopeRecords, false);
  assert.ok(first.sampling.sampledCount > 0 && first.sampling.sampledCount < 600);
  assert.equal(first.sampling.truncatedByByteBudget, true);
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
  assert.ok(first.sampling.earliestSampleAt && first.sampling.latestSampleAt);
  assert.equal(first.sampling.undatedSampleCount, first.sampling.strata.filter((row) => row.timeTier === 0).reduce((n, row) => n + row.sampledCount, 0));
  assert.equal(first.sampling.strata.reduce((n, row) => n + row.scopeCount, 0), 720);
  assert.equal(first.sampling.strata.reduce((n, row) => n + row.sampledCount, 0), first.sampling.sampledCount);
  assert.deepEqual(new Set(first.sampling.strata.map((row) => row.platform)), new Set(["reddit", "x"]));
  assert.ok(first.sampling.strata.some((row) => row.timeTier === 0));
  assert.ok(first.sampling.strata.filter((row) => row.sampledCount > 0).length > 4);
  const discovery = await runResearchDiscovery(db.pool, actor, projectId, {}, cpu);
  assert.deepEqual(discovery.sampling.sampledContentIds, first.sampling.sampledContentIds);
  assert.equal(discovery.sampling.truncatedByByteBudget, true);
  assert.equal(discovery.keywords.find((row) => row.term === "cursor")?.contentCount, discovery.sampling.sampledCount);
  assert.deepEqual(new Set(discovery.keywords.find((row) => row.term === "cursor")?.byPlatform.map((row) => row.platform)), new Set(["reddit", "x"]));

  for (let start = 1; start <= 99_280; start += 5_000) {
    await db.pool.query(
      `WITH inserted AS (
         INSERT INTO content(id,source_id,kind,external_id,created_at_source,first_seen_at,last_seen_at,
           availability,engagement_score,content_evidence_key,content_version_fetched_at)
         SELECT gen_random_uuid(),$1,'post','r6-limit-' || n,NOW(),NOW(),NOW(),
           'available',0,'r6-limit-ev-' || n,NOW()
         FROM generate_series($3::int,$4::int) AS n RETURNING id
       )
       INSERT INTO content_discovery(collection_source_id,content_id,first_fetched_at,last_fetched_at)
       SELECT $2,id,NOW(),NOW() FROM inserted`, [reddit, srcA, start, Math.min(start + 4_999, 99_280)]);
  }
  const atLimit = await runResearchDiscovery(db.pool, actor, projectId, {}, cpu);
  assert.equal(atLimit.sampling.totalInScope, 100_000);
  assert.equal(atLimit.sampling.scopeLimit, 100_000);
  assert.equal(atLimit.sampling.includesAllScopeRecords, false);
  await db.pool.query(`WITH inserted AS (
    INSERT INTO content(id,source_id,kind,external_id,created_at_source,first_seen_at,last_seen_at,
      availability,engagement_score,content_evidence_key,content_version_fetched_at)
    VALUES(gen_random_uuid(),$1,'post','r6-limit-over',NOW(),NOW(),NOW(),'available',0,'r6-limit-over',NOW()) RETURNING id
  ) INSERT INTO content_discovery(collection_source_id,content_id,first_fetched_at,last_fetched_at)
    SELECT $2,id,NOW(),NOW() FROM inserted`, [reddit, srcA]);
  await assert.rejects(runMentionMatrix(db.pool, actor, projectId, input, cpu), {
    statusCode: 422, message: /limited to 100000 scoped records/,
  });
  await assert.rejects(runResearchDiscovery(db.pool, actor, projectId, {}, cpu), {
    statusCode: 422, message: /limited to 100000 scoped records/,
  });
});
