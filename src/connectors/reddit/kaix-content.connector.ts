import { createHash } from "node:crypto";
import type { ContentReference } from "../../../packages/contracts/src/content";
import type { JsonValue } from "../../../packages/contracts/src/common";
import type { SourceCapability } from "../../../packages/contracts/src/collection";
import {
  collectionBatchLimit, KAIX_DYNAMIC_FLAIR_SHARDS, KAIX_SCHEDULED_COMMUNITY_POSTS, KAIX_SEEN_POST_LIMIT, kaixTargetMeta,
} from "../../../packages/contracts/src/collection-budget";
import { type CommentCandidate, kaixCommunityName, kaixPageScope, selectCommentThreads } from "./kaix-pages";
import { stableUuidFromString } from "../../shared/ids/stable-id";
import type { KaixConfig } from "./kaix.config";
import { buildRedditDetails, extractRedditMedia } from "./reddit-fields";
import { ApifyClient } from "../apify/apify-client";
import { normalizeRedditTarget, passesRedditEngagementFilters, redditReplyCounts, redditSnapshotMetrics } from "./reddit-target";
import {
  ContentProviderError,
  type CollectedContent,
  type CollectedPageDiagnostics,
  type CollectedPageRawCapture,
  type CollectContentPageRequest,
  type ContentProvider,
  type ProviderExecutionMeta,
} from "../shared/content-provider.interface";

const KAIX_NORMALIZER_VERSION = "reddit-kaix-v2";
const KAIX_EXECUTION_META: ProviderExecutionMeta = {
  executionFamily: "apify",
  credentialVendor: "apify",
  capacityGroup: "apify",
  supportsRunReconcile: true,
  deferDatasetRead: true,
  budgetedSocial: true,
  timeWindowFilterMode: "post_filter",
  primaryTargetCapped: false,
};

const WARNING =
  "Bounded Kaix sample; no upstream continuation cursor. New sorting may fall back to relevance. Local date filtering does not establish complete coverage; native upstream query semantics are retained. Comment-only targets are accounts or individual posts.";
type Row = Record<string, unknown>;
const object = (v: unknown): Row | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Row) : null;
const text = (v: unknown): string | null => (typeof v === "string" ? v : null);
const number = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

function httpUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  try {
    const u = new URL(v);
    return ["http:", "https:"].includes(u.protocol) &&
      !u.username &&
      !u.password
      ? u.href
      : null;
  } catch {
    return null;
  }
}

function planKaixRequest(request: CollectContentPageRequest) {
  if (
    request.source.platform !== "reddit" ||
    request.source.primaryProvider !== "kaix"
  )
    throw new ContentProviderError("Unsupported kaix source", false);
  const maxBatch = collectionBatchLimit("kaix", request.source.target.type);
  if (
    !Number.isInteger(request.limit) ||
    request.limit < 1 ||
    request.limit > maxBatch
  )
    throw new ContentProviderError(`Kaix page size must be 1–${maxBatch}`, false);
  const from = Date.parse(request.from),
    to = Date.parse(request.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to)
    throw new ContentProviderError("Invalid kaix collection window", false);
  const target = normalizeRedditTarget(
    request.source.target,
    request.source.contentKind,
  );
  request.signal?.throwIfAborted();
  const meta = kaixTargetMeta(target);
  const pinnedSort = meta.pinnedSort || request.pinnedSort;
  const scope = kaixPageScope(target.type, request.limit, { ...request, ...meta, pinnedSort }, request.checkpoint);
  const { stage, passes, activePass, batchIds, maxItems, comments, commentLimit, maxRows: reservedRows, allThreads } = scope;
  // Older thread plans used an unbounded listing with a nominal 50/100-row page.
  // Finish those datasets without changing the paid run or truncating comments.
  const maxRows = allThreads && (batchIds.length || request.limit < KAIX_SCHEDULED_COMMUNITY_POSTS)
    ? Number.MAX_SAFE_INTEGER : reservedRows;
  const threadIds = new Set(target.type === "post" ? [`t3_${target.postId}`] : batchIds);
  const fanoutSub = stage?.phase === "fanout" ? stage.subreddits[stage.subIndex] : undefined;
  const community = fanoutSub ?? (target.type === "community" ? target.community : undefined);
  const sort = pinnedSort && "sort" in target ? target.sort : undefined;
  const time = "timeRange" in target ? target.timeRange : undefined;
  const passIndex = stage?.phase === "sweep_passes" ? stage.passIndex : 0;
  const complementary = fanoutSub && to - from > 31 * 86_400_000 && !sort && !time;
  const effectiveSort = stage?.phase === "fanout"
    ? sort ?? (complementary ? "top" : "new")
    : sort ?? activePass?.sort ?? "new";
  const effectiveTime = time ?? activePass?.time ?? passes[0].time;
  const input: Row = {
    depth: "detailed",
    includeNsfw: true,
    includeComments: comments,
    maxCommentsPerPost: allThreads ? 0 : commentLimit,
    ...(threadIds.size
      ? { mode: "post", postUrls: [...threadIds], commentSort: request.commentSort ?? "top" }
      : { sort: effectiveSort, time: effectiveTime, maxItems }),
  };
  if (!threadIds.size && target.type === "search")
    Object.assign(input, { mode: "search", keyword: target.query, ...(fanoutSub ? { subreddit: fanoutSub } : {}) });
  else if (!threadIds.size && target.type === "community") {
    if (activePass?.kind === "shard" && activePass.keyword) {
      Object.assign(input, { mode: "search", subreddit: target.community, keyword: `subreddit:${target.community} (${activePass.keyword})` });
    } else if (activePass?.kind === "flair") {
      const flairIdx = passes.slice(0, passIndex).filter((p) => p.kind === "flair").length;
      const flair = stage?.phase === "sweep_passes" ? stage.flairs[flairIdx] : undefined;
      const clause = flair ? `flair:"${flair}"` : "discussion OR question";
      Object.assign(input, { mode: "search", subreddit: target.community, keyword: `subreddit:${target.community} (${clause})` });
    } else {
      Object.assign(
        input,
        target.query
          ? { mode: "search", subreddit: target.community, keyword: target.query }
          : { mode: "subreddit", subreddit: target.community },
      );
    }
  }
  else if (target.type === "account")
    Object.assign(input, {
      mode: "user",
      username: target.account,
      userContent:
        request.source.contentKind === "comment" ? "comments" : "submitted",
    });
  const staged = passes.length > 1 || scope.fanoutPages > 0 || scope.hydratePosts > 0;
  return { ...scope, maxRows, input, target, from, to, staged, threadIds, community, passIndex, fanoutSub, request };
}

type KaixPlan = ReturnType<typeof planKaixRequest>;

function restoreProgress(plan: KaixPlan, previous: Row | null) {
  const { stage, priorAccepted } = plan;
  const priorSeen = stage && stage.phase !== "hydrate_comments" ? stage.seenPostIds ?? [] : [];
  const seen = new Set<string>(previous ? previous.seen as string[] : priorSeen);
  const acceptedCount = typeof previous?.acceptedCount === "number" ? previous.acceptedCount
    : priorAccepted + seen.size - priorSeen.length;
  const commentThreads = new Set<string>(previous ? previous.commentThreads as string[] : []);
  const acceptedByThread = new Map<string, number>(previous?.acceptedByThread as [string, number][] | undefined);
  const coveredThreads = new Set<string>(previous?.coveredThreads as string[] | undefined);
  const candidates = previous ? [...previous.candidates as CommentCandidate[]]
    : stage && stage.phase !== "hydrate_comments" ? [...stage.candidates] : [];
  const density = new Map<string, number>(previous ? previous.density as [string, number][] : []);
  const flairCounts = new Map<string, number>(previous?.flairCounts as [string, number][] | undefined);
  return { seen, acceptedCount, commentThreads, acceptedByThread, coveredThreads, candidates, density, flairCounts,
    reportedComments: Boolean(previous?.reportedComments), hasComments: Boolean(previous?.hasComments) };
}

type KaixProgress = ReturnType<typeof restoreProgress>;

function collectCandidates(plan: KaixPlan, progress: KaixProgress, items: CollectedContent[], hasMore: boolean) {
  const { hydratePosts, stage, fanoutPages, passes, activePass, allThreads } = plan;
  const { candidates, density, flairCounts } = progress;
  for (const item of items) {
    const count = item.observation.metrics["reddit.num_comments"] ?? 0;
    if (hydratePosts && count > 0) candidates.push({
      id: item.externalId, count, score: item.observation.metrics["reddit.score"] ?? 0,
      published: Date.parse(item.publishedAt!),
    });
    if (fanoutPages && (!stage || stage.phase === "sweep_passes") && item.platformDetails.platform === "reddit") {
      const sub = item.platformDetails.community.toLowerCase();
      if (kaixCommunityName.test(sub)) density.set(sub, (density.get(sub) ?? 0) + 1);
    }
    if (passes.length > 1 && activePass?.kind === "listing" && item.platformDetails.platform === "reddit") {
      const rawFlair = item.platformDetails.flair?.trim().replace(/["\\]/g, "").slice(0, 48);
      if (rawFlair && rawFlair.length >= 2 && !/[\u0000-\u001f\u007f]/.test(rawFlair)) {
        flairCounts.set(rawFlair, (flairCounts.get(rawFlair) ?? 0) + 1);
      }
    }
  }
  // Unlimited schedules need the final ordering only once, after the last dataset chunk.
  if (!allThreads || !hasMore) progress.candidates = selectCommentThreads(candidates, hydratePosts);
}

function rankedNames(existing: string[] | undefined, counts: Map<string, number>, limit: number) {
  const names = existing?.slice() ?? [];
  for (const [name] of [...counts].sort(([a, n], [b, m]) => m - n || a.localeCompare(b))) {
    if (names.length >= limit) break;
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

function nextDiscovery(plan: KaixPlan, progress: KaixProgress, retainedIds: string[]): JsonValue {
  const { stage, passIndex, passes, fanoutPages, fanoutSub, request } = plan;
  const { candidates, acceptedCount, flairCounts, density } = progress;
  const sweep = stage?.phase === "sweep_passes" ? stage : null;
  const flairs = rankedNames(sweep?.flairs, flairCounts, KAIX_DYNAMIC_FLAIR_SHARDS);
  const subreddits = rankedNames(stage?.phase === "hydrate_comments" ? undefined : stage?.subreddits, density, fanoutPages);
  let nextPass = passIndex + 1;
  while (nextPass < passes.length && passes[nextPass].kind === "flair") {
    const flairOrdinal = passes.slice(0, nextPass).filter((p) => p.kind === "flair").length;
    if (flairs[flairOrdinal]) break;
    nextPass++;
  }
  const remaining = request.limit - acceptedCount;
  const subIndex = stage?.phase === "fanout" ? stage.subIndex + 1 : 0;
  if (remaining > 0 && !fanoutSub && nextPass < passes.length) {
    return {
      phase: "sweep_passes", passIndex: nextPass, acceptedCount, flairs, candidates, seenPostIds: retainedIds,
      ...(subreddits.length ? { subreddits } : {}),
    };
  } else if (remaining > 0 && subIndex < subreddits.length) {
    return {
      phase: "fanout", subreddits, subIndex,
      seenPostIds: retainedIds, candidates,
      ...(acceptedCount !== retainedIds.length ? { acceptedCount } : {}),
    };
  } else if (candidates.length) {
    return { phase: "hydrate_comments", postIds: candidates.map(({ id }) => id), missingComments: false };
  }
  return null;
}

function finishRun(plan: KaixPlan, progress: KaixProgress, retainedIds: string[]) {
  const { stage, batchIds, comments } = plan;
  const { commentThreads, reportedComments, hasComments } = progress;
  let missingComments = comments && reportedComments && !hasComments;
  let nextCheckpoint: JsonValue = null;
  if (stage?.phase === "hydrate_comments") {
    missingComments = stage.missingComments || batchIds.some(id => !commentThreads.has(id));
    const postIds = stage.postIds.slice(batchIds.length);
    if (postIds.length) nextCheckpoint = { phase: "hydrate_comments", postIds, missingComments };
  } else if (plan.staged) {
    nextCheckpoint = nextDiscovery(plan, progress, retainedIds);
  }
  return { nextCheckpoint, missingComments };
}

/** One bounded Actor run per checkpoint. Never automatically resubmit an ambiguous paid POST. */
export class KaixContentConnector implements ContentProvider {
  readonly capability: SourceCapability;
  readonly executionMeta: ProviderExecutionMeta = KAIX_EXECUTION_META;
  private readonly client: ApifyClient;
  constructor(
    config: KaixConfig,
    fetcher: typeof fetch = fetch,
    private readonly now = () => new Date().toISOString(),
  ) {
    this.client = new ApifyClient(config, fetcher);
    this.capability = {
      platform: "reddit",
      provider: "kaix",
      get enabled() {
        return config.networkEnabled && Boolean(config.getApiToken?.() ?? config.apiToken);
      },
      contentKinds: ["post", "comment"],
      targetTypes: ["community", "account", "post", "search"],
      keywordSearch: "global",
      observationModel: "snapshot",
      metrics: redditSnapshotMetrics,
      requestResourceUpperBound: KAIX_SCHEDULED_COMMUNITY_POSTS + 1,
      automaticRequestReplay: false,
      limitations: [
        WARNING,
        "Apify Actor build 0.2.25.",
        "Source metric observation time is unknown. No automatic maturity refresh.",
        ...(!config.networkEnabled || !(config.getApiToken?.() ?? config.apiToken)
          ? ["Requires live networking and private APIFY_API_TOKEN."]
          : []),
      ],
    };
  }

  normalizeTarget = normalizeRedditTarget;

  private scopedItem(value: unknown, plan: KaixPlan, fetchedAt: string, runId: string) {
    const { target, request, input, community, comments } = plan;
    const row = object(value);
    if (!row || !["post", "comment"].includes(String(row.type)))
      throw new ContentProviderError("Invalid kaix dataset record", false);
    if (
      row.type !== request.source.contentKind &&
      !(target.type === "post" && row.type === "post") &&
      !(comments && row.type === "comment")
    )
      throw new ContentProviderError("Unexpected kaix content kind", false);
    const item = this.normalizeRow(row, request.source.id, fetchedAt, runId);
    if (
      community &&
      item.platformDetails.platform === "reddit" &&
      item.platformDetails.community.toLowerCase() !== community
    ) {
      if (input.mode === "search") return null;
      throw new ContentProviderError("Kaix returned a different community", false);
    }
    if (
      item.kind === request.source.contentKind &&
      target.type === "account" &&
      item.author?.handle?.toLowerCase() !== target.account
    )
      return null;
    return item;
  }

  private readItems(data: unknown[], plan: KaixPlan, progress: KaixProgress, fetchedAt: string, runId: string) {
    const { target, request, stage, staged, threadIds, allThreads, commentLimit, from, to } = plan;
    const { seen, commentThreads, acceptedByThread, coveredThreads } = progress;
    const items: CollectedContent[] = [];
    let filteredOutOfWindow = 0;
    let duplicatesSkipped = 0;
    let overflowCount = 0;
    let repeatedRoots = 0;
    const scoped = data.map(value => this.scopedItem(value, plan, fetchedAt, runId));
    const replies = redditReplyCounts(target, scoped, data);
    for (const item of scoped) {
      if (!item) continue;
      const root = item.kind === "post" ? item.externalId
        : item.references.find((ref) => ref.relation === "thread_root")?.externalId;
      if (threadIds.size) {
        if (!root || !threadIds.has(root))
          throw new ContentProviderError("Kaix returned comments for a different post", false);
        if (item.kind === "comment") commentThreads.add(root);
      }
      if (item.kind === "comment") progress.hasComments = true;
      if (stage?.phase === "hydrate_comments" && item.kind === "post") { repeatedRoots++; continue; }
      if (!passesRedditEngagementFilters(item, target, replies.get(item.externalId))) continue;
      // Roots already passed discovery and were committed in a prior page.
      if (stage?.phase === "hydrate_comments") {
        if (item.kind !== "comment" || !root) continue;
        if (seen.has(item.externalId)) { duplicatesSkipped++; continue; }
        seen.add(item.externalId);
        const accepted = acceptedByThread.get(root) ?? 0;
        if (!allThreads && accepted >= commentLimit) { overflowCount++; continue; }
        acceptedByThread.set(root, accepted + 1);
        if (item.availability === "available" && item.text?.trim()) coveredThreads.add(root);
        items.push(item);
        continue;
      }
      if (item.kind === request.source.contentKind && target.type !== "post") {
        const published = item.publishedAt ? Date.parse(item.publishedAt) : NaN;
        if (!(published >= from && published < to)) {
          filteredOutOfWindow++;
          continue;
        }
      }
      if (staged) {
        if (seen.has(item.externalId)) {
          duplicatesSkipped++;
          continue;
        }
        if (!allThreads && progress.acceptedCount >= request.limit) {
          overflowCount++;
          continue;
        }
        progress.acceptedCount++;
        seen.add(item.externalId);
      }
      items.push(item);
    }
    progress.reportedComments ||= items.some(item =>
      item.kind === "post" && (item.observation.metrics["reddit.num_comments"] ?? 0) > 0);
    return { items, filteredOutOfWindow, repeatedRoots, duplicatesSkipped, overflowCount };
  }

  private async readDataset(saved: Row | null, datasetId: string, runId: string, plan: KaixPlan) {
    const { maxRows, request } = plan;
    const offset = saved?.phase === "reading" ? (saved.datasetOffset ?? 0) : 0;
    if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 || offset > maxRows)
      throw new ContentProviderError("Invalid kaix dataset offset", false);
    const previous = offset > 0 ? object(saved?.kaixProgress) : null;
    if (offset > 0 && !previous)
      throw new ContentProviderError("Invalid kaix dataset progress", false);
    const limit = Math.min(500, maxRows - offset + 1);
    const pageData = await this.json(
      new URL(`https://api.apify.com/v2/datasets/${datasetId}/items?format=json&offset=${offset}&limit=${limit}`),
      {}, request.signal,
    );
    if (!Array.isArray(pageData) || pageData.length > limit || pageData.length > maxRows - offset)
      throw new ContentProviderError(`Invalid kaix dataset for run ${runId}`, false);
    const data: unknown[] = pageData;
    return { offset, previous, data, hasMore: data.length === limit };
  }

  async collectPage(request: CollectContentPageRequest) {
    if (!this.capability.enabled)
      throw new ContentProviderError(
        "Kaix collection disabled; configure live networking and APIFY_API_TOKEN",
        false,
      );
    const plan = planKaixRequest(request);
    const { input, batchIds, commentLimit, maxItems, allThreads } = plan;
    if (!request.execution)
      throw new ContentProviderError("Kaix requires durable execution state before starting a paid run", false);
    const saved = object(request.execution.state);
    const run = await this.client.run({
      actor: "kaix~reddit-scraper", build: "0.2.25", input, sourceRevision: request.source.revision ?? null,
      execution: request.execution, signal: request.signal, deferDataset: request.deferDataset,
    });
    if (run.kind === "pending") return {
      items: [], pending: true, nextCheckpoint: null, exhausted: false,
      coverage: "partial" as const, warning: WARNING,
    };
    const { runId, datasetId, state: base } = run;

    const { offset, previous, data, hasMore } = await this.readDataset(saved, datasetId, runId, plan);
    const fetchedAt = this.now();
    const progress = restoreProgress(plan, previous);
    const alreadyCovered = progress.coveredThreads.size;
    const { items, filteredOutOfWindow, repeatedRoots, duplicatesSkipped, overflowCount } =
      this.readItems(data, plan, progress, fetchedAt, runId);
    if (plan.staged && plan.stage?.phase !== "hydrate_comments") collectCandidates(plan, progress, items, hasMore);
    const { seen, acceptedCount, commentThreads, candidates, acceptedByThread, coveredThreads,
      density, flairCounts, reportedComments, hasComments } = progress;
    const datasetOffset = offset + data.length;
    // Keep the most recent IDs for cross-page overlap. The batch transaction remains authoritative.
    const retainedIds = [...seen].slice(-KAIX_SEEN_POST_LIMIT);
    const runChunk = {
      hasMore,
      ...(base.remoteStatus !== "SUCCEEDED" ? { failure: `Apify run ${runId} ended ${base.remoteStatus}; partial dataset recovered` } : {}),
      state: hasMore ? {
        ...base, datasetOffset,
        kaixProgress: { seen: retainedIds, acceptedCount, commentThreads: [...commentThreads], candidates,
          acceptedByThread: [...acceptedByThread], coveredThreads: [...coveredThreads],
          density: [...density.entries()], flairCounts: [...flairCounts.entries()], reportedComments, hasComments },
      } : { ...base, datasetOffset },
    };
    const executionSpec = object(saved?.executionSpec);
    const rawCapture: CollectedPageRawCapture = {
      kind: "apify_chunk",
      requestKey: `apify:${runId}:offset:${offset}`,
      runId,
      actorBuild: text(base.runBuildNumber) ?? "0.2.25",
      executionSpecHash: text(executionSpec?.inputHash),
      rowOffset: offset,
      rowCount: data.length,
      normalizerVersion: KAIX_NORMALIZER_VERSION,
      fetchedAt,
      payload: data as JsonValue,
    };
    const diagnostics: CollectedPageDiagnostics = {
      rawScanned: data.length,
      runTarget: batchIds.length ? (allThreads ? 0 : batchIds.length * commentLimit) : maxItems,
      parsedValid: data.length,
      inWindowMatched: items.length,
      ...(batchIds.length ? { commentSample: {
        requested: offset === 0 ? batchIds.length : 0,
        covered: coveredThreads.size - alreadyCovered,
      } } : {}),
      filteredOutOfWindow,
      ...(repeatedRoots ? { repeatedRoots } : {}),
      duplicatesSkipped,
      overflowCount,
      timeWindowMode: "post_filter",
    };
    if (hasMore) return {
      items, runChunk, rawCapture, diagnostics, nextCheckpoint: null, exhausted: false,
      coverage: "partial" as const, warning: WARNING,
    };
    const { missingComments, nextCheckpoint } = finishRun(plan, progress, retainedIds);
    const checkpointPhase = nextCheckpoint && typeof nextCheckpoint === "object" && !Array.isArray(nextCheckpoint)
      ? (nextCheckpoint as { phase?: string }).phase : undefined;
    return {
      items,
      runChunk,
      rawCapture,
      diagnostics,
      nextCheckpoint,
      continueAfterLimit: checkpointPhase === "hydrate_comments",
      // Bounded datasets, including thread replies, have no cursor proving exhaustion.
      exhausted: false,
      coverage: "partial" as const,
      warning: missingComments
        ? "Kaix returned no comment records for one or more requested threads. Check the Actor run before retrying."
        : WARNING,
    };
  }

  remapRawPayload(input: {
    sourceId: string;
    fetchedAt: string;
    runId?: string | null;
    payload: JsonValue;
  }): CollectedContent[] {
    if (!Array.isArray(input.payload)) {
      throw new ContentProviderError("Archived Kaix raw payload must be a record array", false);
    }
    const runId = input.runId ?? "archived";
    const out: CollectedContent[] = [];
    for (const value of input.payload) {
      const row = object(value);
      if (!row || !["post", "comment"].includes(String(row.type))) continue;
      out.push(this.normalizeRow(row, input.sourceId, input.fetchedAt, runId));
    }
    return out;
  }

  private json(...args: Parameters<ApifyClient["json"]>) {
    return this.client.json(...args);
  }

  private normalizeRow(
    row: Row,
    sourceId: string,
    fetchedAt: string,
    runId: string,
  ): CollectedContent {
    const kind = row.type as "post" | "comment",
      prefix = kind === "comment" ? "t1_" : "t3_";
    const id = text(row.id),
      community = text(row.subreddit),
      created = number(row.createdUtc);
    if (
      !id ||
      !/^[a-z0-9]{2,32}$/i.test(id) ||
      !community ||
      created === null ||
      created <= 0 ||
      created >= 253402300800
    )
      throw new ContentProviderError(
        "Kaix record lacks valid identity/publication/community",
        false,
      );
    const externalId = prefix + id.toLowerCase();
    if (row.fullName !== undefined && row.fullName !== externalId)
      throw new ContentProviderError("Kaix record identity mismatch", false);
    const body = text(kind === "post" ? row.selftext : row.body),
      author = text(row.author);
    const metrics: Record<string, number | null> = {
      "reddit.score": number(row.score),
    };
    if (kind === "post") {
      const count = number(row.numComments),
        ratio = number(row.upvoteRatio);
      metrics["reddit.num_comments"] =
        count !== null && Number.isInteger(count) && count >= 0 ? count : null;
      metrics["reddit.upvote_ratio"] =
        ratio !== null && ratio >= 0 && ratio <= 1 ? ratio : null;
    }
    const references: ContentReference[] = [];
    for (const [key, relation] of [
      ["parentId", "reply_to"],
      ["linkId", "thread_root"],
      ["crosspostParentId", "repost"],
    ] as const) {
      const ref = text(row[key]);
      if (ref && /^t[13]_[a-z0-9]{2,32}$/i.test(ref))
        references.push({
          kind: ref.startsWith("t1_") ? "comment" : "post",
          externalId: ref.toLowerCase(),
          relation,
        });
    }
    const url = httpUrl(row.permalink),
      linked = httpUrl(row.url);
    const removed = body === "[removed]" || Boolean(row.removedByCategory),
      deleted = body === "[deleted]";
    const item: CollectedContent = {
      id: stableUuidFromString(`reddit:content:${externalId}`),
      platform: "reddit",
      kind,
      externalId,
      title: kind === "post" ? text(row.title) : null,
      text: removed || deleted ? null : body,
      url,
      language: null,
      publishedAt: new Date(created * 1000).toISOString(),
      fetchedAt,
      availability: deleted
        ? "deleted"
        : removed
          ? "removed"
          : (kind === "post" ? text(row.title) !== null : body !== null)
            ? "available"
            : "unknown",
      author:
        author && author !== "[deleted]"
          ? {
              externalId: text(row.authorFullName),
              handle: author,
              displayName: null,
              url: `https://www.reddit.com/user/${encodeURIComponent(author)}/`,
              ...(httpUrl(row.authorIconUrl ?? row.authorAvatar)
                ? { avatarUrl: httpUrl(row.authorIconUrl ?? row.authorAvatar) }
                : {}),
            }
          : null,
      references,
      media: kind === "post"
        ? extractRedditMedia(row, url, linked)
        : linked && linked !== url
          ? [{ type: "link", url: linked, previewUrl: null, altText: null, durationSeconds: null }]
          : [],
      platformDetails: buildRedditDetails(row, community, linked),
      observation: {
        provider: "kaix",
        sourceId,
        sourceObservedAt: null,
        fetchedAt,
        timeBasis: "provider_snapshot",
        maturity: "unknown",
        metrics,
        evidenceKey: "",
      },
    };
    const {
      fetchedAt: _fetchedAt,
      observation: _observation,
      ...content
    } = item;
    item.observation.evidenceKey = createHash("sha256")
      .update(JSON.stringify({ runId, content, metrics }))
      .digest("hex");
    return item;
  }
}
