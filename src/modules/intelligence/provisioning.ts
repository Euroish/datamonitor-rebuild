import { randomUUID } from "node:crypto";
import type { Static } from "@sinclair/typebox";
import type { Pool, PoolClient } from "pg";
import type { Actor } from '../../../packages/contracts/src/access';
import type { MonitorFromSourceBody } from '../../../packages/contracts/src/intelligence';
import type { SourceInput } from "../../../packages/contracts/src/collection";
import type { MonitorConfigValue, MonitorKindValue } from "../../../packages/contracts/src/intelligence";
import type { ContentProvider } from "../../connectors/shared/content-provider.interface";
import { fail } from "../../shared/errors";
import { collectionDemand, collectionRequestRestriction, ensureManagedSource, findManagedSource, bindSourceForMonitor, listSourcesByIds, getGlobalSocialBudget, getProviderDailyUsage, purchaseAdmission, automaticRestriction, readAutomaticCollectionPolicy, syncManagedMonitorSchedules, validateSource } from "../collection/index";
import { packXAccountBatches } from "./metrics";
import { uncappedMonitor } from "../collection/index";



interface ProvisionSpec {
  role: "primary" | "competitor" | "bundle_member";
  targetLabel: string;
  sourceInput: Static<typeof SourceInput>;
}

interface TargetRow {
  targetKind: "keyword" | "competitor_keyword" | "author" | "subreddit";
  targetValue: string;
  platform: "reddit" | "x";
}

function buildKeywordSpecs(
  config: MonitorConfigValue,
): { specs: ProvisionSpec[]; targets: TargetRow[] } {
  const specs: ProvisionSpec[] = [];
  const targets: TargetRow[] = [];
  const primary = [...new Set((config.keywords ?? []).map((k) => k.trim()).filter(Boolean))];
  const comp = [...new Set((config.competitorKeywords ?? []).map((k) => k.trim()).filter(Boolean))];
  if (!primary.length) fail(422, "Keyword monitor requires at least one keyword");
  const scoped = config.redditKeywordScope === "subreddits";
  const subreddits = [...new Set((config.subreddits ?? []).map(s => s.trim().replace(/^r\//i, "").toLowerCase()).filter(Boolean))];
  if (scoped && (!config.platforms.includes("reddit") || !subreddits.length))
    fail(422, "Subreddit keyword scope requires Reddit and at least one subreddit");
  if (scoped && comp.some(k => primary.includes(k))) fail(422, "A keyword cannot be both primary and competitor");
  if (scoped && (primary.length + comp.length) * subreddits.length > 20)
    fail(422, "Subreddit keyword scope supports at most 20 queries");

  const entries: Array<{ kw: string; role: "primary" | "competitor"; kind: "keyword" | "competitor_keyword" }> = [
    ...primary.map((kw) => ({ kw, role: "primary" as const, kind: "keyword" as const })),
    ...comp.map((kw) => ({ kw, role: "competitor" as const, kind: "competitor_keyword" as const })),
  ];

  for (const { kw, role, kind } of entries) {
    for (const platform of config.platforms) {
      targets.push({ targetKind: kind, targetValue: kw, platform });
      const communities = platform === "reddit" && scoped ? subreddits : [null];
      for (const community of communities) {
        specs.push({
          role,
          targetLabel: kw,
          sourceInput: platform === "reddit"
            ? {
                platform: "reddit", primaryProvider: "kaix", fallbackProvider: "red_crawler",
                deliveryMode: "pull", contentKind: "post", feedLane: "monitor_only",
                label: `KW Reddit: ${community ? `r/${community} ` : ""}${kw}`.slice(0, 100),
                target: community
                  ? { type: "community", community, query: kw, sort: config.sort ?? "new", minLikes: config.minLikes, minComments: config.minComments, minCommentScore: config.minCommentScore, minCommentReplies: config.minCommentReplies }
                  : { type: "search", query: kw, sort: config.sort ?? "top", timeRange: "week", minLikes: config.minLikes, minComments: config.minComments, minCommentScore: config.minCommentScore, minCommentReplies: config.minCommentReplies },
              }
            : {
                platform: "x", primaryProvider: "twitterapis", fallbackProvider: "scrapebadger",
                deliveryMode: "pull", contentKind: "post", feedLane: "monitor_only",
                label: `KW X: ${kw}`.slice(0, 100),
                target: { type: "search", query: kw, sort: config.sort ?? "top", minLikes: config.minLikes, minComments: config.minComments, excludeReposts: config.excludeReposts ?? true, language: config.language },
              },
        });
      }
    }
  }
  return { specs, targets };
}

function buildAuthorSpecs(
  config: MonitorConfigValue,
): { specs: ProvisionSpec[]; targets: TargetRow[] } {
  const handles = config.handles ?? [];
  if (!handles.length) fail(422, "Author monitor requires at least one handle");
  const specs: ProvisionSpec[] = [];
  const targets: TargetRow[] = [];
  const xHandles: string[] = [];
  for (const item of handles) {
    const clean = item.handle.trim().replace(/^[@u/]+/i, "").toLowerCase();
    if (!clean) continue;
    targets.push({ targetKind: "author", targetValue: clean, platform: item.platform });
    if (item.platform === "x") {
      xHandles.push(clean);
    } else {
      specs.push({
        role: "bundle_member",
        targetLabel: `u/${clean}`,
        sourceInput: {
          platform: "reddit", primaryProvider: "kaix", deliveryMode: "pull", contentKind: "post",
          feedLane: "monitor_only", label: `KOL Reddit: u/${clean}`.slice(0, 100),
          target: { type: "account", account: clean, sort: config.sort ?? "new", minCommentScore: config.minCommentScore, minCommentReplies: config.minCommentReplies },
        },
      });
    }
  }
  for (const [idx, batch] of packXAccountBatches(xHandles, 15).entries()) {
    specs.push({
      role: "bundle_member",
      targetLabel: batch.join(","),
      sourceInput: {
        platform: "x", primaryProvider: "twitterapis", fallbackProvider: "scrapebadger",
        deliveryMode: "pull", contentKind: "post", feedLane: "monitor_only",
        label: `KOL X Batch #${idx + 1} (${batch.length})`.slice(0, 100),
        target: { type: "account", account: batch[0], accounts: batch, sort: config.sort ?? "new", excludeReposts: config.excludeReposts ?? true },
      },
    });
  }
  if (!specs.length) fail(422, "Author monitor requires valid Reddit or X handles");
  return { specs, targets };
}

function buildCommunitySpecs(
  config: MonitorConfigValue,
): { specs: ProvisionSpec[]; targets: TargetRow[] } {
  const subs = [
    ...new Set((config.subreddits ?? []).map((s) => s.trim().replace(/^r\//i, "").toLowerCase()).filter(Boolean)),
  ];
  if (!subs.length) fail(422, "Community bundle monitor requires at least one subreddit");
  const specs: ProvisionSpec[] = [];
  const targets: TargetRow[] = [];
  for (const sub of subs) {
    targets.push({ targetKind: "subreddit", targetValue: sub, platform: "reddit" });
    specs.push({
      role: "bundle_member",
      targetLabel: `r/${sub}`,
      sourceInput: {
        platform: "reddit", primaryProvider: "kaix", fallbackProvider: "red_crawler",
        deliveryMode: "pull", contentKind: "post", feedLane: "monitor_only",
        label: `Subreddit: r/${sub}`.slice(0, 100),
        target: { type: "community", community: sub, sort: config.sort ?? "hot", timeRange: "week", minLikes: config.minLikes, minComments: config.minComments, minCommentScore: config.minCommentScore, minCommentReplies: config.minCommentReplies },
      },
    });
  }
  return { specs, targets };
}

export function compileMonitorPlan(providers: ContentProvider[], kind: MonitorKindValue, config: MonitorConfigValue) {
  if (config.minCommentReplies !== undefined && !config.platforms.includes("reddit"))
    fail(422, "Comment reply filtering requires Reddit");
  if (config.minCommentScore !== undefined && !config.platforms.includes("reddit"))
    fail(422, "Comment score filtering requires Reddit");
  if (config.redditKeywordScope && kind !== "keyword") fail(422, "Subreddit keyword scope requires a keyword monitor");
  if (kind === "community_bundle" && (config.platforms.length !== 1 || config.platforms[0] !== "reddit"))
    fail(422, "Community bundle monitors support Reddit only");
  if (kind === "author_list" && (config.minLikes !== undefined || config.minComments !== undefined))
    fail(422, "Engagement filters are not supported for author monitors");
  if (config.language && (kind !== "keyword" || config.platforms.includes("reddit")))
    fail(422, "Language filtering is supported only for X keyword searches");
  if (config.excludeReposts && !config.platforms.includes("x"))
    fail(422, "Repost filtering is supported only for X");
  if (kind === "author_list" && config.handles?.some(handle => !config.platforms.includes(handle.platform)))
    fail(422, "Every author must belong to a selected platform");
  const plan = kind === "keyword" ? buildKeywordSpecs(config)
    : kind === "author_list" ? buildAuthorSpecs(config) : buildCommunitySpecs(config);
  const unique = new Map<string, ProvisionSpec>();
  for (const spec of plan.specs) {
    const { target } = validateSource(providers, config.sourceId ? {...spec.sourceInput,fallbackProvider:undefined} : spec.sourceInput);
    const normalized = { ...spec, sourceInput: { ...spec.sourceInput, target } };
    const key = JSON.stringify([normalized.sourceInput.platform, normalized.sourceInput.primaryProvider, target]);
    unique.set(key, normalized);
  }
  return { specs: [...unique.values()], targets: plan.targets };
}

export async function inputForBoundSource(db: Pool | PoolClient, actor: Actor, input: Static<typeof MonitorFromSourceBody>) {
  if (actor.allowedSourceIds !== null && !actor.allowedSourceIds.includes(input.sourceId)) fail(404, 'Source not found');
  const [source] = await listSourcesByIds(db, [input.sourceId]);
  if (!source) fail(404, 'Source not found');
  if (!['reddit','x'].includes(source.platform) || source.contentKind !== 'post' || source.deliveryMode !== 'pull')
    fail(422, 'Tracking supports Reddit and X post sources');
  const target=source.target;
  const platform=source.platform as 'reddit'|'x';
  const config: MonitorConfigValue = { sourceId:source.id, platforms:[platform], scheduleMode:'per_source' };
  for (const key of ['sort','minLikes','minComments','minCommentScore','minCommentReplies','excludeReposts','language'] as const)
    if (key in target) Object.assign(config, {[key]:target[key as keyof typeof target]});
  let kind: MonitorKindValue;
  if(target.type==='community') {
    config.subreddits=[target.community];
    if(target.query) { kind='keyword';config.keywords=[target.query];config.redditKeywordScope='subreddits'; }
    else kind='community_bundle';
  } else if(target.type==='search') { kind='keyword';config.keywords=[target.query]; }
  else if(target.type==='account') { kind='author_list';config.handles=(target.accounts??[target.account]).map(handle=>({platform,handle})); }
  else fail(422,'This source target does not support continuous tracking');
  return { ...input, name:input.name??source.label, kind, config };
}

export async function resolveMonitorPlan(db: Pool | PoolClient, providers: ContentProvider[], kind: MonitorKindValue, config: MonitorConfigValue) {
  const plan=compileMonitorPlan(providers,kind,config);
  if(config.sourceId) {
    const [source]=await listSourcesByIds(db,[config.sourceId]);
    if(!source) fail(404,'Source not found');
    plan.specs=[{role:'primary',targetLabel:source.label,sourceInput:{
      platform:source.platform,primaryProvider:source.primaryProvider as Static<typeof SourceInput>['primaryProvider'],deliveryMode:source.deliveryMode,
      contentKind:source.contentKind,feedLane:source.feedLane,label:source.label,target:source.target,
    }}];
  }
  return plan;
}

export async function provisionMonitorSources(
  client: PoolClient,
  providers: ContentProvider[],
  monitorId: string,
  kind: MonitorKindValue,
  config: MonitorConfigValue,
  createMissingSources: boolean,
) {
  const plan = await resolveMonitorPlan(client, providers, kind, config);

  const previous = await client.query<{ collection_source_id: string; next_due_at: Date | null }>(
    "DELETE FROM intel_monitor_source WHERE monitor_id=$1 RETURNING collection_source_id, next_due_at", [monitorId],
  );
  const previousDue = new Map(previous.rows.map(row => [row.collection_source_id, row.next_due_at]));
  const affectedSourceIds = previous.rows.map(row => row.collection_source_id);
  await client.query("DELETE FROM intel_monitor_target WHERE monitor_id=$1", [monitorId]);

  for (const spec of plan.specs) {
    const isX = spec.sourceInput.primaryProvider === "twitterapis" || spec.sourceInput.primaryProvider === "scrapebadger";
    const schedule = isX
      ? { enabled: false, pageSize: 20, maxPages: 10, overlapSeconds: 900 }
      : { enabled: false, pageSize: 100, maxPages: 1, overlapSeconds: 3600 };
    const input = { ...spec.sourceInput, schedule };
    const cs = config.sourceId
      ? (createMissingSources ? await bindSourceForMonitor(client, config.sourceId) : (await listSourcesByIds(client,[config.sourceId]))[0])
      : createMissingSources ? await ensureManagedSource(client, providers, input)
      : await findManagedSource(client, input, input.target);
    if (!cs) continue;
    affectedSourceIds.push(cs.id);
    await client.query(
      `INSERT INTO intel_monitor_source(monitor_id, collection_source_id, role, target_label, next_due_at, authorization_scope)
       VALUES($1, $2, $3, $4, $5, $6)
       ON CONFLICT (monitor_id, collection_source_id) DO UPDATE SET role=EXCLUDED.role, target_label=EXCLUDED.target_label,
         authorization_scope=EXCLUDED.authorization_scope`,
      [monitorId, cs.id, spec.role, spec.targetLabel, previousDue.get(cs.id) ?? null, {target:spec.sourceInput.target,provider:spec.sourceInput.primaryProvider}],
    );
  }

  for (const t of plan.targets) {
    await client.query(
      `INSERT INTO intel_monitor_target(id, monitor_id, target_kind, target_value, platform)
       VALUES($1, $2, $3, $4, $5)
       ON CONFLICT (monitor_id, target_kind, platform, target_value) DO NOTHING`,
      [randomUUID(), monitorId, t.targetKind, t.targetValue, t.platform],
    );
  }

  return affectedSourceIds;
}

export async function lockMonitorLifecycle(client: PoolClient) {
  // Provisioning and reconciliation can touch sources shared by different monitors.
  await client.query("SELECT pg_advisory_xact_lock(728419, 4)");
}

export async function monitorSourceIds(client: PoolClient, monitorId: string) {
  const { rows } = await client.query<{ collection_source_id: string }>(
    "SELECT collection_source_id FROM intel_monitor_source WHERE monitor_id=$1", [monitorId],
  );
  return rows.map(row => row.collection_source_id);
}

export async function reconcileMonitorSources(client: PoolClient, affectedSourceIds: string[]) {
  if (!affectedSourceIds.length) return;
  const { rows } = await client.query<{ sourceId: string; cadenceSeconds: number | null }>(
    `SELECT affected.id AS "sourceId",
       MIN(m.schedule_interval_hours) FILTER (WHERE m.id IS NOT NULL) * 3600 AS "cadenceSeconds"
     FROM (SELECT DISTINCT unnest($1::uuid[]) AS id) affected
     LEFT JOIN intel_monitor_source ms ON ms.collection_source_id=affected.id
     LEFT JOIN intel_monitor m ON m.id=ms.monitor_id AND m.enabled AND m.automatic_authorized
     GROUP BY affected.id`,
    [affectedSourceIds],
  );
  await syncManagedMonitorSchedules(client, rows);
}

export async function estimateMonitorCollection(
  pool: Pool,
  input: {
    monitorId?: string;
    sources: Array<{ id: string; primaryProvider: string; target: Static<typeof SourceInput>["target"]; platform: string;
      state: string; automaticCollectionBlocked?: boolean }>;
    providers: ContentProvider[];
    dailyItemBudget: number | null;
    monitorUsedToday?: number;
    limitPerSource: number;
    includeComments: boolean;
    maxCommentPosts?: number;
    maxCommentsPerPost: number;
  },
) {
  const [usage, globalBudget, worker, schedule] = await Promise.all([
    getProviderDailyUsage(pool, [...new Set(input.sources.map(s=>s.primaryProvider))]),
    getGlobalSocialBudget(pool),
    readAutomaticCollectionPolicy(pool),
    input.monitorId ? pool.query(`SELECT id,revision,schedule_purchase_batch_id FROM intel_monitor
      WHERE id=$1 AND enabled AND automatic_authorized`, [input.monitorId]).then(result => result.rows[0]) : undefined,
  ]);
  const resourcesToday = usage.reduce((sum, u) => sum + u.resourcesToday, 0);
  const monitorResourcesToday = Math.max(0, input.monitorUsedToday ?? 0);
  const sources = await Promise.all(input.sources.map(async source => {
    const provider = input.providers.find(p => p.capability.provider === source.primaryProvider && p.capability.platform === source.platform);
    const options = { limit: input.limitPerSource, includeComments: input.includeComments, maxCommentPosts: input.maxCommentPosts, maxCommentsPerPost: input.maxCommentsPerPost };
    const demand = collectionDemand(source.primaryProvider, provider, source.target.type, options);
    const blockers: string[] = [];
    const restriction = collectionRequestRestriction(source.primaryProvider, source.platform, source.target.type, options);
    if (restriction) blockers.push(restriction);
    if (!provider?.capability.enabled) blockers.push("Provider is disabled or unavailable");
    if (source.state !== "active") blockers.push("Source is not active");
    if (source.automaticCollectionBlocked) blockers.push("Source has an unresolved paid request");
    const budget = usage.find(item => item.provider === source.primaryProvider);
    if (!budget?.enabled || !budget.dailyRequests) blockers.push("Provider budget is unavailable");
    const group = input.sources.filter(s=>s.primaryProvider===source.primaryProvider).map(s=>collectionDemand(s.primaryProvider,provider,s.target.type,options));
    const purchase = await purchaseAdmission(pool, source.primaryProvider, group.reduce((n,d)=>n+d.systemResources,0), { starts: group.reduce((n,d)=>n+d.requests,0), sourceId: source.id, providers: input.providers });
    if (worker && !worker.enabled_providers.includes(source.primaryProvider)) blockers.push('Collection worker has disabled this provider');
    const automaticBlockers = [...blockers];
    if (purchase.blocker) blockers.push(purchase.blocker);
    const automatic = schedule ? await purchaseAdmission(pool, source.primaryProvider, demand.systemResources, {
      sourceId: source.id, providers: input.providers, uncappedSchedule: uncappedMonitor(schedule.id, schedule.revision),
      batchId: source.primaryProvider === "kaix" ? schedule.schedule_purchase_batch_id : null,
    }) : purchase;
    if (automatic.blocker) automaticBlockers.push(automatic.blocker);
    const automaticIssue = automaticRestriction(worker, source.primaryProvider, source.id);
    if (automaticIssue && !automaticBlockers.includes(automaticIssue.reason)) automaticBlockers.push(automaticIssue.reason);
    return { sourceId: source.id, platform: source.platform, provider: source.primaryProvider, target: source.target,
      requests: demand.requests, personalResources: demand.personalResources, systemResources: demand.systemResources, blockers,
      automaticEligible: automaticBlockers.length===0, automaticBlockers };
  }));
  const estimatedRequests = sources.reduce((sum, d) => sum + d.requests, 0);
  const estimatedMaxItems = sources.reduce((sum, d) => sum + d.personalResources, 0);
  const estimatedSystemResources = sources.reduce((sum, d) => sum + d.systemResources, 0);
  return {
    sourceCount: input.sources.length,
    estimatedRequests,
    estimatedMaxItems,
    estimatedSystemResources,
    monitorDailyBudget: input.dailyItemBudget,
    monitorResourcesToday,
    remainingMonitorDailyBudget: input.dailyItemBudget === null ? null : Math.max(0, input.dailyItemBudget - monitorResourcesToday),
    systemDailyCeiling: globalBudget.dailySocialItemCeiling,
    systemResourcesToday: resourcesToday,
    remainingSystemDailyBudget: globalBudget.dailySocialItemCeiling === null ? null : Math.max(0, globalBudget.dailySocialItemCeiling - resourcesToday),
    exceedsMonitorBudget: input.dailyItemBudget !== null && monitorResourcesToday + estimatedMaxItems > input.dailyItemBudget,
    exceedsSystemCeiling: globalBudget.dailySocialItemCeiling !== null && resourcesToday + estimatedSystemResources > globalBudget.dailySocialItemCeiling,
    sources,
    providers: usage,
  };
}
