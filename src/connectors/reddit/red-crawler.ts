import { createHash } from "node:crypto";
import { redditTimeBucket } from "../../../packages/contracts/src/collection-budget";
import type { ContentReference } from "../../../packages/contracts/src/content";
import type { SourceCapability, SourceTarget } from "../../../packages/contracts/src/collection";
import { stableUuidFromString } from "../../shared/ids/stable-id";
import { fail } from "../../shared/errors";
import { ContentProviderError, type CollectedContent, type ContentProvider } from "../shared/content-provider.interface";
import { resolveKaixConfig } from "./kaix.config";
import { buildRedditDetails, extractRedditMedia, safeHttpUrl } from "./reddit-fields";
import { ApifyClient } from "../apify/apify-client";
import { normalizeRedditTarget, passesRedditEngagementFilters, redditReplyCounts, redditSnapshotMetrics } from "./reddit-target";

const text = (value: unknown) => typeof value === "string" ? value : null;
const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const metric = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;

interface RedditRow extends Record<string, unknown> {
  id?: unknown;
  name?: unknown;
  createdAt?: string;
  created_at?: string;
  permalink?: unknown;
  url?: unknown;
  parent?: { id?: unknown };
  parent_id?: unknown;
  post_id?: unknown;
  depth?: number;
  authorInfo?: { id?: unknown; name?: unknown; avatar?: unknown; profileImage?: unknown };
  author?: unknown;
  author_id?: unknown;
  authorName?: unknown;
  subreddit?: { prefixedName?: unknown; subscribers?: unknown };
  postInfo?: { id?: unknown; subreddit?: string | { prefixedName?: unknown } };
  content?: { markdown?: unknown; preview?: unknown };
  body?: unknown;
  score?: unknown;
  postTitle?: unknown;
  title?: unknown;
  commentCount?: unknown;
  upvoteRatio?: unknown;
  flair?: { text?: unknown };
  isNsfw?: unknown;
  is_removed?: boolean;
  removedByCategory?: unknown;
  removed_by_category?: unknown;
}

function fullname(value: unknown, prefix: "t1" | "t3") {
  const id = text(value);
  if (!id) return null;
  if (/^t[13]_[a-z0-9]{2,32}$/.test(id)) return id;
  return /^[a-z0-9]{2,32}$/.test(id) ? `${prefix}_${id}` : null;
}

function normalize(row: RedditRow, sourceId: string, fetchedAt: string, runId: string, kindHint: "post" | "comment", postId?: string, communityHint?: string): CollectedContent {
  const prefix = kindHint === "comment" ? "t1" : "t3";
  const id = fullname(row.id, prefix) ?? fullname(row.name, prefix);
  const time = Date.parse(row.createdAt ?? row.created_at ?? "");
  if (!id || !Number.isFinite(time))
    throw new ContentProviderError("Invalid red_crawler dataset record", false);
  const kind = id.startsWith("t1_") ? "comment" : "post";
  const permalink = text(row.permalink);
  const root = kind === "comment" ? fullname(row.postInfo?.id ?? row.post_id ?? postId, "t3") : null;
  const handle = text(row.authorInfo?.name ?? row.author ?? row.authorName)?.replace(/^u\//, "");
  const community = text(row.subreddit?.prefixedName ?? (typeof row.postInfo?.subreddit === "object" ? row.postInfo.subreddit.prefixedName : row.postInfo?.subreddit) ?? permalink?.match(/^\/r\/([^/]+)/i)?.[1] ?? communityHint)?.replace(/^r\//i, "").toLowerCase();
  if (!community) throw new ContentProviderError("red_crawler record has no subreddit", false);
  const references: ContentReference[] = [];
  const parentId = row.parent?.id ?? row.parent_id;
  const parent = parentId == null
    ? (row.depth === 0 ? root : null)
    : fullname(parentId, root?.slice(3) === parentId || row.depth === 0 ? "t3" : "t1");
  for (const [relation, target] of [["thread_root", root], ["reply_to", parent]] as const) {
    if (target) {
      references.push({ relation, kind: target.startsWith("t1_") ? "comment" : "post", externalId: target });
    }
  }
  const body = text(row.content?.markdown ?? row.body ?? row.text ?? row.content?.preview);
  const deleted = body === "[deleted]";
  const removed = body === "[removed]" || Boolean(row.removedByCategory ?? row.removed_by_category ?? row.is_removed);
  const postUrl = permalink?.startsWith("/r/") ? `https://www.reddit.com${permalink}` :
    kind === "post" ? `https://www.reddit.com/comments/${id.slice(3)}` : null;
  const linked = safeHttpUrl(row.url);
  const avatarUrl = safeHttpUrl(row.authorInfo?.avatar ?? row.authorInfo?.profileImage);
  const metrics = {
    "reddit.score": metric(row.score),
    "reddit.num_comments": metric(row.commentCount),
    "reddit.upvote_ratio": metric(row.upvoteRatio),
  };
  const content = {
    id: stableUuidFromString(`reddit:content:${id}`), platform: "reddit", kind, externalId: id,
    title: text(row.postTitle ?? row.title), text: deleted || removed ? null : body,
    url: postUrl,
    publishedAt: new Date(time).toISOString(), language: null,
    author: handle && handle !== "[deleted]" ? {
      handle, externalId: text(row.authorInfo?.id ?? row.author_id), displayName: null,
      url: `https://www.reddit.com/user/${encodeURIComponent(handle)}/`,
      ...(avatarUrl ? { avatarUrl } : {}),
    } : null,
    availability: deleted ? "deleted" : removed ? "removed" : "available",
    media: kind === "post" ? extractRedditMedia(row, postUrl, linked) : [],
    references,
    platformDetails: buildRedditDetails(row, community, linked),
  } satisfies Omit<CollectedContent, "fetchedAt" | "observation">;
  return {
    ...content, fetchedAt, observation: {
      provider: "red_crawler", sourceId, sourceObservedAt: null, fetchedAt,
      timeBasis: "provider_snapshot", maturity: "unknown", metrics,
      evidenceKey: createHash("sha256").update(JSON.stringify([runId, content, metrics])).digest("hex"),
    },
  };
}

function buildRedCrawlerInput(
  target: SourceTarget,
  kind: string,
  limit: number,
  commentSort?: "top",
): { actor: string; input: Record<string, unknown> } {
  const post = target.type === "post";
  const search = target.type === "search" || (target.type === "community" && !!target.query);
  const actor = search ? "reddit-search-v2" : "reddit-scrape-v2";
  const sort = ("sort" in target && target.sort) || "new";
  if (search && "query" in target) {
    return {
      actor,
      input: {
        endpoint: "search",
        search_query: target.query,
        search_subreddit: target.type === "community" ? target.community : undefined,
        search_type: kind === "comment" ? "comments" : "posts",
        search_sort: sort === "top" || sort === "hot" || sort === "relevance" ? sort : "new",
        search_time: "timeRange" in target && target.timeRange ? target.timeRange : undefined,
        search_limit: limit,
      },
    };
  }
  if (post) {
    return {
      actor,
      input: {
        endpoint: "post_comments",
        post_comments_post: target.postId,
        post_comments_sort: commentSort ?? "new",
        post_comments_mode: "custom",
        post_comments_limit: limit,
      },
    };
  }
  if (target.type === "community") {
    return {
      actor,
      input: {
        endpoint: "community_feed",
        community_feed_name: target.community,
        community_feed_sort: sort === "top" || sort === "hot" ? sort : "new",
        community_feed_time: target.timeRange,
        community_feed_limit: limit,
      },
    };
  }
  return fail(422, "Unsupported Reddit fallback target");
}

export function redCrawler(
  env = process.env,
  fetchPage = fetch,
  getSecret?: () => string | undefined,
): ContentProvider {
  const baseConfig = resolveKaixConfig(env);
  const config = getSecret ? { ...baseConfig, getApiToken: getSecret } : baseConfig;
  const client = new ApifyClient(config, fetchPage);
  const capability: SourceCapability = {
    platform: "reddit", provider: "red_crawler",
    get enabled() {
      return config.networkEnabled && Boolean(config.getApiToken?.() ?? config.apiToken);
    },
    contentKinds: ["post", "comment"], targetTypes: ["search", "community", "post"],
    keywordSearch: "global", observationModel: "snapshot", metrics: redditSnapshotMetrics,
    requestResourceUpperBound: 101, automaticRequestReplay: false, refreshByIds: false,
    limitations: ["One bounded search, community feed or post comment run per task"],
  };
  const normalizeTarget: ContentProvider["normalizeTarget"] = (target, kind) => {
    if (target.type === "search" && ["post", "comment"].includes(kind) && target.query.trim()) {
      return {
        type: "search",
        query: target.query.trim(),
        ...(target.sort ? { sort: target.sort } : {}),
        ...(target.timeRange ? { timeRange: target.timeRange } : {}),
        ...(target.minLikes !== undefined ? { minLikes: target.minLikes } : {}),
        ...(target.minComments !== undefined ? { minComments: target.minComments } : {}),
      };
    }
    if (target.type === "community" || target.type === "post") {
      try { return normalizeRedditTarget(target, kind); } catch { fail(422, "Invalid Reddit fallback target"); }
    }
    return fail(422, "red_crawler supports search, community feeds and post comments");
  };
  return {
    capability,
    executionMeta: {
      executionFamily: "apify",
      credentialVendor: "apify",
      capacityGroup: "apify",
      supportsRunReconcile: true,
      deferDatasetRead: true,
      budgetedSocial: true,
      timeWindowFilterMode: "post_filter",
      primaryTargetCapped: false,
    },
    normalizeTarget,
    async collectPage(request) {
      const target = normalizeTarget(request.source.target, request.source.contentKind);
      const execution = request.execution;
      if (!capability.enabled || !execution || request.includeComments && target.type !== "post")
        throw new ContentProviderError("red_crawler requires an enabled bounded search or a post comment task", false);
      const post = target.type === "post";
      const limit = post ? Math.min(50, request.limit) : Math.min(100, request.limit);
      const scopedTarget = (target.type === "search" || target.type === "community") && !target.timeRange
        ? { ...target, timeRange: redditTimeBucket(Date.parse(request.to) - Date.parse(request.from)) } : target;
      const { actor, input } = buildRedCrawlerInput(scopedTarget, request.source.contentKind, limit, request.commentSort);
      const state = object(execution.state);
      const base = { nextCheckpoint: null, coverage: "partial" as const, warning: null };
      const run = await client.run({
        actor: `red_crawler~${actor}`, build: null, input, sourceRevision: request.source.revision ?? null,
        execution, signal: request.signal, deferDataset: request.deferDataset,
      });
      if (run.kind === "pending") return { ...base, items: [], exhausted: false, pending: true };
      const { runId, datasetId, state: runState } = run;
      const offset = state?.phase === "reading" ? (state.datasetOffset ?? 0) : 0;
      if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)
        throw new ContentProviderError("Invalid red_crawler dataset offset", false);
      const chunkSize = 500;
      const rows = await client.json(new URL(`https://api.apify.com/v2/datasets/${datasetId}/items?format=json&offset=${offset}&limit=${chunkSize}`), {}, request.signal);
      if (!Array.isArray(rows) || rows.length > chunkSize) throw new ContentProviderError("Invalid red_crawler dataset", false);
      const fetchedAt = new Date().toISOString();
      const kind = post || (target.type === "search" && request.source.contentKind === "comment") ? "comment" : "post";
      // The provider includes an explicit non-content placeholder in community feeds.
      const records = rows.filter(row => !(row.endpoint === "community_feed" && row.id === "" && Object.keys(row).length === 2));
      const normalized = records.map((row) => normalize(row, request.source.id, fetchedAt, runId, kind, post ? target.postId : undefined, target.type === "community" ? target.community : undefined));
      const replies = redditReplyCounts(target, normalized, records);
      const items = normalized
        .filter((item) => post || (item.publishedAt! >= request.from && item.publishedAt! < request.to))
        .filter((item) => passesRedditEngagementFilters(item, target, replies.get(item.externalId)));
      const hasMore = rows.length === chunkSize;
      const failure = runState.remoteStatus !== "SUCCEEDED"
        ? `Apify run ${runId} ended ${runState.remoteStatus}; partial dataset recovered` : undefined;
      return { ...base, items, warning: records.length < rows.length ? `Skipped ${rows.length-records.length} empty community_feed placeholder` : null,
        exhausted: !failure && !hasMore && offset + rows.length < limit,
        runChunk: { hasMore, ...(failure ? { failure } : {}), state: { ...runState, datasetOffset: offset + rows.length } } };
    },
  };
}
