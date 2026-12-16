import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {testDatabase} from '../helpers/database';
import {transaction} from '../../src/storage/db';
import {purchaseAdmission,recordPurchase} from '../../src/modules/collection/purchase-budget';

test('shared Apify funds admit one concurrent actor; missing settlement retains the reservation',async t=>{
  const db=await testDatabase();t.after(db.close);
  await db.pool.query("UPDATE source_billing_account SET daily_limit=1 WHERE account='apify'");
  const start=(name:string)=>transaction(db.pool,async c=>{
    const {quote}=await purchaseAdmission(c,name,10,{lock:true});if(!quote)return false;
    await recordPurchase(c,randomUUID(),randomUUID(),name,quote);return true;
  });
  assert.deepEqual((await Promise.all([start('kaix'),start('red_crawler')])).sort(),[false,true]);
  assert.equal(await start('kaix'),false);
  await db.pool.query("UPDATE source_purchase_receipt SET actual=0,settlement_reference='test-confirmed-rejection'");
  assert.equal(await start('red_crawler'),true);
});

test('a Kaix batch reserves platform overhead and counts settled spend across UTC days', async t => {
  const db = await testDatabase(); t.after(db.close);
  const batchId = randomUUID();
  await db.pool.query("INSERT INTO source_purchase_batch(id,provider,limit_usd) VALUES($1,'kaix',40)", [batchId]);
  const admit = () => transaction(db.pool, async client => {
    const outcome = await purchaseAdmission(client, 'kaix', 1, { lock: true, batchId });
    if (outcome.quote) await recordPurchase(client, randomUUID(), randomUUID(), 'kaix', outcome.quote);
    return outcome;
  });
  assert.match((await admit()).blocker ?? '', /platform fee allowance/);
  await db.pool.query("UPDATE source_billing_price SET fixed_upper=20,platform_overhead_upper=2,batch_only=true WHERE provider='kaix'");
  assert.match((await purchaseAdmission(db.pool, 'kaix', 1)).blocker ?? '', /requires an approved purchase batch/);
  assert.deepEqual((await admit()).quote, {
    account: 'apify', unit: 'USD', maximum: '20.000000', batchId, actorChargeMaximum: '18.000000',
  });
  await db.pool.query(`UPDATE source_purchase_receipt SET actual=20,settlement_reference='fixture',
    day=(now() AT TIME ZONE 'UTC')::date-1 WHERE purchase_batch_id=$1`, [batchId]);
  const outcomes = await Promise.all([admit(), admit()]);
  assert.equal(outcomes.filter(result => result.quote).length, 1);
  assert.match(outcomes.find(result => result.blocker)?.blocker ?? '', /lifetime spend budget is exhausted/);
});
