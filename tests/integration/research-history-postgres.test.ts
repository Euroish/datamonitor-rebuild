import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildApp } from "../../apps/api/src/app";
import { bootstrapOwner } from "../../src/modules/access/index";
import { commitContentBatch, prepareContentBatch } from "../../src/modules/content/index";
import { transaction } from "../../src/storage/db";
import { batchItem } from "../helpers/content-batch-fixtures";
import { testDatabase } from "../helpers/database";

test("research history keeps full authorized evidence past both page limits and backfills only known revisions", async t => {
  const db = await testDatabase();
  const email = "history@example.test", password = "fixture-password-123", origin = "http://history.test";
  await bootstrapOwner(db.pool, password, email);
  const app = await buildApp({ pool: db.pool, origin, secureCookies: false, sessionSecret: "history-secret".repeat(4), providers: [] });
  t.after(() => app.close());
  t.after(db.close);
  const login = await app.inject({ method: "POST", url: "/v1/auth/login", headers: { origin }, payload: { email, password } });
  const headers = { origin, cookie: login.headers["set-cookie"]!.toString().split(";")[0] };
  const get = async (url: string) => {
    const response = await app.inject({ url: "/v1/" + url, headers });
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  };
  const user = (await db.pool.query("SELECT id FROM app_user WHERE email=$1", [email])).rows[0].id;
  const a = randomUUID(), b = randomUUID();
  const platformId = (await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,
    content_kind,delivery_mode,state,created_at,updated_at,revision)
    SELECT sid,id,'kaix','fixture',jsonb_build_object('type','search','query',keyword),'post','pull','active',now(),now(),rev
    FROM source CROSS JOIN (VALUES ($1::uuid,'Old   Topic',1),($2::uuid,'old topic',2)) s(sid,keyword,rev)
    WHERE code='reddit' RETURNING platform_id`, [a,b])).rows[0].platform_id;
  const today = Date.parse(new Date().toISOString().slice(0,10));
  const day = (ago: number) => new Date(today - ago * 86400000).toISOString();
  for (const sourceId of [a,b]) {
    const fetchedAt = sourceId === a ? day(3) : day(2);
    const items = [null, day(5), day(4), day(6)].map((publishedAt, i) => {
      const item = batchItem(sourceId, { externalId: `t3_history${i}`, publishedAt, fetchedAt });
      return { ...item, observation: { ...item.observation, fetchedAt, sourceObservedAt: fetchedAt } };
    });
    const prepared = await prepareContentBatch(items);
    await transaction(db.pool, client => commitContentBatch(client,
      { id: sourceId, platformId, platform: "reddit", provider: "kaix", contentKinds: ["post"] }, prepared, fetchedAt));
  }
  // One member exists only beyond page 100; one only in a discarded batch.
  // The undated member appears in both sources with different first discovery times.
  await db.pool.query(`WITH jobs AS (
    INSERT INTO source_collection_job(id,collection_source_id,status,purpose,operation,provider,from_at,to_at,
      page_size,max_pages,next_run_at,created_at,request_json,requested_by_user_id,requested_by_client_kind)
    SELECT gen_random_uuid(),CASE WHEN n=0 THEN $2::uuid ELSE $1::uuid END,'succeeded',
      CASE WHEN n=0 THEN 'collect' ELSE 'scheduled' END,'radar','kaix',now()-interval '1 day',now(),10,1,
      now(),now()-n*interval '1 minute',jsonb_build_object('n',n) ||
      CASE WHEN n=0 THEN '{"approval":{"sourceRevision":2}}'::jsonb ELSE '{}' END,$3,'browser'
    FROM generate_series(0,103) n RETURNING *, (request_json->>'n')::int AS n
  ), batches AS (
    INSERT INTO collection_batch(id,job_id,collection_source_id,created_by_user_id,visibility,label,item_count,created_at,discarded_at)
    SELECT gen_random_uuid(),id,collection_source_id,$3,'private',n::text,CASE WHEN n=103 THEN 2 ELSE 1 END,
      created_at,CASE WHEN n=102 THEN now() END FROM jobs RETURNING id,label
  ) INSERT INTO collection_batch_item(batch_id,content_id)
    SELECT b.id,c.id FROM batches b JOIN content c ON CASE b.label
      WHEN '103' THEN c.external_id IN ('t3_history1','t3_history2') WHEN '102' THEN c.external_id='t3_history3'
      ELSE c.external_id='t3_history0' END`, [a,b,user]);
  await db.pool.query(`INSERT INTO source_collection_job(id,collection_source_id,status,purpose,operation,provider,
    from_at,to_at,page_size,max_pages,next_run_at,created_at,request_json,requested_by_user_id,requested_by_client_kind)
    SELECT gen_random_uuid(),$1,'succeeded','scheduled','radar','kaix',now()-interval '1 day',now(),10,1,now(),now(),
      req,$2,'browser' FROM unnest(ARRAY['{}','{"approval":{"sourceRevision":1}}','{"researchKeyword":"Other"}']::jsonb[]) req`, [b,user]);
  const migration = await readFile("src/storage/schema/115_backfill_research_keyword.sql", "utf8");
  assert.equal((await db.pool.query(migration)).rowCount, 104);
  assert.equal((await db.pool.query(migration)).rowCount, 0);
  await db.pool.query("UPDATE collection_source SET revision=revision+1 WHERE id=ANY($1)", [[a,b]]);
  // Two old batches predate snapshots. Only a matching label saved at collection
  // time can reconnect a changed source; a mismatched label must stay separate.
  await db.pool.query(`UPDATE source_collection_job SET request_json=request_json-'researchKeyword'
    WHERE request_json->>'n' IN ('0','1')`);
  await db.pool.query(`UPDATE collection_batch SET label=CASE label WHEN '0' THEN 'REDDIT: Old Topic'
    ELSE 'KW Reddit: Old   Topic' END || ' · 2026-12-18 03:55 UTC' WHERE label IN ('0','1')`);
  await db.pool.query(`INSERT INTO collection_batch(id,job_id,collection_source_id,created_by_user_id,visibility,label,item_count,created_at)
    SELECT gen_random_uuid(),id,collection_source_id,$1,'private','KW Reddit: Different · 2026-12-18 03:55 UTC',0,created_at
    FROM source_collection_job WHERE collection_source_id=$2 AND request_json='{}'::jsonb`, [user,b]);
  const recover = await readFile("src/storage/schema/116_recover_research_history.sql", "utf8");
  assert.equal((await db.pool.query(recover)).rowCount, 2);
  assert.equal((await db.pool.query(recover)).rowCount, 0);
  // The same content belongs to two groups, but only one saw it on source a.
  await db.pool.query(`WITH other AS (
    INSERT INTO collection_batch(id,job_id,collection_source_id,created_by_user_id,visibility,label,item_count,created_at)
    SELECT gen_random_uuid(),id,collection_source_id,$1,'private','Other',1,created_at
    FROM source_collection_job WHERE request_json->>'researchKeyword'='Other' RETURNING id
  ) INSERT INTO collection_batch_item(batch_id,content_id)
    SELECT other.id,c.id FROM other JOIN content c ON c.external_id='t3_history0'`, [user]);
  const grouped = "source-jobs/recent?mine=true&groupResearch=true&purpose=research";
  const history = await get(grouped);
  const empty = history.jobs.filter((row: { researchId: string | null }) => !row.researchId);
  assert.equal(empty.length, 2);
  for (const row of empty) assert.deepEqual([row.researchTotalItems,row.publishedFrom,row.publishedTo], [0,null,null]);
  const other = history.jobs.find((row: { researchKeyword: string }) => row.researchKeyword === "Other");
  assert.deepEqual([other.researchTotalItems,other.publishedFrom,other.publishedTo], [1,day(2),day(2)]);
  const head = history.jobs.find((row: { researchJobCount: number }) => row.researchJobCount === 104);
  assert.equal(head.researchRuns.length, 50);
  assert.equal(head.researchBatchIds.length, 103);
  assert.equal(head.researchTotalItems, 3);
  assert.deepEqual([head.publishedFrom,head.publishedTo], [day(5),day(3)]);
  const researchId = head.researchId;
  const firstGroups = await get(grouped + "&limit=3");
  assert.equal(firstGroups.nextOffset, 3);
  const lastGroups = await get(grouped + "&limit=3&offset=" + firstGroups.nextOffset);
  assert.equal(lastGroups.nextOffset, null);
  assert.equal(lastGroups.jobs.length, 1);
  assert.equal(lastGroups.jobs[0].researchId, researchId);
  assert.equal(lastGroups.jobs[0].researchTotalItems, 3);
  for (const [path, key, size] of [["source-jobs/recent","jobs",104],["batches","batches",103]] as const) {
    const url = `${path}?mine=true&researchId=${researchId}&limit=100`;
    const first = await get(url);
    assert.equal(first.nextOffset, 100);
    const last = await get(url + "&offset=" + first.nextOffset);
    assert.equal(last.nextOffset, null);
    const rows = [...first[key], ...last[key]];
    assert.equal(new Set(rows.map(row => row.id)).size, size);
    if (key === "batches") {
      assert.equal(rows[0].publishedFrom, day(2));
      assert.equal(rows.at(-1).publishedFrom, day(5));
      assert.equal(rows.at(-1).publishedTo, day(4));
    } else assert.equal(rows.at(-2).batchId, null);
  }
  const window = { from: day(5), to: day(1) }, timeBasis = "published_at_or_first_seen";
  const content = await get(`content?researchId=${researchId}&availableOnly=true`);
  assert.deepEqual(content.items.map((item: { externalId: string }) => item.externalId).sort(), ["t3_history0","t3_history1","t3_history2"]);
  assert.deepEqual((await get(`content?researchId=${"0".repeat(64)}`)).items, []);
  const facets = await get("content/facets?" + new URLSearchParams({ researchId, timeBasis, ...window }));
  assert.equal(facets.count, 3);
  const analysis = await app.inject({ method: "POST", url: "/v1/analytics/query", headers,
    payload: { scope: { universe: "authorized", researchId, timeBasis, window } } });
  assert.equal(analysis.statusCode, 200, analysis.body);
  assert.equal(analysis.json().scopeCoverage.totalScopedCount, 3);
  const coverage = `sources/coverage?days=7&ids=${a}`;
  assert.deepEqual((await get(coverage)).daily, [{ sourceId: a, day: day(3).slice(0,10), posts: 4, comments: 0, articles: 0 }]);
  assert.deepEqual((await get(coverage + "&basis=published")).daily.map((row: {day:string}) => row.day),
    [6,5,4,3].map(ago => day(ago).slice(0,10)));

  // Neither browser metadata nor another owner's shared batch is proof of ownership.
  const foreign = randomUUID();
  await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'other@history.test','viewer','active')", [foreign]);
  const { rows: [oldest] } = await db.pool.query(`UPDATE collection_batch SET visibility='shared',created_by_user_id=NULL
    WHERE label='103' RETURNING id,job_id`);
  const personal = `batches?mine=true&jobId=${oldest.job_id}`;
  assert.equal((await get(personal)).batches[0].id, oldest.id);
  await db.pool.query("UPDATE source_collection_job SET requested_by_user_id=NULL WHERE id=$1", [oldest.job_id]);
  assert.deepEqual((await get(personal)).batches, []);
  await db.pool.query("UPDATE source_collection_job SET requested_by_user_id=$1 WHERE id=$2", [user,oldest.job_id]);
  await db.pool.query("UPDATE collection_batch SET created_by_user_id=$1 WHERE id=$2", [foreign,oldest.id]);
  assert.deepEqual((await get(personal)).batches, []);
  assert.equal((await get(`source-jobs/recent?groupResearch=true&researchId=${researchId}`)).jobs[0].researchTotalItems, 1);
  assert.equal((await get(`content?researchId=${researchId}`)).items.length, 1);
  await db.pool.query("UPDATE app_session SET allowed_source_ids='{}' WHERE user_id=$1", [user]);
  assert.deepEqual((await get(`content?researchId=${researchId}`)).items, []);
  assert.deepEqual((await get(`batches?mine=true&researchId=${researchId}`)).batches, []);
  assert.deepEqual((await get(`source-jobs/recent?mine=true&researchId=${researchId}`)).jobs, []);
});
