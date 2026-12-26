import { collectionBatchLimit, kaixCollectionBudget, KAIX_COMMENT_POST_CAP, KAIX_LARGE_SAMPLE, KAIX_MAX_POSTS } from "@contracts/collection-budget";
import type { CollectionSource, CollectionReceipt, CollectionQuote, PersonalQuotaSummary } from "@contracts/collection";
import type {
  ResearchPlanPreviewRequest as Plan,
  ResearchPlanPreviewResponse as Preview,
} from "@/api/contracts";

export type PlanWindow = { from: string; to: string; comments: boolean; target: "community" | "search" };

type PlanSource = Pick<CollectionSource, "id" | "platform" | "target" | "primaryProvider" | "fetchPolicy">;
type Site = "reddit" | "x" | "web";

type BackfillPlatformChoice = "reddit" | "x";
interface ParsedBackfillTarget {
  platform: BackfillPlatformChoice;
  targetType: "community" | "account" | "search";
  targetValue: string;
}

export function parseBackfillTarget(
  rawInput: string,
  fallbackPlatform: BackfillPlatformChoice = "reddit",
): ParsedBackfillTarget | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const subMatch = trimmed.match(/^r\/([a-zA-Z0-9_]{2,40})$/i);
  if (subMatch?.[1]) {
    return {
      platform: "reddit",
      targetType: "community",
      targetValue: subMatch[1],
    };
  }

  const handleMatch = trimmed.match(/^@([a-zA-Z0-9_.-]{1,64})$/);
  if (handleMatch?.[1]) {
    return {
      platform: "x",
      targetType: "account",
      targetValue: handleMatch[1],
    };
  }

  return {
    platform: fallbackPlatform,
    targetType: "search",
    targetValue: trimmed.slice(0, 512),
  };
}

export function planLimits(allowance: PersonalQuotaSummary, source: PlanSource | undefined, site: Site, type: string) {
  const targetType = source?.target.type ?? type;
  const social = source?.platform ?? site;
  const canFilter =
    (social === "x" || social === "reddit") &&
    (targetType === "search" || targetType === "community");
  const canSample = social === "reddit" && canFilter && (!source || source.primaryProvider === "kaix");
  const isWeb = social === "web";
  const addingFeed = !source && isWeb;
  const quick = source ? source.primaryProvider === "feed" : addingFeed;
  const policy = allowance.bypassPlanLimits ? null : allowance.effectivePolicy;
  const remaining = policy?.dailyResources == null ? null : Math.max(0, policy.dailyResources - allowance.myUsage.resourcesReserved);
  const provider = source?.primaryProvider ?? (social === "x" ? "twitterapis" : undefined);
  let providerCap = collectionBatchLimit(provider, targetType);
  if (isWeb) providerCap = Math.min(source?.fetchPolicy.maxItems ?? 100, 100);
  else if (provider === "red_crawler") providerCap = targetType === "post" ? 50 : 100;
  else if (canSample) providerCap = KAIX_MAX_POSTS;
  const cap = Math.min(policy?.maxBatchLimit ?? KAIX_MAX_POSTS, providerCap);
  const large = canSample && allowance.bypassPlanLimits;
  const defaultPosts = large ? KAIX_LARGE_SAMPLE.posts : allowance.bypassPlanLimits ? cap : 100;
  const maxDays = policy?.maxLookbackDays;
  const maxComments = policy?.maxCommentsPerPost ?? 500;
  return { targetType, canFilter, canSample, addingFeed, quick, policy, remaining, cap, large, defaultPosts, maxDays, maxComments };
}

export function planFromForm(form: FormData, options: {
  source?: Pick<PlanSource, "id" | "platform" | "target">;
  fixed?: PlanWindow;
  term: string;
  site: Site;
  customRange: boolean;
  posts: number;
  comments: boolean;
  canSample: boolean;
}) {
  const { source, fixed, term, site, customRange, posts, comments, canSample } = options;
  const to = fixed ? Date.parse(fixed.to) : customRange ? Date.parse(String(form.get("to"))) : Date.now();
  const from = fixed ? Date.parse(fixed.from) : customRange
    ? Date.parse(String(form.get("from")))
    : to - Number(form.get("days")) * 86400000;
  const target = fixed ? term : String(form.get("target") ?? "").trim();
  const keys = ["minLikes", "minComments"];
  if (comments) keys.push("minCommentScore", "minCommentReplies");
  const queryHints = Object.fromEntries(keys.filter(k => form.get(k)).map(k => [k, Number(form.get(k))]));
  const body: Plan = {
    ...(source?.platform === "reddit" && source.target.type === "community"
      ? { queryHints: { ...queryHints, replaceEngagementFilters: true } }
      : Object.keys(queryHints).length ? { queryHints } : {}),
    ...(source
      ? { sourceId: source.id }
      : site === "web"
        ? {}
        : {
            platform: site,
            targetType: fixed?.target ?? form.get("type") as Plan["targetType"],
            targetValue: target,
          }),
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    limit: posts,
    ...(comments
      ? {
          includeComments: true,
          ...(canSample ? { maxCommentPosts: Number(form.get("threads")) } : {}),
          maxCommentsPerPost: Number(form.get("comments")),
        }
      : {}),
  };
  return { body, target };
}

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

export function needsReconciliation(plan: Pick<Preview, "blockersByStage" | "restrictions">) {
  return plan.restrictions.includes("charge_unresolved") ||
    !!plan.blockersByStage?.some(blocker => blocker.nextAction === "reconcile");
}

export function collectionMessage(value: string) {
  if (value.includes("API key is not configured")) return "渠道凭据尚未配置，请联系管理员。";
  if (value.includes("account spend budget is exhausted"))
    return "本批报价超过渠道可用余额（含待结预留）。可调整本批规模，或由管理员核对账单。";
  if (value.includes("System channel budget")) return "渠道预算已停用或为零，请管理员检查渠道配置。";
  if (value.includes("requires an approved tariff")) return "渠道缺少已核准费率或账户预算，请管理员配置后重新报价。";
  if (value.startsWith("Daily user collection resource"))
    return "今天的额度不够采这么多条，可以减少条数或分析已有内容。";
  if (value.startsWith("Daily user collection request"))
    return "今天的采集次数已用完。";
  if (value.includes("preview again"))
    return "来源或报价已经变化，请重新预览。";
  if (value.includes("requires an approved purchase batch"))
    return "渠道要求批次授权。请由管理员或所有者从已绑定的 Reddit 社区或搜索来源确认本次采购。";
  if (value.includes("unresolved paid request")) return "上次扣费正在核对。";
  if (value.startsWith("Target is not registered"))
    return "暂时找不到这个目标，试试其他账号或关键词。";
  if (value.startsWith("Web source returned HTTP"))
    return value.replace("Web source returned", "来源返回");
  if (value.includes("public HTTPS")) return "请粘贴公开的 HTTPS 订阅地址。";
  if (value.startsWith("Custom RSS subscription limit"))
    return "订阅已满，可在阅读页整理订阅。";
  if (
    /not enabled for|disabled|outside your allowed|credentials|missing credential|unavailable|paused or archived/i.test(
      value,
    )
  )
    return "这个来源暂时无法采集。";
  return value;
}

export function windowYield({rawScanned, filteredOutOfWindow}: Pick<Job, "rawScanned" | "filteredOutOfWindow">) {
  if (!rawScanned || filteredOutOfWindow == null) return null;
  return ((rawScanned - filteredOutOfWindow) * 100 / rawScanned).toFixed(2) + "%";
}

export function resizePlan(body: Plan, choice: CollectionQuote["alternatives"][number]): Plan {
  const { limit, includeComments, maxCommentPosts, maxCommentsPerPost } = choice;
  const queryHints = { ...body.queryHints };
  if (!includeComments) {
    delete queryHints.minCommentScore;
    delete queryHints.minCommentReplies;
  }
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

type PublishedRange = {
  publishedFrom?: string | null;
  publishedTo?: string | null;
};

// The server returns inclusive publication instants. Content and analytics use [from, to).
export function publicationWindow(rows: PublishedRange[]) {
  const from = Math.min(...rows.map((row) => row.publishedFrom ? Date.parse(row.publishedFrom) : Infinity));
  const last = Math.max(...rows.map((row) => row.publishedTo ? Date.parse(row.publishedTo) : -Infinity));
  if (!(from <= last)) return undefined;
  return { from: new Date(from).toISOString(), to: new Date(last + 1).toISOString() };
}

export function batchExploreLink(batches: Batch[]) {
  const params = new URLSearchParams({
    batchIds: batches.map((batch) => batch.id).join(","),
    ...publicationWindow(batches),
  });
  return `/explore?${params}`;
}

export type Batch = PublishedRange & {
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
  researchId?: string | null;
  researchKeyword?: string | null;
};
export type Job = CollectionReceipt & PublishedRange & {
  researchKeyword?: string | null;
  researchId?: string | null;
  researchJobCount?: number;
  researchPlatforms?: string[];
  researchBatchIds?: string[];
  researchSourceIds?: string[];
  researchTotalItems?: number;
  researchActiveCount?: number;
  researchRuns?: { id: string }[];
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
  const dates = withStock ? undefined : publicationWindow(batches);
  const windows = dates ? analysisWindows(Date.parse(dates.from), Date.parse(dates.to)) : analysisWindows(from, to);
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
