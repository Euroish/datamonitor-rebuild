import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Actor } from '../../packages/contracts/src/access';
import { buildApp } from '../../apps/api/src/app';
import { KaixContentConnector } from '../../src/connectors/reddit/kaix-content.connector';
import { twitterApis } from '../../src/connectors/x/twitterapis';
import { createSession } from '../../src/modules/access/sql';
import { enqueueCollectionForSource, prepareOnDemandSource } from '../../src/modules/collection/managed';
import { scheduleDueSourcesOnce, threadMonitorKeys } from '../../src/modules/collection/schedule';
import { uncappedMonitorKeys } from '../../src/modules/collection/purchase-budget';
import { workOnce } from '../../src/modules/collection/dispatch';
import { authorizeScheduledSourceDispatch, authorizeMonitorSchedule, createMonitorFromSource, estimateMonitorRun, triggerMonitorCollect, updateMonitor } from '../../src/modules/intelligence/sql';
import { readMonitorSync } from '../../src/modules/intelligence/sync';
import { nextPrecomputedScope } from '../../src/modules/intelligence/precomputed';
import { transaction } from '../../src/storage/db';
import { testDatabase } from '../helpers/database';

async function fixture(threads=false, listingSize=1){
  const db=await testDatabase();
  const userId=randomUUID(),otherId=randomUUID();
  await db.pool.query(`INSERT INTO app_user(id,email,role,status) VALUES($1,'tracking@test.local','owner','active'),($2,'other-tracking@test.local','viewer','active')`,[userId,otherId]);
  let starts=0,xCalls=0,title='Initial scheduled evidence';
  const published=Date.now()-120000;
  const inputs: Array<{mode:string;sort:string;postUrls?:string[];maxItems:number;maxCommentsPerPost:number}> = [];
  const kaix=new KaixContentConnector({networkEnabled:true,apiToken:'synthetic-fixture'},async(url,init)=>{
    if(init?.method==='POST') {
      inputs.push(JSON.parse(String(init.body)));
      starts++;
    }
    if(init?.method==='POST'||String(url).includes('/actor-runs/')) {
      return Response.json({data:{id:'trackingRun'+starts,defaultDatasetId:'trackingData'+starts,status:'SUCCEEDED',
        ...(threads ? {usageTotalUsd:0.001*starts} : {})}});
    }
    const input=inputs[Number(String(url).match(/trackingData(\d+)/)?.[1])-1];
    const common={subreddit:'parenting',createdUtc:published/1000,score:10};
    if(input.mode==='post')return Response.json(input.postUrls!.map(linkId=>{
      const id='reply'+linkId.slice(3);
      return {...common,type:'comment',id,fullName:'t1_'+id,linkId,parentId:linkId,body:'A reply to '+linkId};
    }));
    const params = new URL(String(url)).searchParams;
    const offset = Number(params.get('offset'));
    const count = threads ? 41 : Math.min(input.maxItems, listingSize);
    return Response.json(Array.from({length:Math.min(count-offset, Number(params.get('limit')))},(_,index)=>{
      const id='trackingpost'+(offset+index);
      return {...common,type:'post',id,fullName:'t3_'+id,title,selftext:'A useful scheduled discussion',numComments:threads?1:0};
    }));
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
  const drain=async(stopAfterPages?:number)=>{
    for(let n=0;n<10;n++){
      if(stopAfterPages && (await db.pool.query('SELECT 1 FROM source_collection_job WHERE pages_committed=$1',[stopAfterPages])).rowCount)return;
      await db.pool.query("UPDATE source_collection_job SET next_run_at=now() WHERE status IN ('queued','retrying')");
      if(!await workOnce(db.pool,providers,undefined,undefined,hooks))return;
    }
    assert.fail('fixture collection did not finish');
  };
  return {...db,actor,otherId,providers,source,create,hooks,sync,due,drain,inputs,starts:()=>starts,xCalls:()=>xCalls,setTitle:(value:string)=>{title=value;}};
}

test('from-source HTTP preserves Reddit keywords, community and X targets, naturally reuses owner/source and protects scope',async t=>{
  const db=await fixture();const origin='http://tracking.test',secret='tracking-fixture-secret-at-least-32-characters';
  const app=await buildApp({pool:db.pool,origin,sessionSecret:secret,secureCookies:false,providers:db.providers});
  t.after(async()=>{await app.close();await db.close();});
  const session=await createSession(db.pool,db.actor.userId,'browser',[],null,1);
  const headers={origin,cookie:`app_session=${session.token}.${createHmac('sha256',secret).update(session.token).digest('hex')}`};
  for(const [platform,type,target] of [['reddit','search','battery health'],['reddit','community','parenting'],['x','search','electric mobility']] as const){
    const source=await db.source(platform,type,target);
    const body={sourceId:source.id,enabled:true,dailyItemBudget:null,scheduleIntervalHours:6};
    const preview=await app.inject({method:'POST',url:'/v1/intelligence/monitors/from-source/preview',headers,payload:body});
    assert.equal(preview.statusCode,200,preview.body);assert.deepEqual(preview.json().sources[0].target,source.target);
    assert.equal(preview.json().dailyItemBudget,null);
    if(type==='community')assert.equal(preview.json().sources[0].scheduled.systemResources,20001);
    const create=()=>app.inject({method:'POST',url:'/v1/intelligence/monitors/from-source',headers,payload:body});
    const [a,b]=await Promise.all([create(),create()]);assert.equal(a.statusCode,200,a.body);assert.equal(b.statusCode,200,b.body);
    assert.equal(a.json().monitor.id,b.json().monitor.id);assert.equal(a.json().monitor.config.sourceId,source.id);
    const id=a.json().monitor.id;
    assert.equal((await db.pool.query('SELECT daily_item_budget FROM intel_monitor WHERE id=$1',[id])).rows[0].daily_item_budget,null);
    const posts=await app.inject({method:'GET',url:`/v1/intelligence/monitors/${id}/posts?offset=2147483647`,headers});
    assert.equal(posts.statusCode,200,posts.body);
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

test('X 429 retry resumes the committed cursor and preserves purchase receipts',async t=>{
  const db=await fixture();
  const seen: Array<string|null>=[];let calls=0;
  const published=new Date(Date.now()-60000).toISOString();
  const x=twitterApis({SOURCE_NETWORK_ENABLED:'true',TWITTERAPIS_API_KEY:'synthetic-fixture'},async url=>{
    seen.push(new URL(url.toString()).searchParams.get('cursor'));calls++;
    if(calls===2)return new Response('',{status:429});
    const page=calls===1?0:calls-2;
    return Response.json({tweets:Array.from({length:20},(_,i)=>({id:String(page*20+i+1),text:'test',created_at:published})),
      has_more:page<2,next_cursor:page<2?`cursor${page+1}`:null});
  });
  const providers=[db.providers[0],x];
  const source=await db.source('x','search','resume cursor');
  const from=new Date(Date.now()-3600000).toISOString(),to=new Date().toISOString();
  const job=await transaction(db.pool,client=>enqueueCollectionForSource(client,db.actor,providers,{sourceId:source.id,from,to,limit:60,requestKey:'x-retry'}));
  const origin='http://tracking.test',secret='tracking-fixture-secret-at-least-32-characters';
  const app=await buildApp({pool:db.pool,origin,sessionSecret:secret,secureCookies:false,providers});
  t.after(async()=>{await app.close();await db.close();});
  const session=await createSession(db.pool,db.actor.userId,'browser',[],null,1);
  const headers={origin,cookie:`app_session=${session.token}.${createHmac('sha256',secret).update(session.token).digest('hex')}`};
  assert.equal(await workOnce(db.pool,providers),true);assert.equal(await workOnce(db.pool,providers),true);
  const before=(await db.pool.query('SELECT status,checkpoint,pages_committed,records_processed,provider_state FROM source_collection_job WHERE id=$1',[job.jobId])).rows[0];
  assert.equal(before.status,'retrying');assert.equal(before.provider_state.providerCooldown,true);assert.deepEqual(before.checkpoint,{cursor:'cursor1'});
  const retry=await app.inject({method:'POST',url:`/v1/source-jobs/${job.jobId}/retry`,headers,payload:{}});assert.equal(retry.statusCode,409,retry.body);
  await db.pool.query('UPDATE source_collection_job SET next_run_at=now() WHERE id=$1',[job.jobId]);
  const after=(await db.pool.query('SELECT checkpoint,pages_committed,records_processed FROM source_collection_job WHERE id=$1',[job.jobId])).rows[0];
  assert.deepEqual(after,{checkpoint:before.checkpoint,pages_committed:1,records_processed:20});
  assert.equal(await workOnce(db.pool,providers),true);assert.equal(await workOnce(db.pool,providers),true);
  const finished=(await db.pool.query('SELECT status,pages_committed,records_processed FROM source_collection_job WHERE id=$1',[job.jobId])).rows[0];
  assert.deepEqual(finished,{status:'succeeded',pages_committed:3,records_processed:60});
  assert.deepEqual(seen,[null,'cursor1','cursor1','cursor2']);
  assert.equal((await db.pool.query('SELECT count(*)::int n FROM source_purchase_receipt WHERE job_id=$1',[job.jobId])).rows[0].n,4);
});

test('legacy staff monitor budgets do not block estimates, manual runs or scheduled dispatch; viewer budget remains effective',async t=>{
  const db=await fixture();t.after(db.close);
  const source=await db.source('x','search','staff budget');
  const monitor=await db.create(source.id);
  await db.pool.query('UPDATE intel_monitor SET daily_item_budget=20 WHERE id=$1',[monitor.id]);
  const estimate=await estimateMonitorRun(db.pool,db.actor,monitor.id,{limitPerSource:100},db.providers);
  assert.equal(estimate.monitorDailyBudget,null);assert.equal(estimate.exceedsMonitorBudget,false);
  assert.ok((await db.sync(monitor.id)).blockers.every(b=>b.code!=='monitor_daily_budget_exhausted'));
  const scheduled=await transaction(db.pool,client=>authorizeScheduledSourceDispatch(client,{sourceId:source.id,provider:'twitterapis',resources:40}));
  assert.equal(scheduled.admitted,true);
  const manual=await triggerMonitorCollect(db.pool,db.actor,db.providers,monitor.id,'staff-budget-manual',{limitPerSource:100});
  assert.equal(manual.jobIds.length,1);
  await db.pool.query("UPDATE app_user SET role='viewer' WHERE id=$1",[db.actor.userId]);
  const viewer={...db.actor,role:'viewer' as const};
  const restricted=await estimateMonitorRun(db.pool,viewer,monitor.id,{limitPerSource:100},db.providers);
  assert.equal(restricted.monitorDailyBudget,20);assert.equal(restricted.exceedsMonitorBudget,true);
  assert.ok((await readMonitorSync(db.pool,viewer,monitor.id,db.providers)).blockers.some(b=>b.code==='monitor_daily_budget_exhausted'));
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

test('one fixed-price legacy community start drains multiple dataset pages and preserves explicit limits',async t=>{
  const db=await fixture(false,501);t.after(db.close);
  const source=await db.source('reddit','community','parenting');
  const initial=await db.create(source.id);
  const monitor=await authorizeMonitorSchedule(db.pool,db.actor,db.providers,initial.id,{revision:initial.revision,maximumUsd:'5'});
  await db.pool.query(`UPDATE collection_source SET schedule='{"enabled":true,"pageSize":50,"maxPages":1,"cadenceSeconds":21600}',
    incremental_to=now()-interval '19 hours',target=target||'{"sort":"hot","timeRange":"week"}' WHERE id=$1`,[source.id]);
  await db.pool.query(`UPDATE intel_monitor SET config=config-'sort'-'sourceId' WHERE id=$1`,[monitor.id]);
  await db.pool.query(`UPDATE intel_monitor_source ms SET authorization_scope=jsonb_build_object('target',cs.target,'provider',cs.primary_provider)
    FROM collection_source cs WHERE ms.collection_source_id=cs.id AND ms.monitor_id=$1`,[monitor.id]);
  const schedule=async()=>{
    await db.due(monitor.id);
    assert.equal((await scheduleDueSourcesOnce(db.pool,db.providers,[])).enqueuedCount,1);
    await db.drain();
  };
  await schedule();
  assert.deepEqual(db.inputs.map(i=>[i.sort,i.maxItems]),[['new',20000]]);
  assert.deepEqual((await db.sync(monitor.id)).latestScheduled?.listing,{scanned:501,limit:20000});
  const result=(await db.pool.query(`SELECT j.status,j.records_processed,j.page_size,j.pages_committed,j.request_count,
      j.to_at-j.from_at BETWEEN interval '19 hours' AND interval '20 hours' AS caught_up,
      date_trunc('milliseconds',cs.incremental_to)=date_trunc('milliseconds',j.to_at) AS advanced, cs.target->>'sort' AS sort, r.reserved, u.resources_reserved
    FROM source_collection_job j JOIN collection_source cs ON cs.id=j.collection_source_id
    JOIN source_purchase_receipt r ON r.job_id=j.id JOIN intel_monitor_usage u ON u.monitor_id=r.purchase_batch_id`)).rows;
  assert.deepEqual(result,[{status:'succeeded',records_processed:501,page_size:20000,pages_committed:1,request_count:1,
    caught_up:true,advanced:true,sort:'hot',reserved:'1.250000',resources_reserved:20001}]);
  await db.pool.query(`UPDATE intel_monitor SET config=config||'{"sort":"hot"}' WHERE id=$1`,[monitor.id]);
  await db.pool.query(`UPDATE source_billing_price SET resource_upper=0.001 WHERE provider='kaix'`);
  await schedule();
  assert.deepEqual([db.inputs[1].sort,db.inputs[1].maxItems],['hot',50]);
  await db.pool.query(`UPDATE source_billing_price SET resource_upper=0 WHERE provider='kaix'`);
  await db.pool.query(`UPDATE collection_source SET fetch_policy='{"maxItems":12}' WHERE id=$1`,[source.id]);
  await schedule();
  assert.equal(db.inputs[2].maxItems,12);
});

for(const revoke of [false,true])test(`thread plan ${revoke?'stops on revocation':'continues past page two'} without moving the clock twice`,async t=>{
  const db=await fixture(true);t.after(db.close);
  const source=await db.source('reddit','community','parenting');
  const initial=await db.create(source.id);
  const monitor=await authorizeMonitorSchedule(db.pool,db.actor,db.providers,initial.id,{revision:initial.revision,maximumUsd:'5'});
  threadMonitorKeys.push(`${monitor.id}@${monitor.revision}`);
  uncappedMonitorKeys.push(`${monitor.id}@${monitor.revision}`);
  t.after(()=>{threadMonitorKeys.pop();uncappedMonitorKeys.pop();});
  await db.due(monitor.id);
  assert.equal((await scheduleDueSourcesOnce(db.pool,db.providers,[])).enqueuedCount,1);
  await db.drain(2);
  const nextDue=async()=> (await db.pool.query('SELECT next_due_at FROM intel_monitor_source WHERE monitor_id=$1',[monitor.id])).rows[0].next_due_at;
  const due=await nextDue();
  assert.ok(due instanceof Date);
  assert.equal(db.starts(),2);
  if(revoke)await db.pool.query("UPDATE source_global_budget SET auto_hydration_enabled=false WHERE id='default'");
  await db.drain();
  assert.deepEqual(await nextDue(),due);
  assert.equal(db.inputs[0].maxItems,20000);
  const replies=db.inputs.slice(1);
  assert.deepEqual(replies.map(r=>r.postUrls?.length),revoke?[40]:[40,1]);
  assert.ok(replies.every(r=>r.mode==='post'&&r.maxCommentsPerPost===0));
  const roots=replies.flatMap(r=>r.postUrls!);
  assert.equal(new Set(roots).size,roots.length);
  if(!revoke)assert.deepEqual(new Set(roots),new Set(Array.from({length:41},(_,i)=>'t3_trackingpost'+i)));
  const job=(await db.pool.query(`SELECT status,records_processed,pages_committed,to_at-from_at=interval '7 days' AS backfill,
    (SELECT count(*)::int FROM collection_batch WHERE job_id=j.id) AS batches,
    (SELECT count(DISTINCT settlement_reference)::int FROM source_purchase_receipt WHERE job_id=j.id AND actual IS NOT NULL) AS receipts
    FROM source_collection_job j`)).rows[0];
  assert.deepEqual(job,{status:revoke?'cancelled':'succeeded',records_processed:41+roots.length,
    pages_committed:db.starts(),backfill:true,batches:1,receipts:db.starts()});
  assert.equal((await scheduleDueSourcesOnce(db.pool,db.providers,[])).enqueuedCount,0);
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
  uncappedMonitorKeys.push(`${monitor.id}@${monitor.revision}`);
  t.after(()=>{uncappedMonitorKeys.pop();});
  await db.pool.query("UPDATE source_billing_account SET daily_limit=0 WHERE account='apify'");
  await db.due(monitor.id);
  assert.equal((await db.sync(monitor.id)).uncappedSchedule,true);
  assert.equal((await scheduleDueSourcesOnce(db.pool,db.providers,[])).enqueuedCount,1);
  const before = await db.pool.query("SELECT count(*) FROM source_purchase_receipt");
  await workOnce(db.pool,db.providers,undefined,undefined,{...db.hooks,probeApify:async()=>"Apify relay preflight HTTP 502"});
  assert.equal(db.starts(),2);
  assert.deepEqual((await db.pool.query("SELECT count(*) FROM source_purchase_receipt")).rows,before.rows);
  assert.ok((await db.sync(monitor.id)).blockers.some(b=>b.code==='job_deferred'));
  await db.drain();
  assert.equal(db.starts(),3);
  await db.due(monitor.id);
  await db.pool.query("UPDATE collection_source SET automatic_collection_blocked=true WHERE id=$1",[source.id]);
  assert.ok((await db.sync(monitor.id)).blockers.some(b=>b.code==='unresolved_purchase'));
  assert.equal((await scheduleDueSourcesOnce(db.pool,db.providers,[])).enqueuedCount,0);assert.equal(db.starts(),3);
});
