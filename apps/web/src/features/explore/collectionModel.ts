import { kaixCollectionBudget, KAIX_COMMENT_POST_CAP } from "@contracts/collection-budget";
import type { CollectionSource, CollectionReceipt, CollectionQuote } from "@contracts/collection";
import type {
  ResearchPlanPreviewRequest as Plan,
  ResearchPlanPreviewResponse as Preview,
} from "@/api/contracts";

// Keep the requested depth and as many sampled threads as possible before widening the post pool.
export function fitSample(target: string, remaining: number, posts: number, threads: number, depth: number) {
  const cost = (limit: number, count: number) => kaixCollectionBudget(target, limit, {
    includeComments: count > 0, maxCommentPosts: count, maxCommentsPerPost: depth,
  }).personalResources;
  function largest(max: number, fits: (n: number) => boolean) {
    let lo = 0, hi = max;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (fits(mid)) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
  const sample = largest(Math.min(posts, threads, KAIX_COMMENT_POST_CAP), n => cost(n, n) <= remaining);
  const limit = largest(posts, n => cost(n, sample) <= remaining);
  return { posts: limit, threads: sample, resources: cost(limit, sample) };
}

export function windowYield({rawScanned, filteredOutOfWindow}: Pick<Job, "rawScanned" | "filteredOutOfWindow">) {
  if (!rawScanned || filteredOutOfWindow == null) return null;
  return ((rawScanned - filteredOutOfWindow) * 100 / rawScanned).toFixed(2) + "%";
}

export function resizePlan(body: Plan, choice: CollectionQuote["alternatives"][number]): Plan {
  const { limit, includeComments, maxCommentPosts, maxCommentsPerPost } = choice;
  const queryHints = { ...body.queryHints };
  if (!includeComments) delete queryHints.minCommentScore;
  return { ...body, limit, includeComments, maxCommentPosts, maxCommentsPerPost,
    queryHints: Object.keys(queryHints).length ? queryHints : undefined };
}

export function canStartFree(
  plan: Pick<
    Preview,
    "executable" | "purchase" | "matchedSource" | "resolutionStatus"
  >,
  request: Plan,
) {
  if (!plan.executable || plan.purchase !== null) return false;
  const match = plan.matchedSource;
  return !!match && match.provider === "feed" && match.id === request.sourceId;
}

export type Batch = {
  id: string;
  sourceId: string;
  label: string;
  canManage: boolean;
  sourceLabel: string;
  platform: string;
  jobStatus: string | null;
  from: string | null;
  to: string | null;
  createdAt: string;
  itemCount: number;
  visibility: "shared" | "private";
};
export type Job = CollectionReceipt & {
  communityScope?: string | null;
  sourceId: string;
  from: string | null; to: string | null;
  observedFrom: string | null; observedTo: string | null;
  targetPosts: number | null; targetThreads: number | null;
  datasetOffset: number | null; batchRemainingUsd: string | null;
  filteredOutOfWindow: number | null; duplicatesSkipped: number | null; overflowCount: number | null;
  id: string;
  platform: string;
  sourceLabel: string;
  provider: string;
  status: string;
  phase: string | null;
  purpose: string;
  createdAt: string;
  error: string | null;
  batchId: string | null;
  requestCount: number;
  pagesCommitted: number;
  unchanged: number;
  eligibleText: number | null;
  uniqueItems: number | null;
  charges: { unit: string; settled: string | null; pending: number }[] | null;
  rawScanned: number | null;
  commentSample: { requested: number; covered: number } | null;
  acceptedPosts: number | null;
  acceptedComments: number | null;
  recordsProcessed: number;
  recordsInserted: number;
  recordsUpdated: number;
  stopReason: string | null;
};
export const pending = (status: string) =>
  ["queued", "running", "retrying"].includes(status);
export const platform: Record<string, string> = {
  web: "文章",
  bluesky: "Bluesky",
  reddit: "Reddit",
  x: "X",
};
export const dateLabel = (s: string) =>
  new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(s));
export function address({ target }: CollectionSource) {
  switch (target.type) {
    case "feed":
      return new URL(target.url).hostname;
    case "account":
      return "@" + target.account;
    case "search":
      return target.query;
    case "community":
      return ["r/" + target.community, target.query]
        .filter(Boolean)
        .join(" · ");
    case "post":
      return target.postId;
  }
}

export function batchTitle(batch: Batch) {
  return batch.label.replace(/ · \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/, "");
}
const day = 86_400_000;
export function analysisWindows(from: number, to: number) {
  const span = Math.max(1, Math.ceil((to - from) / (90 * day)));
  return Array.from({ length: span }, (_, i) => ({
    from: new Date(Math.max(from, to - (i + 1) * 90 * day)).toISOString(),
    to: new Date(to - i * 90 * day).toISOString(),
  }));
}
export function batchAnalysis(batches: Batch[], withStock: boolean) {
  const first = batches[0]!;
  const to = Math.max(...batches.map((b) => Date.parse(b.to ?? b.createdAt)));
  const from = Math.min(
    ...batches.map((b) =>
      b.from ? Date.parse(b.from) : Date.parse(b.createdAt) - 90 * day,
    ),
  );
  const windows = analysisWindows(from, to);
  return {
    sourceLabel:
      batches.length === 1
        ? batchTitle(first)
        : `所选 ${batches.length} 个批次`,
    supplementBatchId: withStock ? first.id : undefined,
    windows,
    scope: {
      universe: "authorized",
      timeBasis: "published_at_or_first_seen",
      filters: {},
      sourceIds: withStock ? [first.sourceId] : undefined,
      batchIds: withStock ? undefined : batches.map((b) => b.id),
    },
  };
}
