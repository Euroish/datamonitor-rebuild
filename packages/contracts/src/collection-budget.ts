export const providerBudgetBounds = {
  dailyRequests: { minimum: 0, maximum: 1_000_000 },
  monthlyRequests: { minimum: 0, maximum: 10_000_000 },
  dailyResources: { minimum: 0, maximum: 100_000_000 },
  monthlyResources: { minimum: 0, maximum: 1_000_000_000 },
  minimumIntervalMs: { minimum: 0, maximum: 3_600_000 },
} as const;

export type CollectionOptions = {
  includeComments?: boolean;
  maxCommentPosts?: number;
  maxCommentsPerPost?: number;
  from?: string;
  to?: string;
  queryHints?: { sort?: string; timeRange?: string };
  pinnedSort?: boolean;
  hasCommunityQuery?: boolean;
};

export const X_REPLY_BATCH_CONVERSATIONS = 12;
export const X_REPLY_THREAD_CAP = 240;

export function xReplyHydrationBudget(limit: number, request: CollectionOptions) {
  if (!request.includeComments) return { threads: 0, batches: 0, pagesPerBatch: 0, replyPages: 0 };
  const threads = Math.min(limit, request.maxCommentPosts ?? 36, X_REPLY_THREAD_CAP);
  if (threads <= 0) return { threads: 0, batches: 0, pagesPerBatch: 0, replyPages: 0 };
  const batches = Math.ceil(threads / X_REPLY_BATCH_CONVERSATIONS);
  const perThread = Math.min(request.maxCommentsPerPost ?? 10, 40);
  const pagesPerBatch = Math.max(1, Math.min(4, Math.ceil(perThread / 20)));
  return { threads, batches, pagesPerBatch, replyPages: batches * pagesPerBatch };
}

export function requestedCommentLimit(provider: string, targetType: string, pageSize: number, request: CollectionOptions) {
  if (targetType === "post") {
    if (provider === "kaix") return Math.min(pageSize, request.maxCommentsPerPost ?? 50);
    if (provider === "red_crawler") return pageSize;
  }
  if (provider === "twitterapis") {
    return request.includeComments ? Math.min(request.maxCommentsPerPost ?? 10, 40) : undefined;
  }
  return request.includeComments ? request.maxCommentsPerPost ?? 15 : undefined;
}

export const KAIX_MAX_POSTS = 50_000;
export function collectionBatchLimit(provider?: string, target?: string) {
  if (provider === "twitterapis") return 50_000;
  return provider === "kaix" && (target === "community" || target === "search") ? KAIX_MAX_POSTS : 10_000;
}

export const KAIX_FANOUT_PAGE_SIZE = 250;
export const KAIX_FANOUT_COMMUNITIES = 100;
export const KAIX_SEEN_POST_LIMIT = 25_000;

export function kaixTargetMeta(target: { type: string; sort?: string; query?: string }) {
  return {
    // Sources provisioned with the default new sort may still use complementary passes.
    pinnedSort: Boolean(target.sort && target.sort !== "new"),
    hasCommunityQuery: Boolean(target.type === "community" && target.query),
  };
}

export function redditTimeBucket(windowMs: number): KaixSweepPass["time"] {
  const days = windowMs / 86_400_000;
  if (!(days > 0)) return "all";
  if (days <= 1 / 24) return "hour";
  if (days <= 1) return "day";
  if (days <= 7) return "week";
  if (days <= 31) return "month";
  if (days <= 365) return "year";
  return "all";
}

export function kaixFanoutPages(remaining: number) {
  return Math.min(KAIX_FANOUT_COMMUNITIES, Math.ceil(remaining / KAIX_FANOUT_PAGE_SIZE));
}

export const KAIX_COMMENT_POST_CAP = 2000;
export const KAIX_LARGE_SAMPLE = { posts: 10000, threads: 500, perThread: 50 } as const;
export const KAIX_COMMENT_BATCH_SIZE = 40;
export const KAIX_SWEEP_PASS_CAP = 2500;
export const KAIX_RANK_PASS_SIZE = 1000;
export const KAIX_SCHEDULED_COMMUNITY_POSTS = 20_000;
export const KAIX_DYNAMIC_FLAIR_SHARDS = 2;
export const KAIX_SUBREDDIT_SEARCH_SHARDS = [
  "what OR how",
  "why OR should",
  "review OR experience",
  "help OR issue OR fix",
  "best OR vs OR recommend",
] as const;

export type KaixSweepPass = {
  kind: "listing" | "shard" | "flair";
  sort: "new" | "hot" | "top" | "relevance";
  time: "hour" | "day" | "week" | "month" | "year" | "all";
  keyword?: string;
  maxItems: number;
};

export function buildKaixSweepPasses(
  targetType: string,
  limit: number,
  request: CollectionOptions = {},
): KaixSweepPass[] {
  const fromMs = request.from ? Date.parse(request.from) : NaN;
  const toMs = request.to ? Date.parse(request.to) : NaN;
  const windowDays = Number.isFinite(fromMs) && Number.isFinite(toMs) && toMs > fromMs
    ? (toMs - fromMs) / 86_400_000
    : 0;
  const pinned = Boolean(request.pinnedSort || request.queryHints?.sort);
  const isCommunity = targetType === "community";
  const time = isCommunity || targetType === "search" ? redditTimeBucket(toMs - fromMs) : "all";
  if (!pinned && targetType === "search" && limit > KAIX_RANK_PASS_SIZE) {
    return (["new", "relevance", "top", "hot"] as const).map(sort => ({
      kind: "listing", sort, time, maxItems: sort === "new" ? limit : KAIX_RANK_PASS_SIZE,
    }));
  }
  if (pinned || !isCommunity || (limit <= 1000 && windowDays <= 14)) {
    return [{ kind: "listing", sort: "new", time, maxItems: limit }];
  }

  const passes: KaixSweepPass[] = [
    { kind: "listing", sort: "new", time, maxItems: Math.min(limit, KAIX_SWEEP_PASS_CAP) },
    { kind: "listing", sort: "hot", time, maxItems: Math.min(limit, KAIX_RANK_PASS_SIZE) },
  ];
  if (windowDays === 0 || windowDays >= 14) {
    passes.push({ kind: "listing", sort: "top", time: "month", maxItems: Math.min(limit, KAIX_RANK_PASS_SIZE) });
  }
  if ((windowDays === 0 && limit >= 3000) || windowDays >= 45) {
    passes.push({ kind: "listing", sort: "top", time: "year", maxItems: Math.min(limit, KAIX_RANK_PASS_SIZE) });
  }
  if ((windowDays === 0 && limit >= 5000) || windowDays >= 180) {
    passes.push({ kind: "listing", sort: "top", time: "all", maxItems: Math.min(limit, KAIX_RANK_PASS_SIZE) });
  }

  if (isCommunity && !request.hasCommunityQuery && limit >= 3000 && windowDays >= 30) {
    const shardSort: "new" | "top" = windowDays >= 90 ? "top" : "new";
    const shardTime: "year" | "all" = windowDays >= 365 ? "all" : "year";
    for (const shard of KAIX_SUBREDDIT_SEARCH_SHARDS) {
      passes.push({ kind: "shard", sort: shardSort, time: shardTime, keyword: shard, maxItems: KAIX_RANK_PASS_SIZE });
    }
    for (let i = 0; i < KAIX_DYNAMIC_FLAIR_SHARDS; i++) {
      passes.push({ kind: "flair", sort: "top", time: shardTime, maxItems: KAIX_RANK_PASS_SIZE });
    }
  }
  return passes;
}

export function kaixCollectionBudget(targetType: string, limit: number, request: CollectionOptions) {
  const passes = buildKaixSweepPasses(targetType, limit, request);
  const sweepPasses = passes.length;
  const discoveryRows = passes.reduce((sum, p) => sum + p.maxItems, 0);
  const fanoutPages = targetType === "search" && limit > KAIX_FANOUT_PAGE_SIZE ? kaixFanoutPages(limit) : 0;
  const hydratePosts = request.includeComments && (targetType === "search" || targetType === "community")
    ? Math.min(limit, request.maxCommentPosts ?? 50, KAIX_COMMENT_POST_CAP)
    : 0;
  const requests = sweepPasses + fanoutPages + Math.ceil(hydratePosts / KAIX_COMMENT_BATCH_SIZE);
  const rows = discoveryRows + fanoutPages * KAIX_FANOUT_PAGE_SIZE + hydratePosts * (1 + (request.maxCommentsPerPost ?? 15));
  // Include sampled rows that local filters or deduplication may discard, and
  // charge the re-fetched roots even though hydration only commits comments.
  return { sweepPasses, fanoutPages, hydratePosts, requests, personalResources: rows, systemResources: rows + requests };
}

export function viewerCollectionDemand(provider: string, targetType: string, limit: number, request: CollectionOptions, singleRun = false) {
  if (provider === "twitterapis") {
    const reply = !singleRun && (targetType === "search" || targetType === "account")
      ? xReplyHydrationBudget(limit, request)
      : undefined;
    const commentLimit = requestedCommentLimit(provider, targetType, limit, request);
    return {
      provider,
      limit,
      resources: limit + (reply ? reply.replyPages * 20 : 0),
      includeComments: commentLimit !== undefined,
      maxCommentsPerPost: commentLimit,
    };
  }
  const staged = provider === "kaix" && !singleRun ? kaixCollectionBudget(targetType, limit, request) : undefined;
  const commentLimit = requestedCommentLimit(provider, targetType, limit, request);
  const resources = provider === "kaix" && commentLimit !== undefined
    ? (targetType === "post" ? commentLimit + 1 : limit * (commentLimit + 1))
    : limit;
  return { provider, limit, resources: staged && staged.requests > 1 ? staged.personalResources : resources,
    includeComments: commentLimit !== undefined, maxCommentsPerPost: commentLimit };
}

export function providerResourceReservation(input: CollectionOptions & {
  provider: string;
  targetType: string;
  pageSize: number;
  hydration?: boolean;
  refresh?: boolean;
  requestResourceUpperBound?: number;
}) {
  const { provider, targetType, pageSize } = input;
  if (input.refresh) return pageSize;
  if (provider === "kaix" && (input.hydration || targetType === "post")) {
    return 1 + Math.min(pageSize, input.maxCommentsPerPost ?? 50);
  }
  if (provider === "twitterapis" || provider === "scrapebadger") return input.requestResourceUpperBound ?? 20;
  return pageSize * (input.includeComments ? (input.maxCommentsPerPost ?? 15) + 1 : 1) + 1;
}
