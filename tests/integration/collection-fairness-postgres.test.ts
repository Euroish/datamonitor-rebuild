import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { workOnce } from "../../src/modules/collection/worker";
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
    const rows = (await db.pool.query<{ id: string; wait_seconds: number }>(
      "SELECT id,EXTRACT(EPOCH FROM (now()-next_run_at))::float8 AS wait_seconds FROM source_collection_job WHERE status='failed'",
    )).rows;
    assert.equal(rows.length, 1);
    return rows[0];
  }
  async function clear() { await db.pool.query("DELETE FROM source_collection_job"); }

  await t.test("a fresh scheduled scan precedes a slightly older backfill", async () => {
    await clear();
    const scheduledSource = await source();
    const backfillSource = await source();
    const scheduled = await job(scheduledSource, { purpose: "scheduled", age: 1 });
    await job(backfillSource, { purpose: "collect", age: 2 });
    const actual = await selected();
    assert.equal(actual.id, scheduled);
    t.diagnostic(`mock scheduled queue wait: ${actual.wait_seconds.toFixed(2)}s`);
    await clear();
  });
  await t.test("an aged backfill is not starved by a newly due scan", async () => {
    await clear();
    const scheduledSource = await source();
    const backfillSource = await source();
    await job(scheduledSource, { purpose: "scheduled", age: 1 });
    const backfill = await job(backfillSource, { purpose: "collect", age: 60 });
    const actual = await selected();
    assert.equal(actual.id, backfill);
    t.diagnostic(`mock aged backfill queue wait: ${actual.wait_seconds.toFixed(2)}s`);
    await clear();
  });
  await t.test("a known paid recovery is prioritized without taking a new Run slot", async () => {
    await clear();
    const scheduledSource = await source();
    const recoverySource = await source();
    await job(scheduledSource, { purpose: "scheduled", age: 3 });
    const recovery = await job(recoverySource, { purpose: "collect", age: 1, state: { phase: "reading", runId: "fixture-run" } });
    const actual = await selected();
    assert.equal(actual.id, recovery);
    t.diagnostic(`mock recovery queue wait: ${actual.wait_seconds.toFixed(2)}s`);
    await clear();
  });
  await t.test("a future unstarted task does not block a due task on the same source", async () => {
    await clear();
    const sourceId = await source();
    await job(sourceId, { purpose: "scheduled", age: -120, createdAge: 120 });
    const due = await job(sourceId, { purpose: "manual", operation: "hydrate", age: 1, createdAge: 30 });
    assert.equal((await selected()).id, due);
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
