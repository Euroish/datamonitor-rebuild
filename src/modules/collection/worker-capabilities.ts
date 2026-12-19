import type { Pool, PoolClient } from "pg";

export const automaticProviders: readonly string[] = ["feed", "kaix", "twitterapis"];

export async function readAutomaticCollectionPolicy(db: Pool | PoolClient) {
  return (await db.query<{ active: boolean; automatic_enabled: boolean; automatic_source_ids: string[] | null; enabled_providers: string[]; monitor_source_ids: string[] }>(
    `SELECT state='active' AND last_heartbeat_at>now()-interval '90 seconds' active,
      automatic_enabled,automatic_source_ids,enabled_providers,
      ARRAY(SELECT DISTINCT ms.collection_source_id FROM intel_monitor_source ms JOIN intel_monitor m ON m.id=ms.monitor_id
        JOIN collection_source cs ON cs.id=ms.collection_source_id WHERE m.enabled AND m.automatic_authorized
          AND ms.authorization_scope=jsonb_build_object('target',cs.target,'provider',cs.primary_provider)) AS monitor_source_ids
      FROM source_worker_heartbeat WHERE id='unified-collection'`)).rows[0];
}

export function automaticRestriction(
  worker: Awaited<ReturnType<typeof readAutomaticCollectionPolicy>>,
  provider: string,
  sourceId: string | null,
  proposedMonitor = false,
) {
  if (!worker?.active || !worker.automatic_enabled)
    return { status: "offline", reason: "Automatic collection worker is paused or unavailable" } as const;
  if (!worker.enabled_providers.includes(provider))
    return { status: "provider_disabled", reason: "Collection worker has disabled this provider" } as const;
  // The editorial allowlist and an explicitly enabled owner monitor are separate
  // authorizations. Dispatch still checks the live owner, quota and purchase cap.
  if (proposedMonitor || (sourceId && worker.monitor_source_ids.includes(sourceId))) return null;
  if (worker.automatic_source_ids === null) return null;
  if (!automaticProviders.includes(provider))
    return { status: "manual_only", reason: `Provider ${provider} is manual-only on this worker` } as const;
  if (!sourceId || !worker.automatic_source_ids.includes(sourceId))
    return { status: "excluded", reason: "Source is outside the automatic collection allowlist" } as const;
  return null;
}

// With no registered worker, durable jobs can wait for initial startup. Once
// registered, its advertised connector capabilities govern admission.
export async function collectionWorkerDisabled(db: Pool | PoolClient, provider: string): Promise<boolean> {
  const {rows:[worker]} = await db.query<{enabled:boolean}>(
    `SELECT $1=ANY(enabled_providers) AS enabled FROM source_worker_heartbeat WHERE id='unified-collection'`, [provider]);
  return worker !== undefined && !worker.enabled;
}
