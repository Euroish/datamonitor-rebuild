import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { workOnce } from "../../src/modules/collection/dispatch";
import { twitterApis } from "../../src/connectors/x/twitterapis";
import { authorizeScheduledSourceDispatch } from "../../src/modules/intelligence/index";
import { scheduleDueSourcesOnce } from "../../src/modules/collection/schedule";
import { testDatabase } from "../helpers/database";

test("collection dispatch balances due discovery, paid recovery and queue age", async t => {
  const db = await testDatabase();
  t.after(db.close);
  async function source() {
    const id = randomUUID();
    await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,created_at,updated_at)
      SELECT $1::uuid,id,'kaix','queue fixture',jsonb_build_object('type','community','community',$1::uuid::text),'post','pull',now(),now()
      FROM source WHERE code='reddit'`, [id]);
    return id;
  }
  async function job(sourceId: string, input: { purpose: string; operation?: string; age: number; createdAge?: number; state?: object }) {
    const id = randomUUID();
    await db.pool.query(`INSERT INTO source_collection_job(id,collection_source_id,status,purpose,operation,provider,from_at,to_at,
      page_size,max_pages,next_run_at,created_at,provider_state)
      VALUES($1,$2,'queued',$3,$4,'kaix',now()-interval '1 day',now(),15,1,now()-make_interval(secs=>$5),
        now()-make_interval(secs=>$6),$7)`,
    [id, sourceId, input.purpose, input.operation ?? "radar", input.age, input.createdAge ?? 60, input.state ?? {}]);
    return id;
  }
  async function selected() {
    assert.equal(await workOnce(db.pool, []), true);
    const { rows } = await db.pool.query<{ id: string }>("SELECT id FROM source_collection_job WHERE status='failed'");
    assert.equal(rows.length, 1);
    return rows[0].id;
  }
  async function clear() { await db.pool.query("DELETE FROM source_collection_job"); }

  await t.test("X dispatch serializes workers, cools the provider and resumes the same monitor scan", async () => {
    const monitor = randomUUID(), owner = randomUUID();
    await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'pace@example.test','owner','active')",[owner]);
    await db.pool.query(`INSERT INTO intel_monitor(id,owner_user_id,kind,name,config,enabled,automatic_authorized,next_due_at)
      VALUES($1,$2,'keyword','pace','{"scheduleMode":"per_source"}',true,true,now())`,[monitor,owner]);
    await db.pool.query("UPDATE source_provider_budget SET enabled=true,minimum_interval_ms=0,daily_requests=100,monthly_requests=100 WHERE provider='twitterapis'");
    for (const keyword of ["one","two"]) {
      const id = randomUUID();
      await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,created_at,updated_at,schedule,next_due_at)
        SELECT $1,id,'twitterapis','pace',$2,'post','pull',now(),now(),'{"enabled":true,"maxPages":2}',now() FROM source WHERE code='x'`,
        [id,{type:"search",query:keyword}]);
      await db.pool.query(`INSERT INTO intel_monitor_source(monitor_id,collection_source_id,authorization_scope)
        SELECT $1,id,jsonb_build_object('target',target,'provider',primary_provider) FROM collection_source WHERE id=$2`,[monitor,id]);
    }
    let calls=0;
    const x=twitterApis({SOURCE_NETWORK_ENABLED:"true",TWITTERAPIS_API_KEY:"fixture"},async()=>{
      calls++;
      if(calls===1)return new Response(null,{status:429,headers:{"Retry-After":"60"}});
      return Response.json({tweets:[],has_more:calls===2,next_cursor:calls===2?"next":null});
    });
    const tick=()=>workOnce(db.pool,[x],undefined,undefined,{automaticSourceIds:[],authorizeScheduledSourceDispatch});
    assert.equal((await scheduleDueSourcesOnce(db.pool,[x],[])).enqueuedCount,2);
    await db.pool.query("UPDATE source_collection_job SET next_run_at=now()");
    assert.deepEqual((await Promise.all([tick(),tick()])).sort(),[false,true]);
    assert.equal(await tick(),false);
    const {rows:[retry]}=await db.pool.query("SELECT id,failure_kind,next_run_at>now()+interval '45 seconds' delayed FROM source_collection_job WHERE status='retrying'");
    assert.equal(retry.failure_kind,"transient");
    assert.equal(retry.delayed,true);
    await db.pool.query("UPDATE source_collection_job SET next_run_at=CASE WHEN id=$1 THEN now() ELSE now()+interval '1 hour' END",[retry.id]);
    assert.equal(await tick(),true);
    assert.equal(await tick(),true);
    const {rows:[done]}=await db.pool.query("SELECT status,pages_committed,failure_kind FROM source_collection_job WHERE id=$1",[retry.id]);
    assert.deepEqual(done,{status:"succeeded",pages_committed:2,failure_kind:null});
    assert.equal((await db.pool.query("SELECT requests FROM intel_monitor_usage WHERE monitor_id=$1",[monitor])).rows[0].requests,2);
  });
  await t.test("a fresh scheduled scan precedes a slightly older backfill", async () => {
    await clear();
    const scheduledSource = await source();
    const backfillSource = await source();
    const scheduled = await job(scheduledSource, { purpose: "scheduled", age: 1 });
    await job(backfillSource, { purpose: "collect", age: 2 });
    assert.equal(await selected(), scheduled);
  });
  await t.test("an aged backfill is not starved by a newly due scan", async () => {
    await clear();
    const scheduledSource = await source();
    const backfillSource = await source();
    await job(scheduledSource, { purpose: "scheduled", age: 1 });
    const backfill = await job(backfillSource, { purpose: "collect", age: 60 });
    assert.equal(await selected(), backfill);
  });
  await t.test("a known paid recovery is prioritized without taking a new Run slot", async () => {
    await clear();
    const scheduledSource = await source();
    const recoverySource = await source();
    await job(scheduledSource, { purpose: "scheduled", age: 3 });
    const recovery = await job(recoverySource, { purpose: "collect", age: 1, state: { phase: "reading", runId: "fixture-run" } });
    assert.equal(await selected(), recovery);
  });
  await t.test("a future unstarted task does not block a due task on the same source", async () => {
    await clear();
    const sourceId = await source();
    await job(sourceId, { purpose: "scheduled", age: -120, createdAge: 120 });
    const due = await job(sourceId, { purpose: "manual", operation: "hydrate", age: 1, createdAge: 30 });
    assert.equal(await selected(), due);
  });
  await t.test("an in-flight source remains serialized even if another job is due", async () => {
    await clear();
    const sourceId = await source();
    const active = await job(sourceId, { purpose: "manual", operation: "hydrate", age: 1, createdAge: 30 });
    await db.pool.query("UPDATE source_collection_job SET status='running',lease_until=now()+interval '1 minute' WHERE id=$1", [active]);
    await job(sourceId, { purpose: "scheduled", age: 2 });
    assert.equal(await workOnce(db.pool, []), false);
    await clear();
    const pending = await job(sourceId, { purpose: "manual", operation: "hydrate", age: -30,
      state: { phase: "reading", runId: "fixture-run" } });
    await job(sourceId, { purpose: "scheduled", age: 2 });
    assert.equal(await workOnce(db.pool, []), false);
    assert.equal((await db.pool.query("SELECT status FROM source_collection_job WHERE id=$1", [pending])).rows[0].status, "queued");
  });
});
