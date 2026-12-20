import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Pool } from 'pg';
import type { Actor } from '../../packages/contracts/src/access';
import { contentVisibility, createSnapshotBatch } from '../../src/modules/collection/index';
import { commitContentBatch, prepareContentBatch, readContentRevision } from '../../src/modules/content/index';
import { contentFacets, createFacetReader } from '../../src/modules/content/facets';
import { transaction } from '../../src/storage/db';
import { batchItem } from '../helpers/content-batch-fixtures';
import { testDatabase } from '../helpers/database';

const range={from:'2025-01-01T00:00:00.000Z',to:'2025-04-01T00:00:00.000Z'};

async function fixture(){
  const db=await testDatabase();
  const userId=randomUUID(),otherId=randomUUID(),sourceId=randomUUID(),otherSource=randomUUID();
  await db.pool.query(`INSERT INTO app_user(id,email,role,status) VALUES
    ($1,'facets-batch@test.local','viewer','active'),($2,'other-facets@test.local','viewer','active')`,[userId,otherId]);
  const actor:Actor={userId,sessionId:randomUUID(),email:'facets-batch@test.local',role:'viewer',clientKind:'browser',scopes:['read'],allowedSourceIds:null};
  const platformId=(await db.pool.query("SELECT id FROM source WHERE code='reddit'")).rows[0].id as string;
  await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,state,created_at,updated_at)
    SELECT sid,$2,'kaix','facet batch',jsonb_build_object('type','search','query',sid::text),'post','push','active',now(),now()
    FROM unnest($1::uuid[]) sid`,[[sourceId,otherSource],platformId]);
  const metadata=(id:string)=>({id,platformId,platform:'reddit' as const,provider:'kaix',contentKinds:['post','comment'] as const});
  const make=(id:string,overrides:Parameters<typeof batchItem>[1]={})=>batchItem(sourceId,{
    externalId:'t3_'+id,publishedAt:range.from,fetchedAt:'2025-01-03T00:00:00Z',title:'Battery discussion',text:'Battery evidence in this discussion',
    platformDetails:{platform:'reddit',community:'parenting',flair:null,nsfw:false},...overrides,
  });
  const root=make('facetsroot',{publishedAt:'2024-12-01T00:00:00Z'});
  const items=[make('facetsold',{publishedAt:'2024-04-01T00:00:00Z'}),make('facetsnew'),
    ...[1,2].map(i=>make('facetsreply'+i,{kind:'comment',externalId:'t1_facetsreply'+i,title:null,publishedAt:'2025-01-02T00:00:00Z',
      references:[{kind:'post',relation:'thread_root',externalId:root.externalId}]})),
    make('facetsdeleted',{availability:'deleted'}),make('facetsboundary',{publishedAt:range.to}),make('facetsundated',{publishedAt:null})];
  let batchId='';
  await transaction(db.pool,async client=>{
    await commitContentBatch(client,metadata(sourceId),prepareContentBatch([root,...items]),'2025-01-03T00:00:00Z');
    batchId=(await createSnapshotBatch(client,{sourceId,userId,contentIds:items.map(item=>item.id),label:'365-day batch',visibility:'private'})).batchId;
    const post=items[1],at='2025-01-04T00:00:00Z';
    await commitContentBatch(client,metadata(otherSource),prepareContentBatch([{...post,fetchedAt:at,
      observation:{...post.observation,sourceId:otherSource,fetchedAt:at,evidenceKey:'other-discovery'}}]),at);
  });
  const query={...range,batchIds:[batchId],timeBasis:'published' as const,availableOnly:true,bucket:'day' as const};
  return {...db,actor,otherId,sourceId,otherSource,metadata,make,items,batchId,query};
}

function observe(pool:Pool){
  const statements:{sql:string;values:unknown[]}[]=[];
  const observed=new Proxy(pool,{get(target,key){
    if(key==='query')return (...args:unknown[])=>{
      if(typeof args[0]==='string')statements.push({sql:args[0],values:args[1] as unknown[]});
      return Reflect.apply(target.query,target,args);
    };
    const value:unknown=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
  }}) as Pool;
  return {pool:observed,statements};
}

test('single-batch facets retain exact windows, discovery ACL, search and thread anchors',async t=>{
  const db=await fixture();t.after(db.close);
  const read=(actor=db.actor,query=db.query)=>contentFacets(db.pool,actor,query,undefined,contentVisibility);
  const selected=await read();
  assert.equal(selected.count,3);assert.equal(selected.matchedContentCount,3);
  assert.deepEqual(selected.timeline.map(point=>[point.bucket,point.count]),[
    ['2025-01-01T00:00:00.000Z',1],['2025-01-02T00:00:00.000Z',2],
  ]);
  const ordinary=await read(db.actor,{...db.query,batchIds:[db.batchId,db.batchId]});
  assert.deepEqual(selected,ordinary);
  const threaded=await contentFacets(db.pool,db.actor,{...db.query,threadAware:true,query:'battery',bucket:'6h'},undefined,contentVisibility);
  assert.equal(threaded.count,2);assert.equal(threaded.matchedContentCount,3);
  assert.deepEqual(threaded,await contentFacets(db.pool,db.actor,{
    ...db.query,batchIds:[db.batchId,db.batchId],threadAware:true,query:'battery',bucket:'6h',
  },undefined,contentVisibility));
  assert.equal((await read({...db.actor,role:'admin'})).count,3);
  assert.equal((await read({...db.actor,userId:db.otherId})).count,0);
  // The same canonical post was also discovered by otherSource. Its discovery
  // cannot satisfy a batch belonging to sourceId.
  assert.equal((await read({...db.actor,clientKind:'machine',allowedSourceIds:[db.otherSource]})).count,0);
  await db.pool.query('UPDATE collection_batch SET discarded_at=now() WHERE id=$1',[db.batchId]);
  assert.equal((await read({...db.actor,role:'admin'})).count,0);
});

test('single-batch facets bound content PK lookups to batch membership instead of scanning unrelated time-range content',async t=>{
  const db=await fixture();t.after(db.close);
  const noise=Array.from({length:1000},(_,i)=>db.make('facetnoise'+i));
  await transaction(db.pool,client=>commitContentBatch(client,db.metadata(db.sourceId),prepareContentBatch(noise),'2025-01-03T00:00:00Z'));
  await db.pool.query('ANALYZE content; ANALYZE content_discovery; ANALYZE collection_batch; ANALYZE collection_batch_item');
  const observed=observe(db.pool);
  assert.equal((await contentFacets(observed.pool,{...db.actor,role:'admin'},db.query,undefined,contentVisibility)).count,3);
  assert.equal(observed.statements.length,1);
  const statement=observed.statements[0];
  type Plan={'Node Type':string;'Relation Name'?:string;'Actual Rows':number;'Actual Loops':number;'Rows Removed by Filter'?:number;Plans?:Plan[]};
  const {rows}=await db.pool.query<{'QUERY PLAN':{Plan:Plan}[]}>('EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) '+statement.sql,statement.values);
  const flatten=(plan:Plan):Plan[]=>[plan,...(plan.Plans??[]).flatMap(flatten)];
  const scans=flatten(rows[0]['QUERY PLAN'][0].Plan).filter(plan=>plan['Relation Name']==='content');
  const examined=scans.reduce((n,plan)=>n+(plan['Actual Rows']+(plan['Rows Removed by Filter']??0))*plan['Actual Loops'],0);
  assert.ok(examined<=db.items.length,`content access examined ${examined} rows for a ${db.items.length}-member batch`);
});

test('facet windows use the earliest authorized discovery, including undated content', async t => {
  const db = await fixture();
  t.after(db.close);
  const read = createFacetReader(db.pool, undefined, contentVisibility);
  const collected = {
    from: '2025-01-04T00:00:00Z', to: '2025-01-05T00:00:00Z', timeBasis: 'collected' as const,
    utcDays: '2025-01-04',
  };
  // One post has both Jan 3 and Jan 4 discoveries. Narrowing the machine's
  // source set changes its minimum, even for the same user and time range.
  assert.equal((await read(db.actor, collected)).count, 0);
  const machine = { ...db.actor, clientKind: 'machine' as const, allowedSourceIds: [db.otherSource] };
  assert.equal((await read(machine, collected)).count, 1);
  assert.equal((await read({ ...machine, allowedSourceIds: [db.sourceId] }, collected)).count, 0);
  const fallback = { ...range, availableOnly: true, timeBasis: 'published_at_or_first_seen' as const };
  const visible = await read(db.actor, fallback);
  assert.deepEqual(visible.timeline.map(point => point.count), [1, 2, 1]);
  const other = { ...db.actor, userId: db.otherId };
  assert.equal((await read(other, fallback)).count, 1);
  await db.pool.query("UPDATE collection_batch SET visibility='shared' WHERE id=$1", [db.batchId]);
  assert.equal((await read(other, fallback)).count, 4);
  await db.pool.query("UPDATE collection_batch SET visibility='private' WHERE id=$1", [db.batchId]);
  assert.equal((await read(other, fallback)).count, 1);
});

test("visibility revisions follow commit order across concurrent writers and ignore rollbacks", async t => {
  const db = await fixture();
  t.after(db.close);
  const before = await readContentRevision(db.pool);
  const middle = await transaction(db.pool, async first => {
    await first.query("UPDATE collection_batch SET visibility='shared' WHERE id=$1", [db.batchId]);
    assert.equal(await readContentRevision(db.pool), before);
    await transaction(db.pool, async second => {
      await second.query("SET LOCAL lock_timeout='1s'");
      await second.query("DELETE FROM content_discovery WHERE collection_source_id=$1", [db.otherSource]);
    });
    return readContentRevision(db.pool);
  });
  assert.notEqual(middle, before);
  const after = await readContentRevision(db.pool);
  assert.notEqual(after, middle);
  await assert.rejects(transaction(db.pool, async client => {
    await client.query("DELETE FROM collection_batch_item WHERE batch_id=$1", [db.batchId]);
    assert.notEqual(await readContentRevision(client), after);
    throw new Error("roll back withdrawal");
  }), /roll back withdrawal/);
  assert.equal(await readContentRevision(db.pool), after);
});
