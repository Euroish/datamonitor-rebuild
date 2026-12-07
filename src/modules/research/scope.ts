import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { ContentPlatform } from "../../../packages/contracts/src/common";
import type { Filter } from "../../../packages/contracts/src/content";
import type {
  AnalysisScopeRequest,
  AdhocResearchScopeRequest,
  MonitorResearchScopeRequest,
  NormalizedAnalysisScope,
  NormalizedMonitorResearchScope,
  ResearchBatchNode,
  ResearchScopeTreeResponse,
  ResearchTargetGroup,
} from "../../../packages/contracts/src/research";
import { fail } from "../../shared/errors";
import { transaction } from "../../storage/db";
import { refreshBrowserActor, refreshMachineActor } from "../access/index";
import {
  batchMembership,
  contentVisibility,
  listSourcesByIds,
  loadAuthorizedBatches,
} from "../collection/index";
import type { Scope } from "../../../packages/contracts/src/analytics-scope";
import { compileContentFilter, contentSourceTables, contentTables, type AnalyticsScopeAccess } from "../content/index";
import { loadMonitor } from "../intelligence/index";
import { loadProjectAccess, type Project } from "../projects/index";

export async function resolveAnalyticsScopeAccess(db: Pool | PoolClient, actor: Actor, scope: Scope): Promise<AnalyticsScopeAccess> {
  const revisions: unknown[] = [];
  let sourceIds: string[] | undefined;
  let filter: Filter = {};
  let visibility = contentVisibility(actor);
  let pullOnly = false;
  if (scope.projectId) {
    const project = await loadProjectAccess(db, actor, scope.projectId);
    revisions.push(["project", project.id, project.revision]);
    filter = project.filter;
    sourceIds = project.source_ids;
    pullOnly = project.dataset_mode === "source_filter" && !project.include_push_in_trends && !project.filter.deliveryMode;
    if (project.dataset_mode === "batch") {
      const batches = await loadAuthorizedProjectBatches(db, actor, project);
      sourceIds = [...new Set(batches.map(b => b.sourceId))];
      visibility = batchMembership(batches.map(b => b.batchId), actor);
    }
  }
  if (scope.monitorIds) {
    const monitors = await Promise.all(scope.monitorIds.map(id => loadMonitor(db, actor, id)));
    const union = new Set(monitors.flatMap(m => m.sourceIds));
    if(monitors.every(m=>m.monitor.config.bindingMode==='bind_existing')){
      const communities=[...new Set(monitors.flatMap(m=>m.monitor.config.subreddits??[]))];
      filter={...filter,communities:filter.communities?filter.communities.filter(c=>communities.includes(c)):communities};
    }
    sourceIds = sourceIds ? sourceIds.filter(id => union.has(id)) : [...union].sort();
    revisions.push(...monitors.map(m => ["monitor", m.monitor.id, m.monitor.revision]));
  }
  return { sourceIds, filter, visibility, pullOnly, revision: revisions };
}

export interface AuthorizedTargetMember {
  targetKey: string;
  targetLabel: string;
  targetType: string;
  sourceId: string;
  platform: ContentPlatform;
  batches: ResearchBatchNode[];
}

export interface ScopedResearchContext {
  dataset: { mode: Project["dataset_mode"]; filter: Filter; includePushInTrends: boolean };
  revision: number;
  dataVersion: string;
  targetGroups: ResearchTargetGroup[];
  scope: NormalizedMonitorResearchScope;
  /** Non-empty only when emptySelection is false */
  effectiveBatchMappings: Array<{
    batchId: string;
    sourceId: string;
    targetKey: string;
    targetLabel: string;
    targetType: string;
  }>;
  effectiveSourceMappings: Array<{
    sourceId: string;
    targetKey: string;
    targetLabel: string;
    targetType: string;
  }>;
  useBatchMappings: boolean;
}

export interface ResolvedResearchContext extends ScopedResearchContext {
  project: Project;
  scope: NormalizedAnalysisScope;
}

export function deriveTargetIdentity(source: {
  id: string;
  label: string;
  target: Record<string, unknown>;
}): { key: string; label: string; targetType: string } {
  const t = source.target ?? {};
  const targetType = typeof t.type === "string" ? t.type : "source";
  if (targetType === "search" && typeof t.query === "string" && t.query.trim()) {
    const q = t.query.trim();
    return { key: `search:${q.toLowerCase()}`, label: q, targetType: "search" };
  }
  if (targetType === "community" && typeof t.community === "string" && t.community.trim()) {
    const c = t.community.trim().replace(/^r\//i, "");
    const query = typeof t.query === "string" ? t.query.trim() : "";
    return query
      ? { key: `community:${c.toLowerCase()}:query:${encodeURIComponent(query)}`, label: `r/${c} · ${query}`, targetType: "community" }
      : { key: `community:${c.toLowerCase()}`, label: `r/${c}`, targetType: "community" };
  }
  if (targetType === "account" && typeof t.account === "string" && t.account.trim()) {
    const a = t.account.trim().replace(/^@/, "");
    return { key: `account:${a.toLowerCase()}`, label: `@${a}`, targetType: "account" };
  }
  return { key: `source:${source.id}`, label: source.label, targetType };
}

function buildTargetGroups(
  sources: Awaited<ReturnType<typeof listSourcesByIds>>,
  batches: Array<{
    batchId: string;
    jobId: string | null;
    sourceId: string;
    sourceLabel: string;
    platform: string;
    provider: string;
    deliveryMode: string;
    label: string;
    itemCount: number;
    visibility: "private" | "shared";
    status: "enabled" | "disabled" | "removed" | "source_linked";
    createdAt: string;
  }>,
): ResearchTargetGroup[] {
  const byKey = new Map<
    string,
    {
      key: string;
      label: string;
      targetType: string;
      platforms: Set<ContentPlatform>;
      sourceIds: Set<string>;
      batches: ResearchBatchNode[];
    }
  >();
  const sourceTargetMap = new Map<string, { key: string; label: string; targetType: string; platform: ContentPlatform }>();

  for (const s of sources) {
    const ident = deriveTargetIdentity({ id: s.id, label: s.label, target: s.target as Record<string, unknown> });
    sourceTargetMap.set(s.id, { ...ident, platform: s.platform as ContentPlatform });
    let grp = byKey.get(ident.key);
    if (!grp) {
      grp = {
        key: ident.key,
        label: ident.label,
        targetType: ident.targetType,
        platforms: new Set<ContentPlatform>(),
        sourceIds: new Set<string>(),
        batches: [],
      };
      byKey.set(ident.key, grp);
    }
    grp.platforms.add(s.platform as ContentPlatform);
    grp.sourceIds.add(s.id);
  }

  for (const b of batches) {
    const known = sourceTargetMap.get(b.sourceId);
    const key = known?.key ?? `source:${b.sourceId}`;
    const label = known?.label ?? b.sourceLabel;
    const targetType = known?.targetType ?? "source";
    let grp = byKey.get(key);
    if (!grp) {
      grp = {
        key,
        label,
        targetType,
        platforms: new Set<ContentPlatform>(),
        sourceIds: new Set<string>(),
        batches: [],
      };
      byKey.set(key, grp);
    }
    grp.platforms.add(b.platform as ContentPlatform);
    grp.sourceIds.add(b.sourceId);
    grp.batches.push({
      batchId: b.batchId,
      jobId: b.jobId,
      sourceId: b.sourceId,
      sourceLabel: b.sourceLabel,
      platform: b.platform as ContentPlatform,
      provider: b.provider,
      deliveryMode: b.deliveryMode,
      label: b.label,
      itemCount: b.itemCount,
      visibility: b.visibility,
      status: b.status,
      createdAt: (b.createdAt as unknown) instanceof Date ? (b.createdAt as unknown as Date).toISOString() : String(b.createdAt ?? ""),
    });
  }

  return [...byKey.values()]
    .map((g) => ({
      key: g.key,
      label: g.label,
      targetType: g.targetType,
      platforms: [...g.platforms].sort(),
      sourceIds: [...g.sourceIds].sort(),
      batchCount: g.batches.length,
      totalBatchItems: g.batches.reduce((sum, b) => sum + b.itemCount, 0),
      batches: g.batches.sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

async function loadAuthorizedProjectBatches(
  db: Pool | PoolClient,
  actor: Actor,
  project: Project,
  requestedBatchIds?: string[],
) {
  if (project.dataset_mode === "batch") {
    const { rows } = await db.query<{ batch_id: string; status: "enabled" | "disabled" }>(
      `SELECT batch_id, status FROM monitor_project_batch
       WHERE project_id=$1 AND status='enabled'
       ORDER BY added_at DESC, batch_id DESC`,
      [project.id],
    );
    const authorized = await loadAuthorizedBatches(
      db,
      actor,
      rows.map((r) => r.batch_id),
    );
    const authMap = new Map(authorized.map((b) => [b.batchId, b]));
    return rows.flatMap((r) => {
      const b = authMap.get(r.batch_id);
      return b ? [{ ...b, status: r.status }] : [];
    });
  }

  if (!project.source_ids.length) return [];
  const { rows } = await db.query<{ id: string }>(
    `SELECT cb.id FROM collection_batch cb
     WHERE cb.collection_source_id = ANY($1::uuid[])
       AND cb.discarded_at IS NULL
       AND ($2::uuid[] IS NULL OR cb.collection_source_id = ANY($2::uuid[]))
       AND (NOT $3::boolean OR cb.visibility = 'shared' OR cb.created_by_user_id = $4::uuid)
       AND ($5::uuid[] IS NULL OR cb.id = ANY($5::uuid[]))
     ORDER BY cb.created_at DESC, cb.id DESC
     LIMIT CASE WHEN $5::uuid[] IS NULL THEN 200 END`,
    [project.source_ids, actor.allowedSourceIds, actor.role === "viewer", actor.userId ?? null, requestedBatchIds ?? null],
  );
  const authorized = await loadAuthorizedBatches(
    db,
    actor,
    rows.map((r) => r.id),
  );
  return authorized.map((b) => ({ ...b, status: "source_linked" as const }));
}

function computeDataVersion(
  project: Project,
  targetGroups: ResearchTargetGroup[],
  latestDiscoveryIso: string | null,
): string {
  const sig = {
    id: project.id,
    rev: project.revision,
    mode: project.dataset_mode,
    sources: [...project.source_ids].sort(),
    batches: targetGroups
      .flatMap((g) => g.batches.map((b) => `${b.batchId}:${b.itemCount}:${b.status}`))
      .sort(),
    latestDiscoveryIso,
  };
  return createHash("sha256").update(JSON.stringify(sig)).digest("hex").slice(0, 16);
}

export async function loadResearchDataVersion(
  db: Pool | PoolClient,
  actor: Actor,
  projectId: string,
): Promise<{ project: Project; dataVersion: string }> {
  const project = await loadProjectAccess(db, actor, projectId);
  const batches = await loadAuthorizedProjectBatches(db, actor, project);
  const authorizedSourceIds = actor.allowedSourceIds === null
    ? [...new Set([...project.source_ids, ...batches.map((batch) => batch.sourceId)])]
    : [...new Set([...project.source_ids, ...batches.map((batch) => batch.sourceId)])]
        .filter((id) => actor.allowedSourceIds!.includes(id));
  let latestDiscoveryIso: string | null = null;
  if (authorizedSourceIds.length > 0) {
    const { rows } = await db.query<{ latest: Date | null }>(
      `SELECT MAX(last_fetched_at) AS latest
       FROM content_discovery
       WHERE collection_source_id = ANY($1::uuid[])`,
      [authorizedSourceIds],
    );
    latestDiscoveryIso = rows[0]?.latest ? rows[0].latest.toISOString() : null;
  }
  const batchSig = batches
    .map((batch) => `${batch.batchId}:${batch.itemCount}:${batch.status}`)
    .sort();
  const dataVersion = createHash("sha256").update(JSON.stringify({
    id: project.id,
    rev: project.revision,
    mode: project.dataset_mode,
    sources: [...project.source_ids].sort(),
    batches: batchSig,
    latestDiscoveryIso,
  })).digest("hex").slice(0, 16);
  return { project, dataVersion };
}

export async function resolveResearchContext(
  db: Pool | PoolClient,
  actor: Actor,
  projectId: string,
  input: AnalysisScopeRequest = {},
): Promise<ResolvedResearchContext> {
  const project = await loadProjectAccess(db, actor, projectId);
  validateResearchWindow(input);
  const batches = await loadAuthorizedProjectBatches(db, actor, project, input.batchIds);
  const allSourceIds = [...new Set([...project.source_ids, ...batches.map((b) => b.sourceId)])];
  const sources = await listSourcesByIds(db, allSourceIds);
  const targetGroups = buildTargetGroups(sources, batches);

  const authorizedSourceIds =
    actor.allowedSourceIds === null
      ? allSourceIds
      : allSourceIds.filter((id) => actor.allowedSourceIds!.includes(id));

  let latestDiscoveryIso: string | null = null;
  if (authorizedSourceIds.length > 0) {
    const { rows } = await db.query<{ latest: Date | null }>(
      `SELECT MAX(last_fetched_at) AS latest
       FROM content_discovery
       WHERE collection_source_id = ANY($1::uuid[])`,
      [authorizedSourceIds],
    );
    latestDiscoveryIso = rows[0]?.latest ? rows[0].latest.toISOString() : null;
  }
  const dataVersion = computeDataVersion(project, targetGroups, latestDiscoveryIso);
  return {
    project,
    dataset: { mode: project.dataset_mode, filter: project.filter, includePushInTrends: project.include_push_in_trends },
    revision: project.revision,
    dataVersion,
    targetGroups,
    ...selectResearchScope<NormalizedAnalysisScope["timeBasis"]>(targetGroups, project.dataset_mode, project.thread_aware, input, "published"),
  };
}

export async function resolveMonitorResearchContext(
  db: Pool | PoolClient,
  actor: Actor,
  monitorId: string,
  input: MonitorResearchScopeRequest = {},
): Promise<ScopedResearchContext> {
  if ("batchIds" in input) fail(422, "Monitor research does not support batch selection");
  if (input.sourceIds !== undefined && input.targetKeys !== undefined) {
    fail(422, "Select either sourceIds or targetKeys, not both");
  }
  const { monitor, sourceIds } = await loadMonitor(db, actor, monitorId);
  validateResearchWindow(input);
  const sources = await listSourcesByIds(db, sourceIds);
  const targetGroups = buildTargetGroups(sources, []);
  let latestDiscoveryIso: string | null = null;
  if (sourceIds.length) {
    const { rows: [row] } = await db.query<{ latest: Date | null }>(
      "SELECT MAX(last_fetched_at) AS latest FROM content_discovery WHERE collection_source_id = ANY($1::uuid[])",
      [sourceIds],
    );
    latestDiscoveryIso = row.latest?.toISOString() ?? null;
  }
  const dataVersion = createHash("sha256").update(JSON.stringify({
    monitorId, revision: monitor.revision, sourceIds: [...sourceIds].sort(), latestDiscoveryIso,
  })).digest("hex").slice(0, 16);
  return {
    dataset: { mode: "source_filter", filter: {}, includePushInTrends: true },
    revision: monitor.revision,
    dataVersion,
    targetGroups,
    ...selectResearchScope(targetGroups, "source_filter", false, input, "published_at_or_first_seen"),
  };
}

export async function resolveAdhocResearchContext(
  db: Pool | PoolClient, actor: Actor, ownerId: string, input: AdhocResearchScopeRequest = {},
): Promise<ScopedResearchContext> {
  if (actor.userId !== ownerId) fail(404, "Research scope not found");
  validateResearchWindow(input);
  if (input.targetKeys !== undefined) fail(422, "Independent research selects sources or batches, not target keys");
  if (input.batchIds !== undefined && input.sourceIds !== undefined) fail(422, "Select either batches or sources");
  let batchIds = input.batchIds;
  if (input.collectionJobId) {
    if (batchIds !== undefined || input.sourceIds !== undefined) fail(422, "A collection job cannot be combined with source/batch selection");
    const { rows: [job] } = await db.query<{ collection_source_id: string }>(
      `SELECT collection_source_id FROM source_collection_job WHERE id=$1 AND requested_by_user_id=$2
        AND requested_by_client_kind='browser' AND ($3::uuid[] IS NULL OR collection_source_id=ANY($3))`,
      [input.collectionJobId, actor.userId, actor.allowedSourceIds]);
    if (!job) fail(404, "Collection job not found");
    batchIds = (await db.query<{ id: string }>("SELECT id FROM collection_batch WHERE job_id=$1 AND discarded_at IS NULL ORDER BY id", [input.collectionJobId])).rows.map(r => r.id);
  }
  const batches = batchIds === undefined ? [] : await loadAuthorizedBatches(db, actor, batchIds);
  if (batchIds !== undefined && batches.length !== new Set(batchIds).size) fail(404, "Collection batch not found");
  const { rows: authorized } = await db.query<{ id: string }>(
    "SELECT id FROM collection_source WHERE ($1::uuid[] IS NULL OR id=ANY($1)) ORDER BY id", [actor.allowedSourceIds]);
  const allIds = authorized.map(r => r.id);
  const selected = batchIds === undefined ? input.sourceIds ?? allIds : [...new Set(batches.map(b => b.sourceId))];
  if (selected.some(id => !allIds.includes(id))) fail(404, "Collection source not found");
  const sources = await listSourcesByIds(db, selected);
  const targetGroups = buildTargetGroups(sources, batches.map(b => ({ ...b, status: "enabled" as const, createdAt: String(b.createdAt) })));
  const { rows: [latest] } = await db.query<{ at: Date | null }>(
    "SELECT MAX(last_fetched_at) AS at FROM content_discovery WHERE collection_source_id=ANY($1::uuid[])", [allIds]);
  const scope = selectResearchScope(targetGroups, batchIds === undefined ? "source_filter" : "batch", false,
    { ...input, ...(batchIds === undefined ? { sourceIds: selected } : { batchIds }) }, "published_at_or_first_seen");
  return { revision: 1, dataVersion: createHash("sha256").update(JSON.stringify([ownerId, allIds, latest.at])).digest("hex").slice(0, 16),
    dataset: { mode: batchIds === undefined ? "source_filter" : "batch", filter: input.query ? { query: input.query } : {}, includePushInTrends: true },
    targetGroups, ...scope, scope: { ...scope.scope, ...(input.query ? { query: input.query } : {}),
      ...(input.collectionJobId ? { collectionJobId: input.collectionJobId } : {}) } };
}

function validateResearchWindow(input: Pick<AnalysisScopeRequest, "from" | "to">) {
  if (input.from && input.to) {
    const span = Date.parse(input.to) - Date.parse(input.from);
    if (!Number.isFinite(span) || span <= 0 || span > 90 * 86_400_000) fail(422, "Research window must be positive and at most 90 days");
  }
}

function selectResearchScope<T extends NormalizedMonitorResearchScope["timeBasis"]>(
  targetGroups: ResearchTargetGroup[],
  datasetMode: Project["dataset_mode"],
  threadAware: boolean,
  input: Omit<AnalysisScopeRequest, "timeBasis"> & { timeBasis?: T },
  defaultTimeBasis: T,
): Pick<ScopedResearchContext, "effectiveBatchMappings" | "effectiveSourceMappings" | "useBatchMappings"> &
  { scope: Omit<NormalizedAnalysisScope, "timeBasis"> & { timeBasis: T } } {
  const batchLookup = new Map<string, { batchId: string; sourceId: string; targetKey: string; targetLabel: string; targetType: string }>();
  const sourceLookup = new Map<string, { sourceId: string; targetKey: string; targetLabel: string; targetType: string }>();
  for (const grp of targetGroups) {
    for (const sid of grp.sourceIds) {
      sourceLookup.set(sid, {
        sourceId: sid,
        targetKey: grp.key,
        targetLabel: grp.label,
        targetType: grp.targetType,
      });
    }
    for (const b of grp.batches) {
      batchLookup.set(b.batchId, {
        batchId: b.batchId,
        sourceId: b.sourceId,
        targetKey: grp.key,
        targetLabel: grp.label,
        targetType: grp.targetType,
      });
    }
  }

  let emptySelection = false;
  let effectiveBatchMappings: ResolvedResearchContext["effectiveBatchMappings"] = [];
  let effectiveSourceMappings: ResolvedResearchContext["effectiveSourceMappings"] = [];
  let useBatchMappings = datasetMode === "batch";

  if (input.batchIds !== undefined) {
    useBatchMappings = true;
    const requested = new Set(input.batchIds);
    effectiveBatchMappings = [...batchLookup.values()].filter((m) => requested.has(m.batchId));
    if (effectiveBatchMappings.length === 0) emptySelection = true;
  } else if (input.sourceIds !== undefined) {
    const requested = new Set(input.sourceIds);
    if (useBatchMappings) {
      effectiveBatchMappings = [...batchLookup.values()].filter((m) => requested.has(m.sourceId));
      if (effectiveBatchMappings.length === 0) emptySelection = true;
    } else {
      effectiveSourceMappings = [...sourceLookup.values()].filter((m) => requested.has(m.sourceId));
      if (effectiveSourceMappings.length === 0) emptySelection = true;
    }
  } else if (input.targetKeys !== undefined) {
    const requested = new Set(input.targetKeys);
    if (useBatchMappings) {
      effectiveBatchMappings = [...batchLookup.values()].filter((m) => requested.has(m.targetKey));
      if (effectiveBatchMappings.length === 0) emptySelection = true;
    } else {
      effectiveSourceMappings = [...sourceLookup.values()].filter((m) => requested.has(m.targetKey));
      if (effectiveSourceMappings.length === 0) emptySelection = true;
    }
  } else if (useBatchMappings) {
    effectiveBatchMappings = [...batchLookup.values()];
    if (effectiveBatchMappings.length === 0) emptySelection = true;
  } else {
    effectiveSourceMappings = [...sourceLookup.values()];
    if (effectiveSourceMappings.length === 0) emptySelection = true;
  }

  if ([input.platforms, input.kinds, input.communities, input.languages].some(values => values !== undefined && values.length === 0)) {
    emptySelection = true;
    effectiveBatchMappings = [];
    effectiveSourceMappings = [];
  }
  const selectedSourceIds = useBatchMappings
    ? [...new Set(effectiveBatchMappings.map((m) => m.sourceId))]
    : [...new Set(effectiveSourceMappings.map((m) => m.sourceId))];
  const selectedBatchIds = useBatchMappings
    ? [...new Set(effectiveBatchMappings.map((m) => m.batchId))]
    : [];
  const selectedTargetKeys = useBatchMappings
    ? [...new Set(effectiveBatchMappings.map((m) => m.targetKey))]
    : [...new Set(effectiveSourceMappings.map((m) => m.targetKey))];

  const scope: Omit<NormalizedAnalysisScope, "timeBasis"> & { timeBasis: T } = {
    emptySelection,
    selectedTargetKeys: selectedTargetKeys.sort(),
    selectedSourceIds: selectedSourceIds.sort(),
    selectedBatchIds: selectedBatchIds.sort(),
    from: input.from ?? null,
    to: input.to ?? null,
    timeBasis: input.timeBasis ?? defaultTimeBasis,
    platforms: [...(input.platforms ?? [])].sort() as ContentPlatform[],
    kinds: [...(input.kinds ?? [])].sort() as Array<"post" | "comment" | "article">,
    communities: [...(input.communities ?? [])].map((c) => c.trim().replace(/^r\//i, "").toLowerCase()).filter(Boolean).sort(),
    languages: [...(input.languages ?? [])].sort(),
    signal: input.signal ?? null,
    threadAware: input.threadAware ?? threadAware,
    bucket: input.bucket ?? "day",
    includeUndated: input.includeUndated ?? true,
  };

  return { scope, effectiveBatchMappings, effectiveSourceMappings, useBatchMappings };
}

export function buildScopedSql(
  actor: Actor,
  ctx: ScopedResearchContext,
  options: { contentIds?: string[]; limit?: number; contentProjection?: string } = {},
): {
  cteSql: string;
  discoverySql: string;
  values: unknown[];
} {
  const { dataset, scope, effectiveBatchMappings, effectiveSourceMappings, useBatchMappings } = ctx;
  const requestFilter: Filter = {
    ...(scope.from ? { from: scope.from } : {}),
    ...(scope.to ? { to: scope.to } : {}),
    timeBasis: scope.timeBasis,
    ...(scope.platforms.length ? { platforms: scope.platforms } : {}),
    ...(scope.kinds.length ? { kinds: scope.kinds } : {}),
    ...(scope.communities.length ? { communities: scope.communities } : {}),
    ...(scope.languages.length ? { languages: scope.languages } : {}),
    ...(scope.signal ? { signal: scope.signal } : {}),
  };

  const pullOnly =
    dataset.mode === "source_filter" &&
    !dataset.includePushInTrends &&
    !dataset.filter.deliveryMode;
  const vis = useBatchMappings ? batchMembership(scope.selectedBatchIds, actor) : contentVisibility(actor);
  const compiled = compileContentFilter(
    actor,
    requestFilter,
    scope.selectedSourceIds,
    dataset.filter,
    pullOnly,
    vis,
  );
  const values = [...compiled.values];
  const bind = (val: unknown) => {
    values.push(val);
    return `$${values.length}`;
  };
  const selectedIds = options.contentIds ? bind(options.contentIds) : null;
  const timeColumn = compiled.timeExpression;

  // Text analysis needs only membership, not one row per target/discovery.
  if (options.contentProjection) {
    const tables = compiled.needsSearchDocument ? contentTables : contentSourceTables;
    return { values, discoverySql: compiled.discovery, cteSql: `WITH dedup_content AS MATERIALIZED (
      SELECT ${options.contentProjection.replaceAll("c.first_seen_at", compiled.firstSeenExpression)} FROM ${tables}
      WHERE c.availability='available' AND (${compiled.text})
        ${scope.includeUndated ? "" : ` AND ${timeColumn} IS NOT NULL`}
        ${selectedIds ? ` AND c.id=ANY(${selectedIds}::uuid[])` : ""}
      ${options.limit === undefined ? "" : `ORDER BY c.id LIMIT ${bind(options.limit)}`}
    )` };
  }

  let membershipCte: string;
  if (useBatchMappings) {
    const bIds = bind(effectiveBatchMappings.map((m) => m.batchId));
    const tKeys = bind(effectiveBatchMappings.map((m) => m.targetKey));
    const tLabels = bind(effectiveBatchMappings.map((m) => m.targetLabel));
    const tTypes = bind(effectiveBatchMappings.map((m) => m.targetType));
    membershipCte = `
      mapping AS (
        SELECT * FROM UNNEST(${bIds}::uuid[], ${tKeys}::text[], ${tLabels}::text[], ${tTypes}::text[])
        AS m(batch_id, target_key, target_label, target_type)
      ),
      raw_memberships AS (
        SELECT DISTINCT
          cbi.content_id,
          m.target_key,
          m.target_label,
          m.target_type,
          cb.collection_source_id AS source_id
        FROM mapping m
        JOIN collection_batch cb ON cb.id = m.batch_id AND cb.discarded_at IS NULL
        JOIN collection_batch_item cbi ON cbi.batch_id = cb.id
        JOIN content_discovery d ON d.content_id = cbi.content_id AND d.collection_source_id = cb.collection_source_id
        ${selectedIds ? `WHERE cbi.content_id = ANY(${selectedIds}::uuid[])` : ""}
      )`;
  } else {
    const sIds = bind(effectiveSourceMappings.map((m) => m.sourceId));
    const tKeys = bind(effectiveSourceMappings.map((m) => m.targetKey));
    const tLabels = bind(effectiveSourceMappings.map((m) => m.targetLabel));
    const tTypes = bind(effectiveSourceMappings.map((m) => m.targetType));
    membershipCte = `
      mapping AS (
        SELECT * FROM UNNEST(${sIds}::uuid[], ${tKeys}::text[], ${tLabels}::text[], ${tTypes}::text[])
        AS m(source_id, target_key, target_label, target_type)
      ),
      raw_memberships AS (
        SELECT DISTINCT
          d.content_id,
          m.target_key,
          m.target_label,
          m.target_type,
          d.collection_source_id AS source_id
        FROM mapping m
        JOIN content_discovery d ON d.collection_source_id = m.source_id
        ${selectedIds ? `WHERE d.content_id = ANY(${selectedIds}::uuid[])` : ""}
      )`;
  }

  const tables = compiled.needsSearchDocument ? contentTables : contentSourceTables;
  const includeUndatedClause = scope.includeUndated ? "" : ` AND ${timeColumn} IS NOT NULL`;
  const idClause = selectedIds ? ` AND c.id = ANY(${selectedIds}::uuid[])` : "";
  const limitClause = options.limit === undefined ? "" : ` LIMIT ${bind(options.limit)}`;

  const cteSql = `WITH ${membershipCte},
    dedup_content AS MATERIALIZED (
      SELECT DISTINCT ON (c.id)
        c.id,
        c.source_id AS platform_id,
        c.kind,
        c.external_id,
        c.language,
        c.author_handle,
        c.community_name,
        c.external_domain,
        c.intent_tag,
        c.created_at_source,
        ${compiled.firstSeenExpression} AS first_seen_at,
        c.metric_score,
        c.metric_comments,
        c.metric_views,
        c.metric_likes,
        c.metric_reposts,
        c.metric_bookmarks,
        c.engagement_score,
        c.discussion_ratio,
        p.code AS platform
      FROM ${tables}
      JOIN raw_memberships rm ON rm.content_id = c.id
      WHERE c.availability = 'available' AND (${compiled.text})${includeUndatedClause}${idClause}
      ORDER BY c.id${limitClause}
    ),
    scoped_memberships AS MATERIALIZED (
      SELECT rm.content_id, rm.target_key, rm.target_label, rm.target_type, rm.source_id
      FROM raw_memberships rm
      JOIN dedup_content dc ON dc.id = rm.content_id
    )`;

  return { cteSql, discoverySql: compiled.discovery, values };
}

export async function getProjectResearchScopeTree(
  pool: Pool,
  actor: Actor,
  projectId: string,
  signal?: AbortSignal,
): Promise<ResearchScopeTreeResponse> {
  return transaction(pool, async (client) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL statement_timeout = '20000'");
    const currentActor = actor.clientKind === "browser"
      ? await refreshBrowserActor(client, actor) : await refreshMachineActor(client, actor);
    const ctx = await resolveResearchContext(client, currentActor, projectId, {});
    const baseResponse: ResearchScopeTreeResponse = {
      project: {
        id: ctx.project.id,
        name: ctx.project.name,
        description: ctx.project.description,
        datasetMode: ctx.project.dataset_mode,
        visibility: ctx.project.visibility,
        revision: ctx.project.revision,
        threadAware: ctx.project.thread_aware,
        includePushInTrends: ctx.project.include_push_in_trends,
        canEdit: ctx.project.can_edit,
      },
      dataVersion: ctx.dataVersion,
      targetGroups: ctx.targetGroups,
      availablePlatforms: [],
      availableKinds: [],
      availableCommunities: [],
      availableLanguages: [],
      dateBounds: {
        minPublishedAt: null,
        maxPublishedAt: null,
        minCollectedAt: null,
        maxCollectedAt: null,
        totalCount: 0,
        undatedCount: 0,
      },
    };

    if (ctx.scope.emptySelection) return baseResponse;

    const { cteSql, values } = buildScopedSql(currentActor, ctx);
    const { rows: [summary] } = await client.query<{
      platforms: Array<{ platform: ContentPlatform; count: number }> | null;
      kinds: Array<{ kind: "post" | "comment" | "article"; count: number }> | null;
      communities: Array<{ community: string; count: number }> | null;
      languages: Array<{ language: string; count: number }> | null;
      min_pub: Date | null;
      max_pub: Date | null;
      min_col: Date | null;
      max_col: Date | null;
      total_count: number;
      undated_count: number;
    }>(
      `${cteSql}
      SELECT
        (SELECT COALESCE(jsonb_agg(jsonb_build_object('platform', platform, 'count', cnt) ORDER BY cnt DESC, platform), '[]'::jsonb)
         FROM (SELECT platform, COUNT(*)::int AS cnt FROM dedup_content GROUP BY platform) p) AS platforms,
        (SELECT COALESCE(jsonb_agg(jsonb_build_object('kind', kind, 'count', cnt) ORDER BY cnt DESC, kind), '[]'::jsonb)
         FROM (SELECT kind, COUNT(*)::int AS cnt FROM dedup_content GROUP BY kind) k) AS kinds,
        (SELECT COALESCE(jsonb_agg(jsonb_build_object('community', community_name, 'count', cnt) ORDER BY cnt DESC, community_name), '[]'::jsonb)
         FROM (SELECT community_name, COUNT(*)::int AS cnt FROM dedup_content WHERE community_name IS NOT NULL GROUP BY community_name ORDER BY cnt DESC LIMIT 60) cm) AS communities,
        (SELECT COALESCE(jsonb_agg(jsonb_build_object('language', language, 'count', cnt) ORDER BY cnt DESC, language), '[]'::jsonb)
         FROM (SELECT language, COUNT(*)::int AS cnt FROM dedup_content WHERE language IS NOT NULL GROUP BY language ORDER BY cnt DESC LIMIT 30) lg) AS languages,
        MIN(created_at_source) AS min_pub,
        MAX(created_at_source) AS max_pub,
        MIN(first_seen_at) AS min_col,
        MAX(first_seen_at) AS max_col,
        COUNT(*)::int AS total_count,
        COUNT(*) FILTER (WHERE created_at_source IS NULL)::int AS undated_count
      FROM dedup_content`,
      values,
    );

    if (!summary) return baseResponse;
    return {
      ...baseResponse,
      availablePlatforms: summary.platforms ?? [],
      availableKinds: summary.kinds ?? [],
      availableCommunities: summary.communities ?? [],
      availableLanguages: summary.languages ?? [],
      dateBounds: {
        minPublishedAt: summary.min_pub?.toISOString() ?? null,
        maxPublishedAt: summary.max_pub?.toISOString() ?? null,
        minCollectedAt: summary.min_col?.toISOString() ?? null,
        maxCollectedAt: summary.max_col?.toISOString() ?? null,
        totalCount: summary.total_count ?? 0,
        undatedCount: summary.undated_count ?? 0,
      },
    };
  }, signal);
}
