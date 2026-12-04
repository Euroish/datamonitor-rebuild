import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";
import type { Pool } from "pg";
import { commitContentBatch, prepareContentBatch } from "../../src/modules/content/index";
import { pruneCollectionJobs, workOnce } from "../../src/modules/collection/dispatch";
import { createResearchTaskRuntime } from "../../src/modules/research/tasks";
import { notifyChannel } from "../../src/platform/pg-notify";
import type { CpuExecutor } from "../../src/platform/cpu-executor";
import { transaction } from "../../src/storage/db";
import { batchItem, BATCH_NOW } from "../helpers/content-batch-fixtures";
import { testDatabase } from "../helpers/database";

test("R6.0 text flags follow the final canonical merge, including projection-only blanks and deletion", async (t) => {
  const db = await testDatabase();
  t.after(db.close);
  const sourceId = randomUUID();
  const { rows: [platform] } = await db.pool.query("SELECT id FROM source WHERE code='reddit'");
  await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,created_at,updated_at)
    VALUES($1,$2,'kaix','flags','{"type":"community","community":"fixture"}','post','pull',NOW(),NOW())`, [sourceId, platform.id]);
  const source = { id: sourceId, platformId: platform.id, platform: "reddit" as const, provider: "kaix", contentKinds: ["post" as const] };
  const original = batchItem(sourceId, { title: "\u00a0\ufeff", text: " ".repeat(4000) + "正文" });
  const commit = (item: typeof original) => transaction(db.pool, client => commitContentBatch(client, source, prepareContentBatch([item]), BATCH_NOW));
  const flags = async () => (await db.pool.query("SELECT has_text,eligible_text FROM content WHERE external_id=$1", [original.externalId])).rows[0];
  await commit(original);
  assert.deepEqual(await flags(), { has_text: true, eligible_text: false });
  const newer = { ...original, title: "Visible title", text: null, fetchedAt: "2026-11-17T12:00:00Z",
    observation: { ...original.observation, sourceObservedAt: "2026-11-17T12:00:00Z", evidenceKey: "newer" } };
  await commit(newer);
  assert.deepEqual(await flags(), { has_text: true, eligible_text: true });
  await commit(original);
  assert.deepEqual(await flags(), { has_text: true, eligible_text: true });
  await commit({ ...newer, availability: "deleted", fetchedAt: "2026-11-18T12:00:00Z",
    observation: { ...newer.observation, sourceObservedAt: "2026-11-18T12:00:00Z", evidenceKey: "deleted" } });
  assert.deepEqual(await flags(), { has_text: false, eligible_text: false });
});

test("R6.0 claims use partial indexes, notifications wake idle research, and retention is bounded", async (t) => {
  const db = await testDatabase();
  t.after(db.close);
  const sourceId = randomUUID(), userId = randomUUID(), projectId = randomUUID();
  await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,created_at,updated_at)
    SELECT $1,id,'kaix','queue fixture','{"type":"community","community":"fixture"}','post','pull',NOW(),NOW() FROM source WHERE code='reddit'`, [sourceId]);
  await db.pool.query(`INSERT INTO source_collection_job(id,collection_source_id,status,purpose,operation,provider,from_at,to_at,
    page_size,max_pages,next_run_at,created_at,finished_at,provider_state)
    SELECT gen_random_uuid(),$1,'succeeded','scheduled','radar','kaix',NOW()-interval '101 days',NOW()-interval '100 days',
      15,1,NOW(),NOW()-interval '100 days',NOW()-interval '100 days','{}'
    FROM generate_series(1,10000)`, [sourceId]);
  await db.pool.query(`INSERT INTO source_collection_job(id,collection_source_id,status,purpose,operation,provider,from_at,to_at,
    page_size,max_pages,next_run_at,created_at,provider_state)
    VALUES(gen_random_uuid(),$1,'queued','manual','radar','kaix',NOW()-interval '1 day',NOW(),15,1,NOW(),NOW(),'{}')`, [sourceId]);
  await db.pool.query('ANALYZE source_collection_job');
  let collectionClaim: { sql: string; values: unknown[] } | undefined;
  const observedCollection = new Proxy(db.pool, { get(target, key) {
    if (key === "connect") return async () => {
      const client = await target.connect();
      return new Proxy(client, { get(inner, property) {
        if (property === "query") return (sql: string, values: unknown[]) => {
          if (sql.includes('SELECT cs.id,head.id AS job_id')) collectionClaim = { sql, values };
          return inner.query(sql, values);
        };
        const value: unknown = Reflect.get(inner, property, inner);
        return typeof value === "function" ? value.bind(inner) : value;
      } });
    };
    const value: unknown = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } }) as Pool;
  await workOnce(observedCollection, []);
  assert.ok(collectionClaim);
  const explain = async (claim: { sql: string; values: unknown[] }, table: string) => {
    const { rows } = await db.pool.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + claim.sql, claim.values);
    const nodes: Array<Record<string, unknown>> = [];
    const walk = (node: Record<string, unknown>) => { nodes.push(node); for (const child of (node.Plans ?? []) as Record<string, unknown>[]) walk(child); };
    walk(rows[0]['QUERY PLAN'][0].Plan);
    const scans = nodes.filter(node => node['Relation Name'] === table);
    assert.ok(scans.length);
    assert.ok(scans.every(node => node['Node Type'] !== 'Seq Scan'), JSON.stringify(scans));
  };
  await explain(collectionClaim, 'source_collection_job');
  assert.equal(await pruneCollectionJobs(db.pool), 100);

  await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'notify@example.test','owner','active')", [userId]);
  await db.pool.query("INSERT INTO monitor_project(id,name,owner_user_id,visibility,dataset_mode) VALUES($1,'notify',$2,'private','batch')", [projectId, userId]);
  await db.pool.query(`INSERT INTO intel_research_task(project_id,task_type,status,scope_hash,scope_json,data_version,algorithm_version)
    SELECT $1,'sentiment','succeeded','fixture','{}','v','v' FROM generate_series(1,10000)`, [projectId]);
  await db.pool.query('ANALYZE intel_research_task');
  let researchClaim: { sql: string; values: unknown[] } | undefined;
  let claims = 0;
  const observedResearch = new Proxy(db.pool, { get(target, key) {
    if (key === 'query') return (sql: string, values: unknown[]) => {
      if (sql.includes('WITH candidate AS')) { researchClaim = { sql, values }; claims++; }
      return target.query(sql, values);
    };
    const value: unknown = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  } }) as Pool;
  const cpu: CpuExecutor = { async run() { throw new Error('Task has no execution session'); }, async stop() {} };
  const runtime = createResearchTaskRuntime(observedResearch, cpu);
  runtime.start();
  try {
    while (!researchClaim) await sleep(10);
    await sleep(100); // Allow LISTEN's initial catch-up scan to finish.
    const initialClaims = claims;
    const taskId = randomUUID();
    await db.pool.query(`INSERT INTO intel_research_task(id,project_id,task_type,status,scope_hash,scope_json,data_version,algorithm_version)
      VALUES($1,$2,'sentiment','queued','fixture','{}','v','v')`, [taskId, projectId]);
    await notifyChannel(db.pool, 'research_tasks_ready');
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if ((await db.pool.query('SELECT status FROM intel_research_task WHERE id=$1', [taskId])).rows[0].status === 'failed') break;
      await sleep(20);
    }
    assert.equal((await db.pool.query('SELECT status FROM intel_research_task WHERE id=$1', [taskId])).rows[0].status, 'failed');
    assert.ok(claims > initialClaims, 'a different submitter must wake the LISTEN runtime before the 30s sweep');
  } finally { await runtime.stop(); }
  await explain(researchClaim!, 'intel_research_task');
});
