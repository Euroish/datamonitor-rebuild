import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import test from 'node:test';
import { buildApp } from '../../apps/api/src/app';
import { bootstrapOwner, createSession } from '../../src/modules/access/sql';
import { KaixContentConnector } from '../../src/connectors/reddit/kaix-content.connector';
import { twitterApis } from '../../src/connectors/x/twitterapis';
import type { ContentProvider } from '../../src/connectors/shared/content-provider.interface';
import { workOnce } from '../../src/modules/collection/dispatch';
import { testDatabase } from '../helpers/database';

const origin='http://preparation.test';
const secret='on-demand-preparation-fixture-secret';
const path='/v1/research/collection-plans/';
const range={from:'2026-01-01T00:00:00.000Z',to:'2026-01-03T00:00:00.000Z',limit:10};

async function fixture(providers:ContentProvider[]){
  const db=await testDatabase();
  await bootstrapOwner(db.pool,'fixture-password-123','preparation@test.local');
  const userId=(await db.pool.query("SELECT id FROM app_user WHERE role='owner'")).rows[0].id as string;
  await db.pool.query(`UPDATE source_provider_budget SET enabled=true,daily_requests=100,monthly_requests=500,daily_resources=NULL,monthly_resources=NULL
    WHERE provider IN ('kaix','twitterapis');
    UPDATE source_billing_price SET fixed_upper=1.25,platform_overhead_upper=0.25,batch_only=true WHERE provider='kaix'`);
  const app=await buildApp({pool:db.pool,origin,sessionSecret:secret,secureCookies:false,providers});
  const browser=async(id=userId,sourceIds:string[]|null=null)=>{
    const session=await createSession(db.pool,id,'browser',[],sourceIds,1);
    return {origin,cookie:`app_session=${session.token}.${createHmac('sha256',secret).update(session.token).digest('hex')}`};
  };
  return {...db,app,userId,browser,headers:await browser()};
}

test('staff can quote an unregistered Kaix target, explicitly prepare once, then approve a signed private purchase',async t=>{
  const starts:Record<string,unknown>[]=[];
  const kaix=new KaixContentConnector({networkEnabled:true,apiToken:'synthetic-fixture'},async (_url,init)=>{
    if(init?.method!=='POST')return Response.json([]);
    starts.push(JSON.parse(String(init.body)));
    return Response.json({data:{id:'preparedRun',defaultDatasetId:'preparedData',status:'SUCCEEDED'}});
  });
  const db=await fixture([kaix]);t.after(async()=>{await db.app.close();await db.close();});
  const post=(action:string,payload:Record<string,unknown>,key?:string)=>db.app.inject({method:'POST',url:path+action,
    headers:{...db.headers,...(key?{'idempotency-key':key}:{})},payload});
  const plan={...range,platform:'reddit',targetType:'search',targetValue:'unregistered novel tools'};
  const initial=await post('preview',plan);assert.equal(initial.statusCode,200,initial.body);
  assert.deepEqual(initial.json().purchase,{unit:'USD',maximum:'1.250000'});
  assert.equal(initial.json().estimate.requests,1);assert.equal(initial.json().requiresPreparation,true);
  assert.equal(initial.json().executable,false);assert.deepEqual(initial.json().blockers,[]);
  assert.deepEqual(initial.json().restrictions,[]);assert.equal(initial.json().quoteId,undefined);
  const large=(await post('preview',{...plan,limit:300})).json();
  assert.equal(large.estimate.requests,3);assert.equal(large.purchase.maximum,'3.750000');
  const community={platform:'reddit',targetType:'community',targetValue:'r/NewCommunity'};
  const communityQuote=(await post('preview',{...range,...community})).json();
  assert.equal(communityQuote.requiresPreparation,true);assert.equal(communityQuote.purchase.maximum,'1.250000');
  assert.equal((await db.pool.query('SELECT id FROM collection_source')).rowCount,0);
  assert.equal((await db.pool.query('SELECT id FROM source_collection_job')).rowCount,0);assert.equal(starts.length,0);
  await db.pool.query("UPDATE source_provider_budget SET daily_requests=1 WHERE provider='kaix'");
  const blocked=(await post('preview',{...plan,limit:300})).json();
  assert.ok(blocked.blockers.some((message:string)=>message.includes('channel')));
  assert.equal(blocked.requiresPreparation,true);assert.equal(blocked.purchase.maximum,'3.750000');
  await db.pool.query("UPDATE source_provider_budget SET daily_requests=100 WHERE provider='kaix'");
  const target={platform:plan.platform,targetType:plan.targetType,targetValue:plan.targetValue};
  const [a,b]=await Promise.all([post('prepare-source',target),post('prepare-source',target)]);
  assert.equal(a.statusCode,200,a.body);assert.equal(b.statusCode,200,b.body);assert.deepEqual(a.json(),b.json());
  const {sourceId,sourceRevision}=a.json();
  const preparedCommunity=await post('prepare-source',community);assert.equal(preparedCommunity.statusCode,200,preparedCommunity.body);
  assert.equal((await post('prepare-source',{...community,targetValue:'newcommunity'})).json().sourceId,preparedCommunity.json().sourceId);
  assert.equal((await db.pool.query('SELECT id FROM collection_source')).rowCount,2);
  const source=(await db.pool.query('SELECT schedule,feed_lane,next_due_at FROM collection_source WHERE id=$1',[sourceId])).rows[0];
  assert.equal(source.schedule.enabled,false);assert.equal(source.feed_lane,'monitor_only');assert.equal(source.next_due_at,null);
  const quote=(await post('preview',{...range,sourceId})).json();
  assert.equal(quote.executable,true);assert.equal(quote.estimate.requests,initial.json().estimate.requests);
  assert.equal(quote.purchase.maximum,initial.json().purchase.maximum);assert.equal(quote.purchase.approval,'once');
  assert.equal(quote.matchedSource.target.query,plan.targetValue);assert.ok(quote.quoteId);
  const purchase={...range,sourceId,sourceRevision,quoteId:quote.quoteId,maximumUsd:quote.purchase.maximum};
  assert.equal((await post('approve-once',{...purchase,limit:11},randomUUID())).statusCode,409);
  const key=randomUUID();const [first,repeated]=await Promise.all([post('approve-once',purchase,key),post('approve-once',purchase,key)]);
  assert.equal(first.statusCode,200,first.body);assert.equal(repeated.statusCode,200,repeated.body);
  assert.equal(first.json().jobId,repeated.json().jobId);
  assert.equal((await db.pool.query('SELECT id FROM source_purchase_batch')).rowCount,1);
  assert.equal(starts.length,0);assert.equal(await workOnce(db.pool,[kaix]),true);assert.equal(starts.length,1);
  const job=(await db.pool.query('SELECT request_json,purchase_batch_id FROM source_collection_job WHERE id=$1',[first.json().jobId])).rows[0];
  assert.equal(job.request_json.projectVisibility,'private');assert.equal(job.purchase_batch_id,first.json().jobId);
  await db.pool.query(`UPDATE source_collection_job SET status='failed',provider_state='{"phase":"unknown"}' WHERE id=$1`,[first.json().jobId]);
  await db.pool.query('UPDATE collection_source SET automatic_collection_blocked=true WHERE id=$1',[sourceId]);
  const unresolved=(await post('preview',{...range,sourceId})).json();
  assert.equal(unresolved.executable,false);assert.ok(unresolved.restrictions.includes('charge_unresolved'));
  assert.ok(unresolved.blockersByStage.some((b: {code: string; nextAction: string}) =>
    b.code === "charge_unresolved" && b.nextAction === "reconcile"));
  assert.equal((await post('approve-once',purchase,randomUUID())).statusCode,409);
  assert.equal((await post('approve-once',purchase,key)).json().jobId,first.json().jobId);
  assert.equal(starts.length,1);
});

test('preparation enforces staff browser/source scope and preserves paused sources',async t=>{
  const kaix=new KaixContentConnector({networkEnabled:true,apiToken:'synthetic-fixture'});
  const db=await fixture([kaix]);t.after(async()=>{await db.app.close();await db.close();});
  const target={platform:'reddit',targetType:'community',targetValue:'r/ProtectedCommunity'};
  const prepare=(headers:Record<string,string>,payload:Record<string,unknown>=target)=>db.app.inject({method:'POST',url:path+'prepare-source',headers,payload});
  const viewerId=randomUUID();await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'viewer@preparation.test','viewer','active')",[viewerId]);
  assert.equal((await prepare(await db.browser(viewerId))).statusCode,403);
  const machine=await createSession(db.pool,db.userId,'machine',['collect'],null,1);
  assert.equal((await prepare({origin,authorization:'Bearer '+machine.token})).statusCode,403);
  assert.equal((await prepare(await db.browser(db.userId,[]))).statusCode,403);
  assert.equal((await prepare(db.headers,{...target,targetValue:'   '})).statusCode,422);
  assert.equal((await db.pool.query('SELECT id FROM collection_source')).rowCount,0);
  const prepared=await prepare(db.headers);assert.equal(prepared.statusCode,200,prepared.body);
  await db.pool.query("UPDATE collection_source SET state='paused' WHERE id=$1",[prepared.json().sourceId]);
  assert.equal((await prepare(db.headers)).statusCode,409);
  assert.equal((await db.pool.query('SELECT id FROM collection_source')).rowCount,1);
  assert.equal((await db.pool.query('SELECT id FROM source_collection_job')).rowCount,0);
});

test('unmatched X search already previews and collects on demand with private results and idempotency',async t=>{
  const calls:URL[]=[];
  const x=twitterApis({SOURCE_NETWORK_ENABLED:'true',TWITTERAPIS_API_KEY:'synthetic-fixture'},async url=>{
    calls.push(new URL(String(url)));
    return Response.json({tweets:[{id:'202601020000000001',text:'Novel tools discussion',created_at:'2026-01-02T12:00:00Z'}],has_more:false});
  });
  const db=await fixture([x]);t.after(async()=>{await db.app.close();await db.close();});
  const plan={...range,platform:'x',targetType:'search',targetValue:'novel tools'};
  const preview=await db.app.inject({method:'POST',url:path+'preview',headers:db.headers,payload:plan});
  assert.equal(preview.statusCode,200,preview.body);assert.equal(preview.json().executable,true);
  assert.equal(preview.json().requiresPreparation,false);assert.equal(preview.json().estimate.requests,1);
  assert.equal((await db.pool.query('SELECT id FROM collection_source')).rowCount,0);assert.equal(calls.length,0);
  const key=randomUUID();
  const collect=()=>db.app.inject({method:'POST',url:path+'collect',headers:{...db.headers,'idempotency-key':key},payload:plan});
  const accepted=await collect();assert.equal(accepted.statusCode,200,accepted.body);
  assert.equal((await collect()).json().jobId,accepted.json().jobId);assert.equal(calls.length,0);
  assert.equal(await workOnce(db.pool,[x]),true);assert.equal(calls.length,1);
  assert.ok(calls[0].searchParams.get('query')!.includes('novel tools'));
  const {rows}=await db.pool.query('SELECT visibility,item_count FROM collection_batch WHERE job_id=$1',[accepted.json().jobId]);
  assert.deepEqual(rows,[{visibility:'private',item_count:1}]);
});
