import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Pool } from 'pg';
import type { Actor } from '../../packages/contracts/src/access';
import { createSnapshotBatch } from '../../src/modules/collection/index';
import { commitContentBatch, prepareContentBatch } from '../../src/modules/content/index';
import { bindExistingCommunity, communityDirectoryWindow, readCommunityDirectory, readPrecomputedOverview, seedPrecomputedScopes } from '../../src/modules/intelligence/precomputed';
import { communityReport } from '../../src/modules/intelligence/community-report';
import { transaction } from '../../src/storage/db';
import { batchItem } from '../helpers/content-batch-fixtures';
import { testDatabase } from '../helpers/database';

const range={from:'2026-01-01T12:00:00.000Z',to:'2026-01-03T12:00:00.000Z'};

async function fixture(){
  const db=await testDatabase();
  const userId=randomUUID(),otherId=randomUUID();
  await db.pool.query(`INSERT INTO app_user(id,email,role,status) VALUES($1,'directory@test.local','viewer','active'),($2,'private@test.local','viewer','active')`,[userId,otherId]);
  const actor:Actor={userId,sessionId:randomUUID(),email:'directory@test.local',role:'viewer',clientKind:'browser',scopes:['read'],allowedSourceIds:null};
  const platformId=(await db.pool.query("SELECT id FROM source WHERE code='reddit'")).rows[0].id as string;
  const add=async(community:string,visibility:'shared'|'private',owner:string,posts:Parameters<typeof batchItem>[1][])=>{
    const sourceId=randomUUID();
    await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,state,feed_lane,created_at,updated_at)
      VALUES($1,$2,'kaix','directory fixture',$3,'post','push','active','discussion',now(),now())`,[sourceId,platformId,{type:'community',community,sort:visibility==='shared'?'new':owner===actor.userId?'top':'hot'}]);
    const items=posts.map((p,i)=>batchItem(sourceId,{externalId:`${p?.kind==='comment'?'t1':'t3'}_${sourceId.replaceAll('-','')}${i}`,publishedAt:'2026-01-02T12:00:00Z',fetchedAt:range.to,
      platformDetails:{platform:'reddit',community,flair:null,nsfw:false},...p}));
    await transaction(db.pool,async client=>{
      const result=await commitContentBatch(client,{id:sourceId,platformId,platform:'reddit',provider:'kaix',contentKinds:['post','comment']},prepareContentBatch(items),range.to);
      await createSnapshotBatch(client,{sourceId,userId:owner,contentIds:result.contentIds,label:'fixture',visibility});
    });
    return {sourceId,items};
  };
  return {...db,actor,otherId,add};
}

test('directory summary batches same-window available posts/replies with pagination and source/batch isolation',async t=>{
  const db=await fixture();t.after(db.close);
  const shared=await db.add('technology','shared',db.otherId,[
    {title:'Visible representative'},
    {kind:'comment',title:null,publishedAt:'2026-01-03T10:00:00Z'},
    {publishedAt:range.to,title:'Excluded upper boundary'},
    {publishedAt:'2026-01-01T11:59:59Z',title:'Before window'},
    {availability:'deleted',title:'Deleted'},
    {publishedAt:null,title:'Missing publication'},
  ]);
  await db.add('technology','private',db.otherId,[{title:'Secret title'}]);
  await db.add('technology','private',db.actor.userId,[{title:'My private post'}]);
  await db.add('books','shared',db.otherId,[{title:'Historical post',publishedAt:'2025-12-01T00:00:00Z'}]);
  const input={summary:true as const,...range,limit:1};
  const first=await readCommunityDirectory(db.pool,db.actor,input);
  assert.equal(first.items[0].subreddit,'books');
  assert.equal(first.items[0].summary.postCount,0);assert.equal(first.items[0].summary.representativePost,null);
  assert.equal(first.nextCursor,'books');
  const page=await readCommunityDirectory(db.pool,db.actor,{...input,after:first.nextCursor!});
  const summary=page.items[0].summary;
  assert.equal(page.nextCursor,null);assert.equal(summary.postCount,2);assert.equal(summary.commentCount,1);
  assert.equal(Date.parse(summary.latestPostPublishedAt!),Date.parse('2026-01-02T12:00:00Z'));
  assert.equal(Date.parse(summary.latestCommentPublishedAt!),Date.parse('2026-01-03T10:00:00Z'));
  assert.deepEqual(summary.trend,[{day:'2026-01-02',postCount:2}]);
  assert.ok(summary.representativePost);assert.notEqual(summary.representativePost.title,'Secret title');
  assert.deepEqual(page.window,{...range,timeBasis:'published'});
  const bound=await bindExistingCommunity(db.pool,db.actor,'technology');
  const monitored=await readCommunityDirectory(db.pool,db.actor,{...input,monitorId:bound.monitorId,limit:100});
  assert.deepEqual(monitored.items.map(row=>row.subreddit),['technology']);
  assert.equal(monitored.items[0].summary.postCount,2);
  const machine={...db.actor,clientKind:'machine' as const,allowedSourceIds:[shared.sourceId]};
  const restricted=await readCommunityDirectory(db.pool,machine,{...input,limit:100});
  assert.equal(restricted.items.length,1);assert.equal(restricted.items[0].summary.postCount,1);
  assert.equal(restricted.items[0].summary.representativePost!.id,shared.items[0].id);
  const fallback=await readCommunityDirectory(db.pool,machine,{summary:true,from:range.from,to:'2026-01-04T00:00:00Z',timeBasis:'published_at_or_first_seen'});
  assert.equal(fallback.items[0].summary.postCount,3); // Includes upper-boundary post and missing publication.
  await db.pool.query("UPDATE collection_batch SET visibility='private' WHERE collection_source_id=$1",[shared.sourceId]);
  assert.equal((await readCommunityDirectory(db.pool,machine,input)).items.length,0);
  assert.equal((await db.pool.query('SELECT count(*)::int n FROM source_collection_job')).rows[0].n,0);
  assert.throws(()=>communityDirectoryWindow({summary:true,from:range.from}),{statusCode:422});
});

test('a 40-community summary aggregates its sample once per branch and hydrates only representative titles',async t=>{
  const db=await fixture();t.after(db.close);
  const actor={...db.actor,role:'admin' as const};
  for(let i=0;i<40;i++)await db.add('directory'+String(i).padStart(2,'0'),'shared',db.otherId,
    Array.from({length:75},(_,j)=>i===39||j===74?{kind:'comment' as const,title:null}
      :{title:`Post ${j} `+'wide representative title '.repeat(80)}));
  await db.pool.query('ANALYZE content; ANALYZE content_discovery; ANALYZE collection_source');
  await db.pool.query("SET work_mem='64kB'");
  let statement:{sql:string;values:unknown[]}|undefined;
  let directory:{sql:string;values:unknown[]}|undefined;
  let summaries=0;
  const observed=new Proxy(db.pool,{get(target,key){
    if(key==='query')return (...args:unknown[])=>{
      if(typeof args[0]==='string'&&args[0].startsWith('SELECT DISTINCT lower(cs.target'))
        directory={sql:args[0],values:args[1] as unknown[]};
      if(typeof args[0]==='string'&&args[0].includes('WITH sample AS MATERIALIZED')){
        summaries++;
        statement={sql:args[0],values:args[1] as unknown[]};
      }
      return Reflect.apply(target.query,target,args);
    };
    const value:unknown=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
  }}) as Pool;
  const page=await readCommunityDirectory(observed,actor,{summary:true,...range,limit:40});
  const hit=await readCommunityDirectory(observed,actor,{summary:true,...range,limit:40});
  assert.equal(summaries,1);
  assert.deepEqual(hit.items[0].summary,page.items[0].summary);
  assert.equal(page.items.length,40);assert.equal(page.nextCursor,null);
  assert.equal(page.items[0].summary.postCount,74);assert.equal(page.items[0].summary.commentCount,1);
  assert.equal(page.items[0].summary.representativePost!.title!.length>1000,true);
  const comments=page.items[39].summary;
  assert.deepEqual([comments.postCount,comments.commentCount,comments.representativePost,comments.trend],[0,75,null,[]]);
  assert.ok(statement);
  type Plan={'Node Type':string;'CTE Name'?:string;'Relation Name'?:string;'Actual Loops':number;Plans?:Plan[]};
  const {rows}=await db.pool.query<{ 'QUERY PLAN':{Plan:Plan}[] }>('EXPLAIN (ANALYZE,FORMAT JSON) '+statement.sql,statement.values);
  const flatten=(plan:Plan):Plan[]=>[plan,...(plan.Plans??[]).flatMap(flatten)];
  assert.ok(directory);
  const lookup=await db.pool.query<{ 'QUERY PLAN':{Plan:Plan}[] }>('EXPLAIN (ANALYZE,FORMAT JSON) '+directory.sql,directory.values);
  const repeated=flatten(lookup.rows[0]['QUERY PLAN'][0].Plan).some(plan=>
    plan['Relation Name']==='content'&&plan['Node Type']==='Seq Scan'&&plan['Actual Loops']>1);
  assert.equal(repeated,false,'directory must not rescan content per source');
  const scans=flatten(rows[0]['QUERY PLAN'][0].Plan).filter(plan=>plan['CTE Name']==='sample');
  assert.ok(scans.length>0);
  assert.ok(scans.every(plan=>plan['Actual Loops']===1),'sample must not be rescanned for every community');
});

test('legacy directory loads public snapshots once per page and preserves fresh/stale/audience responses',async t=>{
  const db=await fixture();t.after(db.close);
  await db.add('technology','shared',db.otherId,[{}]);await db.add('books','shared',db.otherId,[{}]);
  await seedPrecomputedScopes(db.pool);
  await db.pool.query(`INSERT INTO intel_insight_snapshot(scope_key,window_days,revision,acl_revision,generated_at,response_json)
    SELECT key,30,revision,(SELECT revision FROM intel_precompute_acl),now(),'{"freshness":{"state":"fresh"},"summary":{"total":1}}'
    FROM intel_precompute_scope WHERE kind='community' AND subject IN ('technology','books')`);
  const guest:Actor={...db.actor,userId:'00000000-0000-0000-0000-000000000000'};
  let snapshots=0;
  const observed=new Proxy(db.pool,{get(target,key){
    if(key==='query')return (...args:unknown[])=>{
      if(typeof args[0]==='string'&&args[0].includes('JOIN intel_insight_snapshot'))snapshots++;
      return Reflect.apply(target.query,target,args);
    };
    const value:unknown=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
  }}) as Pool;
  const result=await readCommunityDirectory(observed,guest,{});
  assert.equal(result.items.length,2);assert.equal(snapshots,1);
  for(const item of result.items){assert.ok('overview' in item);assert.deepEqual(item.overview,await readPrecomputedOverview(db.pool,guest,'community',item.subreddit,30));}
  const authenticated=await readCommunityDirectory(db.pool,db.actor,{});
  assert.ok('overview' in authenticated.items[0]);
  assert.equal((authenticated.items[0].overview.scopeCoverage as {reasonCode:string}).reasonCode,'public_snapshot_audience');
});

test('Market Screener sort and communityReport compute quantiles, outlier exclusions, author roles, thread age, and monitor reconciliation',async t=>{
  const db=await fixture();t.after(db.close);
  // Previous window: [2025-12-30T12:00:00Z, 2026-01-01T12:00:00Z)
  const alpha=await db.add('alpha_sub','shared',db.otherId,[
    {externalId:'t3_alphaprev',publishedAt:'2025-12-31T10:00:00Z',title:'Old alpha thread',author:{externalId:'a1',handle:'returning_dev',displayName:null,url:null}},
    {externalId:'t3_alpha1',publishedAt:'2026-01-02T08:00:00Z',title:'Postgres query planner regression',author:{externalId:'a1',handle:'returning_dev',displayName:null,url:null}},
    {externalId:'t3_alpha2',publishedAt:'2026-01-02T10:00:00Z',title:'Postgres indexing benchmark',author:{externalId:'a2',handle:'poster_only',displayName:null,url:null}},
    {externalId:'t3_alpha3',publishedAt:'2026-01-02T11:00:00Z',title:'Postgres connection pool tuning',author:{externalId:'a3',handle:'poster_two',displayName:null,url:null}},
    {externalId:'t1_alphac1',kind:'comment',title:null,publishedAt:'2026-01-02T13:00:00Z',author:{externalId:'a1',handle:'returning_dev',displayName:null,url:null},
      references:[{kind:'post',externalId:'t3_alpha1',relation:'thread_root'}]},
    {externalId:'t1_alphac2',kind:'comment',title:null,publishedAt:'2026-01-02T14:00:00Z',author:{externalId:'a4',handle:'commenter_only',displayName:null,url:null},
      references:[{kind:'post',externalId:'t3_alphaprev',relation:'thread_root'}]},
    {externalId:'t1_alphac3',kind:'comment',title:null,publishedAt:'2026-01-02T15:00:00Z',author:{externalId:'a4',handle:'commenter_only',displayName:null,url:null},
      references:[{kind:'post',externalId:'t3_missingroot',relation:'thread_root'}]},
  ]);
  await db.pool.query("UPDATE content SET metric_score=CASE external_id WHEN 't3_alpha1' THEN 100 WHEN 't3_alpha2' THEN 20 WHEN 't3_alpha3' THEN 10 ELSE metric_score END WHERE external_id IN ('t3_alpha1','t3_alpha2','t3_alpha3')");
  await db.pool.query(`INSERT INTO content_observation(content_id,collection_source_id,provider,source_observed_at,fetched_at,time_basis,maturity,metrics,evidence_key)
    VALUES($1,$2,'kaix','2026-01-03T08:00:00Z','2026-01-03T08:00:00Z','provider_snapshot','refreshed','{"reddit.score":100}','obs-refresh-1')`,[alpha.items[1].id,alpha.sourceId]);
  await db.add('zzz_rising','shared',db.otherId,[
    {externalId:'t3_zprev',publishedAt:'2025-12-31T10:00:00Z',title:'Prev post'},
    {externalId:'t3_z1',publishedAt:'2026-01-02T01:00:00Z',title:'Rust async runtime release'},
    {externalId:'t3_z2',publishedAt:'2026-01-02T02:00:00Z',title:'Rust async runtime benchmarks'},
    {externalId:'t3_z3',publishedAt:'2026-01-02T03:00:00Z',title:'Rust async runtime migration'},
    {externalId:'t3_z4',publishedAt:'2026-01-02T04:00:00Z',title:'Rust async runtime guide'},
  ]);

  // Market Screener server-side sort='rising' ranks zzz_rising (+300%) above alpha_sub (+200%) even with limit=1
  const risingPage=await readCommunityDirectory(db.pool,db.actor,{summary:true,...range,sort:'rising',limit:1});
  assert.equal(risingPage.items[0].subreddit,'zzz_rising');
  assert.equal(risingPage.items[0].summary.previousPostCount,1);
  assert.equal(risingPage.items[0].summary.deltaPct,300);
  assert.ok((risingPage.items[0].summary.topTerms??[]).includes('rust'));

  const heatPage=await readCommunityDirectory(db.pool,db.actor,{summary:true,...range,sort:'heat',limit:2});
  const alphaDir=heatPage.items.find(x=>x.subreddit==='alpha_sub')!;
  assert.ok(alphaDir.summary.topDriver && alphaDir.summary.topDriver.scoreSharePct! > 70);

  // Community Report single-pass quantiles, outliers, author roles, reply age, excludeRootIds, and monitor reconciliation
  const bound=await bindExistingCommunity(db.pool,db.actor,'zzz_rising');
  const rep=await communityReport(db.pool,db.actor,'alpha_sub',range,{monitorId:bound.monitorId});
  assert.equal(rep.summary.postCount,3);
  assert.equal(rep.summary.medianScore,20);
  assert.equal(rep.summary.excludedTop1Score,30); // 130 - 100
  assert.equal(rep.summary.excludedTop3Score,0);
  assert.equal(rep.summary.postersOnly,2);
  assert.equal(rep.summary.commentersOnly,1);
  assert.equal(rep.summary.bothPostAndComment,1);
  assert.equal(rep.summary.returningAuthors,1);
  assert.equal(rep.summary.newThreadComments,1);
  assert.equal(rep.summary.oldThreadComments,1);
  assert.equal(rep.summary.unlocatedRootComments,1);
  assert.deepEqual(rep.summary.scopeReconciliation,{
    monitorId:bound.monitorId,
    intersectionPosts:0,
    monitorOnlyPosts:4,
    communityOnlyPosts:3,
  });

  // Excluding outlier root t3_alpha1 removes both the 100-score post and its reply t1_alphac1
  const filteredRep=await communityReport(db.pool,db.actor,'alpha_sub',range,{excludeRootIds:'t3_alpha1'});
  assert.equal(filteredRep.summary.postCount,2);
  assert.equal(filteredRep.summary.commentCount,2);
  assert.equal(filteredRep.summary.medianScore,15);
});
