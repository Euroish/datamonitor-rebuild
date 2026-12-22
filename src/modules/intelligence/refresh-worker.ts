import { withHeavyRead } from '../../platform/heavy-sql';
import { uncappedMonitorKeys } from '../collection/index';
import type { Pool } from "pg";
import type { ContentProvider } from "../../connectors/shared/content-provider.interface";
import { createPgNotifier } from "../../platform/pg-notify";
import { hydrateHotCommunityPost } from "./community-hydration";
import { pendingRollupMonitors, refreshMonitorRollups } from "./rollups";

const batchSize = 10;
const retryDelayMs = 30_000;

async function pendingHydrationSources(pool: Pool, excluded: readonly string[]): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT DISTINCT cs.id FROM collection_source cs
     JOIN intel_monitor_source ms ON ms.collection_source_id=cs.id
     JOIN intel_monitor m ON m.id=ms.monitor_id
     WHERE m.kind='community_bundle' AND m.enabled AND ms.hydration_revision < cs.discovery_revision
       AND NOT cs.automatic_collection_blocked
       AND (NOT COALESCE((SELECT bp.batch_only FROM source_billing_price bp WHERE bp.provider=cs.primary_provider), false)
         OR (m.automatic_authorized AND EXISTS (
           SELECT 1 FROM source_purchase_batch pb JOIN source_billing_price bp ON bp.provider=pb.provider
           WHERE pb.id=m.schedule_purchase_batch_id AND pb.provider=cs.primary_provider
             AND (concat(m.id,'@',m.revision)=ANY($3::text[]) OR COALESCE((SELECT sum(COALESCE(r.actual,r.reserved)) FROM source_purchase_receipt r WHERE r.purchase_batch_id=pb.id), 0) + bp.fixed_upper <= pb.limit_usd)
         )))
       AND NOT (cs.id=ANY($2::uuid[]))
     ORDER BY cs.id LIMIT $1`, [batchSize, excluded, uncappedMonitorKeys],
  );
  return rows.map((row) => row.id);
}

export function startMonitorRefreshWorker(
  pool: Pool,
  providers: ContentProvider[],
  onError?: (error: unknown) => void,
  automaticCollectionEnabled = true,
) {
  let stopped = false;
  let signaled = false;
  let wakeWaiter: (() => void) | undefined;
  const rollupFailures = new Map<string, number>();
  const hydrationFailures = new Map<string, number>();
  const wake = () => {
    signaled = true;
    wakeWaiter?.();
  };
  const wait = (ms: number) => new Promise<void>((resolve) => {
    if (signaled || stopped) return resolve();
    const timer = setTimeout(done, ms);
    timer.unref();
    function done() {
      clearTimeout(timer);
      wakeWaiter = undefined;
      resolve();
    }
    wakeWaiter = done;
  });
  const connStr = (pool as { options?: { connectionString?: string } }).options?.connectionString ?? process.env.DATABASE_URL;
  const notifier = createPgNotifier(connStr, "monitor_evidence_changed", wake, onError);

  const run = async () => {
    while (!stopped) {
      signaled = false;
      let full = false;
      try {
        const now = Date.now();
        for (const failures of [rollupFailures, hydrationFailures]) {
          for (const [id, retryAt] of failures) if (retryAt <= now) failures.delete(id);
        }
        const monitors = await pendingRollupMonitors(pool, batchSize, [...rollupFailures.keys()]);
        full ||= monitors.length === batchSize;
        for (const id of monitors) {
          if (stopped) break;
          try {
            await withHeavyRead(()=>refreshMonitorRollups(pool, id));
          } catch (error) {
            rollupFailures.set(id, Date.now() + retryDelayMs);
            onError?.(error);
          }
        }
        const sources = automaticCollectionEnabled ? await pendingHydrationSources(pool, [...hydrationFailures.keys()]) : [];
        full ||= sources.length === batchSize;
        for (const id of sources) {
          if (stopped) break;
          try {
            if (await hydrateHotCommunityPost(pool, providers, id, true)) {
              hydrationFailures.set(id, Date.now() + retryDelayMs);
            }
          } catch (error) {
            hydrationFailures.set(id, Date.now() + retryDelayMs);
            onError?.(error);
          }
        }
      } catch (error) {
        onError?.(error);
      }
      if (!stopped) await wait(full ? 1000 : retryDelayMs);
    }
  };
  const active = run();
  return {
    wake,
    stop: async () => {
      stopped = true;
      wake();
      await notifier.close();
      await active;
    },
  };
}
