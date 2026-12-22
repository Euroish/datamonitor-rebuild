import type { Pool } from "pg";
import { createApifyFetch } from "../../connectors/apify/apify-fetch";
import { readBoundedJson } from "../../connectors/shared/bounded-json";

// A terminal Run can still be missing pay-per-event charges. Re-read only
// machine-settled receipts with a matching dispatch, never an unknown start.
export async function refreshApifySettlements(pool: Pool, env = process.env, fetchPage: typeof fetch = fetch) {
  if (env.SOURCE_NETWORK_ENABLED !== "true" || !env.APIFY_RELAY_ORIGIN?.trim()) return 0;
  const request = createApifyFetch(env, fetchPage);
  const { rows } = await pool.query<{ dispatch_id: string; run_id: string; settlement_reference: string }>(`
    SELECT r.dispatch_id, split_part(r.settlement_reference, ':', 3) run_id, r.settlement_reference
    FROM source_purchase_receipt r JOIN source_collection_job j ON j.id=r.job_id AND j.provider=r.provider
    WHERE r.day >= (now() AT TIME ZONE 'UTC')::date - 7 AND r.unit='USD' AND r.provider IN ('kaix','red_crawler')
      AND r.actual IS NOT NULL AND r.settlement_reference ~ '^apify:run:[A-Za-z0-9]{1,64}:usageTotalUsd$'
      AND j.finished_at < now() - interval '10 minutes' AND j.status IN ('succeeded','failed','cancelled')
      AND (j.provider_state @> jsonb_build_object('runId',split_part(r.settlement_reference,':',3),'dispatchId',r.dispatch_id)
        OR j.provider_state->'completedRuns' @> jsonb_build_array(jsonb_build_object(
          'runId',split_part(r.settlement_reference,':',3),'dispatchId',r.dispatch_id)))
    ORDER BY r.day DESC, random() LIMIT 24`);
  const deadline = AbortSignal.timeout(30_000);
  let checked = 0;
  for (const row of rows) {
    if (deadline.aborted) break;
    const response = await request(`https://api.apify.com/v2/actor-runs/${row.run_id}`, {
      method: "GET", signal: AbortSignal.any([deadline, AbortSignal.timeout(8_000)]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404) continue;
      throw new Error(`Apify usage refresh HTTP ${response.status}`);
    }
    const body = await readBoundedJson(response, 1024 * 1024, "Apify usage") as { data?: Record<string, unknown> };
    const run = body?.data;
    if (!run || run.id !== row.run_id || !["SUCCEEDED","FAILED","ABORTED","TIMED-OUT"].includes(String(run.status))) continue;
    const usd = run.usageTotalUsd;
    if (typeof usd !== "number" || !Number.isFinite(usd) || usd < 0) continue;
    const result = await pool.query(`UPDATE source_purchase_receipt
      SET actual=ROUND($3::numeric,6), settlement_reference=settlement_reference || ':rechecked'
      WHERE dispatch_id=$1 AND settlement_reference=$2 AND actual IS NOT NULL`,
    [row.dispatch_id, row.settlement_reference, usd]);
    checked += result.rowCount ?? 0;
  }
  return checked;
}
