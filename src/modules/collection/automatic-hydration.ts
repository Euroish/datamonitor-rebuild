import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import { providerResourceReservation } from "../../../packages/contracts/src/collection-budget";
import type { ContentProvider } from "../../connectors/shared/content-provider.interface";
import { AppError, fail } from "../../shared/errors";
import { getUserRoleStatus } from "../access/index";
import { findCommunityHydrationCandidates } from "../content/index";
import { contentVisibility } from "./batches";
import { enqueueHydration, supportsHydration } from "./hydrate";
import { listBudgetedSocialProviders } from "./provider-registry";
import { audit, lockSource } from "./sql";
import { threadMonitorKeys } from "./schedule";

export const budgetedSocialProviders = listBudgetedSocialProviders();
export const DAILY_SOCIAL_ITEM_CEILING = null;
const commentLimit = 15;

function hydrationResources(provider: string, pageSize: number) {
  return providerResourceReservation({ provider, targetType: "post", pageSize, hydration: true,
    includeComments: true, maxCommentsPerPost: pageSize });
}

export interface GlobalSocialBudget {
  dailySocialItemCeiling: number | null;
  autoHydrationEnabled: boolean;
  revision: number;
  updatedAt: string | null;
}

export async function getGlobalSocialBudget(db: Pool | PoolClient): Promise<GlobalSocialBudget> {
  const { rows: [row] } = await db.query<{
    daily_social_item_ceiling: number | null;
    auto_hydration_enabled: boolean;
    revision: number;
    updated_at: Date;
  }>(
    "SELECT daily_social_item_ceiling, auto_hydration_enabled, revision, updated_at FROM source_global_budget WHERE id='default'",
  );
  if (!row) {
    return {
      dailySocialItemCeiling: DAILY_SOCIAL_ITEM_CEILING,
      autoHydrationEnabled: true,
      revision: 1,
      updatedAt: null,
    };
  }
  return {
    dailySocialItemCeiling: row.daily_social_item_ceiling === null ? null : Number(row.daily_social_item_ceiling),
    autoHydrationEnabled: Boolean(row.auto_hydration_enabled),
    revision: Number(row.revision),
    updatedAt: row.updated_at?.toISOString() ?? null,
  };
}

export async function updateGlobalSocialBudget(
  client: PoolClient,
  actor: Actor,
  input: { dailySocialItemCeiling: number | null; autoHydrationEnabled: boolean; revision: number },
): Promise<GlobalSocialBudget> {
  const { rows: [updated] } = await client.query<{
    daily_social_item_ceiling: number | null;
    auto_hydration_enabled: boolean;
    revision: number;
    updated_at: Date;
  }>(
    `UPDATE source_global_budget
     SET daily_social_item_ceiling=$1, auto_hydration_enabled=$2,
         revision=revision+1, updated_by=$3, updated_at=NOW()
     WHERE id='default' AND revision=$4
     RETURNING daily_social_item_ceiling, auto_hydration_enabled, revision, updated_at`,
    [input.dailySocialItemCeiling, input.autoHydrationEnabled, actor.userId, input.revision],
  );
  if (!updated) fail(409, "Global budget changed; reload before saving");
  await client.query(
    `UPDATE source_collection_job
     SET next_run_at=NOW()
     WHERE status='queued' AND error='Waiting for system social budget'`,
  );
  await audit(client, actor, "provider.global_budget", "default");
  return {
    dailySocialItemCeiling: updated.daily_social_item_ceiling === null ? null : Number(updated.daily_social_item_ceiling),
    autoHydrationEnabled: Boolean(updated.auto_hydration_enabled),
    revision: Number(updated.revision),
    updatedAt: updated.updated_at.toISOString(),
  };
}

export async function lockSocialDispatchBudget(client: PoolClient) {
  await client.query("SELECT pg_advisory_xact_lock(728419, 3)");
}

export async function tryLockSocialDispatchBudget(client: PoolClient): Promise<boolean> {
  const { rows: [row] } = await client.query<{ acquired: boolean }>("SELECT pg_try_advisory_xact_lock(728419, 3) AS acquired");
  return row.acquired;
}

export async function socialResourcesReservedToday(db: Pool | PoolClient): Promise<number> {
  const { rows: [row] } = await db.query<{ reserved: number }>(
    `SELECT COALESCE(SUM(resources_reserved), 0)::float8 AS reserved FROM source_provider_usage
     WHERE provider=ANY($1::text[]) AND day=(now() AT TIME ZONE 'UTC')::date`,
    [budgetedSocialProviders],
  );
  return row.reserved;
}

export async function deferSocialCollectionOutsideBudget(client: PoolClient, jobId: string, token: string, resources: number) {
  const { dailySocialItemCeiling } = await getGlobalSocialBudget(client);
  if (dailySocialItemCeiling === null || await socialResourcesReservedToday(client) + resources <= dailySocialItemCeiling) return false;
  await client.query(
    `UPDATE source_collection_job SET status='queued',next_run_at=date_trunc('day',now(),'UTC')+interval '24 hours',
       lease_token=NULL,lease_until=NULL,attempts=attempts-1,error='Waiting for system social budget'
     WHERE id=$1 AND lease_token=$2 AND status='running'`,
    [jobId, token],
  );
  return true;
}

export async function enqueueAutomaticCommunityHydration(
  client: PoolClient,
  providers: ContentProvider[],
  input: { sourceId: string; monitorId: string; dailyItemBudget: number | null; ownerUserId: string },
): Promise<{ status: "enqueued"; resources: number } | { status: "consumed" | "deferred" }> {
  const globalBudget = await getGlobalSocialBudget(client);
  if (!globalBudget.autoHydrationEnabled) return { status: "deferred" };
  // The scheduled scan owns every matching thread, including during listing commits.
  if (threadMonitorKeys.length && (await client.query(
    "SELECT FROM intel_monitor WHERE id=$1 AND concat(id,'@',revision)=ANY($2::text[]) AND automatic_authorized",
    [input.monitorId, threadMonitorKeys],
  )).rowCount) return { status: "consumed" };
  const source = await lockSource(client, { allowedSourceIds: null } as Actor, input.sourceId, false);
  if (source.state !== "active" || source.platform !== "reddit" || source.target.type !== "community" ||
      source.delivery_mode !== "pull" || source.automatic_collection_blocked) return { status: "deferred" };

  const providerNames = [source.primary_provider, source.fallback_provider].filter((name) =>
    Boolean(name) && providers.some((provider) =>
      provider.capability.provider === name &&
      provider.capability.platform === "reddit" &&
      supportsHydration(provider, commentLimit)),
  );
  if (!providerNames.length) return { status: "deferred" };

  const owner = await getUserRoleStatus(client, input.ownerUserId, true);
  if (owner?.status !== "active") return { status: "deferred" };
  const actor = {
    userId: input.ownerUserId, role: owner.role, clientKind: "browser", allowedSourceIds: null,
  } as Actor;
  const candidates = await findCommunityHydrationCandidates(client, source.id, source.target.community, contentVisibility(actor), commentLimit);
  if (!candidates.length) return { status: "consumed" };

  await lockSocialDispatchBudget(client);
  const { rows: reservations } = await client.query<{
    provider: string; page_size: number; monitor_jobs: number; queued_jobs: number;
  }>(
    `SELECT provider, page_size,
       COUNT(*) FILTER (WHERE request_json->>'autoMonitorId'=$1
         AND created_at >= date_trunc('day', now(), 'UTC')
         AND (status<>'cancelled' OR request_count>0))::int AS monitor_jobs,
       COUNT(*) FILTER (WHERE status IN ('queued','retrying','running') AND request_count=0)::int AS queued_jobs
     FROM source_collection_job WHERE operation='hydrate' AND request_json ? 'autoMonitorId'
     GROUP BY provider, page_size`, [input.monitorId],
  );
  const { rows: [monitorUsage] } = await client.query<{ used: number }>(
    `SELECT COALESCE(resources_reserved, 0)::int AS used FROM intel_monitor_usage
     WHERE monitor_id=$1 AND day=(NOW() AT TIME ZONE 'UTC')::date`, [input.monitorId],
  );
  const usedMonitorBudget = Math.max(monitorUsage?.used ?? 0,
    reservations.reduce((sum, row) => sum + row.monitor_jobs * hydrationResources(row.provider, row.page_size), 0));
  const queuedResources = reservations.reduce((sum, row) => sum + row.queued_jobs * hydrationResources(row.provider, row.page_size), 0);
  const usedSocialBudget = await socialResourcesReservedToday(client) + queuedResources;

  const { rows: choices } = await client.query<{ post_id: string; name: string | null; ready_at: Date | null; resources: number | null }>(
    `WITH candidate AS (
       SELECT post_id FROM unnest($2::text[]) WITH ORDINALITY AS items(post_id, priority)
       WHERE NOT EXISTS (
         SELECT 1 FROM source_collection_job j
         WHERE j.collection_source_id=$1 AND j.operation='hydrate'
           AND ((j.request_json ? 'autoMonitorId' AND j.status IN ('queued','running','retrying'))
             OR (j.request_json->>'postId'=items.post_id
               AND (j.status IN ('queued','running','retrying','succeeded')
                 OR j.provider_state->>'phase'='unknown'
                 OR (j.request_json ? 'autoMonitorId' AND j.request_count>0))))
       )
       ORDER BY priority LIMIT 1
     ), provider AS (
       SELECT name, resources, ready_at, priority
       FROM unnest($3::text[], $4::int[]) WITH ORDINALITY AS p(name, resources, priority)
       CROSS JOIN LATERAL (SELECT provider_ready_at(name, resources) AS ready_at) ready
       WHERE ready_at < date_trunc('day', now(), 'UTC') + interval '24 hours'
     )
     SELECT post_id, name, resources, ready_at FROM candidate LEFT JOIN provider ON true ORDER BY ready_at, priority`,
    [source.id, candidates, providerNames, providerNames.map((name) => hydrationResources(name, commentLimit))],
  );
  for (const choice of choices) {
    if (!choice.name || !choice.ready_at || choice.resources === null) return { status: "deferred" };
    if ((owner.role === "viewer" && input.dailyItemBudget !== null && usedMonitorBudget + choice.resources > input.dailyItemBudget) ||
        (globalBudget.dailySocialItemCeiling !== null && usedSocialBudget + choice.resources > globalBudget.dailySocialItemCeiling)) continue;
    try {
      const result = await enqueueHydration(client, providers, actor, {
        sourceId: source.id, postId: choice.post_id, provider: choice.name, limit: commentLimit,
        nextRunAt: choice.ready_at, monitorId: input.monitorId,
      });
      if (result.status === "busy") return { status: "deferred" };
      return { status: "enqueued", resources: choice.resources };
    } catch (error) {
      if (error instanceof AppError && [403, 422, 429].includes(error.statusCode)) continue;
      throw error;
    }
  }
  if (choices.length) return { status: "deferred" };
  const { rowCount } = await client.query(
    `SELECT 1 FROM source_collection_job WHERE operation='hydrate'
     AND ((collection_source_id=$1 AND request_json ? 'autoMonitorId' AND status IN ('queued','running','retrying'))
       OR (request_json->>'postId'=ANY($2::text[]) AND
         (status IN ('queued','running','retrying') OR provider_state->>'phase' IN ('starting','unknown','running','reading')))) LIMIT 1`,
    [source.id, candidates],
  );
  return { status: rowCount ? "deferred" : "consumed" };
}

export async function cancelUnstartedMonitorHydrations(client: PoolClient, monitorId: string) {
  await client.query(
    `UPDATE source_collection_job SET status='cancelled',finished_at=now(),lease_token=NULL,lease_until=NULL
     WHERE operation='hydrate' AND request_json->>'autoMonitorId'=$1
       AND status IN ('queued','running','retrying') AND request_count=0`,
    [monitorId],
  );
}

export async function cancelHydrationOutsideBudget(client: PoolClient, jobId: string, token: string, resources: number) {
  const [reserved, globalBudget] = await Promise.all([
    socialResourcesReservedToday(client),
    getGlobalSocialBudget(client),
  ]);
  const { rowCount } = await client.query(
    `UPDATE source_collection_job SET status='cancelled',finished_at=now(),lease_token=NULL,lease_until=NULL,
       error='Automatic hydration reservation is unavailable'
     WHERE id=$1 AND lease_token=$2 AND request_json ? 'autoMonitorId'
       AND (request_count > 0 OR NOT $6::boolean OR created_at < date_trunc('day', now(), 'UTC')
         OR ($4::float8 IS NOT NULL AND $3::float8 > $4::float8)
         OR provider_ready_at(provider, $5) >= date_trunc('day', now(), 'UTC') + interval '24 hours')`,
    [jobId, token, reserved + resources, globalBudget.dailySocialItemCeiling, resources, globalBudget.autoHydrationEnabled],
  );
  return Boolean(rowCount);
}
