import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Pool } from 'pg';
import type { Actor } from '../../packages/contracts/src/access';
import { createSnapshotBatch } from '../../src/modules/collection/index';
import { commitContentBatch, prepareContentBatch } from '../../src/modules/content/index';
import { communityDirectoryWindow, readCommunityDirectory, readPrecomputedOverview, seedPrecomputedScopes } from '../../src/modules/intelligence/precomputed';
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
  const machine={...db.actor,clientKind:'machine' as const,allowedSourceIds:[shared.sourceId]};
  const restricted=await readCommunityDirectory(db.pool,machine,{...input,limit:100});
  assert.equal(restricted.items.length,1);assert.equal(restricted.items[0].summary.postCount,1);
  assert.equal(restricted.items[0].summary.representativePost!.id,shared.items[0].id);
  const fallback=await readCommunityDirectory(db.pool,machine,{summary:true,from:range.from,to:'2026-01-04T00:00:00Z',timeBasis:'published_at_or_first_seen'});
  assert.equal(fallback.items[0].summary.postCount,3); // Includes upper-boundary post and missing publication.
  await db.pool.query("UPDATE collection_batch SET visibility='private' WHERE collection_source_id=$1",[shared.sourceId]);
  assert.equal((await readCommunityDirectory(db.pool,machine,input)).items.length,0);
  assert.equal((await db.pool.query('SELECT count(*)::int n FROM source_collection_job')).rows[0].n,0);
  assert.throws(()=>communityDirectoryWindow({summary:true,from:range.from}),/from\/to/);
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
