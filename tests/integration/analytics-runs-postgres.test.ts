import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import Fastify from "fastify";
import type { Actor } from "../../packages/contracts/src/access";
import type { CreateAnalyticsRun } from "../../packages/contracts/src/analytics";
import { createSession } from "../../src/modules/access/sql";
import { analyticsRunRoutes, createAnalyticsRuntime, submitAnalyticsRun, readAnalyticsResults } from "../../src/modules/research/analytics-runs";
import { cancelResearchTask, createResearchTask, retryResearchTask } from "../../src/modules/research/tasks";
import { createCpuExecutor } from "../../src/platform/cpu-executor";
import { createDatabaseCpuExecutor } from "../../src/modules/research/database-cpu-executor";
import { commitContentBatch, prepareContentBatch } from "../../src/modules/content/index";
import { createSnapshotBatch } from "../../src/modules/collection/batches";
import { admitViewerCollection } from "../../src/modules/collection/policy";
import { transaction } from "../../src/storage/db";
import { afterFirstCommit, testDatabase } from "../helpers/database";

test("staff analytics admission and retry exceed the viewer five-run quota",async t=>{
  const db=await testDatabase();t.after(db.close);
  const userId=randomUUID(),sourceId=randomUUID();
  await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'analytics-cap@test.local','owner','active')",[userId]);
  const session=await createSession(db.pool,userId,'browser',[],null,1);
  let actor:Actor={userId,sessionId:session.id,email:'analytics-cap@test.local',role:'owner',clientKind:'browser',scopes:[],allowedSourceIds:null};
  await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,state,created_at,updated_at)
    SELECT $1,id,'external_ingest','cap','{"type":"search","query":"cap"}','post','push','active',now(),now() FROM source WHERE code='reddit'`,[sourceId]);
  const body:CreateAnalyticsRun={scope:{universe:'authorized',sourceIds:[sourceId],window:{from:'2026-01-01T00:00:00Z',to:'2026-01-02T00:00:00Z'},timeBasis:'published'},modules:[{id:'sentiment',parameters:{}}]};
  const runs=[];for(let i=0;i<6;i++) runs.push(await submitAnalyticsRun(db.pool,actor,body,randomUUID()));
  await db.pool.query(`UPDATE intel_research_task SET status='failed',summary_json=jsonb_set(summary_json,'{modules,0,status}','"failed"') WHERE id=$1`,[runs[0].runId]);
  const app=Fastify();app.addHook('preHandler',async request=>{request.actor=actor;});await analyticsRunRoutes(app,db.pool);t.after(()=>app.close());
  await db.pool.query("UPDATE app_user SET role='viewer' WHERE id=$1",[userId]);actor={...actor,role:'viewer'};
  await assert.rejects(submitAnalyticsRun(db.pool,actor,body,randomUUID()),{statusCode:429});
  const denied=await app.inject({method:'POST',url:`/v1/analytics/runs/${runs[0].runId}/retry`,payload:{}});
  assert.equal(denied.statusCode,429,denied.body);
  await db.pool.query("UPDATE app_user SET role='owner' WHERE id=$1",[userId]);actor={...actor,role:'owner'};
  const retried=await app.inject({method:'POST',url:`/v1/analytics/runs/${runs[0].runId}/retry`,payload:{}});
  assert.equal(retried.statusCode,202,retried.body);
});

test("viewer research tasks and analytics runs compete for the same last slot on create and retry", async t => {
  const db = await testDatabase();
  t.after(db.close);
  const userId = randomUUID();
  await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'viewer@test.local','viewer','active')", [userId]);
  const session = await createSession(db.pool, userId, "browser", [], null, 1);
  const actor: Actor = { userId, sessionId: session.id, email: "viewer@test.local", role: "viewer", clientKind: "browser", scopes: [], allowedSourceIds: null };
  const source = { adhocOwnerId: userId };
  const createTask = (key: string) => createResearchTask(db.pool, actor, source, { taskType: "discovery" }, key);
  const body: CreateAnalyticsRun = { scope: { universe: "authorized", sourceIds: [], window: { from: "2026-01-01T00:00:00Z", to: "2026-01-02T00:00:00Z" }, timeBasis: "published" }, modules: [{ id: "sentiment", parameters: {} }] };
  const app = Fastify();
  app.addHook("preHandler", async request => { request.actor = actor; });
  await analyticsRunRoutes(app, db.pool);
  t.after(() => app.close());
  const key = randomUUID();
  const seed = await submitAnalyticsRun(db.pool, actor, body, key);
  for (let i = 0; i < 3; i++) await submitAnalyticsRun(db.pool, actor, body, randomUUID());
  const task = await createTask(randomUUID());
  await cancelResearchTask(db.pool, actor, source, task.id);
  const run = await submitAnalyticsRun(db.pool, actor, body, randomUUID());
  const url = `/v1/analytics/runs/${run.runId}`;
  assert.equal((await app.inject({ method: "POST", url: url + "/cancel" })).statusCode, 200);

  for (const retry of [false, true]) {
    const taskKey = randomUUID(), runKey = randomUUID();
    let attempts!: Promise<number[]>;
    await transaction(db.pool, async gate => {
      // Hold both writes after admission. With a shared owner lock the second request waits before counting.
      await gate.query("LOCK TABLE intel_research_task IN SHARE MODE");
      const research = retry ? retryResearchTask(db.pool, actor, source, task.id) : createTask(taskKey);
      const analysis = retry ? app.inject({ method: "POST", url: url + "/retry", payload: {} })
        : app.inject({ method: "POST", url: "/v1/analytics/runs", headers: { "idempotency-key": runKey }, payload: body });
      attempts = Promise.all([research.then(() => 202, error => error.statusCode), analysis.then(response => response.statusCode)]);
      for (let i = 0; i < 200; i++) {
        const { rows: [row] } = await db.pool.query("SELECT COUNT(*)::int AS waiting FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'");
        if (row.waiting === 2) return;
        await sleep(10);
      }
      assert.fail("Both admissions must reach the barrier");
    });
    assert.deepEqual((await attempts).sort(), [202, 429], retry ? "retry" : "create");
    assert.equal((await submitAnalyticsRun(db.pool, actor, body, key)).runId, seed.runId);
    const { rows: [active] } = await db.pool.query("SELECT COUNT(*)::int AS n FROM intel_research_task WHERE adhoc_owner_id=$1 AND status IN ('queued','running')", [userId]);
    assert.equal(active.n, 5);
    if (!retry) await db.pool.query("UPDATE intel_research_task SET status='cancelled' WHERE idempotency_key=ANY($1)", [[taskKey, runKey]]);
  }
});

test("seven-module run, frozen-input cache, evidence spans and shared account quota",async t=>{
  const db=await testDatabase();t.after(db.close);
  const userId=randomUUID(),sourceId=randomUUID();
  await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'analytics@test.local','owner','active')",[userId]);
  const session=await createSession(db.pool,userId,"browser",[],null,1);
  const actor:Actor={userId,sessionId:session.id,email:"analytics@test.local",role:"owner",clientKind:"browser",scopes:[],allowedSourceIds:null};
  const platformId=(await db.pool.query("SELECT id FROM source WHERE code='reddit'")).rows[0].id as string;
  await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,state,created_at,updated_at)
    VALUES($1,$2,'external_ingest','analytics','{"type":"search","query":"analytics"}','post','push','active',now(),now())`,[sourceId,platformId]);
  const at="2026-12-01T12:00:00Z";
  for(let day=0;day<3;day++){
    const publishedAt=`2026-12-0${day+1}T12:00:00Z`;
    const items=Array.from({length:12},(_,index)=>({id:randomUUID(),platform:"reddit" as const,kind:"post" as const,externalId:`t3_analytics${day}${index}`,
      title:index%2?"Battery excellent charger":"Cloud database broken pricing",text:index%2?"Battery works great. I love the charger and battery life.":"Cloud database is terrible. Looking for a tool to replace this broken database, too expensive.",
      url:null,language:"en",publishedAt,fetchedAt:publishedAt,availability:"available" as const,
      author:{externalId:`author${index}`,handle:`author${index}`,displayName:null,url:null},references:[],media:[],
      platformDetails:{platform:"reddit" as const,community:index%2?"technology":"smallbusiness",flair:null,nsfw:false},
      observation:{sourceId,provider:"external_ingest",sourceObservedAt:publishedAt,fetchedAt:publishedAt,timeBasis:"provider_snapshot" as const,maturity:"initial" as const,metrics:{"reddit.score":index},evidenceKey:`analytics-${day}-${index}`}}));
    const prepared=await prepareContentBatch(items);
    await transaction(db.pool,async client=>{const committed=await commitContentBatch(client,{id:sourceId,platformId,platform:"reddit",provider:"external_ingest",contentKinds:["post"]},prepared,at);
      await createSnapshotBatch(client,{sourceId,userId,contentIds:committed.contentIds,label:"analytics",visibility:"private"});});
  }
  const jobId=randomUUID();
  await db.pool.query(`INSERT INTO source_collection_job(id,collection_source_id,status,purpose,operation,provider,from_at,to_at,page_size,max_pages,next_run_at,created_at,request_json)
    VALUES($1,$2,'succeeded','collect','radar','external_ingest','2026-12-01','2026-12-04',12,1,now(),now(),'{}')`,[jobId,sourceId]);
  const {rows:[batch]}=await db.pool.query("UPDATE collection_batch SET job_id=$1 WHERE id=(SELECT id FROM collection_batch WHERE collection_source_id=$2 ORDER BY created_at DESC LIMIT 1) RETURNING id",[jobId,sourceId]);
  const cpu=createCpuExecutor();const errors:unknown[]=[];const runtime=createAnalyticsRuntime(db.pool,db.pool,cpu,e=>errors.push(e));runtime.start();
  t.after(async()=>{await runtime.stop();await cpu.stop();});
  const app=Fastify();app.addHook("preHandler",async request=>{request.actor=actor;});await analyticsRunRoutes(app,db.pool);t.after(()=>app.close());
  const modules:CreateAnalyticsRun["modules"]=[{id:"trends",parameters:{}},{id:"facets",parameters:{dimensions:["community"]}},{id:"topics",parameters:{numTopics:12,maxVocab:1500}},
    {id:"sentiment",parameters:{stanceTargets:["database"]}},{id:"pain_points",parameters:{}},
    {id:"comparison",parameters:{groups:[{id:"battery",label:"Battery",aliases:["battery"]},{id:"cloud",label:"Cloud",aliases:["cloud"]}],attributes:[{id:"pricing",aliases:["expensive"]}]}},{id:"evidence",parameters:{limit:5}}];
  const body:CreateAnalyticsRun={supplementBatchId:batch.id,scope:{universe:"authorized",sourceIds:[sourceId],window:{from:"2026-12-01T00:00:00Z",to:"2026-12-04T00:00:00Z"},timeBasis:"published"},modules};
  const wait=async(id:string)=>{for(let i=0;i<300;i++){const row=(await db.pool.query("SELECT status,error_message,summary_json FROM intel_research_task WHERE id=$1",[id])).rows[0];
    if(!["queued","running"].includes(row.status))return row;await sleep(100);}throw new Error("Run did not finish");};
  const run=await submitAnalyticsRun(db.pool,actor,body,"seven-modules");const terminal=await wait(run.runId);
  assert.equal(terminal.status,"succeeded",JSON.stringify(terminal));assert.deepEqual(errors,[]);
  const result=await readAnalyticsResults(db.pool,actor,run.runId);assert.equal(result.modules.length,7);assert.equal(result.scopeCoverage.totalScopedCount,36);
  assert.deepEqual(result.scopeCoverage.supplement,{batchId:batch.id,jobId,sourceId,provider:"external_ingest",matchedCount:12,selectedCount:12});
  assert.equal(result.scopeCoverage.otherStoredCount,24);assert.equal(result.scopeCoverage.upstreamCoverage,"unknown");
  const topic=result.modules.find(m=>m.moduleId==="topics")! as unknown as {data:{solver:{requestedTopics:number;requestedMaxVocab:number}}};
  assert.equal(topic.data.solver.requestedTopics,12);assert.equal(topic.data.solver.requestedMaxVocab,1500);
  const input=(await db.pool.query("SELECT dependencies_json FROM intel_research_task WHERE id=$1",[run.runId])).rows[0].dependencies_json;
  assert.equal(input.strata.length,6);assert.ok(input.strata.every((s:{sampledCount:number})=>s.sampledCount>0));
  const second=await submitAnalyticsRun(db.pool,actor,{...body,modules:[modules[3]],inputSnapshotId:run.runId},"cache");
  assert.equal((await wait(second.runId)).status,"succeeded");const cached=await readAnalyticsResults(db.pool,actor,second.runId);assert.equal(cached.modules[0].cacheHit,true);
  await db.pool.query("UPDATE content SET metric_score=metric_score+1 WHERE community_name='technology'");
  const updated=await submitAnalyticsRun(db.pool,actor,{...body,modules:[modules[5]]},"changed-metrics");
  assert.equal((await wait(updated.runId)).status,"succeeded");
  const comparison=(await readAnalyticsResults(db.pool,actor,updated.runId)).modules[0];
  type GroupResult={data:{groupsExact:Array<{id:string;sumNativeScore:number}>}};
  const sum=(m:unknown)=>(m as GroupResult).data.groupsExact.find(g=>g.id==="battery")!.sumNativeScore;
  assert.equal(sum(comparison)-sum(result.modules.find(m=>m.moduleId==="comparison")),18);
  assert.equal(sum((await readAnalyticsResults(db.pool,actor,run.runId,"comparison")).modules[0]),sum(comparison)-18);
  const state=terminal.summary_json.modules.find((m:{moduleId:string})=>m.moduleId==="sentiment");
  const frozenEvidence=(snapshotId:string)=>app.inject({method:"GET",url:"/v1/analytics/evidence?ref="+encodeURIComponent(JSON.stringify({
    runId:second.runId,snapshotId,resultId:cached.modules[0].resultId,moduleId:"sentiment",nodeId:"scope",
  }))});
  assert.equal((await frozenEvidence(run.runId)).statusCode,200);
  assert.equal((await frozenEvidence(second.runId)).statusCode,422);
  const evidence=await app.inject({method:"GET",url:`/v1/analytics/evidence?ref=${encodeURIComponent(JSON.stringify({runId:run.runId,resultId:state.resultId,moduleId:"sentiment",nodeId:"scope"}))}`});
  assert.equal(evidence.statusCode,200,evidence.body);for(const item of evidence.json().items){const field=item.reference.field==="title"?item.title:item.body;
    assert.equal(field.slice(item.reference.start,item.reference.end),item.reference.text);}
  const remote=createDatabaseCpuExecutor(db.pool);t.after(()=>remote.stop());
  const scored=await remote.run<{summary:{sampleCount:number}}>({sourceEntry:"src/modules/research/worker.ts",compiledEntry:"dist/src/modules/research/worker.js",workerData:{taskType:"sentiment",docs:[],lang:"en",numTopics:2,maxVocab:50},timeoutMs:5000});assert.equal(scored.summary.sampleCount,0);
  const empty=await submitAnalyticsRun(db.pool,actor,{...body,scope:{...body.scope,sourceIds:[]},modules:[{id:"topics",parameters:{}}],coverage:"all"},"empty");
  assert.equal((await wait(empty.runId)).status,"succeeded");assert.equal((await readAnalyticsResults(db.pool,actor,empty.runId)).scopeCoverage.totalScopedCount,0);
  await db.pool.query("UPDATE intel_research_analysis_result SET expires_at=now() WHERE task_id=$1",[empty.runId]);
  await assert.rejects(readAnalyticsResults(db.pool,actor,empty.runId),{statusCode:410});
  await db.pool.query("UPDATE intel_research_task SET expires_at=now() WHERE id=$1",[empty.runId]);
  const history=await app.inject({url:"/v1/analytics/runs"});
  assert.equal(history.statusCode,200);
  assert.ok(!history.body.includes(empty.runId));
  assert.equal((await app.inject({url:"/v1/analytics/runs/"+empty.runId})).statusCode,410);
  const viewer=randomUUID();await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'quota@test.local','viewer','active')",[viewer]);
  const principal={...actor,userId:viewer,role:"viewer" as const};
  await transaction(db.pool,c=>admitViewerCollection(c,principal,{provider:"kaix",sourceId,limit:4999,resources:4999}));
  const outcomes=await Promise.allSettled(["kaix","twitterapis"].map(provider=>transaction(db.pool,c=>admitViewerCollection(c,principal,{provider,sourceId,limit:1,resources:1}))));
  assert.equal(outcomes.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(Number((await db.pool.query("SELECT SUM(resources_reserved) n FROM user_provider_usage WHERE user_id=$1",[viewer])).rows[0].n),5000);

  // Old runs must still validate document fingerprints. New runs distinguish
  // missing manifest rows from revoked batch access, even after a successful read.
  await db.pool.query("UPDATE intel_research_task SET dependencies_json=dependencies_json-'dbDigest' WHERE id=$1",[second.runId]);
  assert.equal((await readAnalyticsResults(db.pool,actor,second.runId)).modules[0].resultId,cached.modules[0].resultId);
  await db.pool.query(`DELETE FROM intel_research_task_item WHERE task_id=$1 AND content_id=(
    SELECT content_id FROM intel_research_task_item WHERE task_id=$1 LIMIT 1)`,[updated.runId]);
  await assert.rejects(readAnalyticsResults(db.pool,actor,updated.runId),{statusCode:409,message:"Analysis input manifest changed"});
  const { rows: [original] } = await db.pool.query("SELECT id,body_text FROM content WHERE external_id='t3_analytics00'");
  const exportApp = Fastify();
  exportApp.addHook("preHandler", async request => { request.actor = actor; });
  await analyticsRunRoutes(exportApp, afterFirstCommit(db.pool, () =>
    db.pool.query("UPDATE content SET body_text='changed after validation' WHERE id=$1", [original.id])));
  t.after(() => exportApp.close());
  const url = `/v1/analytics/runs/${run.runId}/export?module=sentiment`;
  const exported = await exportApp.inject({ url });
  assert.equal(exported.statusCode, 200, exported.body);
  const payload = exported.json();
  assert.equal(payload.complete, true);
  assert.deepEqual(payload.modules.map((m: { resultId: string }) => m.resultId), [state.resultId]);
  assert.equal(payload.evidence.find((doc: { id: string }) => doc.id === original.id).body, original.body_text);
  assert.equal((await app.inject({ url })).statusCode, 409);
  await db.pool.query("UPDATE content SET body_text=$2 WHERE id=$1", [original.id, original.body_text]);
  await db.pool.query("UPDATE collection_batch SET discarded_at=now() WHERE id=$1",[batch.id]);
  await assert.rejects(readAnalyticsResults(db.pool,actor,run.runId,"comparison"),{statusCode:409,message:"Analytics authorization changed"});
  assert.equal((await app.inject({ url })).statusCode, 409);
});
