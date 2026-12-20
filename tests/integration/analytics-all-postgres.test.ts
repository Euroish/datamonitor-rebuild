import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import Fastify from 'fastify';
import type { Actor } from '../../packages/contracts/src/access';
import type { CreateAnalyticsRun } from '../../packages/contracts/src/analytics';
import { createSession } from '../../src/modules/access/sql';
import { createSnapshotBatch } from '../../src/modules/collection/batches';
import { commitContentBatch, prepareContentBatch } from '../../src/modules/content/index';
import { loadAnalyticsInput } from '../../src/modules/research/analytics-input';
import { analyticsRunRoutes, createAnalyticsRuntime, readAnalyticsResults, submitAnalyticsRun } from '../../src/modules/research/analytics-runs';
import { normalizeScope, REDDIT_FOUNDED_AT } from '../../src/shared/analytics-scope';
import { createCpuExecutor } from '../../src/platform/cpu-executor';
import { transaction } from '../../src/storage/db';
import { batchItem } from '../helpers/content-batch-fixtures';
import { testDatabase } from '../helpers/database';

test('all coverage freezes more than 10000 full-text posts since Reddit founding, runs text modules and pages complete evidence',async t=>{
  const db=await testDatabase();t.after(db.close);
  const userId=randomUUID(),otherId=randomUUID(),sourceId=randomUUID();
  await db.pool.query(`INSERT INTO app_user(id,email,role,status) VALUES($1,'all-analysis@test.local','viewer','active'),($2,'other-all@test.local','viewer','active')`,[userId,otherId]);
  const session=await createSession(db.pool,userId,'browser',[],null,1);
  const actor:Actor={userId,sessionId:session.id,email:'all-analysis@test.local',role:'viewer',clientKind:'browser',scopes:[],allowedSourceIds:null};
  const platformId=(await db.pool.query("SELECT id FROM source WHERE code='reddit'")).rows[0].id as string;
  await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,state,created_at,updated_at)
    VALUES($1,$2,'external_ingest','Full history','{"type":"community","community":"parenting"}','post','push','active',now(),now())`,[sourceId,platformId]);
  const total=10001,to='2026-12-04T00:00:00.000Z',at='2026-12-03T12:00:00.000Z';
  const ids:string[]=[];
  for(let offset=0;offset<total+2;offset+=500){
    const items=Array.from({length:Math.min(500,total+2-offset)},(_,j)=>{
      const i=offset+j,comment=i===total+1;
      return batchItem(sourceId,{externalId:(comment?'t1_':'t3_')+'allhistory'+i,kind:comment?'comment':'post',
        title:i%2?'Cloud database pricing':'Battery excellent charger',
        text:i===1?'background '.repeat(450)+' I need a tool to replace this terrible broken database. tailmatchmarker'
          :i%2?'I need a tool to replace this terrible broken database.':'Battery works great. Excellent charger.',
        publishedAt:i===0?REDDIT_FOUNDED_AT:i===total?to:at,fetchedAt:at,
        platformDetails:{platform:'reddit',community:'parenting',flair:null,nsfw:false},
        observation:{sourceId,provider:'external_ingest',sourceObservedAt:at,fetchedAt:at,timeBasis:'provider_snapshot',maturity:'initial',metrics:{},evidenceKey:'all-'+i},
      });
    });
    await transaction(db.pool,async client=>{
      const result=await commitContentBatch(client,{id:sourceId,platformId,platform:'reddit',provider:'external_ingest',contentKinds:['post','comment']},prepareContentBatch(items),at);
      ids.push(...result.contentIds);
    });
  }
  const batch=await transaction(db.pool,client=>createSnapshotBatch(client,{sourceId,userId,contentIds:ids,label:'Purchased whole history',visibility:'private'}));
  const body:CreateAnalyticsRun={coverage:'all',scope:{universe:'authorized',batchIds:[batch.batchId],communities:['parenting'],filters:{kinds:['post']},
    window:{from:REDDIT_FOUNDED_AT,to},timeBasis:'published'},modules:[
    {id:'trends',parameters:{}},{id:'topics',parameters:{numTopics:2,maxVocab:50}},
    {id:'sentiment',parameters:{}},{id:'pain_points',parameters:{}},{id:'evidence',parameters:{limit:5}},
  ]};
  assert.throws(()=>normalizeScope(body.scope,userId),{statusCode:422});
  const selected=await transaction(db.pool,client=>loadAnalyticsInput(client,actor,body));
  assert.equal(selected.total,total);assert.equal(selected.documents.length,total);assert.equal(selected.sampleLimit,null);
  assert.equal(selected.truncatedByByteBudget,false);assert.equal(selected.window.from,REDDIT_FOUNDED_AT);
  const tail=await transaction(db.pool,client=>loadAnalyticsInput(client,actor,{...body,modules:[{id:'evidence',parameters:{}}],scope:{...body.scope,
    query:{op:'term',value:'tailmatchmarker',fields:['body']}}}));
  assert.equal(tail.total,1);assert.ok(tail.documents[0].body!.length>4000);assert.ok(tail.documents[0].body!.endsWith('tailmatchmarker'));
  const denied=await transaction(db.pool,client=>loadAnalyticsInput(client,{...actor,userId:otherId},body));assert.equal(denied.total,0);
  const cpu=createCpuExecutor();const errors:unknown[]=[];const runtime=createAnalyticsRuntime(db.pool,db.pool,cpu,e=>errors.push(e));runtime.start();
  t.after(async()=>{await runtime.stop();await cpu.stop();});
  const app=Fastify();app.addHook('preHandler',async request=>{request.actor=actor;});await analyticsRunRoutes(app,db.pool);t.after(()=>app.close());
  const run=await submitAnalyticsRun(db.pool,actor,body,'full-history');
  let terminal;
  for(let i=0;i<600;i++){
    terminal=(await db.pool.query('SELECT status,error_message,summary_json FROM intel_research_task WHERE id=$1',[run.runId])).rows[0];
    if(!['queued','running'].includes(terminal.status))break;await sleep(100);
  }
  assert.equal(terminal.status,'succeeded',JSON.stringify(terminal));assert.deepEqual(errors,[]);
  const result=await readAnalyticsResults(db.pool,actor,run.runId);
  assert.equal(result.execution.coverage,'all');assert.equal(result.scopeCoverage.totalScopedCount,total);
  const modules=result.modules as unknown as Array<{moduleId:string;resultId:string;data:Record<string,unknown>;coverage:{complete:boolean;selectedCount:number;fullText:boolean}}>;
  assert.ok(modules.every(m=>m.coverage.complete&&m.coverage.fullText&&m.coverage.selectedCount===total));
  assert.equal(modules.find(m=>m.moduleId==='topics')!.data.fitPopulation,total);
  assert.equal(modules.find(m=>m.moduleId==='sentiment')!.data.sampleCount,total);
  assert.equal(modules.find(m=>m.moduleId==='pain_points')!.data.rawMatchedCount,5000);
  assert.equal(modules.find(m=>m.moduleId==='evidence')!.data.total,total);
  assert.equal(modules.find(m=>m.moduleId==='trends')!.data.current,total);
  const evidence=modules.find(m=>m.moduleId==='evidence')!;
  const ref=encodeURIComponent(JSON.stringify({runId:run.runId,resultId:evidence.resultId,moduleId:'evidence',nodeId:'scope'}));
  const page=await app.inject({method:'GET',url:`/v1/analytics/evidence?ref=${ref}&limit=5`});
  assert.equal(page.statusCode,200,page.body);assert.equal(page.json().total,total);assert.equal(page.json().coverage,'complete_scope');
  assert.equal(page.json().items.length,5);assert.ok(page.json().next);
  const next=await app.inject({method:'GET',url:`/v1/analytics/evidence?ref=${ref}&limit=5&after=${page.json().next}`});
  assert.equal(next.statusCode,200,next.body);assert.equal(next.json().total,total);
  assert.equal(new Set([...page.json().items,...next.json().items].map(item=>item.contentId)).size,10);
  // Batch remains authorized, but one frozen document no longer belongs to it.
  await db.pool.query(`DELETE FROM collection_batch_item WHERE batch_id=$1 AND content_id=(
    SELECT content_id FROM intel_research_task_item WHERE task_id=$2 LIMIT 1)`,[batch.batchId,run.runId]);
  await assert.rejects(readAnalyticsResults(db.pool,actor,run.runId,"evidence"),{
    statusCode:409,message:"Analytics input changed or access was revoked",
  });
});
