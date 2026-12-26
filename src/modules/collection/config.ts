import { collectionBatchLimit } from "../../../packages/contracts/src/collection-budget";
import type { Static } from "@sinclair/typebox";
import type { FastifyInstance } from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { Pool, PoolClient } from "pg";
import type { PublicContentKind } from "../../../packages/contracts/src/common";
import { type Collect, QueryHints, type QueryHintsValue, SourceInput, SourcePreview, type SourceTarget } from "../../../packages/contracts/src/collection";
import { ContentProviderError, type ContentProvider, type TimeWindowFilterMode } from "../../connectors/shared/content-provider.interface";
import { buildXTimeSlices, normalizeXTarget, validateXCompiledQuery } from "../../connectors/x/twitterapis";
import { AppError, fail } from "../../shared/errors";
import { providerTimeWindowFilterMode } from "./provider-registry";

export interface ProviderFilterSupport {
  sortOptions: Array<"new" | "top" | "hot" | "relevance">;
  supportsTimeRange: boolean;
  supportsMinLikes: boolean;
  supportsMinComments: boolean;
  supportsExcludeReposts: boolean;
  supportsLanguage: boolean;
  engagementFilterMode: "native" | "post_filter" | "none";
  timeWindowFilterMode: TimeWindowFilterMode;
}

export function providerFilterCapabilities(provider: string, targetType: string): ProviderFilterSupport {
  const timeWindowFilterMode = providerTimeWindowFilterMode(provider);
  if (provider === "kaix" || provider === "red_crawler") {
    const search = targetType === "search" || targetType === "community";
    return {
      sortOptions: targetType === "account" ? ["new", "top"]
        : search ? ["new", "top", "hot", "relevance"] : [],
      supportsTimeRange: search,
      supportsMinLikes: search,
      supportsMinComments: search,
      supportsExcludeReposts: false,
      supportsLanguage: false,
      engagementFilterMode: search ? "post_filter" : "none",
      timeWindowFilterMode,
    };
  }
  if (provider === "twitterapis" || provider === "scrapebadger") {
    const search = targetType === "search";
    const supported = search || targetType === "account";
    return {
      sortOptions: supported ? ["new", "top"] : [],
      supportsTimeRange: false,
      supportsMinLikes: search,
      supportsMinComments: search,
      supportsExcludeReposts: supported,
      supportsLanguage: search,
      engagementFilterMode: search ? "native" : "none",
      timeWindowFilterMode,
    };
  }
  return {
    sortOptions: [],
    supportsTimeRange: false,
    supportsMinLikes: false,
    supportsMinComments: false,
    supportsExcludeReposts: false,
    supportsLanguage: false,
    engagementFilterMode: "none",
    timeWindowFilterMode,
  };
}

export function queryHintsRestriction(provider: string, targetType: string, hints?: QueryHintsValue): string | undefined {
  if (!hints) return undefined;
  if (hints.replaceEngagementFilters && (targetType !== "community" || !["kaix", "red_crawler"].includes(provider)))
    return "Replacing engagement filters requires a Reddit community";
  const cap = providerFilterCapabilities(provider, targetType);
  if (hints.sort && !cap.sortOptions.includes(hints.sort)) return `Provider ${provider} does not support sort=${hints.sort}`;
  if (hints.timeRange && !cap.supportsTimeRange) return `Provider ${provider} does not support timeRange for ${targetType}`;
  if (hints.minLikes !== undefined && !cap.supportsMinLikes) return `Provider ${provider} does not support minLikes`;
  if (hints.minComments !== undefined && !cap.supportsMinComments) return `Provider ${provider} does not support minComments`;
  if (hints.minCommentReplies !== undefined && provider !== "kaix" && provider !== "red_crawler")
    return `Provider ${provider} does not support minCommentReplies`;
  if (hints.minCommentScore !== undefined && provider !== "kaix" && provider !== "red_crawler")
    return `Provider ${provider} does not support minCommentScore`;
  if (hints.excludeReposts !== undefined && !cap.supportsExcludeReposts) return `Provider ${provider} does not support excludeReposts`;
  if (hints.language && !cap.supportsLanguage) return `Provider ${provider} does not support language filter`;
  return undefined;
}

/**
 * Validates provider-specific compiled query limits (e.g., X 511 UTF-8 byte cap)
 * using the exact same compilation rule used at execution time.
 */
export function compiledQueryRestriction(
  provider: string,
  target: SourceTarget,
  contentKind: PublicContentKind,
  fromIso: string,
  toIso: string,
  hints?: QueryHintsValue,
): string | undefined {
  if (provider !== "twitterapis" && provider !== "scrapebadger") return undefined;
  const fromMs = Date.parse(fromIso);
  const toMs = Date.parse(toIso);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs >= toMs) return undefined;
  try {
    const merged = hints && target.type !== "post" && target.type !== "feed"
      ? ({ ...target, ...hints } as SourceTarget)
      : target;
    const normalized = normalizeXTarget(merged, contentKind);
    const slices = provider === "twitterapis" ? buildXTimeSlices(fromMs, toMs) : [];
    const sampleSlice = slices[0] ?? { from: fromMs, to: toMs };
    return validateXCompiledQuery(normalized, sampleSlice.from, sampleSlice.to).error;
  } catch (error) {
    if (error instanceof AppError && error.statusCode === 422) return error.message;
    throw error;
  }
}

export function collectionPlanRestriction(provider: string, platform: string, target: SourceTarget,
  kind: PublicContentKind, body: Static<typeof Collect>) {
  return collectionRequestRestriction(provider, platform, target.type, body)
    ?? queryHintsRestriction(provider, target.type, body.queryHints)
    ?? compiledQueryRestriction(provider, target, kind, body.from, body.to, body.queryHints);
}

export interface PlanCoverageGuidance {
  timeWindowFilterMode: TimeWindowFilterMode;
  sliceCount: number;
  coveredSliceCount: number;
  warnings: string[];
}

export function computePlanCoverageGuidance(input: {
  provider: string;
  fromIso: string;
  toIso: string;
  maxPages: number;
  nowMs?: number;
}): PlanCoverageGuidance {
  const mode = providerTimeWindowFilterMode(input.provider);
  const fromMs = Date.parse(input.fromIso);
  const toMs = Date.parse(input.toIso);
  const nowMs = input.nowMs ?? Date.now();
  const warnings: string[] = [];

  if (input.provider === "twitterapis") {
    const slices = buildXTimeSlices(fromMs, toMs, input.maxPages);
    const sliceCount = Math.max(1, slices.length);
    const coveredSliceCount = Math.min(sliceCount, Math.max(0, input.maxPages));
    if (input.maxPages < sliceCount) {
      warnings.push(
        `Page budget (${input.maxPages}) is smaller than the ${sliceCount} time slices in this window; only ${coveredSliceCount}/${sliceCount} slices can be queried at most. Multiple pages are spread across the window; raise the limit or narrow the window.`,
      );
    }
    return { timeWindowFilterMode: mode, sliceCount, coveredSliceCount, warnings };
  }

  if (mode === "post_filter") {
    const isHistorical = Number.isFinite(toMs) && toMs < nowMs - 24 * 3600_000;
    const isLongSpan = Number.isFinite(fromMs) && Number.isFinite(toMs) && toMs - fromMs > 7 * 86_400_000;
    if (isHistorical || isLongSpan) {
      warnings.push(
        `Provider ${input.provider} filters exact from/to locally (post_filter) after upstream retrieval; historical windows may return zero in-window matches and are not independent historical queries.`,
      );
    }
  }
  return { timeWindowFilterMode: mode, sliceCount: 1, coveredSliceCount: 1, warnings };
}

export { QueryHints };

export function collectionRequestRestriction(
  provider: string,
  platform: string,
  target: string,
  input: { limit: number; includeComments?: boolean; maxCommentPosts?: number; maxCommentsPerPost?: number },
): string | undefined {
  if (
    input.maxCommentPosts !== undefined &&
    (!input.includeComments || !(
      (provider === "kaix" && ["community", "search"].includes(target)) ||
      (provider === "twitterapis" && ["search", "account"].includes(target))
    ))
  )
    return "Comment thread sampling requires a Kaix community/search or X search/account with comments enabled";
  const maxBatch = collectionBatchLimit(provider, target);
  if (input.limit > maxBatch) return `${provider} supports up to ${maxBatch} items per task`;
  if (provider === "kaix" && input.maxCommentsPerPost !== undefined && input.maxCommentsPerPost > 500)
    return "Kaix supports up to 500 comments per post per task";
  if (provider === "scrapebadger" && input.includeComments)
    return "X ScrapeBadger collection does not collect comments";
  if (provider === "red_crawler" && (input.limit > (target === "post" ? 500 : 1000) || (input.includeComments && target !== "post")))
    return "red_crawler supports one bounded search or post comment run per task";
  if (platform === "web" && (input.limit > 100 || input.includeComments))
    return "Web collection supports up to 100 articles per task";
}

export async function isCollectionBudgetDisabled(db: Pool | PoolClient, provider: string) {
  const { rows: [budget] } = await db.query<{ disabled: boolean }>(
    `SELECT NOT enabled OR LEAST(daily_requests, monthly_requests, daily_resources, monthly_resources)<=0 AS disabled
     FROM source_provider_budget WHERE provider=$1`, [provider],
  );
  return budget?.disabled ?? false;
}

export function validateFallback(providers: ContentProvider[], input: {
  primary: string; fallback: string; delivery: string; target: SourceTarget; kind: PublicContentKind;
}) {
  const expectedPrimary = input.fallback === "scrapebadger" ? "twitterapis" : "kaix";
  if (input.primary !== expectedPrimary || input.delivery !== "pull")
    fail(422, "Fallback is incompatible with the primary provider");
  const provider = providers.find(({ capability }) => capability.provider === input.fallback);
  if (!provider) fail(422, "Fallback provider not registered");
  provider.normalizeTarget(input.target, input.kind);
}

export function validateDomainLane(platform: string, feedLane?: string) {
  if (!feedLane) return;
  if (platform === "web" && feedLane === "monitor_only") {
    fail(422, "Feed sources cannot use monitor_only lane");
  }
  if (platform !== "web" && feedLane === "release") {
    fail(422, "Research sources cannot use official release lane");
  }
}

export function validateSource(providers: ContentProvider[], input: Static<typeof SourceInput>) {
  if (!input.label.trim()) fail(422, "Source label cannot be blank");
  validateDomainLane(input.platform, input.feedLane);
  const provider = providers.find(({ capability }) =>
    capability.provider === input.primaryProvider && capability.platform === input.platform);
  if ((input.deliveryMode === "push") !== (input.primaryProvider === "external_ingest"))
    fail(422, "Push sources require external_ingest");
  if (input.deliveryMode === "pull" && !provider) fail(422, "Unsupported provider for this platform");
  if (input.schedule?.enabled && input.deliveryMode !== "pull") fail(422, "Automatic scheduling requires a pull source");
  if (input.target.type === "feed" && input.target.list && input.primaryProvider !== "feed")
    fail(422, "List configuration requires the feed provider");
  if (input.primaryProvider === "kaix" && (input.target.type === "account" || input.target.type === "post") && input.target.query)
    fail(422, "Kaix does not support query filtering for account or post targets");
  if (provider && input.target.type !== "feed") {
    const restriction = queryHintsRestriction(input.primaryProvider, input.target.type, input.target);
    if (restriction) fail(422, restriction);
  }
  const target = provider ? provider.normalizeTarget(input.target, input.contentKind) : input.target;
  if (input.fallbackProvider) validateFallback(providers, {
    primary: input.primaryProvider, fallback: input.fallbackProvider, delivery: input.deliveryMode, target, kind: input.contentKind,
  });
  return { target, provider };
}

const MAX_CONCURRENT_SOURCE_PREVIEWS = Math.max(
  1,
  Math.min(8, Number(process.env.SOURCE_PREVIEW_MAX_CONCURRENT) || 3),
);

let activeSourcePreviews = 0;
const activePreviewUsers = new Set<string>();

export function acquirePreviewSlot(userId?: string | null): (() => void) | null {
  if (activeSourcePreviews >= MAX_CONCURRENT_SOURCE_PREVIEWS) return null;
  if (userId && activePreviewUsers.has(userId)) return null;
  activeSourcePreviews++;
  if (userId) activePreviewUsers.add(userId);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeSourcePreviews = Math.max(0, activeSourcePreviews - 1);
    if (userId) activePreviewUsers.delete(userId);
  };
}

export async function runBoundedSourcePreview(
  providers: ContentProvider[],
  input: Static<typeof SourceInput>,
  userId?: string | null,
): Promise<Static<typeof SourcePreview> | { busy: true }> {
  const { target, provider } = validateSource(providers, input);
  const providerEnabled = provider?.capability.enabled ?? input.primaryProvider === "external_ingest";
  if (!provider || !providerEnabled || !["feed", "newsnow"].includes(provider.capability.provider)) {
    return { mode: "validated" as const, target, providerEnabled, items: [], feeds: [] };
  }
  const release = acquirePreviewSlot(userId);
  if (!release) return { busy: true };
  try {
    const now = new Date().toISOString();
    const page = await provider.collectPage({
      source: {
        ...input,
        target,
        id: "00000000-0000-4000-8000-000000000000",
        state: "active",
        createdAt: now,
        updatedAt: now,
        revision: 1,
        fallbackProvider: input.fallbackProvider ?? null,
        tier: input.tier ?? "T2",
        ownerEntityId: input.ownerEntityId ?? null,
        sourceGroup: input.sourceGroup ?? null,
        tags: input.tags ?? [],
        locale: input.locale ?? null,
        fetchPolicy: input.fetchPolicy ?? {},
        health: {},
        coverage: "unknown",
      },
      from: "1970-01-01T00:00:00.000Z",
      to: now,
      limit: 20,
      checkpoint: null,
      preview: true,
    });
    return {
      mode: "fetched" as const,
      target,
      providerEnabled,
      feeds: page.discoveredFeeds ?? [],
      items: page.items.map(({ url, title, publishedAt, text }) => ({
        url,
        title,
        publishedAt,
        summary: text?.slice(0, 280) ?? null,
      })),
    };
  } catch (error) {
    if (error instanceof ContentProviderError) fail(error.retryable ? 503 : 422, error.message);
    throw error;
  } finally {
    release();
  }
}

export function sourcePreviewRoute(app: FastifyInstance, providers: ContentProvider[]) {
  app.withTypeProvider<TypeBoxTypeProvider>().post("/v1/sources/preview", {
    schema: { body: SourceInput, response: { 200: SourcePreview } },
    config: { rateLimit: { max: 12, timeWindow: "1 minute" }, auth: { access: "admin", machineScope: "sources:write" } },
  }, async (request, reply) => {
    if (request.actor!.clientKind !== "browser" || request.actor!.role === "viewer")
      fail(403, "Administrator browser session required");
    const result = await runBoundedSourcePreview(providers, request.body, request.actor!.userId);
    if ("busy" in result) {
      reply.header("Retry-After", "3");
      fail(429, "Another source preview is in progress");
    }
    return result;
  });
}
