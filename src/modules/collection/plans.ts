import { collectionBatchLimit } from "../../../packages/contracts/src/collection-budget";
import { Type } from "@sinclair/typebox";
import type { FastifyInstance } from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { Pool, QueryResultRow } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import {
  ResearchPlanCollectInput,
  ResearchPlanPreviewInput,
  ResearchPlanPrepareSourceInput,
  type ResearchCollectionRestriction,
  type ResearchPlanPreviewRequest,
} from "../../../packages/contracts/src/collection";
import { IdempotencyHeaders } from "../../../packages/contracts/src/common";
import type { ContentProvider } from "../../connectors/shared/content-provider.interface";
import { countSourceSamples } from "../content/index";
import { fail } from "../../shared/errors";
import { notifyChannel } from "../../platform/pg-notify";
import { transaction } from "../../storage/db";
import { loadEffectivePolicyForUser, type EffectivePolicy } from "./policy";
import { collectionDemand } from "./demand";
import { batchMembership, type RequireWritableProject } from "./batches";
import { affordableSelections, kaixCapacity, quoteId, type SignQuote } from "./quote";
import type { CollectionQuote } from "../../../packages/contracts/src/collection";
import { purchaseAdmission } from './purchase-budget';
import { enqueueCollectionForSource, enqueueOnDemandCollection, prepareOnDemandSource } from "./managed";
import { sourceSelect } from "./sql";
import { communityResearchIdSql, researchIdSql } from "../../shared/research-history";
import { collectionWorkerDisabled } from "./worker-capabilities";
import {
  collectionRequestRestriction,
  compiledQueryRestriction,
  computePlanCoverageGuidance,
  isCollectionBudgetDisabled,
  providerFilterCapabilities,
  queryHintsRestriction,
} from "./config";

export type ProviderCredentialDiagnostic = "ok" | "missing" | "network_disabled";
export type CredentialStateResolver = (provider: string) => ProviderCredentialDiagnostic;

const PRIMARY_ON_DEMAND_PROVIDER: Record<"reddit" | "x", string> = {
  reddit: "kaix",
  x: "twitterapis",
};

function normalizeTargetValue(targetType: string, raw: string): string {
  const trimmed = raw.trim();
  if (targetType === "community") return trimmed.replace(/^r\//i, "").toLowerCase();
  if (targetType === "account") return trimmed.replace(/^@/, "").toLowerCase();
  return trimmed.toLowerCase();
}

function sourceTargetMatches(target: Record<string, unknown>, targetType: string, normalized: string): boolean {
  if (target.type !== targetType) return false;
  // A community search is a different intent from the unfiltered community feed.
  if (targetType === "community" && typeof target.query === "string" && target.query.trim()) return false;
  const field =
    targetType === "community" ? target.community : targetType === "account" ? target.account : target.query;
  return typeof field === "string" && normalizeTargetValue(targetType, field) === normalized;
}

function buildFieldPolicy(
  isViewer: boolean,
  effective: EffectivePolicy,
  providerName?: string,
  targetType?: string,
) {
  return {
    canEditTarget: true,
    canChooseProvider: !isViewer || effective.allowProviderChoice,
    canUseFallback: !isViewer || effective.allowProviderChoice,
    canIncludeComments: !isViewer || effective.maxCommentsPerPost > 0,
    maxLookbackDays: isViewer ? effective.maxLookbackDays : null,
    maxBatchLimit: isViewer ? effective.maxBatchLimit : collectionBatchLimit(providerName, targetType),
    maxCommentsPerPost: isViewer ? effective.maxCommentsPerPost : 500,
    supportedFilters: providerFilterCapabilities(providerName ?? "", targetType ?? ""),
  };
}

type Restriction = { code: ResearchCollectionRestriction; message: string };

function providerDiagnosticBlocker(
  providerName: string,
  provider: ContentProvider | undefined,
  getCredentialState?: CredentialStateResolver,
): Restriction | null {
  if (provider?.capability.enabled) return null;
  const state = getCredentialState?.(providerName);
  if (state === "missing") {
    return {
      code: "credential_missing",
      message: `Provider ${providerName} API key is not configured; ask an administrator to add it in Settings -> Provider Keys`,
    };
  }
  if (state === "network_disabled") {
    return {
      code: "network_disabled",
      message: `External network collection is disabled for ${providerName} (SOURCE_NETWORK_ENABLED is off)`,
    };
  }
  return {
    code: "provider_unavailable",
    message: `Provider ${providerName} is disabled or missing credentials/networking`,
  };
}

function collectPolicyBlockers(
  isViewer: boolean,
  effective: EffectivePolicy,
  body: ResearchPlanPreviewRequest,
  spanDays: number,
): Restriction[] {
  if (!isViewer) return [];
  const blockers: Restriction[] = [];
  if (!effective.manualCollectEnabled) blockers.push({ code: "manual_disabled", message: `Manual collection is disabled for ${effective.planTier} tier` });
  if (body.useFallback && !effective.allowProviderChoice) blockers.push({ code: "provider_choice", message: "Your plan does not allow choosing a backup provider" });
  if (spanDays > effective.maxLookbackDays + 0.05) {
    blockers.push({ code: "scope_limit", message: `Window (${Math.ceil(spanDays)}d) exceeds plan max lookback (${effective.maxLookbackDays}d)` });
  }
  if (body.limit > effective.maxBatchLimit) {
    blockers.push({ code: "scope_limit", message: `Limit (${body.limit}) exceeds plan max (${effective.maxBatchLimit})` });
  }
  if (body.includeComments && (body.maxCommentsPerPost ?? 15) > effective.maxCommentsPerPost) {
    blockers.push({ code: "scope_limit", message: `Comments per post exceeds plan max (${effective.maxCommentsPerPost})` });
  }
  return blockers;
}

async function collectProviderRunBlockers(
  pool: Pool,
  isViewer: boolean,
  effective: EffectivePolicy,
  providerName: string,
  provider: ContentProvider | undefined,
  getCredentialState?: CredentialStateResolver,
): Promise<Restriction[]> {
  const blockers: Restriction[] = [];
  const diag = providerDiagnosticBlocker(providerName, provider, getCredentialState);
  if (diag) blockers.push(diag);
  if (await collectionWorkerDisabled(pool,providerName)) {
    blockers.push({code:"network_disabled",message:`Collection worker has disabled provider ${providerName}`});
  }
  if (isViewer && !effective.allowedProviders.includes(providerName)) {
    blockers.push({ code: "source_access", message: `Provider ${providerName} is not enabled for ${effective.planTier} tier` });
  }
  if (await isCollectionBudgetDisabled(pool, providerName)) {
    blockers.push({ code: "budget_unavailable", message: `System channel budget for ${providerName} is disabled or zero` });
  }
  return blockers;
}

async function collectSourceBlockers(
  pool: Pool,
  isViewer: boolean,
  effective: EffectivePolicy,
  matched: QueryResultRow,
  providerName: string,
  provider: ContentProvider | undefined,
  getCredentialState?: CredentialStateResolver,
): Promise<Restriction[]> {
  const blockers = await collectProviderRunBlockers(
    pool, isViewer, effective, providerName, provider, getCredentialState,
  );
  if (matched.automatic_collection_blocked) {
    blockers.push({ code: "charge_unresolved", message: "Source is blocked pending review of an unresolved paid request" });
  }
  if (matched.state !== "active") blockers.push({ code: "source_inactive", message: "Research source is paused or archived" });
  if (isViewer && effective.allowedSourceIds !== null && !effective.allowedSourceIds.includes(matched.id)) {
    blockers.push({ code: "source_access", message: "This source is outside your allowed collection scope" });
  }
  return blockers;
}

async function previewQuotaBlockers(pool: Pool, userId: string | undefined, effective: EffectivePolicy, personalResources: number, limits?: CollectionQuote["limits"]) {
  if (effective.dailyRequests === null && effective.dailyResources === null) return [];
  const { rows: [usage] } = await pool.query<{ requests: number; resources: number }>(
    `SELECT COALESCE(SUM(requests_reserved),0)::int AS requests,
            COALESCE(SUM(resources_reserved),0)::int AS resources
     FROM user_provider_usage WHERE user_id=$1 AND day=(NOW() AT TIME ZONE 'UTC')::date`,
    [userId],
  );
  const blockers: Restriction[] = [];
  if (limits) {
    if (effective.dailyResources !== null) limits.personalResources = Math.max(0, effective.dailyResources - usage.resources);
    if (effective.dailyRequests !== null) limits.personalRequests = Math.max(0, effective.dailyRequests - usage.requests);
  }
  if (effective.dailyRequests !== null && usage.requests + 1 > effective.dailyRequests)
    blockers.push({ code: "quota_exhausted", message: "Daily user collection request quota reached" });
  if (effective.dailyResources !== null && usage.resources + personalResources > effective.dailyResources)
    blockers.push({ code: "quota_exhausted", message: "Daily user collection resource quota reached" });
  return blockers;
}


async function previewMatchedSource(
  pool: Pool,
  actor: Actor,
  providers: ContentProvider[],
  effective: EffectivePolicy,
  body: ResearchPlanPreviewRequest,
  signQuote: SignQuote | undefined,
  matched: QueryResultRow,
  normalizedTarget: string | null,
  policyBlockers: Restriction[],
  getCredentialState?: CredentialStateResolver,
) {
  const isViewer = actor.role === "viewer";
  const allowFallback = !isViewer || effective.allowProviderChoice;
  const fallbackRequested = Boolean(body.useFallback) && allowFallback;
  const providerName: string =
    fallbackRequested && matched.fallback_provider ? matched.fallback_provider : matched.primary_provider;
  const provider = providers.find(
    (p) => p.capability.provider === providerName && p.capability.platform === matched.platform,
  );
  const fieldPolicy = buildFieldPolicy(isViewer, effective, providerName, String(matched.target?.type ?? ""));
  const blockers = [
    ...policyBlockers,
    ...(await collectSourceBlockers(pool, isViewer, effective, matched, providerName, provider, getCredentialState)),
  ];
  if (fallbackRequested && !matched.fallback_provider) {
    blockers.push({ code: "provider_choice", message: "No fallback provider configured for this source" });
  }
  const restriction =
    collectionRequestRestriction(providerName, matched.platform, matched.target.type, body)
    ?? queryHintsRestriction(providerName, matched.target.type, body.queryHints)
    ?? compiledQueryRestriction(providerName, matched.target, matched.content_kind ?? "post", body.from, body.to, body.queryHints);
  if (restriction) blockers.push({ code: "unsupported_scope", message: restriction });
  const targetMeta = {
    pinnedSort: Boolean(matched.target?.sort),
    hasCommunityQuery: Boolean(matched.target?.type === "community" && matched.target?.query),
  };
  const { maxPages, requests, systemResources, personalResources, commentSample } = collectionDemand(
    providerName, provider, matched.target.type, { ...body, ...targetMeta },
  );
  const estimate = { requests, systemResources, personalResources, commentSample };
  const canApprove = actor.role !== "viewer" && actor.clientKind === "browser" && providerName === "kaix" &&
    ["community", "search"].includes(matched.target.type) && matched.content_kind === "post" &&
    !body.projectId && !body.useFallback;
  const purchase = await purchaseAdmission(pool, providerName, systemResources, {
    starts: requests, sourceId: matched.id, providers, quoteNewBatch: canApprove,
  });
  if (purchase.blocker) blockers.push({ code: 'budget_unavailable', message: purchase.blocker });
  const coverageGuidance = computePlanCoverageGuidance({
    provider: providerName,
    fromIso: body.from,
    toIso: body.to,
    maxPages,
  });
  const details: CollectionQuote = { limits: { personalRequests: null, personalResources: null }, blockersByStage: [], alternatives: [] };
  const { limits, blockersByStage } = details;
  if (isViewer) blockers.push(...await previewQuotaBlockers(pool, actor.userId, effective, estimate.personalResources, limits));
  const tomorrow = new Date(Date.parse(new Date().toISOString().slice(0,10)) + 86400000).toISOString();
  const spend = purchase.spend;
  if (spend && !isViewer) {
    limits.accountRemaining = spend.accountRemaining;
    limits.pendingReserved = spend.pendingReserved;
    limits.unit = spend.unit;
  }
  for (const blocker of blockers) {
    const personal = blocker.code === "scope_limit" || blocker.code === "quota_exhausted";
    const account = blocker.message === purchase.blocker;
    const unresolved = blocker.code === "charge_unresolved" || (account && Number(spend?.pendingReserved) > 0);
    blockersByStage.push({ stage: personal ? "personal" : account ? "account" : blocker.code === "budget_unavailable" ? "channel" : "source",
      code: account && spend ? "account_capacity" : blocker.code,
      nextAction: unresolved ? "reconcile" : blocker.code === "quota_exhausted" ? "wait" : account ? "contact_owner" : "use_stock",
      retryAt: blocker.code === "quota_exhausted" ? tomorrow : null });
  }
  if (providerName === "kaix" && ["community", "search"].includes(matched.target.type)) {
    const capacity = await kaixCapacity(pool);
    if (!isViewer) {
      limits.channelRequests = capacity.requests;
      limits.channelResources = capacity.resources;
    }
    if (requests > (capacity.requests ?? Infinity) || systemResources > (capacity.resources ?? Infinity)) {
      blockers.push({code:"budget_unavailable", message:"Insufficient channel requests or resources for this batch"});
      blockersByStage.push({stage:"channel",code:"channel_capacity",nextAction:"wait",retryAt:null});
    }
    const canResize = blockersByStage.every(b => ["quota_exhausted","account_capacity","channel_capacity"].includes(b.code) ||
      (b.code === "scope_limit" && (!isViewer || (Date.parse(body.to)-Date.parse(body.from))/86400000 <= effective.maxLookbackDays + 0.05)));
    if (spend && canResize && blockers.length && limits.personalRequests !== 0) {
      details.alternatives = affordableSelections(matched.target.type, body, spend, capacity, limits.personalResources,
        fieldPolicy.maxBatchLimit, fieldPolicy.maxCommentsPerPost, targetMeta);
      if (details.alternatives.length) for (const b of blockersByStage) b.nextAction = "resize";
    }
  }
  if (signQuote && canApprove && purchase.quote && !blockers.length) {
    const expiry = Date.now() + 300000;
    details.quoteId = quoteId(signQuote, actor.userId, matched.id, matched.revision, body, purchase.quote.maximum, requests, expiry, spend!, purchase.quote.actorChargeMaximum);
    details.expiresAt = new Date(expiry).toISOString();
  }

  const existingItemCount = await countSourceSamples(pool, matched.id, body.from, body.to,
    isViewer ? batchMembership(undefined, actor) : undefined);
  const { rows: reusableBatches } = await pool.query<{
    id: string;
    label: string;
    itemCount: number;
    visibility: "private" | "shared";
    createdAt: string;
  }>(
    `SELECT id, label, item_count AS "itemCount", visibility, created_at AS "createdAt"
     FROM collection_batch
     WHERE collection_source_id = $1 AND item_count > 0 AND discarded_at IS NULL
       AND (NOT $2::boolean OR visibility = 'shared' OR created_by_user_id = $3::uuid)
     ORDER BY created_at DESC LIMIT 5`,
    [matched.id, isViewer, actor.userId ?? null],
  );

  return {
    ...details,
    resolutionStatus: blockers.length === 0 ? ("matched_source" as const) : ("blocked" as const),
    executable: blockers.length === 0,
    matchedSource: {
      id: matched.id,
      label: matched.label,
      platform: matched.platform,
      provider: providerName,
      target: matched.target,
      lastSuccessAt: matched.last_success_at?.toISOString() ?? null,
    },
    resolvedTarget: {
      platform: matched.platform,
      type: matched.target.type,
      value: normalizedTarget ?? (matched.target.community ?? matched.target.account ?? matched.target.query ?? ""),
    },
    coverage: {
      status: existingItemCount > 0 ? ("unknown" as const) : ("empty" as const),
      existingItemCount,
      lastSuccessAt: matched.last_success_at?.toISOString() ?? null,
      timeWindowFilterMode: coverageGuidance.timeWindowFilterMode,
      sliceCount: coverageGuidance.sliceCount,
      coveredSliceCount: coverageGuidance.coveredSliceCount,
      warnings: coverageGuidance.warnings,
      note:
        existingItemCount > 0
          ? "Existing stored samples found for this window, but full upstream coverage cannot be guaranteed without running a check. You can reuse an authorized batch below (0 API cost) or confirm collection."
          : "No stored samples found in this window.",
    },
    reusableBatches,
    purchase: purchase.quote && { unit: purchase.quote.unit, maximum: purchase.quote.maximum,
      ...(canApprove ? { approval: requests === 1 ? "once" : "batch", sourceRevision: matched.revision } : {}) },
    estimate,
    blockers: blockers.map(item => item.message),
    restrictions: [...new Set(blockers.map(item => item.code))],
    fieldPolicy,
  };
}

async function previewUnmatchedTarget(
  pool: Pool,
  actor: Actor,
  providers: ContentProvider[],
  effective: EffectivePolicy,
  body: ResearchPlanPreviewRequest,
  normalizedTarget: string | null,
  policyBlockers: Restriction[],
  getCredentialState?: CredentialStateResolver,
) {
  const isViewer = actor.role === "viewer";
  const allowOnDemand = actor.allowedSourceIds === null && (!isViewer || effective.allowedSourceIds === null);
  const providerName = body.platform ? PRIMARY_ON_DEMAND_PROVIDER[body.platform] : undefined;
  const provider = providerName
    ? providers.find((p) => p.capability.platform === body.platform && p.capability.provider === providerName)
    : undefined;
  const fieldPolicy = buildFieldPolicy(isViewer, effective, providerName, body.targetType);

  if (body.sourceId || !body.platform || !body.targetType || !body.targetValue || !provider || !allowOnDemand) {
    return {
      resolutionStatus: "needs_admin_source" as const,
      executable: false,
      matchedSource: null,
      resolvedTarget: body.targetType && body.targetValue
        ? { platform: body.platform ?? null, type: body.targetType, value: normalizedTarget ?? body.targetValue.trim() }
        : null,
      coverage: {
        status: "empty" as const,
        existingItemCount: 0,
        lastSuccessAt: null,
        note: "No registered research source matches this target yet. Ask an administrator to register it in Operations.",
      },
      reusableBatches: [],
      estimate: { requests: 0, systemResources: 0, personalResources: 0 },
      blockers: [
        ...policyBlockers.map(item => item.message),
        "Target is not registered as an active research source yet; an administrator must approve and create it in Operations.",
      ],
      restrictions: ["target_unavailable" as const, ...new Set(policyBlockers.map(item => item.code))],
      fieldPolicy,
    };
  }

  const blockers = [
    ...policyBlockers,
    ...(await collectProviderRunBlockers(pool, isViewer, effective, providerName!, provider, getCredentialState)),
  ];
  if (body.useFallback && fieldPolicy.canUseFallback) {
    blockers.push({ code: "provider_choice", message: "No fallback provider configured for this source" });
  }
  const rawTarget =
    body.targetType === "community"
      ? { type: "community" as const, community: body.targetValue }
      : body.targetType === "account"
        ? { type: "account" as const, account: body.targetValue }
        : { type: "search" as const, query: body.targetValue };
  try {
    provider.normalizeTarget(rawTarget, "post");
  } catch (err) {
    blockers.push({ code: "unsupported_scope", message: err instanceof Error ? err.message : "Invalid target format" });
  }
  const restriction =
    collectionRequestRestriction(providerName!, body.platform, body.targetType, body)
    ?? queryHintsRestriction(providerName!, body.targetType, body.queryHints)
    ?? compiledQueryRestriction(providerName!, rawTarget, "post", body.from, body.to, body.queryHints);
  if (restriction) blockers.push({ code: "unsupported_scope", message: restriction });
  const { maxPages, requests, systemResources, personalResources, commentSample } = collectionDemand(providerName!, provider, body.targetType, body);
  const estimate = { requests, systemResources, personalResources, commentSample };
  const requiresPreparation = !isViewer && actor.clientKind==='browser' && providerName==='kaix' &&
    ['community','search'].includes(body.targetType) && !body.projectId && !body.useFallback;
  const purchase = await purchaseAdmission(pool, providerName!, systemResources, {
    starts: requests, providers, quoteNewBatch: requiresPreparation,
  });
  if (purchase.blocker) blockers.push({ code: 'budget_unavailable', message: purchase.blocker });
  if (requiresPreparation) {
    const capacity = await kaixCapacity(pool);
    if (requests > (capacity.requests ?? Infinity) || systemResources > (capacity.resources ?? Infinity))
      blockers.push({code:'budget_unavailable',message:'Insufficient channel requests or resources for this batch'});
  }
  const coverageGuidance = computePlanCoverageGuidance({
    provider: providerName!,
    fromIso: body.from,
    toIso: body.to,
    maxPages,
  });
  if (isViewer) blockers.push(...await previewQuotaBlockers(pool, actor.userId, effective, estimate.personalResources));

  return {
    resolutionStatus: blockers.length === 0 ? ("on_demand_available" as const) : ("blocked" as const),
    requiresPreparation,
    executable: blockers.length === 0 && !requiresPreparation,
    matchedSource: null,
    resolvedTarget: {
      platform: body.platform,
      type: body.targetType,
      value: normalizedTarget ?? body.targetValue.trim(),
    },
    coverage: {
      status: "empty" as const,
      existingItemCount: 0,
      lastSuccessAt: null,
      timeWindowFilterMode: coverageGuidance.timeWindowFilterMode,
      sliceCount: coverageGuidance.sliceCount,
      coveredSliceCount: coverageGuidance.coveredSliceCount,
      warnings: coverageGuidance.warnings,
      note: requiresPreparation
        ? "Prepare this target after explicit user intent, then preview by sourceId and confirm the signed purchase quote."
        : blockers.length === 0
          ? "No registered source is required; starting this run will provision the target automatically under your quota."
          : "Target is recognized for on-demand research, but current policy/budget blockers must be resolved first.",
    },
    reusableBatches: [],
    purchase: purchase.quote && { unit: purchase.quote.unit, maximum: purchase.quote.maximum },
    estimate,
    blockers: blockers.map(item => item.message),
    restrictions: [...new Set(blockers.map(item => item.code))],
    fieldPolicy,
  };
}

export async function planRoutes(
  app: FastifyInstance,
  pool: Pool,
  providers: ContentProvider[],
  requireWritableProject?: RequireWritableProject,
  getCredentialState?: CredentialStateResolver,
  signQuote?: SignQuote,
) {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  api.post('/v1/research/collection-plans/prepare-source', {
    config: {auth:{access:'admin',browserOnly:true}},
    schema: {body:ResearchPlanPrepareSourceInput,response:{200:Type.Object({
      sourceId:Type.String({format:'uuid'}),sourceRevision:Type.Integer({minimum:1}),
    })}},
  }, async request => {
    if (request.body.platform==='reddit' && request.body.targetType==='account')
      fail(422,'Prepare Reddit community/search or X account/search targets');
    const source=await transaction(pool,client=>prepareOnDemandSource(client,request.actor!,providers,request.body));
    return {sourceId:source.id,sourceRevision:source.revision};
  });
  api.post(
    "/v1/research/collection-plans/preview",
    { config: { auth: { access: "viewer_write", browserOnly: true } }, schema: { body: ResearchPlanPreviewInput } },
    async (request) => {
      const actor = request.actor!;
      if (actor.clientKind !== "browser") fail(403, "Browser session required");
      const body = request.body;
      if (body.projectId) {
        if (!requireWritableProject) fail(500, "Project scope resolver is unavailable");
        await requireWritableProject(pool, actor, body.projectId);
      }
      const fromMs = Date.parse(body.from);
      const toMs = Date.parse(body.to);
      if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs >= toMs) fail(422, "Invalid collection window");
      const isViewer = actor.role === "viewer";
      const effective = await loadEffectivePolicyForUser(pool, actor.userId);
      const policyBlockers = collectPolicyBlockers(isViewer, effective, body, (toMs - fromMs) / 86_400_000);

      const { rows: candidateRows } = await pool.query(
        `${sourceSelect}
         WHERE cs.delivery_mode = 'pull'
           AND ($3::uuid IS NULL OR cs.id=$3)
           AND (cs.usage_domain = 'research' OR ($3::uuid IS NOT NULL AND $4::uuid IS NULL))
           AND ($1::uuid[] IS NULL OR cs.id = ANY($1::uuid[]))
           AND ($2::uuid[] IS NULL OR cs.id = ANY($2::uuid[]))
         ORDER BY (cs.state='active') DESC, (cs.primary_provider='kaix') DESC, cs.automatic_collection_blocked, cs.created_at, cs.id`,
        [actor.allowedSourceIds, isViewer ? effective.allowedSourceIds : null, body.sourceId ?? null, body.projectId ?? null],
      );
      let matched = body.sourceId ? candidateRows.find((r) => r.id === body.sourceId) : undefined;
      let normalizedTarget: string | null = null;
      if (!body.sourceId && body.platform && body.targetType && body.targetValue) {
        normalizedTarget = normalizeTargetValue(body.targetType, body.targetValue);
        matched = candidateRows.find(
          (r) =>
            r.platform === body.platform && providers.some(p => p.capability.provider === r.primary_provider) &&
            sourceTargetMatches((r.target ?? {}) as Record<string, unknown>, body.targetType!, normalizedTarget!),
        );
      }
      const plan = matched
        ? await previewMatchedSource(pool, actor, providers, effective, body, signQuote, matched, normalizedTarget, policyBlockers, getCredentialState)
        : await previewUnmatchedTarget(pool, actor, providers, effective, body, normalizedTarget, policyBlockers, getCredentialState);
      const target = matched
        ? matched.target
        : body.targetType === "community"
          ? { type: "community", community: normalizedTarget }
          : { type: body.targetType, query: body.targetValue };
      const platform = matched ? matched.platform : body.platform;
      const isSearchTarget = (platform === "reddit" || platform === "x") && target.type === "search";
      const isStandaloneCommunity =
        platform === "reddit" &&
        target.type === "community" &&
        !("query" in target) &&
        typeof target.community === "string" &&
        Boolean(target.community.trim());
      const researchId = !body.projectId && isSearchTarget
        ? (await pool.query<{ id: string | null }>(`SELECT ${researchIdSql("$1", "$2::text")} AS id`,
            [actor.userId, target.query])).rows[0].id
        : !body.projectId && isStandaloneCommunity
          ? (await pool.query<{ id: string | null }>(`SELECT ${communityResearchIdSql("$1", "$2::text")} AS id`,
              [actor.userId, target.community])).rows[0].id
          : null;
      return { ...plan, researchId };
    },
  );
  api.post(
    "/v1/research/collection-plans/approve-once",
    {
      config: { auth: { access: "admin_mfa", browserOnly: true } },
      schema: { headers: IdempotencyHeaders, body: Type.Object({
        ...Type.Pick(ResearchPlanPreviewInput, ["from", "to", "limit", "queryHints", "includeComments",
          "maxCommentPosts", "maxCommentsPerPost"]).properties,
        quoteId: Type.Optional(Type.String({ pattern: "^[0-9]{13}[.][a-f0-9]{64}$" })),
        maximumStarts: Type.Optional(Type.Integer({ minimum: 2, maximum: 500 })),
        sourceId: Type.String({ format: "uuid" }),
        sourceRevision: Type.Integer({ minimum: 1 }),
        maximumUsd: Type.String({ pattern: "^[0-9]{1,14}[.][0-9]{6}$" }),
      }, { additionalProperties: false }) },
    },
    async (request) => {
      const actor = request.actor!;
      if (actor.role === "viewer" || actor.clientKind !== "browser") fail(403, "Administrator approval required");
      const { maximumUsd, maximumStarts, sourceRevision, quoteId: supplied, ...body } = request.body;
      const expiry = Number(supplied?.split(".")[0]);
      const outcome = await transaction(pool, client => enqueueCollectionForSource(client, actor, providers, {
        ...body, validateQuote: supplied ? (tariff, actorCap) => {
          if (!signQuote || expiry <= Date.now() || supplied !== quoteId(signQuote, actor.userId, body.sourceId,
            sourceRevision, body, maximumUsd, maximumStarts ?? 1, expiry, tariff, actorCap))
            fail(409, "Quote expired or terms changed; preview again");
        } : undefined,
        projectVisibility: "private", requestKey: request.headers["idempotency-key"],
      }, { maximumUsd, maximumStarts, sourceRevision }));
      if (outcome.created) await notifyChannel(pool, "collection_jobs_ready");
      return { jobId: outcome.jobId, sourceId: body.sourceId,
        analysis: { createTaskPath: "/v1/research/tasks", waitsForCollection: true,
          request: { taskType: "discovery", scope: { collectionJobId: outcome.jobId } } } };
    },
  );
  api.post(
    "/v1/research/collection-plans/collect",
    {
      config: { auth: { access: "viewer_write", browserOnly: true } },
      schema: { body: ResearchPlanCollectInput, headers: IdempotencyHeaders },
    },
    async (request) => {
      const actor = request.actor!;
      if (actor.clientKind !== "browser") fail(403, "Browser session required");
      const outcome = await transaction(pool, async (client) => {
        let projectVisibility: "private" | "shared" = "private";
        if (request.body.projectId) {
          if (!requireWritableProject) fail(500, "Project scope resolver is unavailable");
          const project = await requireWritableProject(client, actor, request.body.projectId) as
            | { visibility?: "private" | "shared" }
            | undefined;
          projectVisibility = project?.visibility ?? "private";
        }
        return enqueueOnDemandCollection(client, actor, providers, {
          ...request.body,
          projectVisibility,
          requestKey: request.headers["idempotency-key"],
        });
      });
      if (outcome.created) await notifyChannel(pool, "collection_jobs_ready");
      return { jobId: outcome.jobId, sourceId: outcome.sourceId,
        analysis: { createTaskPath: "/v1/research/tasks", waitsForCollection: true,
          request: { taskType: "discovery", scope: { collectionJobId: outcome.jobId } } } };
    },
  );
}
