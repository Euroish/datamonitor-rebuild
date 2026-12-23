import { syncMonitorPrecomputedScope } from './monitor-precompute';
import { createHash, randomUUID } from "node:crypto";
import type { Static } from "@sinclair/typebox";
import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import { providerResourceReservation } from "../../../packages/contracts/src/collection-budget";
import type {
  IntelMonitorDto,
  MonitorCollectBody,
  MonitorCreateBody,
  MonitorPatchBody,
  MonitorFromSourceBody,
  MonitorReadBody,
  MonitorScheduleAuthorizationBody,
} from "../../../packages/contracts/src/intelligence";
import type { ContentProvider } from "../../connectors/shared/content-provider.interface";
import { notifyChannel } from "../../platform/pg-notify";
import { fail } from "../../shared/errors";
import { transaction } from "../../storage/db";
import { getUserRoleStatus } from "../access/index";
import { canonical, contentRevisionSql } from "../content/index";
import { SwrCache } from "../../shared/swr-cache";
import type { WatchlistCounts } from "./watchlist";
import {
  automaticRestriction,
  uncappedMonitor,
  readAutomaticCollectionPolicy,
  contentVisibility,
  cancelUnstartedMonitorHydrations,
  checkAndDebitViewerQuota,
  assignScheduledBillingPrincipal,
  enqueueCollectionForSource,
  listLegacySources,
  listSourcesByIds,
  loadEffectivePolicyForUser,
  providerFilterCapabilities,
  getProviderDailyUsage,
  getGlobalSocialBudget,
  kaixCommunityScanSize,
  socialResourcesReservedToday,
  purchaseAdmission,
  authorizeMonitorPurchase,
  lockCollectionSources,
  wakeManagedSources,
  reconcileLegacySource,
} from "../collection/index";
import {
  resolveMonitorPlan,
  inputForBoundSource,
  estimateMonitorCollection,
  lockMonitorLifecycle,
  monitorSourceIds,
  provisionMonitorSources,
  reconcileMonitorSources,
} from "./provisioning";

export type AssertWritableProjectFn = (db: Pool | PoolClient, actor: Actor, projectId: string) => Promise<unknown>;

export interface MonitorWithSources {
  monitor: IntelMonitorDto;
  sourceIds: string[];
  targets: Array<{ targetKind: string; targetValue: string; platform: string }>;
}

interface MonitorReadEnrichment {
  lastReadAt: string | null;
  lastReadDataVersion: string | null;
  unreadDelta: {
    insertedPosts: number;
    revisedItems: number;
    deltaPct: number | null;
    sparkline: number[];
  };
}

function mapMonitorRow(
  r: Record<string, unknown>,
  sourceCount: number,
  targetCount: number,
  lastSuccessAt: string | null,
  readEnrichment?: MonitorReadEnrichment,
): IntelMonitorDto {
  return {
    id: String(r.id),
    kind: r.kind as IntelMonitorDto["kind"],
    name: String(r.name),
    config: r.config as IntelMonitorDto["config"],
    scheduleIntervalHours: Number(r.schedule_interval_hours),
    dailyItemBudget: r.effective_daily_item_budget === null ? null : Number(r.effective_daily_item_budget),
    enabled: Boolean(r.enabled),
    projectId: (r.project_id as string | null | undefined) ?? null,
    pausedReason: (r.paused_reason as string | null | undefined) ?? null,
    lastDispatchedAt: r.last_dispatched_at instanceof Date ? r.last_dispatched_at.toISOString() : null,
    nextDueAt: r.next_due_at instanceof Date ? r.next_due_at.toISOString() : null,
    revision: Number(r.revision),
    sourceCount,
    targetCount,
    lastSuccessAt,
    ...(readEnrichment
      ? {
          lastReadAt: readEnrichment.lastReadAt,
          lastReadDataVersion: readEnrichment.lastReadDataVersion,
          unreadDelta: readEnrichment.unreadDelta,
        }
      : {}),
    createdAt: (r.created_at as Date).toISOString(),
    updatedAt: (r.updated_at as Date).toISOString(),
  };
}

const monitorAccess = `($2::uuid IS NULL OR m.owner_user_id=$2)
  AND ($3::uuid[] IS NULL OR (m.enabled AND EXISTS (
    SELECT 1 FROM intel_monitor_source ms WHERE ms.monitor_id=m.id
  ) AND NOT EXISTS (
    SELECT 1 FROM intel_monitor_source ms
    WHERE ms.monitor_id=m.id AND NOT (ms.collection_source_id=ANY($3))
  )))`;

function isStaffBrowser(actor: Actor) {
  return actor.clientKind === "browser" && (actor.role === "owner" || actor.role === "admin");
}

function monitorAccessParameters(actor: Actor) {
  return [isStaffBrowser(actor) ? null : actor.userId, actor.allowedSourceIds] as const;
}

export async function authorizedMonitorOwner(db: Pool | PoolClient, actor: Actor, id: string): Promise<string|null> {
  const {rows:[row]}=await db.query<{owner_user_id:string|null}>(`SELECT m.owner_user_id FROM intel_monitor m WHERE m.id=$1 AND ${monitorAccess}`,[id,...monitorAccessParameters(actor)]);
  if(!row)fail(404,"Monitor not found");
  return row.owner_user_id;
}

async function selectMonitor(db: Pool | PoolClient, actor: Actor, id: string, lock = false) {
  const { rows: [row] } = await db.query(
    `SELECT m.* FROM intel_monitor m WHERE m.id=$1 AND ${monitorAccess}${lock ? " FOR UPDATE OF m" : ""}`,
    [id, ...monitorAccessParameters(actor)],
  );
  if (!row) fail(404, "Monitor not found");
  return row;
}

interface MonitorReadRow {
  id: string;
  revision: number;
  acl_revision: string;
  scope_revision: string | null;
  sources_meta: unknown[];
  last_read_at: Date | null;
  last_read_data_version: string | null;
  watch: WatchlistCounts | null;
  today: string;
  content_revision?: string;
}

function monitorReadVersion(actor: Actor, row: MonitorReadRow) {
  return createHash("sha256")
    .update(JSON.stringify([actor.userId, actor.allowedSourceIds, Number(row.revision), row.acl_revision, row.scope_revision, row.sources_meta]))
    .digest("hex");
}

interface MonitorDelta {
  monitor_id: string;
  inserted_posts: number;
  revised_items: number;
  cur_7d_posts: number;
  prev_7d_posts: number;
  sparkline: number[];
}

async function liveMonitorDeltas(db: Pool | PoolClient, actor: Actor, monitorIds: string[], changedIds: string[]) {
  const values: unknown[] = [monitorIds, actor.userId, actor.allowedSourceIds, changedIds];
  const visible = contentVisibility(actor).contains(v => `$${values.push(v)}`, "d.content_id");
  const { rows } = await db.query<MonitorDelta>(
    `WITH recent_batches AS (
       SELECT DISTINCT ms.monitor_id, ms.collection_source_id, i.content_id
       FROM intel_monitor_source ms
       JOIN intel_monitor_read_state rs ON rs.monitor_id=ms.monitor_id AND rs.user_id=$2::uuid
       JOIN collection_batch b ON b.collection_source_id=ms.collection_source_id
         AND b.discarded_at IS NULL AND b.created_at>rs.last_read_at
       JOIN collection_batch_item i ON i.batch_id=b.id
       WHERE ms.monitor_id=ANY($4::uuid[])
     ), mon_items AS (
       SELECT DISTINCT ON (ms.monitor_id, c.id) ms.monitor_id,
         c.kind <> 'comment' AS post,
         (now() AT TIME ZONE 'UTC')::date -
           (COALESCE(c.created_at_source,c.first_seen_at) AT TIME ZONE 'UTC')::date AS age,
         rs.last_read_at IS NULL AS never_read,
         c.first_seen_at > rs.last_read_at OR rb.content_id IS NOT NULL AS inserted,
         c.first_seen_at <= rs.last_read_at AND rb.content_id IS NULL AND c.metrics_updated_at > rs.last_read_at AS revised
       FROM intel_monitor_source ms
       LEFT JOIN intel_monitor_read_state rs ON rs.monitor_id=ms.monitor_id AND rs.user_id=$2::uuid
         AND ms.monitor_id=ANY($4::uuid[])
       JOIN content_discovery d ON d.collection_source_id=ms.collection_source_id
       JOIN content c ON c.id=d.content_id
       LEFT JOIN recent_batches rb ON rb.monitor_id=ms.monitor_id AND rb.collection_source_id=d.collection_source_id
         AND rb.content_id=c.id
       WHERE ms.monitor_id=ANY($1::uuid[])
         AND ($3::uuid[] IS NULL OR d.collection_source_id=ANY($3))
         AND c.availability='available'
         AND (c.kind <> 'comment' OR c.metrics_updated_at > rs.last_read_at)
         AND (COALESCE(c.created_at_source, c.first_seen_at) >= date_trunc('day', now(), 'UTC') - interval '13 days'
           ${changedIds.length ? "OR c.first_seen_at > rs.last_read_at OR c.metrics_updated_at > rs.last_read_at" : ""})
         AND ${visible}
       ORDER BY ms.monitor_id, c.id
     )
     SELECT monitor_id,
       count(*) FILTER (WHERE post AND CASE WHEN never_read THEN age<=6 ELSE inserted END)::int inserted_posts,
       count(*) FILTER (WHERE revised)::int revised_items,
       count(*) FILTER (WHERE post AND age<=6)::int cur_7d_posts,
       count(*) FILTER (WHERE post AND age BETWEEN 7 AND 13)::int prev_7d_posts,
       ARRAY[${[6, 5, 4, 3, 2, 1, 0].map(day => `count(*) FILTER (WHERE post AND age=${day})::int`).join(", ")}] sparkline
     FROM mon_items GROUP BY monitor_id`,
    values,
  );
  return new Map(rows.map(d => [d.monitor_id, d]));
}

const deltaCaches = new WeakMap<Pool, SwrCache<Map<string, MonitorDelta>>>();

async function loadMonitorsReadEnrichment(db: Pool | PoolClient, actor: Actor, rows: MonitorReadRow[]) {
  const out = new Map<string, MonitorReadEnrichment>();
  if (!rows.length) return out;
  // Only pool-backed list requests share results. Transactional reads must see their own writes.
  const revision = rows[0].content_revision;
  const pending: string[] = [];
  const changed: string[] = [];
  const versions = rows.map(row => {
    const version = monitorReadVersion(actor, row);
    const same = row.last_read_data_version === version;
    const unread = row.last_read_at !== null && !same;
    const watch = !unread && row.watch && row.watch.version === revision && row.watch.day === row.today ? row.watch : null;
    if (!watch) pending.push(row.id);
    if (unread) changed.push(row.id);
    return { row, version, same, watch };
  });
  const load = () => liveMonitorDeltas(db, actor, pending, changed);
  let deltas: Map<string, MonitorDelta> | undefined;
  if (pending.length && revision && !("release" in db)) {
    let cache = deltaCaches.get(db);
    if (!cache) {
      cache = new SwrCache({ maxEntries: 64, freshMs: 30_000, staleMs: 0 });
      deltaCaches.set(db, cache);
    }
    const key = JSON.stringify([revision, actor.userId, actor.role, actor.clientKind, actor.allowedSourceIds,
      versions.filter(v => !v.watch).map(({ row, version }) => [row.id, row.today, version, row.last_read_at, row.last_read_data_version])]);
    deltas = await cache.get(key, load);
  } else if (pending.length) {
    deltas = await load();
  }
  for (const { row, same, watch } of versions) {
    const delta = deltas?.get(row.id);
    const current = watch?.current ?? delta?.cur_7d_posts ?? 0;
    const previous = watch?.previous ?? delta?.prev_7d_posts ?? 0;
    out.set(row.id, {
      lastReadAt: row.last_read_at?.toISOString() ?? null,
      lastReadDataVersion: row.last_read_data_version,
      unreadDelta: {
        insertedPosts: same ? 0 : watch?.current ?? delta?.inserted_posts ?? 0,
        revisedItems: same ? 0 : delta?.revised_items ?? 0,
        deltaPct: previous > 0 ? Number((((current - previous) / previous) * 100).toFixed(2)) : null,
        sparkline: [...(watch?.sparkline ?? delta?.sparkline ?? [0, 0, 0, 0, 0, 0, 0])],
      },
    });
  }
  return out;
}

export async function markMonitorRead(
  pool: Pool,
  actor: Actor,
  id: string,
  body: Static<typeof MonitorReadBody> = {},
): Promise<{ monitor: IntelMonitorDto }> {
  const { rows: [row] } = await pool.query<MonitorReadRow>(
    `${monitorSummarySql} WHERE m.id=$1 AND ${monitorAccess}`,
    [id, ...monitorAccessParameters(actor), actor.userId, actor.role],
  );
  if (!row) fail(404, "Monitor not found");
  const dataVersion = body.dataVersion ?? monitorReadVersion(actor, row);
  await pool.query(
    `INSERT INTO intel_monitor_read_state (user_id, monitor_id, last_read_at, last_read_data_version)
     VALUES ($1, $2, COALESCE($3::timestamptz, now()), $4)
     ON CONFLICT (user_id, monitor_id) DO UPDATE SET
       last_read_at = EXCLUDED.last_read_at,
       last_read_data_version = EXCLUDED.last_read_data_version`,
    [actor.userId, id, body.readAt ?? null, dataVersion],
  );
  const loaded = await loadMonitor(pool, actor, id);
  return { monitor: loaded.monitor };
}

const monitorSummarySql = `SELECT m.id, m.kind, m.name, m.config, m.schedule_interval_hours, m.enabled,
    m.project_id, m.paused_reason, m.last_dispatched_at, m.next_due_at, m.revision, m.created_at, m.updated_at,
    CASE WHEN u.role IN ('owner','admin') THEN NULL ELSE m.daily_item_budget END AS effective_daily_item_budget,
    a.revision::text acl_revision, s.revision::text scope_revision, rs.last_read_at, rs.last_read_data_version,
    (now() AT TIME ZONE 'UTC')::date::text today,
    CASE WHEN m.owner_user_id=$4 AND m.rollup_owner_role=$5 AND m.rollup_input->'revision'=to_jsonb(m.revision)
      AND m.rollup_input->'sources'=stats.rollup_sources THEN m.rollup_input->'watch' END watch,
    stats.*
  FROM intel_monitor m LEFT JOIN app_user u ON u.id=m.owner_user_id
  CROSS JOIN intel_precompute_acl a
  LEFT JOIN intel_precompute_scope s ON s.kind='monitor' AND s.subject=m.id::text AND s.audience_id=m.owner_user_id
  LEFT JOIN intel_monitor_read_state rs ON rs.monitor_id=m.id AND rs.user_id=$4::uuid
  CROSS JOIN LATERAL (
    SELECT COALESCE(array_agg(cs.id ORDER BY cs.id), '{}') AS source_ids,
      COALESCE(jsonb_agg(jsonb_build_array(cs.id,cs.evidence_revision::text) ORDER BY cs.id),'[]') AS rollup_sources,
      COALESCE(jsonb_agg(jsonb_build_array(cs.id,cs.evidence_revision::text,cs.revision) ORDER BY cs.id),'[]') AS sources_meta,
      MAX(cs.last_success_at) AS last_success_at,
      COUNT(*) FILTER (WHERE cs.state='active')::int AS active_sources,
      COUNT(*) FILTER (WHERE cs.health->>'lastStatus'='failed')::int AS failed_sources
    FROM intel_monitor_source ms JOIN collection_source cs ON cs.id=ms.collection_source_id
    WHERE ms.monitor_id=m.id
  ) stats`;

export async function listMonitors(pool: Pool, actor: Actor, kind?: string): Promise<IntelMonitorDto[]> {
  const { rows } = await pool.query(
    `SELECT summary.*, (${contentRevisionSql}) AS content_revision,
       (SELECT COUNT(*)::int FROM intel_monitor_target mt WHERE mt.monitor_id=summary.id) AS target_count
     FROM (${monitorSummarySql} WHERE ($1::text IS NULL OR m.kind=$1) AND ${monitorAccess}) summary
     ORDER BY summary.updated_at DESC, summary.id DESC`,
    [kind ?? null, ...monitorAccessParameters(actor), actor.userId, actor.role],
  );
  const readMap = await loadMonitorsReadEnrichment(pool, actor, rows);
  return rows.map(r => mapMonitorRow(r, r.source_ids.length, r.target_count,
    r.last_success_at?.toISOString() ?? null, readMap.get(r.id)));
}

export async function loadMonitorOverview(db: Pool | PoolClient, actor: Actor, id: string) {
  const { rows: [row] } = await db.query(
    `SELECT summary.*, COALESCE((SELECT jsonb_agg(jsonb_build_object('targetKind', mt.target_kind, 'targetValue', mt.target_value,
         'platform', mt.platform) ORDER BY mt.target_kind, mt.platform, mt.target_value)
         FROM intel_monitor_target mt WHERE mt.monitor_id=summary.id), '[]') AS targets
     FROM (${monitorSummarySql} WHERE m.id=$1 AND ${monitorAccess}) summary`,
    [id, ...monitorAccessParameters(actor), actor.userId, actor.role],
  );
  if (!row) fail(404, "Monitor not found");
  const sourceIds: string[] = row.source_ids;
  const targets: MonitorWithSources["targets"] = row.targets;
  const readMap = await loadMonitorsReadEnrichment(db, actor, [row]);
  return {
    monitor: mapMonitorRow(row, sourceIds.length, targets.length, row.last_success_at?.toISOString() ?? null, readMap.get(row.id)),
    sourceIds,
    targets,
    coverage: { activeSources: Number(row.active_sources), totalSources: sourceIds.length, failedSources: Number(row.failed_sources) },
  };
}

type MonitorScope = { monitor: Pick<IntelMonitorDto, "id" | "config" | "revision" | "dailyItemBudget">; sourceIds: string[] };

// Array callers need only the authorized scope, never a read-state scan or target payload.
export function loadMonitor(db: Pool | PoolClient, actor: Actor, ids: readonly string[]): Promise<MonitorScope[]>;
export function loadMonitor(db: Pool | PoolClient, actor: Actor, id: string): Promise<MonitorWithSources>;
export async function loadMonitor(db: Pool | PoolClient, actor: Actor, id: string | readonly string[]) {
  if (typeof id === "string") {
    const { monitor, sourceIds, targets } = await loadMonitorOverview(db, actor, id);
    return { monitor, sourceIds, targets };
  }
  const { rows } = await db.query(
    `SELECT m.id, m.config, m.revision, CASE WHEN u.role IN ('owner','admin') THEN NULL ELSE m.daily_item_budget END AS budget,
       ARRAY(SELECT ms.collection_source_id FROM intel_monitor_source ms
         WHERE ms.monitor_id=m.id ORDER BY ms.collection_source_id) AS source_ids
     FROM intel_monitor m LEFT JOIN app_user u ON u.id=m.owner_user_id
     WHERE m.id=ANY($1::uuid[]) AND ${monitorAccess}`,
    [id, ...monitorAccessParameters(actor)],
  );
  const byId = new Map(rows.map(r => [r.id, r]));
  return id.map(key => {
    const row = byId.get(key.toLowerCase());
    if (!row) fail(404, "Monitor not found");
    return { monitor: { id: row.id, config: row.config, revision: Number(row.revision), dailyItemBudget: row.budget }, sourceIds: row.source_ids };
  });
}

async function assertMonitorSchedulePolicy(
  client: Pool | PoolClient,
  actor: Actor,
  opts: { platforms: string[]; intervalHours?: number; enabled: boolean; enabling: boolean; excludeMonitorId?: string; preview?: boolean; sourceId?: string },
) {
  if (isStaffBrowser(actor)) return opts.intervalHours ?? 6;
  if (actor.clientKind !== "browser") {
    fail(403, "An authenticated browser session is required to configure monitoring");
  }
  const policy = await loadEffectivePolicyForUser(client, actor.userId, opts.enabled && !opts.preview);
  const intervalHours = opts.intervalHours ?? Math.max(6, policy.minScheduleIntervalHours);
  if (!opts.enabled) return intervalHours;
  if (!policy.allowAutoSchedule) {
    fail(403, "Continuous auto-schedule monitoring is not enabled for your plan");
  }
  if (policy.allowedSourceIds !== null && (!opts.sourceId || !policy.allowedSourceIds.includes(opts.sourceId))) {
    fail(403, "Your account policy restricts monitoring to pre-approved sources");
  }
  const neededProviders = opts.platforms.map((p) => (p === "reddit" ? "kaix" : "twitterapis"));
  for (const prov of neededProviders) {
    if (!policy.allowedProviders.includes(prov)) {
      fail(403, `Provider ${prov} is not enabled for your plan`);
    }
  }
  if (intervalHours < policy.minScheduleIntervalHours) {
    fail(422, `Schedule interval (${intervalHours}h) is shorter than your plan minimum (${policy.minScheduleIntervalHours}h)`);
  }
  if (opts.enabling) {
    const { rows: [cnt] } = await client.query<{ active_count: number }>(
      `SELECT COUNT(*)::int AS active_count FROM intel_monitor
       WHERE owner_user_id=$1 AND enabled=TRUE AND ($2::uuid IS NULL OR id<>$2)`,
      [actor.userId, opts.excludeMonitorId ?? null],
    );
    if ((cnt?.active_count ?? 0) >= policy.maxScheduledTasks) {
      fail(403, `Scheduled monitor task limit reached (${policy.maxScheduledTasks})`);
    }
  }
  return intervalHours;
}

function newMonitorConfig(input: Static<typeof MonitorCreateBody>) {
  return { ...input.config, sort: input.config.sort ?? "new" as const, scheduleMode: "per_source" as const };
}

export async function previewMonitorPlan(
  pool: Pool, actor: Actor, providers: ContentProvider[], input: Static<typeof MonitorCreateBody>,
  assertWritableProject?: AssertWritableProjectFn,
) {
  if(input.config.sourceId) input=await inputForBoundSource(pool,actor,{
    sourceId:input.config.sourceId,name:input.name,enabled:input.enabled??true,
    dailyItemBudget:input.dailyItemBudget??null,scheduleIntervalHours:input.scheduleIntervalHours,projectId:input.projectId,
  });
  const config = newMonitorConfig(input);
  const dailyItemBudget = isStaffBrowser(actor) ? null : input.dailyItemBudget ?? null;
  const enabled = input.enabled ?? true;
  const existingMonitor=config.sourceId?(await pool.query<{id:string;revision:number;schedule_purchase_batch_id:string|null}>(`SELECT id,revision,schedule_purchase_batch_id FROM intel_monitor
    WHERE owner_user_id=$1 AND config->>'sourceId'=$2`,[actor.userId,config.sourceId])).rows[0]:undefined;
  const scheduleIntervalHours = await assertMonitorSchedulePolicy(pool, actor, {
    platforms: config.platforms, intervalHours: input.scheduleIntervalHours, enabled, enabling: enabled, preview: true, sourceId:config.sourceId, excludeMonitorId:existingMonitor?.id,
  });
  if (input.projectId && assertWritableProject) await assertWritableProject(pool, actor, input.projectId);
  if (actor.allowedSourceIds !== null && (!config.sourceId || !actor.allowedSourceIds.includes(config.sourceId))) fail(403, "Your scope restricts monitoring to pre-approved sources");
  const plan = await resolveMonitorPlan(pool,providers, input.kind, config);
  const [usage, globalBudget, globalUsed, worker] = await Promise.all([
    getProviderDailyUsage(pool, [...new Set(plan.specs.map(s => s.sourceInput.primaryProvider))]),
    getGlobalSocialBudget(pool),
    socialResourcesReservedToday(pool),
    readAutomaticCollectionPolicy(pool),
  ]);
  const blockers: string[] = [];
  const sources = plan.specs.map(({ role, targetLabel, sourceInput }) => {
    const provider = providers.find(p => p.capability.provider === sourceInput.primaryProvider && p.capability.platform === sourceInput.platform);
    if (!provider?.capability.enabled) blockers.push(`Provider ${sourceInput.primaryProvider} is disabled or unavailable`);
    const budget = usage.find(u => u.provider === sourceInput.primaryProvider);
    if (!budget?.enabled || budget.dailyRequests === 0 || budget.dailyResources === 0) blockers.push(`Provider ${sourceInput.primaryProvider} budget is unavailable`);
    const limit = Math.min(50, provider?.capability.requestResourceUpperBound ?? 100);
    const systemResources = providerResourceReservation({ provider: sourceInput.primaryProvider, targetType: sourceInput.target.type,
      pageSize: limit, requestResourceUpperBound: provider?.capability.requestResourceUpperBound });
    const capabilities = providerFilterCapabilities(sourceInput.primaryProvider, sourceInput.target.type);
    const supported = (value: boolean) => value ? "native" as const : "unsupported" as const;
    const target = sourceInput.target;
    const sort = "sort" in target ? target.sort : undefined;
    return { role, targetLabel, platform: sourceInput.platform as "reddit" | "x", provider: sourceInput.primaryProvider,
      target, sampling: sort === "top" || sort === "hot" ? "popular_sample" as const : "recent_discovery" as const,
      filters: {
        query: supported(target.type === "search" || target.type === "community"),
        community: supported(target.type === "community"), sort: supported(capabilities.sortOptions.length > 0),
        timeRange: supported(capabilities.supportsTimeRange),
        engagement: capabilities.engagementFilterMode === "none" ? "unsupported" as const : capabilities.engagementFilterMode,
        excludeReposts: supported(capabilities.supportsExcludeReposts), language: supported(capabilities.supportsLanguage),
        requestedWindow: sourceInput.platform === "reddit" ? "post_filter" as const : "native" as const,
      }, scheduled: { pageSize: limit, requests: 1, systemResources, providerReady: false, providerReadyAt: null as string | null } };
  });
  const { rows: readiness } = await pool.query<{
    ordinal: number; id: string | null; state: string | null; delivery_mode: string | null; automatic_collection_blocked: boolean | null;
    ready: boolean; ready_at: Date | null; fixed_price: boolean; monitor_managed: boolean | null;
    schedule: { enabled?: boolean; pageSize?: number; maxPages?: number; overlapSeconds?: number } | null;
    fetch_policy: { maxItems?: number } | null;
  }>(`SELECT input.ordinal, existing.id, existing.state, existing.delivery_mode, existing.automatic_collection_blocked,
      existing.monitor_managed, existing.schedule, existing.fetch_policy, price.resource_upper=0 AS fixed_price,
      at.value <= NOW() AS ready, CASE WHEN isfinite(at.value) THEN at.value ELSE NULL END AS ready_at
    FROM jsonb_to_recordset($1::jsonb) AS input(ordinal int, platform text, provider text, target jsonb, resources int)
    CROSS JOIN LATERAL (SELECT provider_ready_at(input.provider, input.resources) AS value) at
    LEFT JOIN source_billing_price price ON price.provider=input.provider
    LEFT JOIN LATERAL (
      SELECT cs.id, cs.state, cs.delivery_mode, cs.automatic_collection_blocked, cs.monitor_managed, cs.schedule, cs.fetch_policy
      FROM collection_source cs JOIN source s ON s.id=cs.platform_id
      WHERE ($2::uuid IS NULL OR cs.id=$2) AND s.code=input.platform AND cs.primary_provider=input.provider AND cs.content_kind='post' AND cs.target=input.target
      ORDER BY cs.created_at,cs.id LIMIT 1
    ) existing ON TRUE`, [JSON.stringify(sources.map((s, ordinal) => ({ ordinal, platform: s.platform, provider: s.provider,
      target: s.target, resources: s.scheduled.systemResources }))),config.sourceId??null]);
  for (const row of readiness) {
    const source = sources[row.ordinal];
    if (source.provider === "kaix" && source.target.type === "community" && !source.target.query) {
      const adopt = !row.monitor_managed && !row.schedule?.enabled;
      const size = kaixCommunityScanSize({
        schedule: adopt ? { pageSize: 100, maxPages: 1, overlapSeconds: 3600 } : row.schedule ?? {},
        managed: adopt || Boolean(row.monitor_managed), maxItems: row.fetch_policy?.maxItems,
        providerCap: providers.find(p => p.capability.provider === "kaix")?.capability.requestResourceUpperBound ?? 100,
        fixedPriceStaff: isStaffBrowser(actor) && row.fixed_price && globalBudget.dailySocialItemCeiling === null,
      });
      source.scheduled.pageSize = size;
      source.scheduled.systemResources = size + 1;
    }
    const issue = automaticRestriction(worker, source.provider, row.id, true);
    if (issue) blockers.push(issue.reason);
    source.scheduled.providerReady = !issue && row.ready && !row.automatic_collection_blocked &&
      (!row.id || (row.state === "active" && row.delivery_mode === "pull"));
    source.scheduled.providerReadyAt = row.ready_at?.toISOString() ?? null;
    if (row.state && (row.state !== "active" || row.delivery_mode !== "pull")) blockers.push(`Matching ${source.provider} source is unavailable`);
    if (row.automatic_collection_blocked) blockers.push(`Matching ${source.provider} source has an unresolved paid request`);
    if (!row.ready) blockers.push(row.ready_at ? `Provider ${source.provider} is waiting for its budget or rate limit` : `Provider ${source.provider} budget cannot admit this run`);
  }
  for (const name of new Set(sources.map(s => s.provider))) {
    const group = sources.filter(s => s.provider === name);
    const purchase = await purchaseAdmission(pool, name, group.reduce((n,s) => n+s.scheduled.systemResources,0), { starts: group.length, providers,
      uncappedSchedule:existingMonitor && uncappedMonitor(existingMonitor.id,existingMonitor.revision), batchId:name==='kaix'?existingMonitor?.schedule_purchase_batch_id:null });
    if (purchase.blocker) {
      blockers.push(purchase.blocker);
      for (const source of group) source.scheduled.providerReady = false;
    }
  }
  const cycles = enabled ? 24 / scheduleIntervalHours : 0;
  const estimatedDaily = { requests: sources.length * cycles,
    systemResources: sources.reduce((sum, s) => sum + s.scheduled.systemResources, 0) * cycles };
  if (dailyItemBudget !== null && estimatedDaily.systemResources > dailyItemBudget) blockers.push("The daily monitor budget cannot cover every estimated scheduled run");
  if (globalBudget.dailySocialItemCeiling !== null && globalUsed + sources.reduce((sum, source) => sum + source.scheduled.systemResources, 0) > globalBudget.dailySocialItemCeiling)
    blockers.push("The remaining system social budget cannot cover one run of every source");
  const notes = [enabled ? "Every source is scheduled independently; each dispatch consumes budget."
    : "Saving without a schedule links only existing sources; it does not create sources or start collection.",
    "Daily estimates are an average based on cadence; sharing, quotas and delays may change actual runs.",
    "Personal quotas and concurrent budget use are checked at dispatch, not reserved by this preview.",
    "Requested windows and upstream samples do not establish complete coverage."];
  if (input.kind === "keyword" && config.subreddits?.length && !config.redditKeywordScope)
    notes.push("Subreddits are ignored for keyword monitors unless subreddit scope is selected.");
  if (config.excludeReposts && config.platforms.includes("reddit")) notes.push("Repost filtering applies only to X.");
  return { config, scheduleIntervalHours, dailyItemBudget, sources, estimatedDaily, blockers: enabled ? [...new Set(blockers)] : [], notes };
}

export async function createMonitor(
  pool: Pool,
  actor: Actor,
  providers: ContentProvider[],
  input: Static<typeof MonitorCreateBody>,
  assertWritableProject?: AssertWritableProjectFn,
): Promise<IntelMonitorDto> {
  if(input.config.sourceId) input=await inputForBoundSource(pool,actor,{
    sourceId:input.config.sourceId,name:input.name,enabled:input.enabled??true,
    dailyItemBudget:input.dailyItemBudget??null,scheduleIntervalHours:input.scheduleIntervalHours,projectId:input.projectId,
  });
  let id: string = randomUUID();
  const dailyItemBudget = input.dailyItemBudget ?? null;
  const enabled = input.enabled ?? true;
  const config = newMonitorConfig(input);
  await transaction(pool, async (client) => {
    await lockMonitorLifecycle(client);
    if(config.sourceId) {
      const existing=(await client.query<{id:string}>(`SELECT id FROM intel_monitor WHERE owner_user_id=$1 AND config->>'sourceId'=$2`,[actor.userId,config.sourceId])).rows[0];
      if(existing) { id=existing.id;return; }
    }
    const intervalHours = await assertMonitorSchedulePolicy(client, actor, {
      platforms: config.platforms,
      intervalHours: input.scheduleIntervalHours,
      enabled,
      enabling: enabled,
      sourceId:config.sourceId,
    });
    if (actor.allowedSourceIds !== null && (!config.sourceId || !actor.allowedSourceIds.includes(config.sourceId))) fail(403, "Your scope restricts monitoring to pre-approved sources");
    if (input.projectId && assertWritableProject) {
      await assertWritableProject(client, actor, input.projectId);
    }
    await client.query(
      `INSERT INTO intel_monitor(id, owner_user_id, project_id, kind, name, config, schedule_interval_hours, daily_item_budget, enabled, automatic_authorized, next_due_at, created_at, updated_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,CASE WHEN $9 THEN NOW() ELSE NULL END,NOW(),NOW())`,
      [id, actor.userId, input.projectId ?? null, input.kind, input.name.trim(), config, intervalHours, dailyItemBudget, enabled],
    );
    const sourceIds = await provisionMonitorSources(client, providers, id, input.kind, config, enabled);
    if (enabled) await reconcileMonitorSources(client, sourceIds);
    await syncMonitorPrecomputedScope(client,id);
  });
  return (await loadMonitor(pool, actor, id)).monitor;
}

function resolveMonitorPatchState(
  row: {
    name: string;
    project_id: string | null;
    config: Static<typeof MonitorCreateBody>["config"];
    schedule_interval_hours: number;
    daily_item_budget: number | null;
    enabled: boolean;
  },
  patch: Static<typeof MonitorPatchBody>,
) {
  const nextInterval = patch.scheduleIntervalHours ?? row.schedule_interval_hours;
  const nextEnabled = patch.enabled ?? row.enabled;
  const scheduleChanged = patch.scheduleIntervalHours !== undefined && patch.scheduleIntervalHours !== row.schedule_interval_hours;
  const enabledChanged = patch.enabled !== undefined && patch.enabled !== row.enabled;
  const nextDueExpr = nextEnabled && !row.enabled ? "NOW()" : nextEnabled ? "COALESCE(next_due_at, NOW())" : "NULL";
  return {
    nextName: patch.name?.trim() ?? row.name,
    nextBudget: patch.dailyItemBudget === undefined ? row.daily_item_budget : patch.dailyItemBudget,
    nextProjectId: patch.projectId === undefined ? row.project_id : patch.projectId,
    nextConfig: patch.config ?? row.config,
    nextInterval,
    nextEnabled,
    nextDueExpr,
    scheduleChanged,
    enabledChanged,
    needsPolicyCheck: Boolean(patch.config || scheduleChanged || (enabledChanged && nextEnabled)),
    enabling: Boolean(nextEnabled) && (!row.enabled || enabledChanged),
  };
}

export async function updateMonitor(
  pool: Pool,
  actor: Actor,
  providers: ContentProvider[],
  id: string,
  patch: Static<typeof MonitorPatchBody>,
  assertWritableProject?: AssertWritableProjectFn,
): Promise<IntelMonitorDto> {
  await transaction(pool, async (client) => {
    await lockMonitorLifecycle(client);
    const row = await selectMonitor(client, actor, id, true);
    if (row.revision !== patch.revision) fail(409, "Monitor changed; reload before saving");
    if(patch.config && (row.config.sourceId || patch.config.sourceId)) fail(422,'Bound source targets are fixed; create tracking from the new source');
    if(patch.enabled===true && row.config.sourceId && (await client.query(`SELECT 1 FROM intel_monitor_source ms
      JOIN collection_source cs ON cs.id=ms.collection_source_id WHERE ms.monitor_id=$1 AND ms.authorization_scope IS NOT NULL
        AND ms.authorization_scope IS DISTINCT FROM jsonb_build_object('target',cs.target,'provider',cs.primary_provider) LIMIT 1`,[id])).rowCount)
      fail(409,'Bound source target changed; restore its target or track a new source');
    const next = resolveMonitorPatchState(row, patch);
    if(patch.enabled===true && !row.automatic_authorized) {
      next.enabling=true;next.needsPolicyCheck=true;next.nextDueExpr='NOW()';
    }
    if (patch.config) {
      next.nextConfig = { ...patch.config,
        sort: patch.config.sort ?? row.config.sort ?? (row.kind === "keyword" ? "top" : row.kind === "community_bundle" ? "hot" : "new"),
        scheduleMode: patch.config.scheduleMode ?? row.config.scheduleMode ??
          (patch.config.redditKeywordScope === "subreddits" ? "per_source" : undefined),
      };
    }

    if (next.needsPolicyCheck || (patch.enabled===true && !row.automatic_authorized)) {
      await assertMonitorSchedulePolicy(client, actor, {
        platforms: (next.nextConfig as Static<typeof MonitorCreateBody>["config"]).platforms,
        intervalHours: next.nextInterval,
        enabled: next.nextEnabled,
        enabling: next.enabling || !row.automatic_authorized,
        excludeMonitorId: id,
        sourceId:row.config.sourceId,
      });
    }
    if (patch.projectId && assertWritableProject) {
      await assertWritableProject(client, actor, patch.projectId);
    }

    await client.query(
      `UPDATE intel_monitor
       SET name=$2, project_id=$3, config=$4, schedule_interval_hours=$5, daily_item_budget=$6, enabled=$7,
           paused_reason=CASE WHEN $7 THEN NULL ELSE paused_reason END,
           next_due_at=${next.nextDueExpr},
           schedule_purchase_batch_id=CASE WHEN $8 THEN NULL ELSE schedule_purchase_batch_id END,
           automatic_authorized=CASE WHEN NOT $7 THEN false WHEN $9 THEN true WHEN $8 THEN false ELSE automatic_authorized END,
           revision=revision+1, updated_at=NOW()
       WHERE id=$1`,
      [id, next.nextName, next.nextProjectId, next.nextConfig, next.nextInterval, next.nextBudget, next.nextEnabled, Boolean(patch.config), patch.enabled===true],
    );
    if (patch.config || next.enabling) {
      const affectedSourceIds = await provisionMonitorSources(client, providers, id, row.kind, next.nextConfig, next.nextEnabled);
      if (next.enabling) {
        await client.query("UPDATE intel_monitor_source SET next_due_at=NOW() WHERE monitor_id=$1", [id]);
      }
      if (next.nextEnabled && next.nextConfig.scheduleMode === "per_source") {
        await client.query(`UPDATE intel_monitor SET next_due_at=(SELECT MIN(COALESCE(ms.next_due_at, NOW()))
          FROM intel_monitor_source ms WHERE ms.monitor_id=$1) WHERE id=$1`, [id]);
      }
      if (actor.allowedSourceIds !== null) await selectMonitor(client, actor, id);
      await reconcileMonitorSources(client, affectedSourceIds);
    } else if (next.enabledChanged || next.scheduleChanged) {
      await reconcileMonitorSources(client, await monitorSourceIds(client, id));
    }
    if (!next.nextEnabled || patch.config || (next.nextBudget !== null && (row.daily_item_budget === null || next.nextBudget < row.daily_item_budget))) {
      await cancelUnstartedMonitorHydrations(client, id);
    }
    await syncMonitorPrecomputedScope(client,id);
  });
  return (await loadMonitor(pool, actor, id)).monitor;
}

export async function createMonitorFromSource(pool: Pool, actor: Actor, providers: ContentProvider[], input: Static<typeof MonitorFromSourceBody>, assertWritableProject?: AssertWritableProjectFn) {
  return createMonitor(pool,actor,providers,await inputForBoundSource(pool,actor,input),assertWritableProject);
}

export async function previewMonitorFromSource(pool: Pool, actor: Actor, providers: ContentProvider[], input: Static<typeof MonitorFromSourceBody>, assertWritableProject?: AssertWritableProjectFn) {
  return previewMonitorPlan(pool,actor,providers,await inputForBoundSource(pool,actor,input),assertWritableProject);
}

export async function authorizeMonitorSchedule(pool: Pool, actor: Actor, providers: ContentProvider[], id: string, input: Static<typeof MonitorScheduleAuthorizationBody>) {
  await transaction(pool,async client=>{
    await lockMonitorLifecycle(client);
    const initial=await loadMonitor(client,actor,id);
    // Dispatch locks sources before billing and monitor rows. Preserve that order.
    await lockCollectionSources(client,initial.sourceIds);
    if(!initial.sourceIds.length) fail(422,'Monitor has no sources');
    const sources=await listSourcesByIds(client,initial.sourceIds);
    if(!sources.some(s=>s.primaryProvider==='kaix')) fail(422,'This monitor has no scheduled Kaix purchases');
    const batchId=await authorizeMonitorPurchase(client,actor,id,input.maximumUsd,providers);
    const row=await selectMonitor(client,actor,id,true);
    if(row.revision!==input.revision) fail(409,'Monitor changed; reload before approving');
    await client.query(`UPDATE intel_monitor SET schedule_purchase_batch_id=$2,revision=revision+1,updated_at=now() WHERE id=$1`,[id,batchId]);
    await wakeManagedSources(client,initial.sourceIds);
    await notifyChannel(client,'collection_jobs_ready');
  });
  return (await loadMonitor(pool,actor,id)).monitor;
}

export async function deleteMonitor(pool: Pool, actor: Actor, id: string, revision: number): Promise<{ deleted: true }> {
  return transaction(pool, async (client) => {
    await lockMonitorLifecycle(client);
    const row = await selectMonitor(client, actor, id, true);
    if (row.revision !== revision) fail(409, "Monitor changed; reload before deleting");
    const affectedSourceIds = await monitorSourceIds(client, id);
    await client.query("DELETE FROM intel_rollup_bucket WHERE scope_kind='monitor' AND scope_id=$1", [id]);
    await client.query("DELETE FROM intel_monitor WHERE id=$1", [id]);
    await reconcileMonitorSources(client, affectedSourceIds);
    await cancelUnstartedMonitorHydrations(client, id);
    return { deleted: true };
  });
}

async function readMonitorResourcesUsedToday(db: Pool | PoolClient, monitorId: string): Promise<number> {
  const { rows: [usage] } = await db.query<{ used: number }>(
    `SELECT COALESCE(resources_reserved, 0)::int AS used FROM intel_monitor_usage
     WHERE monitor_id=$1 AND day=(NOW() AT TIME ZONE 'UTC')::date`,
    [monitorId],
  );
  return usage?.used ?? 0;
}

async function recordMonitorUsage(
  client: PoolClient,
  monitorId: string,
  requests: number,
  resources: number,
) {
  if (requests <= 0 && resources <= 0) return;
  await client.query(
    `INSERT INTO intel_monitor_usage(monitor_id, day, requests, resources_reserved)
     VALUES($1, (NOW() AT TIME ZONE 'UTC')::date, $2, $3)
     ON CONFLICT (monitor_id, day) DO UPDATE SET
       requests=intel_monitor_usage.requests+$2,
       resources_reserved=intel_monitor_usage.resources_reserved+$3`,
    [monitorId, requests, resources],
  );
}

export async function estimateMonitorRun(
  pool: Pool,
  actor: Actor,
  id: string,
  body: Static<typeof MonitorCollectBody>,
  providers: ContentProvider[],
) {
  const [[{ monitor, sourceIds }], monitorUsedToday] = await Promise.all([
    loadMonitor(pool, actor, [id]),
    readMonitorResourcesUsedToday(pool, id),
  ]);
  return estimateMonitorCollection(pool, {
    monitorId: id,
    sources: await listSourcesByIds(pool, sourceIds),
    providers,
    dailyItemBudget: monitor.dailyItemBudget,
    monitorUsedToday,
    limitPerSource: body.limitPerSource ?? 50,
    includeComments: Boolean(body.includeComments),
    maxCommentPosts: body.maxCommentPosts,
    maxCommentsPerPost: body.maxCommentsPerPost ?? 15,
  });
}

export async function triggerMonitorCollect(
  pool: Pool,
  actor: Actor,
  providers: ContentProvider[],
  id: string,
  idempotencyKey: string,
  body: Static<typeof MonitorCollectBody>,
) {
  const [[{ monitor, sourceIds }], initialUsedToday] = await Promise.all([
    loadMonitor(pool, actor, [id]),
    readMonitorResourcesUsedToday(pool, id),
  ]);
  if (!sourceIds.length) fail(422, "Monitor has no linked collection sources");
  const limit = body.limitPerSource ?? 50;
  const includeComments = Boolean(body.includeComments);
  const { maxCommentPosts } = body;
  const maxCommentsPerPost = body.maxCommentsPerPost ?? 15;
  const estimate = await estimateMonitorCollection(pool, {
    sources: await listSourcesByIds(pool, sourceIds),
    providers,
    dailyItemBudget: monitor.dailyItemBudget,
    monitorUsedToday: initialUsedToday,
    limitPerSource: limit,
    includeComments, maxCommentPosts,
    maxCommentsPerPost,
  });
  // Fingerprint client intent, not the server's newly generated absolute window.
  const requestHash = createHash("sha256").update(canonical({
    monitorId: id, revision: monitor.revision, lookbackHours: body.lookbackHours ?? 168,
    limit, includeComments, maxCommentPosts, maxCommentsPerPost,
  })).digest("hex");
  const to = new Date();
  const from = new Date(to.getTime() - (body.lookbackHours ?? 168) * 3_600_000);
  const outcome = await transaction(pool, async (client) => {
    const current = await selectMonitor(client, actor, id, true);
    if (current.revision !== monitor.revision) fail(409, "Monitor changed; reload before collecting");
    const lockedUsedToday = await readMonitorResourcesUsedToday(client, id);
    const rejectCreate = !current.enabled
      ? { statusCode: 409, message: "Monitor is disabled; enable it before collecting" }
      : undefined;
    const jobIds: string[] = [];
    let createdCount = 0;
    let newlyReserved = 0;
    for (const sourceId of sourceIds) {
      const res = await enqueueCollectionForSource(client, actor, providers, {
        sourceId,
        from: from.toISOString(),
        to: to.toISOString(),
        limit,
        includeComments, maxCommentPosts,
        maxCommentsPerPost,
        requestKey: `${idempotencyKey}:${sourceId}`,
        requestHash,
        rejectCreate,
      });
      jobIds.push(res.jobId);
      if (res.created) {
        createdCount += 1;
        newlyReserved += res.personalResources;
      }
    }
    const anyCreated = createdCount > 0;
    // Replays must remain retrievable after quotas change. New jobs and their
    // personal/monitor reservations roll back together if the budget rejects.
    const owner = current.owner_user_id ? await getUserRoleStatus(client, current.owner_user_id) : null;
    const dailyBudget = owner?.role === "owner" || owner?.role === "admin" || current.daily_item_budget === null
      ? null : Number(current.daily_item_budget);
    if (anyCreated && dailyBudget !== null && lockedUsedToday + newlyReserved > dailyBudget) {
      fail(
        422,
        `Estimated collection (${lockedUsedToday + newlyReserved} today with this run) exceeds monitor daily budget (${dailyBudget})`,
      );
    }
    if (anyCreated && estimate.exceedsSystemCeiling) {
      fail(429, `Estimated collection would exceed ${estimate.systemDailyCeiling}/day system social ceiling`);
    }
    if (anyCreated) {
      await recordMonitorUsage(client, id, createdCount, newlyReserved);
    }
    return { jobIds, anyCreated };
  });
  if (outcome.anyCreated) await notifyChannel(pool, "collection_jobs_ready");
  return { monitorId: id, jobIds: outcome.jobIds, estimatedMaxItems: estimate.estimatedMaxItems };
}

export async function listLegacyMonitorSources(pool: Pool, actor: Actor) {
  if (!isStaffBrowser(actor)) fail(403, "Administrator browser session required");
  const candidates = await listLegacySources(pool);
  if (!candidates.length) return { items: [] };
  const { rows: refs } = await pool.query<{
    collection_source_id: string;
    total_refs: number;
    enabled_refs: number;
    monitor_ids: string[];
  }>(
    `SELECT ms.collection_source_id,
       COUNT(*)::int AS total_refs,
       COUNT(*) FILTER (WHERE m.enabled)::int AS enabled_refs,
       ARRAY_AGG(m.id ORDER BY m.created_at) AS monitor_ids
     FROM intel_monitor_source ms
     JOIN intel_monitor m ON m.id = ms.monitor_id
     WHERE ms.collection_source_id = ANY($1::uuid[])
     GROUP BY ms.collection_source_id`,
    [candidates.map((c) => c.id)],
  );
  const refMap = new Map(refs.map((r) => [r.collection_source_id, r]));
  return {
    items: candidates.map((c) => {
      const ref = refMap.get(c.id);
      const totalRefs = ref?.total_refs ?? 0;
      const enabledRefs = ref?.enabled_refs ?? 0;
      const classification = totalRefs > 0
        ? "monitor_derived" as const
        : c.feedLane === "monitor_only"
          ? "unclassified" as const
          : "operator_owned" as const;
      return {
        ...c,
        classification,
        totalMonitorRefs: totalRefs,
        enabledMonitorRefs: enabledRefs,
        monitorIds: ref?.monitor_ids ?? [],
      };
    }),
  };
}

export async function reconcileLegacyMonitorSource(
  pool: Pool,
  actor: Actor,
  sourceId: string,
  body: { action: "pause_schedule" | "claim_monitor_managed"; revision: number },
) {
  if (!isStaffBrowser(actor)) fail(403, "Administrator browser session required");
  await transaction(pool, async (client) => {
    await lockMonitorLifecycle(client);
    await reconcileLegacySource(client, actor, sourceId, body.action, body.revision);
    if (body.action === "claim_monitor_managed") {
      await reconcileMonitorSources(client, [sourceId]);
    }
  });
  return { reconciled: true, sourceId, action: body.action };
}

async function isMonitorOwnerEntitled(
  client: PoolClient,
  ownerUserId: string | null,
  intervalHours: number,
  provider: string,
  sourceId: string,
): Promise<{ ok: boolean; viewerPolicy?: Awaited<ReturnType<typeof loadEffectivePolicyForUser>>; enforceMonitorBudget?: boolean }> {
  if (!ownerUserId) return { ok: false };
  const user = await getUserRoleStatus(client, ownerUserId);
  if (!user || user.status !== "active") return { ok: false };
  if (user.role === "owner" || user.role === "admin") return { ok: true, viewerPolicy: await loadEffectivePolicyForUser(client, ownerUserId, true) };
  const policy = await loadEffectivePolicyForUser(client, ownerUserId, true);
  if (
    !policy.allowAutoSchedule ||
    policy.maxScheduledTasks <= 0 ||
    (policy.allowedSourceIds !== null && !policy.allowedSourceIds.includes(sourceId)) ||
    intervalHours < policy.minScheduleIntervalHours ||
    !policy.allowedProviders.includes(provider)
  ) {
    return { ok: false };
  }
  return { ok: true, viewerPolicy: policy, enforceMonitorBudget: true };
}

export async function authorizeScheduledSourceDispatch(
  client: PoolClient,
  info: { sourceId: string; provider: string; resources: number; jobId?: string; editorial?: boolean; monitorId?: string; continuation?: string[]; retryOwner?: string },
): Promise<{ admitted: boolean; monitorIds?: string[]; deferReason?: string; deferUntilIso?: string }> {
  const { rows: monitors } = await client.query<{
    id: string;
    owner_user_id: string | null;
    schedule_interval_hours: number;
    daily_item_budget: number | null;
    next_due_at: Date | null;
    per_source: boolean;
    due: boolean;
  }>(
    `SELECT m.id, m.owner_user_id, m.schedule_interval_hours, m.daily_item_budget,
       COALESCE(m.config->>'scheduleMode'='per_source', false) AS per_source,
       COALESCE(CASE WHEN m.config->>'scheduleMode'='per_source' THEN ms.next_due_at ELSE m.next_due_at END<=now(),true) AS due,
       CASE WHEN m.config->>'scheduleMode'='per_source' THEN ms.next_due_at ELSE m.next_due_at END AS next_due_at
     FROM intel_monitor_source ms
     JOIN intel_monitor m ON m.id=ms.monitor_id
     JOIN collection_source cs ON cs.id=ms.collection_source_id
     WHERE ms.collection_source_id=$1 AND ms.authorization_scope=jsonb_build_object('target',cs.target,'provider',cs.primary_provider)
       AND m.enabled=TRUE AND m.automatic_authorized AND ($2::uuid IS NULL OR m.id=$2)
       AND ($3::uuid[] IS NULL OR m.id=ANY($3)) AND ($4::uuid IS NULL OR m.owner_user_id=$4)
     ORDER BY m.id FOR UPDATE OF m, ms`,
    [info.sourceId,info.monitorId??null,info.continuation??null,info.retryOwner??null],
  );
  if (!monitors.length) {
    if (info.editorial && !(await client.query('SELECT 1 FROM intel_monitor_source WHERE collection_source_id=$1 LIMIT 1',[info.sourceId])).rowCount) return {admitted:true};
    return { admitted: false, deferReason: "needs_owner" };
  }

  const pausedIds: string[] = [];
  const deferredIds: string[] = [];
  const duePaying: Array<{ id: string; intervalHours: number; perSource: boolean; ownerUserId:string; policy:Awaited<ReturnType<typeof loadEffectivePolicyForUser>> }> = [];

  let billingUserId: string | undefined;
  let nextDue: Date | undefined;
  for (const m of monitors) {
    const ent = await isMonitorOwnerEntitled(client, m.owner_user_id, m.schedule_interval_hours, info.provider, info.sourceId);
    if (!ent.ok) {
      pausedIds.push(m.id);
      continue;
    }
    // A confirmed rejection already reserved this page. A new page must
    // debit again, but only for the monitors admitted for this scan.
    if (info.retryOwner) return {admitted:true, monitorIds:info.continuation};
    if (!info.continuation && !m.due && m.next_due_at) {
      if (!nextDue || m.next_due_at < nextDue) nextDue = m.next_due_at;
      continue;
    }
    const used = await readMonitorResourcesUsedToday(client, m.id);
    if (ent.enforceMonitorBudget && m.daily_item_budget !== null && used + info.resources > m.daily_item_budget) {
      deferredIds.push(m.id);
      continue;
    }
    duePaying.push({ id: m.id, intervalHours: m.schedule_interval_hours, perSource: m.per_source, ownerUserId:m.owner_user_id!,policy:ent.viewerPolicy! });
  }

  if (pausedIds.length > 0) {
    await client.query(
      `UPDATE intel_monitor SET enabled=FALSE, paused_reason='policy_revoked', revision=revision+1, updated_at=NOW()
       WHERE id=ANY($1::uuid[])`,
      [pausedIds],
    );
    await reconcileMonitorSources(client, [info.sourceId]);
  }

  for(const candidate of duePaying){
    if(await checkAndDebitViewerQuota(client,candidate.ownerUserId,info.provider,info.resources,candidate.policy)){billingUserId=candidate.ownerUserId;break;}
  }
  if(duePaying.length && !billingUserId){deferredIds.push(...duePaying.map(m=>m.id));duePaying.length=0;}
  if (duePaying.length > 0) {
    if (info.jobId) await assignScheduledBillingPrincipal(client, info.jobId, billingUserId!);
    for (const m of duePaying) {
      await recordMonitorUsage(client, m.id, 1, info.resources);
      if (info.continuation) continue;
      await client.query(
        `UPDATE intel_monitor_source SET next_due_at=NOW() + make_interval(hours => $3)
         WHERE monitor_id=$1 AND collection_source_id=$2`,
        [m.id, info.sourceId, m.intervalHours],
      );
      await client.query(
        `UPDATE intel_monitor SET last_dispatched_at=NOW(),
           next_due_at=CASE WHEN $2 THEN
             (SELECT MIN(COALESCE(ms.next_due_at, NOW())) FROM intel_monitor_source ms WHERE ms.monitor_id=$1)
             ELSE NOW() + make_interval(hours => $3) END
         WHERE id=$1`,
        [m.id, m.perSource, m.intervalHours],
      );
    }
    return { admitted: true, monitorIds:duePaying.map(m=>m.id) };
  }

  if (pausedIds.length === monitors.length) {
    return { admitted: false, deferReason: "Monitor auto-schedule entitlement revoked before dispatch" };
  }
  if (deferredIds.length > 0) {
    const { rows: [utcTomorrow] } = await client.query<{ iso: string }>(
      "SELECT ((date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC')::text AS iso",
    );
    return {
      admitted: false,
      deferReason: "Monitor daily budget or viewer quota reached; waiting for UTC day reset",
      deferUntilIso: new Date(utcTomorrow.iso).toISOString(),
    };
  }
  return { admitted: false, deferReason: "Waiting for next monitor window", deferUntilIso:nextDue?.toISOString() };
}
