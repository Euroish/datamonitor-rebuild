import type { Pool, PoolClient } from 'pg';
import { isApifyProvider, providerCredentialVendor } from './provider-registry';
import type { ContentProvider } from '../../connectors/shared/content-provider.interface';
import type { Actor } from '../../../packages/contracts/src/access';
import { fail } from '../../shared/errors';
import { audit } from './sql';

// An operator override belongs to an exact, already authorized plan. Editing
// the plan or issuing a new approval restores normal monetary ceilings.
export const uncappedMonitorKeys = (process.env.SOURCE_UNCAPPED_MONITORS ?? "").split(",").filter(Boolean);
export function uncappedMonitor(id: string, revision: number, keys = uncappedMonitorKeys) {
  return keys.includes(`${id}@${revision}`);
}

export type SpendWindow = { accountRemaining: string; pendingReserved: string; unit: string; fixed: string; resource: string };
type Quote = { account: string; unit: string; maximum: string; batchId?: string; actorChargeMaximum?: string };
export async function purchaseAdmission(db: Pool | PoolClient, provider: string, resources: number, options: {
  starts?: number; quoteNewBatch?: boolean; lock?: boolean; sourceId?: string; jobId?: string; batchId?: string | null; providers?: readonly ContentProvider[];
  uncappedSchedule?: boolean;
} = {}): Promise<{ quote: Quote | null; blocker: string | null; spend?: SpendWindow }> {
  const account = providerCredentialVendor(provider, options.providers);
  if (!account) return { quote: null, blocker: options.batchId ? 'Purchase batch requires a billable provider' : null };
  if (options.sourceId && (await db.query(`SELECT 1 FROM source_collection_job
    WHERE collection_source_id=$1 AND ($2::uuid IS NULL OR id<>$2)
      AND provider_state->>'phase' IN ('starting','unknown') LIMIT 1`, [options.sourceId, options.jobId ?? null])).rowCount) {
    return { quote: null, blocker: 'Source has an unresolved paid request; reconcile the original receipt' };
  }
  // Preview uses the same price and spend calculation without taking locks or reserving spend.
  // Dispatch locks the account before reading utilization in a second statement.
  const { rows: [price] } = await db.query<{ unit: string; maximum: string; daily_limit: string; actor_charge_maximum: string | null; batch_only: boolean; fixed: string; resource: string }>(`SELECT a.unit,a.daily_limit,p.batch_only,p.fixed_upper AS fixed,p.resource_upper AS resource,
    (p.fixed_upper*$4::int+p.resource_upper*$3::int) maximum,
    NULLIF((p.fixed_upper-p.platform_overhead_upper)*$4::int+p.resource_upper*$3::int,0) actor_charge_maximum
    FROM source_billing_price p JOIN source_billing_account a USING(account)
    WHERE p.provider=$1 AND a.account=$2${options.lock ? ' FOR UPDATE OF a FOR SHARE OF p' : ''}`,
  [provider, account, resources, options.starts ?? 1]);
  if (!price) return { quote: null, blocker: `Provider ${provider} requires an approved tariff and account spend budget` };
  if (price.batch_only && !options.batchId && !options.quoteNewBatch) return { quote: null, blocker: `Provider ${provider} requires an approved purchase batch` };
  const { rows: [budget] } = await db.query(`SELECT COALESCE(sum(COALESCE(actual,reserved)),0)+$2::numeric <= $3::numeric available,
      GREATEST(0,$3::numeric-COALESCE(sum(COALESCE(actual,reserved)),0))::text AS remaining,
      COALESCE(sum(reserved) FILTER (WHERE actual IS NULL),0)::text AS pending
    FROM source_purchase_receipt WHERE account=$1 AND (actual IS NULL OR day=(now() AT TIME ZONE 'UTC')::date)`, [account, price.maximum, price.daily_limit]);
  const spend = { accountRemaining: budget.remaining, pendingReserved: budget.pending, unit: price.unit, fixed: price.fixed, resource: price.resource };
  if (!budget.available && !options.uncappedSchedule) return { quote: null, spend, blocker: `Provider ${provider} account spend budget is exhausted (including unsettled reservations)` };
  const quote: Quote = { account, unit: price.unit, maximum: price.maximum };
  if (options.batchId || options.quoteNewBatch) {
    if (!isApifyProvider(provider, options.providers) || price.unit !== 'USD' || !price.actor_charge_maximum) {
      return { quote: null, blocker: 'Purchase batch requires an Apify USD tariff with a platform fee allowance and positive Actor cap' };
    }
    if (!options.batchId) return { quote: { ...quote, actorChargeMaximum: price.actor_charge_maximum }, blocker: null, spend };
    const { rows: [batch] } = await db.query<{ limit_usd: string }>(`SELECT limit_usd FROM source_purchase_batch
      WHERE id=$1 AND provider=$2${options.lock ? ' FOR UPDATE' : ''}`, [options.batchId, provider]);
    if (!batch) return { quote: null, blocker: 'Purchase batch does not authorize this provider' };
    // No day predicate: settled spend and unresolved reservations survive midnight.
    const { rows: [remaining] } = await db.query<{ available: boolean }>(`SELECT
      COALESCE(sum(COALESCE(actual,reserved)),0)+$2::numeric <= $3::numeric available
      FROM source_purchase_receipt WHERE purchase_batch_id=$1`, [options.batchId, price.maximum, batch.limit_usd]);
    if (!remaining.available && !options.uncappedSchedule) return { quote: null, blocker: 'Purchase batch lifetime spend budget is exhausted (including unsettled reservations)' };
    quote.batchId = options.batchId;
    quote.actorChargeMaximum = price.actor_charge_maximum;
  }
  return { quote, blocker: null, spend };
}

export async function authorizeMonitorPurchase(client: PoolClient, actor: Actor, monitorId: string, maximumUsd: string, providers: readonly ContentProvider[]) {
  if (actor.clientKind !== 'browser' || actor.role === 'viewer') fail(403, 'Administrator browser approval required');
  const admission=await purchaseAdmission(client,'kaix',51,{quoteNewBatch:true,lock:true,providers});
  if(admission.blocker) fail(409,admission.blocker);
  await client.query('SELECT id FROM source_purchase_batch WHERE id=$1 FOR UPDATE',[monitorId]);
  const { rows: [valid] } = await client.query<{ ok: boolean }>(`SELECT $2::numeric>0 AND
    COALESCE(sum(COALESCE(actual,reserved)),0)<=$2::numeric AS ok
    FROM source_purchase_receipt WHERE purchase_batch_id=$1`, [monitorId, maximumUsd]);
  if (!valid.ok) fail(422, 'Purchase ceiling must be positive and cover lifetime settled and reserved spend');
  await client.query(`INSERT INTO source_purchase_batch(id,provider,limit_usd) VALUES($1,'kaix',$2)
    ON CONFLICT(id) DO UPDATE SET limit_usd=EXCLUDED.limit_usd`, [monitorId, maximumUsd]);
  await audit(client, actor, 'monitor.authorize_scheduled_purchase', monitorId);
  return monitorId;
}

export async function recordPurchase(db: PoolClient, dispatchId: string, jobId: string, provider: string, quote: Quote) {
  await db.query(`INSERT INTO source_purchase_receipt(dispatch_id,job_id,provider,account,unit,day,estimated,reserved,purchase_batch_id)
    VALUES($1,$2,$3,$4,$5,(now() AT TIME ZONE 'UTC')::date,$6,$6,$7)`, [dispatchId,jobId,provider,quote.account,quote.unit,quote.maximum,quote.batchId ?? null]);
}
