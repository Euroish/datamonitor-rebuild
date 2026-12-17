import assert from "node:assert/strict";
import test from "node:test";
import { copyFile, mkdtemp, readdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { testDatabase } from "../helpers/database";
import { runMigrations } from "../../src/storage/schema/run-migrations";
import { bootstrapOwner } from "../../src/modules/access/sql";
import { batchItem } from "../helpers/content-batch-fixtures";

test("PG16 forward migration failure rolls back DDL/ledger and retired schema stays removed", async (t) => {
  const db = await testDatabase();
  t.after(db.close);
  const directory = await mkdtemp(join(tmpdir(), "monitor-migration-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(
    join(directory, "099_failure_fixture.sql"),
    "BEGIN; ALTER TABLE app_user ADD COLUMN failure_fixture TEXT; SELECT 1/0; COMMIT;\n",
  );
  await assert.rejects(
    runMigrations({ pool: db.pool, schemaDir: directory }),
    /division by zero/,
  );
  assert.equal(
    (
      await db.pool.query(
        "SELECT 1 FROM information_schema.columns WHERE table_name='app_user' AND column_name='failure_fixture'",
      )
    ).rowCount,
    0,
  );
  assert.equal(
    (
      await db.pool.query(
        "SELECT 1 FROM schema_migration WHERE filename='099_failure_fixture.sql'",
      )
    ).rowCount,
    0,
  );
  // Verify 050 removed retired tables and dead columns cleanly.
  const tables = (
    await db.pool.query("SELECT tablename FROM pg_tables WHERE schemaname='public'")
  ).rows.map((r) => r.tablename);
  // Verify core post-050..058 tables exist and retired legacy tables never return.
  // Schema safety is checked by migration history and PG16 behavior, not a table-count cap.
  assert.ok(tables.includes("app_auth_challenge"));
  assert.ok(tables.includes("app_auth_mfa"));
  assert.ok(tables.includes("app_auth_mfa_login"));
  assert.ok(tables.includes("source_provider_credential"));
  assert.ok(tables.includes("plan_collection_policy"));
  assert.ok(tables.includes("user_provider_usage"));
  assert.ok(tables.includes("doc_page"));
  for (const aiTable of [
    "ai_vendor",
    "ai_vendor_source",
    "ai_model",
    "ai_model_alias",
    "ai_registry_source",
    "ai_registry_listing",
    "ai_registry_change",
    "ai_model_spec_observation",
    "ai_event_candidate",
    "ai_release_event",
    "ai_event_reference",
    "ai_sync_run",
    "ai_benchmark_snapshot",
    "ai_benchmark_entry",
    "ai_llm_extraction_cache",
    "ai_auto_publish_audit",
    "ai_ops_alert",
    "ai_history_import_run",
    "ai_history_backfill_run",
    "ai_provider_credential",
  ]) {
    assert.equal(tables.includes(aiTable), false, `${aiTable} should be retired`);
  }
  for (const dropped of ["research_export", "research_export_member", "saved_workbench_view", "collection_job", "monitor_target"]) {
    assert.equal(tables.includes(dropped), false, `${dropped} should be dropped`);
  }
  const deadCols = await db.pool.query(`
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema='public' AND (
      (table_name='public_content_search_document' AND column_name IN ('normalized_title','normalized_text'))
      OR (table_name='collection_source' AND column_name IN ('provider','refresh','next_recheck_at'))
      OR (table_name='content' AND column_name IN ('target_id','account_id','total_eligible'))
    )`);
  assert.equal(deadCols.rowCount, 0);


});


test("PG16 upgrades applied 058 to the immutable batch migrations and safely reruns them", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "monitor-pr30-058-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const schema = join(process.cwd(), "src/storage/schema");
  const baseline = (await readdir(schema)).filter(file => /^\d{3}_.+\.sql$/.test(file) && Number(file.slice(0, 3)) <= 58);
  await Promise.all(baseline.map(file => copyFile(join(schema, file), join(directory, file))));
  const db = await testDatabase(directory);
  t.after(db.close);
  const before = await db.pool.query("SELECT filename,checksum FROM schema_migration ORDER BY filename");
  assert.match(before.rows.at(-1).filename, /^058_/);
  assert.equal((await db.pool.query("SELECT to_regclass('collection_batch') AS table_name")).rows[0].table_name, null);
  assert.deepEqual(await runMigrations({ pool: db.pool }), [
    "059_project_batches_and_ownership.sql", "060_batch_visibility_and_field_policy.sql",
    "061_content_enrichment_and_source_lanes.sql", "062_feed_personalization_and_seen.sql",
    "063_social_intelligence_monitors_and_rollups.sql", "064_feed_positive_event_idempotency.sql",
    "065_monitor_managed_sources.sql", "066_p0_p1_remediation.sql",
    "067_stage1_ai_credentials.sql", "068_collection_limits_and_tiers.sql",
    "069_research_tasks_and_cache.sql", "070_monitor_source_cadence.sql",
    ...(await readdir(schema)).filter(file => /^\d{3}_.+\.sql$/.test(file) && Number(file.slice(0, 3)) > 70).sort(),
  ]);
  assert.deepEqual(await runMigrations({ pool: db.pool }), []);
  const after = await db.pool.query("SELECT filename,checksum FROM schema_migration ORDER BY filename");
  assert.deepEqual(after.rows.slice(0, before.rows.length), before.rows);
  assert.equal((await db.pool.query("SELECT to_regclass('idx_monitor_project_batch_project_status') IS NOT NULL AS exists")).rows[0].exists, true);
});

test("PG16 upgrades from schema 060 without changing historical checksums or batch/project state", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "monitor-schema060-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const schema = join(process.cwd(), "src/storage/schema");
  const baseline = (await readdir(schema)).filter(file => /^\d{3}_.+\.sql$/.test(file) && Number(file.slice(0, 3)) <= 60);
  await Promise.all(baseline.map(file => copyFile(join(schema, file), join(directory, file))));
  const db = await testDatabase(directory);
  t.after(db.close);
  const before = (await db.pool.query("SELECT filename,checksum FROM schema_migration ORDER BY filename")).rows;
  assert.match(before.at(-1).filename, /^060_/);
  const sourceId = randomUUID(), batchId = randomUUID(), projectId = randomUUID();
  const mediaId = randomUUID(), officialId = randomUUID();
  await db.pool.query(
    `INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,created_at,updated_at)
     SELECT $1,id,'external_ingest','Existing research','{"type":"search","query":"retained"}','post','push',now(),now()
     FROM source WHERE code='reddit'`, [sourceId],
  );
  await db.pool.query("INSERT INTO collection_batch(id,collection_source_id,label,visibility) VALUES($1,$2,'Existing batch','shared')", [batchId, sourceId]);
  await db.pool.query("INSERT INTO monitor_project(id,name,dataset_mode) VALUES($1,'Existing project','batch')", [projectId]);
  await db.pool.query("INSERT INTO monitor_project_batch(project_id,batch_id) VALUES($1,$2)", [projectId, batchId]);
  await db.pool.query(
    `INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,
       source_group,schedule,next_due_at,created_at,updated_at)
     SELECT fixture.id, s.id, 'feed', fixture.label, jsonb_build_object('type','rss','url',fixture.url),
       'article','pull',fixture.source_group,'{"enabled":true,"cadenceSeconds":3600}',now(),now(),now()
     FROM source s CROSS JOIN (VALUES
       ($1::uuid,'Media fixture','https://example.com/legacy-media.xml','tech-media'),
       ($2::uuid,'V2EX-named official fixture','https://example.com/releases.xml','ai-firsthand')
     ) AS fixture(id,label,url,source_group) WHERE s.code='web'`, [mediaId, officialId],
  );
  await db.pool.query("INSERT INTO ai_vendor_source(vendor_id,source_id) SELECT id,$1 FROM ai_vendor WHERE slug='openai'", [officialId]);
  await db.pool.query("UPDATE source_provider_budget SET daily_resources=1000,enabled=false WHERE provider='kaix'");
  const snapshot = async () => (await db.pool.query(
    `SELECT b.id AS batch_id, b.collection_source_id, b.label AS batch_label, b.visibility AS batch_visibility,
       p.id AS project_id, p.name AS project_name, p.dataset_mode, p.owner_user_id,
       pb.status AS membership_status
     FROM collection_batch b JOIN monitor_project_batch pb ON pb.batch_id=b.id
     JOIN monitor_project p ON p.id=pb.project_id WHERE b.id=$1`, [batchId],
  )).rows;
  const existing = await snapshot();
  assert.deepEqual(await runMigrations({ pool: db.pool }), [
    "061_content_enrichment_and_source_lanes.sql", "062_feed_personalization_and_seen.sql",
    "063_social_intelligence_monitors_and_rollups.sql", "064_feed_positive_event_idempotency.sql",
    "065_monitor_managed_sources.sql", "066_p0_p1_remediation.sql",
    "067_stage1_ai_credentials.sql", "068_collection_limits_and_tiers.sql",
    "069_research_tasks_and_cache.sql", "070_monitor_source_cadence.sql",
    ...(await readdir(schema)).filter(file => /^\d{3}_.+\.sql$/.test(file) && Number(file.slice(0, 3)) > 70).sort(),
  ]);
  const planLimits = (await db.pool.query("SELECT plan_tier, max_batch_limit FROM plan_collection_policy ORDER BY plan_tier")).rows;
  assert.deepEqual(planLimits, [
    { plan_tier: "free", max_batch_limit: 5000 },
    { plan_tier: "pro", max_batch_limit: 10000 },
  ]);
  assert.deepEqual(await snapshot(), existing);
  assert.equal((await db.pool.query("SELECT visibility FROM monitor_project WHERE id=$1", [projectId])).rows[0].visibility, "shared");
  assert.equal((await db.pool.query("SELECT daily_social_item_ceiling FROM source_global_budget WHERE id='default'")).rows[0].daily_social_item_ceiling, null);
  assert.deepEqual((await db.pool.query("SELECT filename,checksum FROM schema_migration ORDER BY filename")).rows.slice(0, before.length), before);
  assert.equal((await db.pool.query("SELECT feed_lane,usage_domain FROM collection_source WHERE id=$1", [sourceId])).rows[0].usage_domain, "research");
  assert.equal((await db.pool.query("SELECT monitor_managed FROM collection_source WHERE id=$1", [sourceId])).rows[0].monitor_managed, false);
  const readSource = async (id: string) => (await db.pool.query(
    `SELECT state,feed_lane,schedule->'enabled' AS scheduled,next_due_at IS NOT NULL AS due
     FROM collection_source WHERE id=$1`, [id],
  )).rows[0];
  assert.deepEqual(await readSource(mediaId), { state: "archived", feed_lane: "news", scheduled: false, due: false });
  assert.deepEqual(await readSource(officialId), { state: "active", feed_lane: "release", scheduled: true, due: true });
  assert.deepEqual((await db.pool.query("SELECT enabled,daily_resources FROM source_provider_budget WHERE provider='kaix'")).rows,
    [{ enabled: false, daily_resources: null }]);
  assert.deepEqual(await runMigrations({ pool: db.pool }), []);
});

// Test the 074–089 contract before 090 adds task fields and 092 changes operator quotas.
async function upgradeThrough089(pool: import("pg").Pool, schema: string, directory: string) {
  const files = (await readdir(schema)).filter(file => /^0(7[4-9]|8[0-9])_.+\.sql$/.test(file));
  await Promise.all(files.map(file => copyFile(join(schema, file), join(directory, file))));
  return runMigrations({ pool, schemaDir: directory });
}

test("PG16 upgrades the committed 073 migration before adding monitor evidence", async t => {
  const directory = await mkdtemp(join(tmpdir(), "monitor-schema073-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const schema = join(process.cwd(), "src/storage/schema");
  const files = (await readdir(schema)).filter(file => /^\d{3}_.+\.sql$/.test(file) && Number(file.slice(0, 3)) <= 73);
  await Promise.all(files.map(file => copyFile(join(schema, file), join(directory, file))));
  const db = await testDatabase(directory);
  t.after(db.close);
  const before = (await db.pool.query("SELECT filename,checksum FROM schema_migration ORDER BY filename")).rows;
  assert.match(before.at(-1).filename, /^073_/);
  assert.deepEqual(await upgradeThrough089(db.pool, schema, directory), [
    "074_monitor_evidence_refresh.sql",
    "075_collection_raw_retention.sql",
    "076_user_custom_rss_subscriptions.sql",
    "077_content_translations.sql",
    "078_open_topics.sql",
    "079_retire_ai_industry.sql",
    "080_self_service_plan_defaults.sql",
    "081_workspace_favorite_backfill.sql",
    "082_research_task_input_fingerprint.sql",
    "083_research_task_recovery.sql",
    "084_research_analysis_results.sql",
    "085_research_runtime_foundation.sql",
    "086_monitor_research_tasks.sql",
    "087_unified_research_discovery.sql",
    "088_registration_email_codes.sql",
    "089_translation_fragments.sql",
  ]);
  assert.equal((await db.pool.query("SELECT count(*)::int AS count FROM intel_open_topic")).rows[0].count, 0);
  assert.deepEqual((await db.pool.query("SELECT filename,checksum FROM schema_migration ORDER BY filename")).rows.slice(0, before.length), before);
  await runMigrations({ pool: db.pool });
  assert.deepEqual(await runMigrations({ pool: db.pool }), []);
});

test("PG16 self-service defaults upgrade untouched seeds without reopening operator policies or resetting usage", async t => {
  const directory = await mkdtemp(join(tmpdir(), "monitor-schema079-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const schema = join(process.cwd(), "src/storage/schema");
  const files = (await readdir(schema)).filter(file => /^\d{3}_.+\.sql$/.test(file) && Number(file.slice(0, 3)) <= 79);
  await Promise.all(files.map(file => copyFile(join(schema, file), join(directory, file))));
  const db = await testDatabase(directory);
  t.after(db.close);
  await bootstrapOwner(db.pool, "fixture-password-123", "plans@example.test");
  const ownerId = (await db.pool.query("SELECT id FROM app_user WHERE email='plans@example.test'")).rows[0].id;
  // An explicit operator decision to keep the old closed policy must survive, even with identical limits.
  await db.pool.query("UPDATE plan_collection_policy SET updated_by=$1,revision=revision+1 WHERE plan_tier='pro'", [ownerId]);
  const proBefore = (await db.pool.query("SELECT * FROM plan_collection_policy WHERE plan_tier='pro'")).rows;
  const userId = randomUUID();
  const override = { manualCollectEnabled: false, dailyResources: 0, maxProjects: 1 };
  await db.pool.query("INSERT INTO app_user(id,email,role,status,quota_override) VALUES($1,'retained@example.test','viewer','active',$2)", [userId, override]);
  await db.pool.query(`INSERT INTO user_provider_usage(user_id,provider,day,requests_reserved,resources_reserved)
    VALUES($1,'kaix',CURRENT_DATE,2,100)`, [userId]);
  const budgetsBefore = (await db.pool.query("SELECT * FROM source_provider_budget ORDER BY provider")).rows;
  const globalBefore = (await db.pool.query("SELECT * FROM source_global_budget")).rows;
  const ledgerBefore = (await db.pool.query("SELECT filename,checksum FROM schema_migration ORDER BY filename")).rows;
  const { rows: [source] } = await db.pool.query<{ id: string; platform_id: string }>(
    `INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,created_at,updated_at)
     SELECT gen_random_uuid(),id,'kaix','favorite migration','{"type":"search","query":"favorite"}','post','pull',NOW(),NOW()
     FROM source WHERE code='reddit' RETURNING id,platform_id`,
  );
  const legacy = batchItem(source.id, { externalId: "t3_legacyfav" });
  const cancelled = batchItem(source.id, { externalId: "t3_cancelledfav" });
  // Seed the historical schema directly; current writers require the latest columns.
  await db.pool.query(`INSERT INTO content(id,source_id,kind,external_id,title,body_text,availability,first_seen_at,last_seen_at)
    VALUES($1,$3,'post','t3_legacyfav','Known title','Known body','available',NOW(),NOW()),
          ($2,$3,'post','t3_cancelledfav',NULL,'Known body','available',NOW(),NOW()),
          (gen_random_uuid(),$3,'post','t3_blank',E'\\u00a0\\ufeff',E' \\t\\n\\r\\f\\013','available',NOW(),NOW()),
          (gen_random_uuid(),$3,'post','t3_late',NULL,repeat(' ',4000)||'正文','available',NOW(),NOW())`,
    [legacy.id, cancelled.id, source.platform_id]);
  await db.pool.query(`INSERT INTO feed_user_event(user_id,content_id,event_type) VALUES($1,$2,'bookmark'),($1,$3,'bookmark')`,
    [ownerId, legacy.id, cancelled.id]);
  await db.pool.query(`INSERT INTO content_annotation(user_id,content_id,favorite,note,revision,created_at,updated_at)
    VALUES($1,$2,false,'keep',3,NOW(),NOW())`, [ownerId, cancelled.id]);

  assert.deepEqual(await upgradeThrough089(db.pool, schema, directory), ["080_self_service_plan_defaults.sql", "081_workspace_favorite_backfill.sql", "082_research_task_input_fingerprint.sql", "083_research_task_recovery.sql", "084_research_analysis_results.sql", "085_research_runtime_foundation.sql", "086_monitor_research_tasks.sql", "087_unified_research_discovery.sql", "088_registration_email_codes.sql", "089_translation_fragments.sql"]);
  assert.deepEqual((await db.pool.query("SELECT external_id,has_text,eligible_text FROM content ORDER BY external_id")).rows, [
    { external_id: "t3_blank", has_text: false, eligible_text: false },
    { external_id: "t3_cancelledfav", has_text: true, eligible_text: true },
    { external_id: "t3_late", has_text: true, eligible_text: false },
    { external_id: "t3_legacyfav", has_text: true, eligible_text: true },
  ]);
  assert.deepEqual((await db.pool.query("SELECT content_id,favorite,note,revision FROM content_annotation WHERE user_id=$1 ORDER BY content_id", [ownerId])).rows,
    [{ content_id: legacy.id, favorite: true, note: "", revision: 1 },
      { content_id: cancelled.id, favorite: false, note: "keep", revision: 3 }].sort((a, b) => a.content_id.localeCompare(b.content_id)));
  assert.deepEqual((await db.pool.query(
    "SELECT manual_collect_enabled,max_projects,daily_resources FROM plan_collection_policy WHERE plan_tier='free'",
  )).rows, [{ manual_collect_enabled: true, max_projects: 10, daily_resources: 5000 }]);
  assert.deepEqual((await db.pool.query("SELECT * FROM plan_collection_policy WHERE plan_tier='pro'")).rows, proBefore);
  assert.deepEqual((await db.pool.query("SELECT plan_tier,quota_override FROM app_user WHERE id=$1", [userId])).rows,
    [{ plan_tier: "free", quota_override: override }]);
  assert.deepEqual((await db.pool.query("SELECT requests_reserved,resources_reserved FROM user_provider_usage WHERE user_id=$1", [userId])).rows,
    [{ requests_reserved: 2, resources_reserved: 100 }]);
  assert.deepEqual((await db.pool.query("SELECT * FROM source_provider_budget ORDER BY provider")).rows, budgetsBefore);
  assert.deepEqual((await db.pool.query("SELECT * FROM source_global_budget")).rows, globalBefore);
  assert.deepEqual((await db.pool.query("SELECT filename,checksum FROM schema_migration ORDER BY filename")).rows.slice(0, ledgerBefore.length), ledgerBefore);
  await runMigrations({ pool: db.pool });
  assert.deepEqual(await runMigrations({ pool: db.pool }), []);
});

test("PG16 upgrades existing monitor cadence without advancing a paid schedule", async t => {
  const directory = await mkdtemp(join(tmpdir(), "monitor-schema069-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const schema = join(process.cwd(), "src/storage/schema");
  const files = (await readdir(schema)).filter(file => /^\d{3}_.+\.sql$/.test(file) && Number(file.slice(0, 3)) <= 69);
  await Promise.all(files.map(file => copyFile(join(schema, file), join(directory, file))));
  const db = await testDatabase(directory);
  t.after(db.close);
  await bootstrapOwner(db.pool, "fixture-password-123", "cadence@example.test");
  const { rows: [owner] } = await db.pool.query("SELECT id FROM app_user WHERE email='cadence@example.test'");
  const monitorId = randomUUID(), sourceId = randomUUID();
  await db.pool.query(`INSERT INTO collection_source(id, platform_id, primary_provider, label, target, content_kind, delivery_mode, created_at, updated_at)
    SELECT $1,id,'kaix','Existing','{"type":"search","query":"kept","sort":"top"}','post','pull',NOW(),NOW() FROM source WHERE code='reddit'`, [sourceId]);
  await db.pool.query(`INSERT INTO intel_monitor(id,owner_user_id,kind,name,config,next_due_at)
    VALUES($1,$2,'keyword','Existing','{"platforms":["reddit"],"keywords":["kept"]}','2035-02-03T12:00:00Z')`, [monitorId, owner.id]);
  await db.pool.query("INSERT INTO intel_monitor_source(monitor_id,collection_source_id) VALUES($1,$2)", [monitorId, sourceId]);
  assert.deepEqual(await runMigrations({ pool: db.pool }), ["070_monitor_source_cadence.sql",
    ...(await readdir(schema)).filter(file => /^\d{3}_.+\.sql$/.test(file) && Number(file.slice(0, 3)) > 70).sort()]);
  const { rows: [row] } = await db.pool.query(`SELECT ms.next_due_at, ms.hydration_revision::text, cs.evidence_revision::text,
      cs.discovery_revision::text, m.rollup_input, cs.target, m.config FROM intel_monitor_source ms
    JOIN intel_monitor m ON m.id=ms.monitor_id JOIN collection_source cs ON cs.id=ms.collection_source_id WHERE ms.monitor_id=$1`, [monitorId]);
  assert.equal(row.next_due_at.toISOString(), "2035-02-03T12:00:00.000Z");
  assert.equal(row.target.sort, "top");
  assert.equal(row.config.sort, undefined);
  assert.equal(row.evidence_revision, "0");
  assert.equal(row.discovery_revision, "0");
  assert.equal(row.hydration_revision, "0");
  assert.equal(row.rollup_input, null);
  assert.deepEqual(await runMigrations({ pool: db.pool }), []);
});

test("PG16 086–087 preserve project tasks and enforce exactly one task subject", async t => {
  const directory = await mkdtemp(join(tmpdir(), "monitor-schema085-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const schema = join(process.cwd(), "src/storage/schema");
  const files = (await readdir(schema)).filter(file => /^\d{3}_.+\.sql$/.test(file) && Number(file.slice(0, 3)) <= 85);
  await Promise.all(files.map(file => copyFile(join(schema, file), join(directory, file))));
  const db = await testDatabase(directory);
  t.after(db.close);
  const userId = randomUUID(), projectId = randomUUID(), monitorId = randomUUID(), taskId = randomUUID();
  await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'migration086@example.test','viewer','active')", [userId]);
  await db.pool.query("INSERT INTO monitor_project(id,name,owner_user_id,visibility,dataset_mode) VALUES($1,'Kept',$2,'private','source_filter')", [projectId, userId]);
  await db.pool.query("INSERT INTO intel_monitor(id,owner_user_id,kind,name,config,enabled) VALUES($1,$2,'keyword','New subject','{}',false)", [monitorId, userId]);
  await db.pool.query(`INSERT INTO intel_research_task(id,project_id,created_by_user_id,task_type,status,scope_hash,scope_json,
    data_version,algorithm_version,idempotency_key,request_hash,summary_json)
    VALUES($1,$2,$3,'sentiment','succeeded','kept','{}','kept','kept','kept-key','kept-hash','{"sampleCount":0}')`, [taskId, projectId, userId]);
  const before = (await db.pool.query("SELECT * FROM intel_research_task WHERE id=$1", [taskId])).rows[0];
  const ledger = (await db.pool.query("SELECT filename,checksum FROM schema_migration ORDER BY filename")).rows;
  assert.deepEqual(await upgradeThrough089(db.pool, schema, directory), ["086_monitor_research_tasks.sql", "087_unified_research_discovery.sql", "088_registration_email_codes.sql", "089_translation_fragments.sql"]);
  const { scope_kind, monitor_id, adhoc_owner_id, after_collection_job_id, dependencies_json, ...retained } = (await db.pool.query("SELECT * FROM intel_research_task WHERE id=$1", [taskId])).rows[0];
  assert.equal(scope_kind, "project");
  assert.equal(monitor_id, null);
  assert.equal(adhoc_owner_id, null);
  assert.equal(after_collection_job_id, null);
  assert.equal(dependencies_json, null);
  assert.deepEqual(retained, before);
  assert.deepEqual((await db.pool.query("SELECT filename,checksum FROM schema_migration ORDER BY filename")).rows.slice(0, ledger.length), ledger);
  const insert = `INSERT INTO intel_research_task(id,project_id,monitor_id,scope_kind,task_type,scope_hash,scope_json,data_version,algorithm_version)
    VALUES(gen_random_uuid(),$1,$2,$3,'sentiment','fixture','{}','fixture','fixture')`;
  await assert.rejects(db.pool.query(insert, [projectId, monitorId, "monitor"]), { code: "23514" });
  await assert.rejects(db.pool.query(insert, [null, null, "project"]), { code: "23514" });
  await db.pool.query(insert, [null, monitorId, "monitor"]);
  await runMigrations({ pool: db.pool });
  assert.deepEqual(await runMigrations({ pool: db.pool }), []);
});
