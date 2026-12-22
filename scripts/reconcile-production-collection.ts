import { createPool, transaction } from "../src/storage/db";

type UnsettledApifyRow = {
  dispatch_id: string;
  job_id: string;
  provider: string;
  reserved: string;
  status: string;
  provider_run_id: string | null;
  provider_state: Record<string, unknown> | null;
};

type ApifyRunData = {
  id: string;
  status: string;
  usageTotalUsd?: number;
};

const TERMINAL_APIFY_STATUSES = new Set(["SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT"]);

function extractRunIdForDispatch(row: UnsettledApifyRow): string | null {
  const state = row.provider_state ?? {};
  if (state.dispatchId === row.dispatch_id && typeof state.runId === "string" && /^[A-Za-z0-9]{1,64}$/.test(state.runId)) {
    return state.runId;
  }
  const completed = Array.isArray(state.completedRuns) ? state.completedRuns : [];
  for (const entry of completed) {
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      const rec = entry as Record<string, unknown>;
      if (rec.dispatchId === row.dispatch_id && typeof rec.runId === "string" && /^[A-Za-z0-9]{1,64}$/.test(rec.runId)) {
        return rec.runId;
      }
    }
  }
  if (completed.length === 0 && typeof row.provider_run_id === "string" && /^[A-Za-z0-9]{1,64}$/.test(row.provider_run_id)) {
    return row.provider_run_id;
  }
  return null;
}

async function fetchApifyRunViaRelay(relayOrigin: string, runId: string): Promise<ApifyRunData | null> {
  const url = new URL(`/v2/actor-runs/${encodeURIComponent(runId)}`, relayOrigin);
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  const envelope = (await response.json()) as { data?: Record<string, unknown> };
  const data = envelope?.data;
  if (!data || typeof data.id !== "string" || typeof data.status !== "string") return null;
  const usage = typeof data.usageTotalUsd === "number" && Number.isFinite(data.usageTotalUsd) && data.usageTotalUsd >= 0
    ? data.usageTotalUsd
    : undefined;
  return { id: data.id, status: data.status, ...(usage !== undefined ? { usageTotalUsd: usage } : {}) };
}

async function main() {
  const apply = process.argv.includes("--apply");
  const relayOrigin = process.env.APIFY_RELAY_ORIGIN?.trim() || "";
  const pool = createPool(undefined, 2, "control");

  try {
    const { rows: apifyCandidates } = await pool.query<UnsettledApifyRow>(
      `SELECT r.dispatch_id, r.job_id, r.provider, r.reserved::text, j.status, j.provider_run_id, j.provider_state
       FROM source_purchase_receipt r
       JOIN source_collection_job j ON j.id = r.job_id
       WHERE r.actual IS NULL AND r.unit = 'USD' AND r.provider IN ('kaix', 'red_crawler')
         AND (j.lease_until IS NULL OR j.lease_until <= now())
       ORDER BY r.day, r.dispatch_id`,
    );

    const apifySettlements: Array<{ dispatchId: string; runId: string; actualUsd: number; reservedUsd: number }> = [];
    if (relayOrigin) {
      for (const row of apifyCandidates) {
        const runId = extractRunIdForDispatch(row);
        if (!runId) continue;
        const remote = await fetchApifyRunViaRelay(relayOrigin, runId);
        if (!remote || remote.id !== runId || !TERMINAL_APIFY_STATUSES.has(remote.status) || remote.usageTotalUsd === undefined) continue;
        const reservedUsd = Number(row.reserved);
        const actualUsd = Number(remote.usageTotalUsd.toFixed(6));
        apifySettlements.push({ dispatchId: row.dispatch_id, runId, actualUsd, reservedUsd });
      }
    }

    const report = await transaction(pool, async (client) => {
      let apifySettledCount = 0;
      let apifyReleasedUsd = 0;

      if (apply) {
        for (const item of apifySettlements) {
          const updated = await client.query(
            `UPDATE source_purchase_receipt
             SET actual = ROUND($2::numeric, 6),
                 settlement_reference = $3
             WHERE dispatch_id = $1 AND unit = 'USD' AND actual IS NULL`,
            [item.dispatchId, item.actualUsd, `apify:run:${item.runId}:usageTotalUsd`],
          );
          if (updated.rowCount) {
            apifySettledCount++;
            apifyReleasedUsd += Math.max(0, item.reservedUsd - item.actualUsd);
          }
        }
      } else {
        apifySettledCount = apifySettlements.length;
        apifyReleasedUsd = apifySettlements.reduce((sum, s) => sum + Math.max(0, s.reservedUsd - s.actualUsd), 0);
      }

      const { rows: xUnsettled } = await client.query<{
        dispatch_id: string;
        job_id: string;
        status: string;
        pages_committed: number;
        request_count: number;
        is_gateway_err: boolean;
        is_failed_dispatch: boolean;
      }>(
        `SELECT r.dispatch_id, r.job_id, j.status, j.pages_committed, j.request_count,
                (COALESCE(j.error, '') ~ '^TwitterAPIs returned HTTP (429|502|503)$') AS is_gateway_err,
                (j.provider_state->>'dispatchId' = r.dispatch_id::text AND j.status = 'failed') AS is_failed_dispatch
         FROM source_purchase_receipt r
         JOIN source_collection_job j ON j.id = r.job_id
         WHERE r.provider = 'twitterapis' AND r.unit = 'USD' AND r.actual IS NULL
           AND (j.lease_until IS NULL OR j.lease_until <= now())`,
      );

      const xZeroIds = xUnsettled.filter((r) => r.is_gateway_err && r.is_failed_dispatch).map((r) => r.dispatch_id);
      // A timeout without an HTTP receipt is neither a confirmed rejection nor a successful page.
      const xChargedIds = xUnsettled.filter((r) => r.status === "succeeded" && r.request_count === 1 && r.pages_committed === 1).map((r) => r.dispatch_id);

      if (apply && xZeroIds.length) {
        await client.query(
          `UPDATE source_purchase_receipt
           SET actual = 0, settlement_reference = 'reconciled-prestart-http-gateway'
           WHERE dispatch_id = ANY($1::uuid[]) AND actual IS NULL`,
          [xZeroIds],
        );
      }
      if (apply && xChargedIds.length) {
        await client.query(
          `UPDATE source_purchase_receipt
           SET actual = reserved, settlement_reference = 'http-200-fixed-tariff'
           WHERE dispatch_id = ANY($1::uuid[]) AND actual IS NULL`,
          [xChargedIds],
        );
      }

      const { rows: gatewayUnknownJobs } = await client.query<{ id: string }>(
        `SELECT id FROM source_collection_job
         WHERE provider = 'twitterapis' AND status = 'failed'
           AND provider_state->>'phase' IN ('starting', 'unknown')
           AND COALESCE(error, '') ~ '^TwitterAPIs returned HTTP (429|502|503)$'
           AND (lease_until IS NULL OR lease_until <= now())`,
      );
      if (apply && gatewayUnknownJobs.length) {
        await client.query(
          `UPDATE source_collection_job
           SET provider_state = provider_state || jsonb_build_object('phase', 'resolved', 'resolution', 'gateway_prestart_reconciled', 'resolvedAt', now())
           WHERE id = ANY($1::uuid[])`,
          [gatewayUnknownJobs.map((r) => r.id)],
        );
      }

      const { rows: stuckReadingJobs } = await client.query<{ id: string; provider_run_id: string }>(
        `SELECT id, provider_run_id FROM source_collection_job
         WHERE provider = 'kaix' AND status = 'failed'
           AND provider_state->>'phase' = 'reading'
           AND provider_run_id IS NOT NULL
           AND COALESCE(error, '') ~ 'CPU work timed out'
           AND (lease_until IS NULL OR lease_until <= now())`,
      );
      if (apply && stuckReadingJobs.length) {
        await client.query(
          `UPDATE source_collection_job
           SET status = 'queued', next_run_at = now(), finished_at = NULL, error = NULL,
               provider_state = provider_state - 'readRetries'
           WHERE id = ANY($1::uuid[])`,
          [stuckReadingJobs.map((r) => r.id)],
        );
      }

      const { rows: unblockableSources } = await client.query<{ id: string }>(
        `SELECT cs.id FROM collection_source cs
         WHERE cs.automatic_collection_blocked = TRUE
           AND NOT EXISTS (
             SELECT 1 FROM source_collection_job j
             WHERE j.collection_source_id = cs.id
               AND j.provider_state->>'phase' IN ('starting', 'unknown')
               AND NOT (
                 $1::boolean AND j.provider = 'twitterapis' AND j.status = 'failed'
                 AND COALESCE(j.error, '') ~ '^TwitterAPIs returned HTTP (429|502|503)$'
               )
           )`,
        [!apply],
      );
      if (apply && unblockableSources.length) {
        await client.query(
          `UPDATE collection_source SET automatic_collection_blocked = FALSE
           WHERE id = ANY($1::uuid[])
             AND NOT EXISTS (
               SELECT 1 FROM source_collection_job j
               WHERE j.collection_source_id = collection_source.id
                 AND j.provider_state->>'phase' IN ('starting', 'unknown')
             )`,
          [unblockableSources.map((r) => r.id)],
        );
      }

      const { rows: staleHeartbeats } = await client.query<{ id: string }>(
        `SELECT id FROM source_worker_heartbeat
         WHERE id <> 'unified-collection' AND last_heartbeat_at < now() - interval '7 days'`,
      );
      if (apply && staleHeartbeats.length) {
        await client.query(
          `DELETE FROM source_worker_heartbeat WHERE id = ANY($1::text[])`,
          [staleHeartbeats.map((r) => r.id)],
        );
      }

      return {
        dryRun: !apply,
        relayConfigured: Boolean(relayOrigin),
        apifyCandidatesChecked: apifyCandidates.length,
        apifyReceiptsSettled: apifySettledCount,
        apifyReleasedUsd: Number(apifyReleasedUsd.toFixed(6)),
        twitterReceiptsSettledZero: xZeroIds.length,
        twitterReceiptsSettledFixed: xChargedIds.length,
        twitterGatewayUnknownJobsResolved: gatewayUnknownJobs.length,
        kaixReadingJobsResumed: stuckReadingJobs.length,
        sourcesUnblocked: unblockableSources.length,
        staleWorkerHeartbeatsPruned: staleHeartbeats.length,
      };
    });

    console.log(JSON.stringify(report, null, 2));
  } finally {
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
