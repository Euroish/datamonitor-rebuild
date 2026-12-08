import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {testDatabase} from '../helpers/database';
import {transaction} from '../../src/storage/db';
import {quotePurchase,recordPurchase} from '../../src/modules/collection/purchase-budget';

test('shared Apify funds admit one concurrent actor; missing settlement retains the reservation',async t=>{
  const db=await testDatabase();t.after(db.close);
  await db.pool.query("UPDATE source_billing_account SET daily_limit=1 WHERE account='apify'");
  const start=(name:string)=>transaction(db.pool,async c=>{
    const quote=await quotePurchase(c,name,'apify',10);if(!quote)return false;
    await recordPurchase(c,randomUUID(),randomUUID(),name,quote);return true;
  });
  assert.deepEqual((await Promise.all([start('kaix'),start('red_crawler')])).sort(),[false,true]);
  assert.equal(await start('kaix'),false);
  await db.pool.query("UPDATE source_purchase_receipt SET actual=0,settlement_reference='test-confirmed-rejection'");
  assert.equal(await start('red_crawler'),true);
});
