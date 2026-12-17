import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { testDatabase } from "../helpers/database";
import { renewResearchLease } from "../../src/modules/research/lease";
import { nextPrecomputedScope } from "../../src/modules/intelligence/precomputed";
import { createCpuExecutor } from "../../src/platform/cpu-executor";
import { createDatabaseCpuExecutor } from "../../src/modules/research/database-cpu-executor";
import { createAnalyticsRuntime } from "../../src/modules/research/analytics-runs";
import { setTimeout as sleep } from "node:timers/promises";
import { webSource } from "../../src/connectors/web/sources";
import { workOnce } from "../../src/modules/collection/dispatch";

test("publication row locks do not cancel a valid research lease; stale tokens and expiry fail", async t => {
  const db = await testDatabase();
  const control = new Pool({connectionString:db.url,max:1,lock_timeout:50,statement_timeout:1000});
  t.after(async()=>{await control.end();await db.close();});
  const id=randomUUID(),token=randomUUID();
  await db.pool.query(`INSERT INTO intel_research_task(id,task_type,scope_kind,scope_hash,scope_json,config_json,data_version,algorithm_version,status,lease_token,lease_until)
    VALUES($1::uuid,'cpu_job','internal',$1::uuid::text,'{}','{}','internal','test','running',$2,now()+interval '30 seconds')`,[id,token]);
  const publisher=await db.pool.connect();
  try {
    await publisher.query("BEGIN");await publisher.query("SELECT id FROM intel_research_task WHERE id=$1 FOR UPDATE",[id]);
    // Reproduce the old heartbeat's real lock_timeout, then exercise the fixed renewal.
    await assert.rejects(control.query("UPDATE intel_research_task SET lease_until=now()+interval '30 seconds' WHERE id=$1",[id]),{code:"55P03"});
    assert.equal(await renewResearchLease(control,id,token),true);
    assert.equal(await renewResearchLease(control,id,randomUUID()),false);
  } finally {await publisher.query("ROLLBACK");publisher.release();}
  assert.equal(await renewResearchLease(control,id,token),true);
  await db.pool.query("UPDATE intel_research_task SET lease_until=now()-interval '1 second' WHERE id=$1",[id]);
  assert.equal(await renewResearchLease(control,id,token),false);
});

test("precompute serves pending monitors before communities and schedules deep work after light publication", async t => {
  const db=await testDatabase();t.after(db.close);
  const owner=randomUUID(),monitor=randomUUID();
  await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'precompute@test.local','owner','active')",[owner]);
  await db.pool.query(`INSERT INTO intel_monitor(id,owner_user_id,kind,name,config,enabled) VALUES($1,$2,'keyword','test','{}',true)`,[monitor,owner]);
  for(const [key,kind,priority,ready] of [["monitor","monitor",0,false],["core","community",2,false],["tail","community",3,false],["baseline","baseline30",1,true]] as const){
    await db.pool.query(`INSERT INTO intel_precompute_scope(key,kind,subject,scope_json,priority,deep,seeded,acl_revision,light_refreshed_at,audience_id)
      VALUES($1,$2,$5,'{}',$3,true,true,(SELECT revision FROM intel_precompute_acl),CASE WHEN $4 THEN now() END,$6)`,[key,kind,priority,ready,key==='monitor'?monitor:key==='core'?'space':key==='tail'?'books':key,key==='monitor'?owner:null]);
  }
  assert.equal((await nextPrecomputedScope(db.pool))?.key,"monitor");
  assert.equal((await nextPrecomputedScope(db.pool,'analysis'))?.key,"baseline");
  assert.equal((await nextPrecomputedScope(db.pool,'tail'))?.key,"tail");
  await db.pool.query("UPDATE intel_precompute_scope SET light_refreshed_at=now() WHERE key='monitor'");
  assert.equal((await nextPrecomputedScope(db.pool))?.key,"core");
  await db.pool.query("UPDATE intel_precompute_scope SET light_refreshed_at=now() WHERE key='core'");
  await db.pool.query("UPDATE intel_precompute_scope SET light_refreshed_at=now()-interval '6 minutes' WHERE key='monitor'");
  const due=await nextPrecomputedScope(db.pool,'analysis');
  assert.equal(due?.key,'monitor');assert.equal(due?.run_analysis,true);assert.equal(due?.needs_light,true);
});

test("database CPU jobs retain their interactive lane while background computation is blocked",async t=>{
  const db=await testDatabase();const cpu=createCpuExecutor();const remote=createDatabaseCpuExecutor(db.pool);
  const errors:unknown[]=[];const runtime=createAnalyticsRuntime(db.pool,db.pool,cpu,e=>errors.push(e));
  const gate=new Int32Array(new SharedArrayBuffer(8));
  const job={sourceEntry:"tests/helpers/cpu-job.ts",compiledEntry:"",workerData:{},timeoutMs:5000};
  const background=cpu.run<{threadId:number}>({...job,lane:"background",timeoutMs:15000,workerData:{gate:gate.buffer}});
  t.after(async()=>{
    Atomics.store(gate,1,1);Atomics.notify(gate,1);
    await background;await remote.stop();await runtime.stop();await cpu.stop();await db.close();
  });
  while(!Atomics.load(gate,0))await sleep(10);
  runtime.start();
  const interactive=await remote.run<{threadId:number}>(job);
  const matrix=await remote.run<{cells:Array<{contentCount:number}>;evidenceIndex:string[]}>({
    sourceEntry:"src/modules/research/mention-analysis.ts",compiledEntry:"dist/src/modules/research/mention-analysis.js",timeoutMs:5000,
    workerData:{objects:[{label:"Model A",aliases:["Model A"]}],attributes:[{label:"performance",aliases:["fast"]}],collectEvidenceIndex:true,
      documents:[{id:randomUUID(),platform:"reddit",title:null,body_text:"Model A is fast.",title_truncated:false,body_truncated:false,
        author_handle:null,thread_kind:null,thread_external_id:null,fingerprint:"fixture"}]},
  });
  assert.equal(matrix.cells[0].contentCount,1);
  assert.equal(matrix.evidenceIndex.length,1);
  assert.ok(Buffer.from(matrix.evidenceIndex[0],"base64").length>0);
  Atomics.store(gate,1,1);Atomics.notify(gate,1);
  assert.notEqual(interactive.threadId,(await background).threadId);
  assert.deepEqual(errors,[]);
});

test("manual collection runs while queued schedules and automatic hydration stay paused",async t=>{
  const db=await testDatabase();t.after(db.close);
  const sourceId=randomUUID(),manual=randomUUID(),scheduled=randomUUID(),hydration=randomUUID();
  const url="https://fixture.example/s10-feed";
  await db.pool.query("UPDATE source_provider_budget SET enabled=true,daily_requests=100,monthly_requests=100,daily_resources=1000,monthly_resources=1000,minimum_interval_ms=0 WHERE provider='feed'");
  for(const [id,purpose,operation,request] of [[scheduled,"scheduled","radar",{}],[hydration,"collect","hydrate",{autoMonitorId:randomUUID()}],[manual,"collect","radar",{}]]){
    const currentSource=id===manual?sourceId:randomUUID();
    await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,state,created_at,updated_at)
      SELECT $1,id,'feed','S10 feed',$2,'article','pull','active',now(),now() FROM source WHERE code='web'`,[currentSource,{type:"feed",url:id===manual?url:`${url}?job=${id}`}]);
    await db.pool.query(`INSERT INTO source_collection_job(id,collection_source_id,status,purpose,operation,provider,from_at,to_at,page_size,max_pages,next_run_at,created_at,request_json)
      VALUES($1,$2,'queued',$3,$4,'feed','2026-12-01','2026-12-08',1,1,now(),now(),$5)`,[id,currentSource,purpose,operation,request]);
  }
  let calls=0;
  const provider=webSource("feed",{SOURCE_NETWORK_ENABLED:"true",FEED_ALLOWED_URLS:url},async()=>{
    calls++;return {status:200,body:`<rss version="2.0"><channel><title>S10</title><link>${url}</link><description>Fixture</description>
      <item><title>Manual collection</title><link>https://fixture.example/s10-manual</link><pubDate>Mon, 07 Dec 2026 12:00:00 GMT</pubDate></item></channel></rss>`};
  });
  const cpu=createCpuExecutor(),gate=new Int32Array(new SharedArrayBuffer(8));
  const analysis=cpu.run({sourceEntry:"tests/helpers/cpu-job.ts",compiledEntry:"",workerData:{gate:gate.buffer},timeoutMs:30000,lane:"background"});
  try{
    while(!Atomics.load(gate,0))await sleep(10);
    assert.equal(await workOnce(db.pool,[provider],undefined,undefined,{automaticCollectionEnabled:false,cpuExecutor:cpu}),true);
    assert.equal((await db.pool.query("SELECT status FROM source_collection_job WHERE id=$1",[manual])).rows[0].status,"succeeded");
  }finally{Atomics.store(gate,1,1);Atomics.notify(gate,1);await analysis;await cpu.stop();}
  assert.equal(calls,1);
  const states=(await db.pool.query("SELECT id,status FROM source_collection_job ORDER BY id")).rows;
  assert.equal(states.find(r=>r.id===manual)?.status,"succeeded");
  assert.equal(states.find(r=>r.id===scheduled)?.status,"queued");
  assert.equal(states.find(r=>r.id===hydration)?.status,"queued");
  assert.equal(await workOnce(db.pool,[provider],undefined,undefined,{automaticCollectionEnabled:false}),false);
  assert.equal(calls,1);
});
