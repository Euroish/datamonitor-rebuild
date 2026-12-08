import type { PoolClient } from 'pg';
import type { ProviderCredentialVendor } from '../../connectors/shared/content-provider.interface';

// The account lock serializes both actors using the same installed credential.
// Read utilization in a second statement so a waiter sees its predecessor's commit.
export async function quotePurchase(db:PoolClient,provider:string,account:ProviderCredentialVendor,resources:number){
  const {rows:[price]}=await db.query<{unit:string;maximum:string;daily_limit:string}>(`SELECT a.unit,a.daily_limit,(p.fixed_upper+p.resource_upper*$3::int) maximum
    FROM source_billing_price p JOIN source_billing_account a USING(account)
    WHERE p.provider=$1 AND a.account=$2 FOR UPDATE OF a FOR SHARE OF p`,[provider,account,resources]);
  if(!price)return null;
  const {rows:[budget]}=await db.query<{available:boolean}>(`SELECT COALESCE(sum(COALESCE(actual,reserved)),0)+$2::numeric <= $3::numeric available
    FROM source_purchase_receipt WHERE account=$1 AND (actual IS NULL OR day=(now() AT TIME ZONE 'UTC')::date)`,[account,price.maximum,price.daily_limit]);
  return budget.available?{account,unit:price.unit,maximum:price.maximum}:null;
}

export async function recordPurchase(db:PoolClient,dispatchId:string,jobId:string,provider:string,quote:NonNullable<Awaited<ReturnType<typeof quotePurchase>>>){
  await db.query(`INSERT INTO source_purchase_receipt(dispatch_id,job_id,provider,account,unit,day,estimated,reserved)
    VALUES($1,$2,$3,$4,$5,(now() AT TIME ZONE 'UTC')::date,$6,$6)`,[dispatchId,jobId,provider,quote.account,quote.unit,quote.maximum]);
}
