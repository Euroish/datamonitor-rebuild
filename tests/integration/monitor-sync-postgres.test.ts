import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Actor } from '../../packages/contracts/src/access';
import { buildApp } from '../../apps/api/src/app';
import { KaixContentConnector } from '../../src/connectors/reddit/kaix-content.connector';
import { twitterApis } from '../../src/connectors/x/twitterapis';
import { createSession } from '../../src/modules/access/sql';
import { prepareOnDemandSource } from '../../src/modules/collection/managed';
import { scheduleDueSourcesOnce } from '../../src/modules/collection/schedule';
import { workOnce } from '../../src/modules/collection/dispatch';
import { authorizeScheduledSourceDispatch, authorizeMonitorSchedule, createMonitorFromSource, updateMonitor } from '../../src/modules/intelligence/sql';
import { readMonitorSync } from '../../src/modules/intelligence/sync';
import { nextPrecomputedScope } from '../../src/modules/intelligence/precomputed';
import { transaction } from '../../src/storage/db';
import { testDatabase } from '../helpers/database';

async function fixture(){
  const db=await testDatabase();
  const userId=randomUUID(),otherId=randomUUID();
  await db.pool.query(`INSERT INTO app_user(id,email,role,status) VALUES($1,'tracking@test.local','owner','active'),($2,'other-tracking@test.local','viewer','active')`,[userId,otherId]);
  let starts=0,xCalls=0,title='Initial scheduled evidence';
  const published=Date.now()-120000;
  const kaix=new KaixContentConnector({networkEnabled:true,apiToken:'synthetic-fixture'},async(url,init)=>{
    if(init?.method==='POST') { starts++;return Response.json({data:{id:'trackingRun'+starts,defaultDatasetId:'trackingData'+starts,status:'SUCCEEDED'}}); }
    if(String(url).includes('/actor-runs/'))return Response.json({data:{id:'trackingRun'+starts,defaultDatasetId:'trackingData'+starts,status:'SUCCEEDED'}});
    return Response.json([{type:'post',id:'trackingpost',fullName:'t3_trackingpost',subreddit:'parenting',title,selftext:'A useful scheduled discussion',createdUtc:published/1000,score:10,numComments:0}]);
  });
  const x=twitterApis({SOURCE_NETWORK_ENABLED:'true',TWITTERAPIS_API_KEY:'synthetic-fixture'},async()=>{
    xCalls++;return Response.json({tweets:[],has_more:false});
  });
  const providers=[kaix,x];
  await db.pool.query(`UPDATE source_provider_budget SET enabled=true,daily_requests=100,monthly_requests=1000,daily_resources=10000,monthly_resources=100000,minimum_interval_ms=0
    WHERE provider IN ('kaix','twitterapis');
    UPDATE source_billing_price SET fixed_upper=1.25,platform_overhead_upper=0.25,batch_only=true WHERE provider='kaix';
    INSERT INTO source_worker_heartbeat(id,started_at,last_heartbeat_at,state,enabled_providers,automatic_enabled,automatic_source_ids)
    VALUES('unified-collection',now(),now(),'active','{kaix,twitterapis}',true,'{}')`);
  const actor:Actor={userId,sessionId:randomUUID(),role:'owner',email:'tracking@test.local',clientKind:'browser',scopes:['read','collect'],allowedSourceIds:null};
  const source=(platform:'reddit'|'x',targetType:'community'|'search',targetValue:string)=>transaction(db.pool,client=>prepareOnDemandSource(client,actor,providers,{platform,targetType,targetValue}));
  const create=(sourceId:string,enabled=true)=>createMonitorFromSource(db.pool,actor,providers,{sourceId,enabled,dailyItemBudget:1000,scheduleIntervalHours:6});
  const hooks={automaticCollectionEnabled:true,automaticSourceIds:[],authorizeScheduledSourceDispatch};
  const sync=(id:string,cursor?:string)=>readMonitorSync(db.pool,actor,id,providers,cursor);
  const due=async(id:string)=>{
    await db.pool.query(`UPDATE collection_source SET next_due_at=now() WHERE id IN(SELECT collection_source_id FROM intel_monitor_source WHERE monitor_id=$1)`,[id]);
    await db.pool.query('UPDATE intel_monitor_source SET next_due_at=now() WHERE monitor_id=$1',[id]);
    await db.pool.query('UPDATE intel_monitor SET next_due_at=now() WHERE id=$1',[id]);
  };
  const drain=async()=>{
    for(let n=0;n<6;n++){
      await db.pool.query("UPDATE source_collection_job SET next_run_at=now() WHERE status IN ('queued','retrying')");
      if(!await workOnce(db.pool,providers,undefined,undefined,hooks))return;
    }
    assert.fail('fixture collection did not finish');
  };
  return {...db,actor,otherId,providers,source,create,hooks,sync,due,drain,starts:()=>starts,xCalls:()=>xCalls,setTitle:(value:string)=>{title=value;}};
}

test('from-source HTTP preserves Reddit keywords, community and X targets, naturally reuses owner/source and protects scope',async t=>{
  const db=await fixture();const origin='http://tracking.test',secret='tracking-fixture-secret-at-least-32-characters';
  const app=await buildApp({pool:db.pool,origin,sessionSecret:secret,secureCookies:false,providers:db.providers});
  t.after(async()=>{await app.close();await db.close();});
  const session=await createSession(db.pool,db.actor.userId,'browser',[],null,1);
  const headers={origin,cookie:`app_session=${session.token}.${createHmac('sha256',secret).update(session.token).digest('hex')}`};
  for(const [platform,type,target] of [['reddit','search','battery health'],['reddit','community','parenting'],['x','search','electric mobility']] as const){
    const source=await db.source(platform,type,target);
    const body={sourceId:source.id,enabled:true,dailyItemBudget:1000,scheduleIntervalHours:6};
    const preview=await app.inject({method:'POST',url:'/v1/intelligence/monitors/from-source/preview',headers,payload:body});
    assert.equal(preview.statusCode,200,preview.body);assert.deepEqual(preview.json().sources[0].target,source.target);
    const create=()=>app.inject({method:'POST',url:'/v1/intelligence/monitors/from-source',headers,payload:body});
    const [a,b]=await Promise.all([create(),create()]);assert.equal(a.statusCode,200,a.body);assert.equal(b.statusCode,200,b.body);
    assert.equal(a.json().monitor.id,b.json().monitor.id);assert.equal(a.json().monitor.config.sourceId,source.id);
    const id=a.json().monitor.id;
    assert.deepEqual((await db.pool.query('SELECT collection_source_id FROM intel_monitor_source WHERE monitor_id=$1',[id])).rows,[{collection_source_id:source.id}]);
    const state=await app.inject({method:'GET',url:`/v1/intelligence/monitors/${id}/sync`,headers});assert.equal(state.statusCode,200,state.body);
    assert.ok(state.json().blockers.every((b:{code:string})=>b.code!=='source_schedule_disabled'));
    const again=await app.inject({method:'GET',url:`/v1/intelligence/monitors/${id}/sync?cursor=${state.json().cursor}`,headers});assert.equal(again.json().changed,false);
    await assert.rejects(readMonitorSync(db.pool,{...db.actor,role:'viewer',userId:db.otherId},id,db.providers),{statusCode:404});
  }
  assert.equal(db.starts()+db.xCalls(),0);assert.equal((await db.pool.query('SELECT id FROM source_purchase_batch')).rowCount,0);
  const source=await db.source('reddit','community','protected');
  await assert.rejects(createMonitorFromSource(db.pool,{...db.actor,allowedSourceIds:[]},db.providers,{sourceId:source.id,enabled:true,dailyItemBudget:1000}),{statusCode:404});
  await db.pool.query("UPDATE collection_source SET state='paused' WHERE id=$1",[source.id]);
  await assert.rejects(db.create(source.id),{statusCode:409});
});

test('legacy enabled monitors and non-monitor sources stay outside allowlist; explicit re-enable authorizes X and binds target scope',async t=>{
  const db=await fixture();t.after(db.close);
  const source=await db.source('x','search','approved tracking');
  let monitor=await db.create(source.id);
  await db.source('x','search','unapproved automatic source');
  await db.pool.query(`UPDATE collection_source SET schedule='{"enabled":true,"pageSize":20}',next_due_at=now() WHERE target->>'query'='unapproved automatic source'`);
  // Simulate the migration defaults for a pre-existing enabled monitor.
  await db.pool.query('UPDATE intel_monitor SET automatic_authorized=false WHERE id=$1',[monitor.id]);
  await db.pool.query('UPDATE intel_monitor_source SET authorization_scope=NULL WHERE monitor_id=$1',[monitor.id]);
  assert.equal((await db.sync(monitor.id)).blockers.some(b=>b.code==='schedule_confirmation_required'),true);
  assert.equal((await scheduleDueSourcesOnce(db.pool,db.providers,[])).enqueuedCount,0);
  assert.equal(await workOnce(db.pool,db.providers,undefined,undefined,db.hooks),false);assert.equal(db.xCalls(),0);
  assert.equal((await db.create(source.id)).id,monitor.id);
  assert.equal((await db.sync(monitor.id)).blockers.some(b=>b.code==='schedule_confirmation_required'),true);
  monitor=await updateMonitor(db.pool,db.actor,db.providers,monitor.id,{revision:monitor.revision,enabled:true});
  assert.equal((await scheduleDueSourcesOnce(db.pool,db.providers,[])).enqueuedCount,1);
  await db.drain();assert.equal(db.xCalls(),1);
  assert.ok((await db.sync(monitor.id)).lastScheduledSuccessAt);
  await db.pool.query(`UPDATE collection_source SET target=target||'{"query":"different scope"}',next_due_at=now() WHERE id=$1`,[source.id]);
  assert.equal((await scheduleDueSourcesOnce(db.pool,db.providers,[])).enqueuedCount,0);
  assert.ok((await db.sync(monitor.id)).blockers.some(b=>b.code==='source_scope_changed'));
  await assert.rejects(updateMonitor(db.pool,db.actor,db.providers,monitor.id,{revision:monitor.revision,enabled:true}),{statusCode:409});
});

test('Kaix scheduling needs explicit capped approval; committed additions/revisions advance sync and pending analysis, with lifetime and unknown guards',async t=>{
  const db=await fixture();t.after(db.close);
  const source=await db.source('reddit','community','parenting');let monitor=await db.create(source.id);
  const initial=await db.sync(monitor.id);assert.ok(initial.blockers.some(b=>b.code==='purchase_authorization_required'));
  assert.equal(initial.analysis.state,'pending');assert.equal((await nextPrecomputedScope(db.pool))?.subject,monitor.id);
  assert.equal((await scheduleDueSourcesOnce(db.pool,db.providers,[])).enqueuedCount,1);
  await db.drain();assert.equal(db.starts(),0);
  await assert.rejects(authorizeMonitorSchedule(db.pool,{...db.actor,role:'viewer'},db.providers,monitor.id,{revision:monitor.revision,maximumUsd:'2.5'}),{statusCode:403});
  monitor=await authorizeMonitorSchedule(db.pool,db.actor,db.providers,monitor.id,{revision:monitor.revision,maximumUsd:'2.5'});
  assert.equal((await scheduleDueSourcesOnce(db.pool,db.providers,[])).enqueuedCount,1);
  await db.drain();assert.equal(db.starts(),1);
  const added=await db.sync(monitor.id,initial.cursor);
  assert.equal(added.changed,true);assert.notEqual(added.dataVersion,initial.dataVersion);
  assert.equal(added.latestScheduled?.inserted,1,JSON.stringify(added.latestScheduled));assert.ok(added.lastNewContentAt);assert.ok(added.lastScheduledSuccessAt);
  assert.equal((await db.sync(monitor.id,added.cursor)).changed,false);
  db.setTitle('Revised scheduled evidence');await db.due(monitor.id);
  await scheduleDueSourcesOnce(db.pool,db.providers,[]);await db.drain();assert.equal(db.starts(),2);
  const revised=await db.sync(monitor.id,added.cursor);
  assert.equal(revised.latestScheduled?.revised,1);assert.ok(revised.lastRevisionAt);assert.notEqual(revised.dataVersion,added.dataVersion);
  assert.equal(revised.scheduleAuthorization?.remainingUsd,'0');
  await db.due(monitor.id);await scheduleDueSourcesOnce(db.pool,db.providers,[]);await db.drain();assert.equal(db.starts(),2);
  assert.ok((await db.sync(monitor.id)).blockers.some(b=>b.code==='purchase_budget_exhausted'));
  await db.pool.query("UPDATE collection_source SET automatic_collection_blocked=true WHERE id=$1",[source.id]);
  assert.ok((await db.sync(monitor.id)).blockers.some(b=>b.code==='unresolved_purchase'));
  assert.equal((await scheduleDueSourcesOnce(db.pool,db.providers,[])).enqueuedCount,0);assert.equal(db.starts(),2);
});
