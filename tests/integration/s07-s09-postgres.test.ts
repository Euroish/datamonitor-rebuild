import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Actor } from '../../packages/contracts/src/access';
import { createSession,refreshBrowserActor } from '../../src/modules/access/sql';
import { contentVisibility,createSnapshotBatch } from '../../src/modules/collection/index';
import { commitContentBatch,prepareContentBatch,createContentTranslationRuntime,startContentTranslationWorker,readTranslationTask,submitContentTranslations,contentTranslationFragments } from '../../src/modules/content/index';
import { seedPrecomputedScopes,refreshPrecomputedScope,readPrecomputedOverview } from '../../src/modules/intelligence/index';
import { getMonitorOverview } from '../../src/modules/intelligence/analytics';
import { bindExistingCommunity,readCommunityDirectory,readMonitorTrend } from '../../src/modules/intelligence/precomputed';
import { readFeedStream,readFeedHotBoard } from '../../src/modules/feed/sql';
import { buildPrecomputedAnalysis } from '../../src/modules/research/index';
import { readPrecomputedEvidence } from '../../src/modules/research/precomputed';
import { createCpuExecutor } from '../../src/platform/cpu-executor';
import { transaction } from '../../src/storage/db';
import { batchItem } from '../helpers/content-batch-fixtures';
import { testDatabase } from '../helpers/database';

const guest:Actor={userId:'00000000-0000-0000-0000-000000000000',sessionId:'00000000-0000-0000-0000-000000000000',email:'',role:'viewer',clientKind:'browser',scopes:['read'],allowedSourceIds:null};

async function fixture(role:'owner'|'viewer'='owner', visibility:'private'|'shared'='private'){
  const db=await testDatabase(),userId=randomUUID(),sourceId=randomUUID();
  await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'s079@test.local',$2,'active')",[userId,role]);
  const session=await createSession(db.pool,userId,'browser',[],null,1);
  const actor:Actor={userId,sessionId:session.id,email:'s079@test.local',role,clientKind:'browser',scopes:[],allowedSourceIds:null};
  const platformId=(await db.pool.query("SELECT id FROM source WHERE code='reddit'")).rows[0].id as string;
  await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,state,feed_lane,created_at,updated_at)
    VALUES($1,$2,'kaix','stored community','{"type":"community","community":"technology"}','post','push','active',$3,now(),now())`,[sourceId,platformId,visibility==='shared'?'discussion':'monitor_only']);
  const at=new Date(Date.now()-86400000).toISOString();
  const items=Array.from({length:24},(_,i)=>batchItem(sourceId,{externalId:`t3_s079${i}`,title:`${i%2?'Battery charger excellent':'Database pricing broken'} ${i}`,
    text:i%2?'Battery is excellent. I love the battery and charger.':'Database pricing is terrible. Looking for a tool to replace this expensive database.',language:'en',publishedAt:at,fetchedAt:at,
    author:{externalId:`a${i}`,handle:`a${i}`,displayName:null,url:null},platformDetails:{platform:'reddit',community:'technology',flair:null,nsfw:false},
    observation:{sourceId,provider:'kaix',sourceObservedAt:at,fetchedAt:at,timeBasis:'provider_snapshot',maturity:'initial',metrics:{'reddit.score':i+1},evidenceKey:`s079-${i}`}}));
  const metadata={id:sourceId,platformId,platform:'reddit' as const,provider:'kaix',contentKinds:['post'] as const};
  await transaction(db.pool,async client=>{
    const result=await commitContentBatch(client,metadata,prepareContentBatch(items),at);
    await createSnapshotBatch(client,{sourceId,userId,contentIds:result.contentIds,label:'s079 fixture',visibility});
  });
  return {...db,actor,sourceId,items,metadata};
}

test('a 500-item discovery page invalidates each scope once per statement, including old memberships',async t=>{
  const db=await fixture();t.after(db.close);
  await db.pool.query(`INSERT INTO intel_precompute_scope(key,kind,subject,scope_json,priority)
    SELECT 'scope'||n,'community',CASE WHEN n=1 THEN 'technology' ELSE 'other'||n END,'{}',1
    FROM generate_series(1,17732) n;
    INSERT INTO intel_precompute_scope(key,kind,subject,scope_json,priority)
    VALUES ('new','community','next','{}',1);
    ANALYZE intel_precompute_scope`);
  const at=new Date().toISOString();
  const items=Array.from({length:500},(_,i)=>({...db.items[0],id:randomUUID(),externalId:'t3_page'+i,
    observation:{...db.items[0].observation,evidenceKey:'page-'+i}}));
  await transaction(db.pool,client=>commitContentBatch(client,db.metadata,prepareContentBatch(items),at));
  const read=async()=> (await db.pool.query(`SELECT key,revision::int,minimum_read_revision::int AS floor
    FROM intel_precompute_scope WHERE revision>1 ORDER BY key`)).rows;
  assert.deepEqual(await read(),[{key:'scope1',revision:3,floor:3}]);
  await db.pool.query("UPDATE content SET community_name='next' WHERE external_id LIKE 't3_page%'");
  assert.deepEqual(await read(),[{key:'new',revision:2,floor:2},{key:'scope1',revision:4,floor:4}]);
});

test('S10A shared membership stales only the affected snapshot; privacy changes close it',async t=>{
  const db=await fixture();t.after(db.close);await seedPrecomputedScopes(db.pool);
  const {rows}=await db.pool.query<{key:string;subject:string}>("SELECT key,subject FROM intel_precompute_scope WHERE audience_id IS NULL AND kind='community' AND subject IN ('technology','movies')");
  assert.equal(rows.length,2);for(const row of rows)await refreshPrecomputedScope(db.pool,row.key);
  const state=async(name:string)=>((await readPrecomputedOverview(db.pool,guest,'community',name,7)).freshness as {state:string}).state;
  const {rows:[item]}=await db.pool.query('SELECT content_id FROM collection_batch_item LIMIT 1');
  const {rows:[batch]}=await db.pool.query("INSERT INTO collection_batch(id,collection_source_id,label,visibility) VALUES($1,$2,'shared','shared') RETURNING id",[randomUUID(),db.sourceId]);
  await db.pool.query('INSERT INTO collection_batch_item(batch_id,content_id) VALUES($1,$2)',[batch.id,item.content_id]);
  assert.equal(await state('technology'),'stale');assert.equal(await state('movies'),'fresh');
  await db.pool.query("UPDATE collection_batch SET visibility='private' WHERE id=$1",[batch.id]);
  assert.equal(await state('technology'),'not_ready');assert.equal(await state('movies'),'fresh');
});

test('monitor trend keeps daily platform totals, prior periods and community scope across live and precomputed reads', async t => {
  const db = await fixture('viewer', 'shared'); t.after(db.close);
  const monitor = await bindExistingCommunity(db.pool, db.actor, 'technology');
  const at = new Date().toISOString();
  const items = Array.from({length: 503}, (_, i) => batchItem(db.sourceId, {
    externalId: i === 502 ? 't1_reply' : `t3_trend${i}`, kind: i === 502 ? 'comment' : 'post',
    publishedAt: i === 500 ? new Date(Date.now() - 8 * 86400000).toISOString() : db.items[0].publishedAt, fetchedAt: at,
    platformDetails: {platform:'reddit',community:i === 501 ? 'other' : 'technology',flair:null,nsfw:false},
    observation: {...db.items[0].observation, metrics:{'reddit.num_comments': 2}, evidenceKey:`trend-${i}`},
  }));
  await transaction(db.pool, async client => {
    const batch = await commitContentBatch(client, {...db.metadata,contentKinds:['post','comment']}, prepareContentBatch(items), at);
    await createSnapshotBatch(client, {sourceId:db.sourceId,userId:db.actor.userId,contentIds:batch.contentIds,label:'trend',visibility:'shared'});
  });
  const read = (actor = db.actor) => readMonitorTrend(db.pool, actor, monitor.monitorId, 7);
  const live = await read();
  assert.equal(live.freshness.mode, 'live_snapshot');
  assert.deepEqual(live.current.map(b => [b.platform,b.postCount,b.sumComments]), [['reddit',524,1000]]);
  assert.equal(live.previous[0].postCount, 1);
  const full = await getMonitorOverview(db.pool, db.actor, monitor.monitorId, live.window);
  assert.equal(full.kpis.posts.current, 524);
  assert.deepEqual(full.communities.map(c => c.subreddit), ['technology']);
  await db.pool.query('UPDATE intel_monitor SET enabled=true WHERE id=$1', [monitor.monitorId]);
  await seedPrecomputedScopes(db.pool);
  await refreshPrecomputedScope(db.pool, monitor.scopeKey);
  const cached = await read();
  assert.equal(cached.freshness.mode, 'precomputed');
  assert.deepEqual(cached.current, live.current);
  assert.deepEqual(cached.previous, live.previous);
  assert.deepEqual(cached.communities, [{subreddit:'technology',postCount:524}]);
  const analytics = await readPrecomputedOverview(db.pool, db.actor, 'monitor', monitor.monitorId, 7);
  const trends = analytics.trends as {current:number;points:Array<{count:number}>};
  assert.equal(trends.current, 525);
  assert.equal(trends.points.reduce((n,b) => n+b.count,0), 525);
  await assert.rejects(read({...db.actor,clientKind:'machine',allowedSourceIds:[]}), {statusCode:404});
  await db.pool.query("UPDATE collection_batch SET visibility='private',created_by_user_id=NULL WHERE label='trend'");
  const revoked = await read();
  assert.equal(revoked.freshness.mode, 'live_snapshot');
  assert.equal(revoked.current[0].postCount, 24);
});

test('S10B staff reads owner monitor counts and both evidence paths; restricted sources and revoked staff cannot drill down',async t=>{
  const db=await fixture();t.after(db.close);
  const adminId=randomUUID();await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'staff@test.local','admin','active')",[adminId]);
  const admin:Actor={...db.actor,userId:adminId,role:'admin',sessionId:(await createSession(db.pool,adminId,'browser',[],null,1)).id};
  const monitor=await bindExistingCommunity(db.pool,db.actor,'technology');
  await db.pool.query('UPDATE intel_monitor SET enabled=true WHERE id=$1',[monitor.monitorId]);
  await seedPrecomputedScopes(db.pool);const cpu=createCpuExecutor();t.after(()=>cpu.stop());
  await refreshPrecomputedScope(db.pool,monitor.scopeKey,(pool,actor,scope,key)=>buildPrecomputedAnalysis(pool,actor,scope,key,cpu));
  const read=(actor:Actor)=>readPrecomputedOverview(db.pool,actor,'monitor',monitor.monitorId,7);
  type Ref=Parameters<typeof readPrecomputedEvidence>[2];
  const result=await read(admin) as {scopeKey:string;summary:{total:number;evidenceRef:Ref};modules:Array<{evidenceRefs:Ref[]}>};
  assert.equal(result.scopeKey,monitor.scopeKey);assert.equal(result.summary.total,24);
  const refs=[result.summary.evidenceRef,result.modules[0].evidenceRefs.find(ref=>ref.nodeId==='scope')!];
  const restricted:Actor={...admin,clientKind:'machine',allowedSourceIds:[db.sourceId]};
  assert.equal(((await read(restricted)).scopeCoverage as {state:string}).state,'restricted');
  for(const ref of refs){const page=await readPrecomputedEvidence(db.pool,admin,ref);assert.equal(page.total,24);assert.ok(page.items.length);
    await assert.rejects(readPrecomputedEvidence(db.pool,restricted,ref),/not found/i);}
  await db.pool.query("UPDATE app_user SET role='viewer' WHERE id=$1",[adminId]);
  const viewer=await refreshBrowserActor(db.pool,{...admin,role:'viewer',sessionId:(await createSession(db.pool,adminId,'browser',[],null,1)).id});
  await assert.rejects(read(viewer),/not found/i);
  for(const ref of refs)await assert.rejects(readPrecomputedEvidence(db.pool,viewer,ref),/not found/i);
});

test('S10C guest can read public community analysis and evidence across a light refresh; privacy changes discard old modules',async t=>{
  const db=await fixture('viewer','shared');t.after(db.close);await seedPrecomputedScopes(db.pool);
  const {rows:[scope]}=await db.pool.query("SELECT key FROM intel_precompute_scope WHERE audience_id IS NULL AND kind='community' AND subject='technology'");
  const cpu=createCpuExecutor();t.after(()=>cpu.stop());
  await refreshPrecomputedScope(db.pool,scope.key,(pool,actor,scope,key)=>buildPrecomputedAnalysis(pool,actor,scope,key,cpu));
  type Ref=Parameters<typeof readPrecomputedEvidence>[2];
  const viewer=await readPrecomputedOverview(db.pool,db.actor,'community','technology',7);
  assert.equal((viewer.scopeCoverage as {reasonCode:string}).reasonCode,'public_snapshot_audience');
  const read=async()=>await readPrecomputedOverview(db.pool,guest,'community','technology',7) as {summary:{total:number};modules:Array<{moduleId:string;evidenceRefs:Ref[]}>;analysisFreshness:{state:string}};
  const fresh=await read();assert.equal(fresh.summary.total,24);assert.deepEqual(fresh.modules.map(m=>m.moduleId),['topics','sentiment','pain_points']);
  const ref=fresh.modules[1].evidenceRefs.find(r=>r.nodeId==='sentiment:negative')!;
  const {rows:[item]}=await db.pool.query('SELECT content_id FROM collection_batch_item LIMIT 1');
  const {rows:[batch]}=await db.pool.query("INSERT INTO collection_batch(id,collection_source_id,label,visibility) VALUES($1,$2,'viewer analysis','shared') RETURNING id",[randomUUID(),db.sourceId]);
  await db.pool.query('INSERT INTO collection_batch_item(batch_id,content_id) VALUES($1,$2)',[batch.id,item.content_id]);
  await refreshPrecomputedScope(db.pool,scope.key);const stale=await read();assert.equal(stale.analysisFreshness.state,'stale');assert.deepEqual(stale.modules,fresh.modules);
  const evidence=await readPrecomputedEvidence(db.pool,guest,ref);assert.ok(evidence.items.length);assert.ok(evidence.items.every(i=>i.community==='technology'));
  await db.pool.query("UPDATE collection_batch SET visibility='private' WHERE id=$1",[batch.id]);
  await refreshPrecomputedScope(db.pool,scope.key);assert.deepEqual((await read()).modules,[]);
});

test('S07 fixed windows, exact union/authors/p90, persisted modules/evidence, old/new dirty keys and bind-only monitoring',async t=>{
  const db=await fixture('owner','shared');t.after(db.close);
  await seedPrecomputedScopes(db.pool);
  const {rows:[scope]}=await db.pool.query<{key:string}>("SELECT key FROM intel_precompute_scope WHERE audience_id IS NULL AND kind='baseline30'");
  const cpu=createCpuExecutor();t.after(()=>cpu.stop());
  await refreshPrecomputedScope(db.pool,scope.key,(pool,actor,scope,key)=>buildPrecomputedAnalysis(pool,actor,scope,key,cpu));
  const result=await readPrecomputedOverview(db.pool,db.actor,'baseline30','baseline30',90) as {summary:{total:number;authors:number;p90:number;evidenceRef:{snapshotId:string;resultId:string;moduleId:string;nodeId:string}};modules:Array<{evidenceRefs:Array<{snapshotId:string;resultId:string;moduleId:string;nodeId:string}>}>;scopeCoverage:{missingBuckets:number}};
  const allEvidence=await readPrecomputedEvidence(db.pool,db.actor,result.summary.evidenceRef);assert.equal(allEvidence.total,24);assert.equal(allEvidence.items.length,20);assert.ok(allEvidence.next);
  assert.equal(result.summary.total,24);assert.equal(result.summary.authors,24);assert.equal(result.modules.length,3);assert.equal(result.scopeCoverage.missingBuckets,0);
  const reference=result.modules[0].evidenceRefs.find(ref=>ref.nodeId==='scope')!;
  const evidence=await readPrecomputedEvidence(db.pool,db.actor,reference);assert.ok(evidence.items.length>0);
  const point=evidence.items[0];assert.equal(point.reference.text,(point.reference.field==='title'?point.title:point.body)!.slice(point.reference.start,point.reference.end));
  const exact=(await db.pool.query('SELECT percentile_cont(0.9) WITHIN GROUP(ORDER BY engagement_score) p90 FROM content')).rows[0].p90;
  assert.equal(result.summary.p90,exact);
  const directory=await readCommunityDirectory(db.pool,db.actor,{search:'technology'});assert.equal(directory.items[0].subreddit,'technology');
  const bound=await bindExistingCommunity(db.pool,db.actor,'technology');assert.equal(bound.enabled,false);
  assert.equal((await bindExistingCommunity(db.pool,db.actor,'technology')).monitorId,bound.monitorId);
  assert.equal(Number((await db.pool.query('SELECT count(*) n FROM source_collection_job')).rows[0].n),0);
  const old=db.items[0],at=new Date().toISOString();
  await transaction(db.pool,client=>commitContentBatch(client,db.metadata,prepareContentBatch([{...old,publishedAt:new Date(Date.now()-100*86400000).toISOString(),fetchedAt:at,
    observation:{...old.observation,sourceObservedAt:at,fetchedAt:at,evidenceKey:'edited-s079'}}]),at));
  const dirty=await db.pool.query("SELECT DISTINCT bucket_at FROM intel_rollup_dirty WHERE scope_key=$1 AND bucket_size='1d'",[scope.key]);assert.equal(dirty.rowCount,2);
  const before=await db.pool.query("SELECT count(*) n FROM intel_rollup_bucket WHERE scope_id=$1",[scope.key]);
  await refreshPrecomputedScope(db.pool,scope.key);
  assert.equal((await db.pool.query("SELECT count(*) n FROM intel_rollup_bucket WHERE scope_id=$1",[scope.key])).rows[0].n,before.rows[0].n);
  await assert.rejects(readPrecomputedEvidence(db.pool,db.actor,reference),/input changed|access was revoked/i);
  const guest={...db.actor,userId:'00000000-0000-0000-0000-000000000000',role:'viewer' as const};
  assert.equal((await readCommunityDirectory(db.pool,guest,{})).items.length,1);
  assert.equal((await db.pool.query('SELECT 1 FROM intel_precompute_scope WHERE audience_id IS NOT NULL')).rowCount,0);
});

test('S08 shared recall, stable cursor pages, changed round, tamper rejection and actual sparse hot window',async t=>{
  const db=await fixture('owner','shared');t.after(db.close);
  const query={channelScope:'social' as const,window:'90d' as const,limit:4,seed:'first'};
  const first=await readFeedStream(db.pool,db.actor,query,[],contentVisibility);assert.equal(first.items.length,4);assert.ok(first.meta.nextCursor);
  const next=await readFeedStream(db.pool,db.actor,{...query,cursor:first.meta.nextCursor!},[],contentVisibility);
  assert.equal(next.meta.asOf,first.meta.asOf);assert.equal(new Set([...first.items,...next.items].map(i=>i.id)).size,8);
  assert.deepEqual((await readFeedStream(db.pool,db.actor,{...query,cursor:first.meta.nextCursor!},[],contentVisibility)).items.map(i=>i.id),next.items.map(i=>i.id));
  const changed=await readFeedStream(db.pool,db.actor,{...query,seed:'second'},first.items.map(i=>i.id),contentVisibility);assert.ok(changed.items.every(i=>!first.items.some(old=>old.id===i.id)));
  await assert.rejects(readFeedStream(db.pool,db.actor,{...query,cursor:first.meta.nextCursor!+'x'},[],contentVisibility),{statusCode:422});
  const hot=await readFeedHotBoard(db.pool,db.actor,{channelScope:'social',window:'6h',limit:5},contentVisibility);assert.equal(hot.effectiveWindow,'72h');assert.equal(hot.items.length,5);
  const guest={...db.actor,userId:'00000000-0000-0000-0000-000000000000',role:'viewer' as const};assert.equal((await readFeedStream(db.pool,guest,query,[],contentVisibility)).items.length,4);
  await db.pool.query("UPDATE collection_batch SET visibility='private' WHERE collection_source_id=$1",[db.sourceId]);
  assert.equal((await readFeedStream(db.pool,db.actor,query,[],contentVisibility)).items.length,0);
});

test('MTran worker admits eight simultaneous requests and holds the ninth until a slot opens',async t=>{
  const db=await fixture();t.after(db.close);
  let calls=0,active=0,peak=0,released=false;
  const releases:Array<()=>void>=[];
  const translator={provider:'mtranserver',enabled:true,maxConcurrency:8,async translateTexts(input:{texts:readonly string[];signal?:AbortSignal}){
    calls++;active++;peak=Math.max(peak,active);
    try{if(!released)await new Promise<void>(resolve=>{releases.push(resolve);input.signal?.addEventListener('abort',()=>resolve(),{once:true});});
      return input.texts.map(text=>'译文 '+text);
    }finally{active--;}
  }};
  const runtime=createContentTranslationRuntime(translator,refreshBrowserActor,undefined,{visibility:contentVisibility});
  const selection=db.items.slice(0,9).map(item=>{
    const page=contentTranslationFragments({id:item.id,title:item.title,text:item.text,language:'en'},'card');
    return {contentId:item.id,variant:'card' as const,sourceVersion:page.sourceVersion,fragmentIds:[page.fragments.find(f=>f.status==='deferred')!.id]};
  });
  const admitted=await submitContentTranslations(db.pool,runtime,db.actor,selection.slice(0,8),contentVisibility);
  const otherId=randomUUID();await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'other-s079@test.local','owner','active')",[otherId]);
  const otherSession=await createSession(db.pool,otherId,'browser',[],null,1);
  const other={...db.actor,userId:otherId,sessionId:otherSession.id,email:'other-s079@test.local'};
  const ninth=await submitContentTranslations(db.pool,runtime,other,selection.slice(8),contentVisibility);
  const errors:unknown[]=[];const worker=startContentTranslationWorker(db.pool,runtime,e=>errors.push(e));t.after(()=>worker.stop());
  for(let i=0;i<200&&calls<8;i++)await new Promise(r=>setTimeout(r,25));
  assert.equal(active,8);assert.equal(calls,8);
  await new Promise(r=>setTimeout(r,300));assert.equal(calls,8);
  released=true;releases.forEach(resolve=>resolve());
  for(let i=0;i<100;i++){if((await readTranslationTask(db.pool,runtime,db.actor,admitted.taskId!)).status==='ready'&&(await readTranslationTask(db.pool,runtime,other,ninth.taskId!)).status==='ready')break;await new Promise(r=>setTimeout(r,25));}
  assert.equal((await readTranslationTask(db.pool,runtime,db.actor,admitted.taskId!)).status,'ready');
  assert.equal((await readTranslationTask(db.pool,runtime,other,ninth.taskId!)).status,'ready');
  assert.equal(calls,9);assert.equal(peak,8);assert.deepEqual(errors,[]);
});

test('S09 committed requests survive restart, partial fragments stay readable, revoked sessions fail, GET performs zero provider calls',async t=>{
  const db=await fixture();t.after(db.close);let calls=0;let release!:()=>void;
  const translator={provider:'fixture',enabled:true,async translateTexts(input:{texts:readonly string[];signal?:AbortSignal}){
    calls++;if(calls===2)await new Promise<void>(resolve=>{release=resolve;input.signal?.addEventListener('abort',()=>resolve(),{once:true});});return input.texts.map(text=>`译文 ${text}`);
  }};
  const runtime=createContentTranslationRuntime(translator,refreshBrowserActor,undefined,{visibility:contentVisibility});
  const item=db.items[0],prepared=contentTranslationFragments({id:item.id,title:item.title,text:item.text,language:'en'},'card');
  const selection=[{contentId:item.id,variant:'card' as const,sourceVersion:prepared.sourceVersion,fragmentIds:prepared.fragments.filter(f=>f.status==='deferred').slice(0,2).map(f=>f.id)}];
  assert.equal(selection[0].fragmentIds.length,2);
  const admitted=await submitContentTranslations(db.pool,runtime,db.actor,selection,contentVisibility);assert.ok(admitted.taskId);assert.equal(calls,0);
  const errors:unknown[]=[];
  const restarted=createContentTranslationRuntime(translator,refreshBrowserActor,undefined,{visibility:contentVisibility});
  const worker=startContentTranslationWorker(db.pool,restarted,error=>errors.push(error));t.after(()=>worker.stop());
  let partial:Awaited<ReturnType<typeof readTranslationTask>>|undefined;
  for(let i=0;i<100;i++){partial=await readTranslationTask(db.pool,restarted,db.actor,admitted.taskId!);if(partial.status==='partial'&&Number(calls)===2)break;await new Promise(r=>setTimeout(r,20));}
  assert.equal(partial?.status,'partial');assert.equal(partial.readyCount,1);assert.equal(partial.fragments.filter(f=>f.translation).length,1);
  const before=calls;await readTranslationTask(db.pool,restarted,db.actor,admitted.taskId!);assert.equal(calls,before);
  release();
  for(let i=0;i<100;i++){const result=await readTranslationTask(db.pool,restarted,db.actor,admitted.taskId!);if(result.status==='ready')break;await new Promise(r=>setTimeout(r,20));}
  assert.equal((await readTranslationTask(db.pool,restarted,db.actor,admitted.taskId!)).status,'ready');
  const disabled=createContentTranslationRuntime({...translator,provider:'disabled',enabled:false},refreshBrowserActor,undefined,{visibility:contentVisibility});
  assert.equal((await readTranslationTask(db.pool,disabled,db.actor,admitted.taskId!)).status,'ready');
  await db.pool.query(`INSERT INTO content_translation_work(key,version,text,source_lang,status,provider,characters,lease_token,lease_until,started_at)
    VALUES('lost-call',$1,'orphaned request','en','running','fixture',16,$2,now()-interval '1 second',now())`,[runtime.version,randomUUID()]);
  let lostStatus='running';for(let i=0;i<50;i++){
    lostStatus=(await db.pool.query("SELECT status FROM content_translation_work WHERE key='lost-call'")).rows[0].status;
    if(lostStatus==='unknown')break;await new Promise(r=>setTimeout(r,25));
  }
  assert.equal(lostStatus,'unknown');assert.equal(calls,before);
  const failedKey=runtime.key(prepared.fragments.find(f=>f.id===selection[0].fragmentIds[0])!);
  await db.pool.query("UPDATE content_translation_work SET status='unknown',translated_text=NULL,translated_at=NULL WHERE key=$1",[failedKey]);
  await db.pool.query('DELETE FROM content_translation WHERE content_hash=$1',[failedKey]);
  await db.pool.query("UPDATE content_translation_task SET status='partial' WHERE id=$1",[admitted.taskId]);
  const retried=await submitContentTranslations(db.pool,restarted,db.actor,selection,contentVisibility);assert.notEqual(retried.taskId,admitted.taskId);
  for(let i=0;i<100;i++){if((await readTranslationTask(db.pool,restarted,db.actor,retried.taskId!)).status==='ready')break;await new Promise(r=>setTimeout(r,20));}
  assert.equal((await readTranslationTask(db.pool,restarted,db.actor,retried.taskId!)).status,'ready');assert.equal(calls,before+1);
  await db.pool.query('DELETE FROM app_session WHERE id=$1',[db.actor.sessionId]);
  await assert.rejects(readTranslationTask(db.pool,restarted,db.actor,admitted.taskId!),{statusCode:401});assert.deepEqual(errors,[]);
});
