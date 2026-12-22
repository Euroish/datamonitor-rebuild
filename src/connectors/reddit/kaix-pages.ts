import {
  buildKaixSweepPasses,
  KAIX_COMMENT_BATCH_SIZE,
  type CollectionOptions,
  KAIX_DYNAMIC_FLAIR_SHARDS,
  KAIX_FANOUT_COMMUNITIES,
  KAIX_FANOUT_PAGE_SIZE,
  KAIX_SEEN_POST_LIMIT,
  kaixCollectionBudget,
  requestedCommentLimit,
} from "../../../packages/contracts/src/collection-budget";
import { ContentProviderError } from "../shared/content-provider.interface";

export const kaixCommunityName = /^[a-z0-9_]{2,21}$/;
const postId = /^t3_[a-z0-9]{2,32}$/;
const safeFlair = /^[^\u0000-\u001f\u007f"\\]{2,48}$/;
export type CommentCandidate = { id: string; count: number; score?: number; published?: number };

// Retain only the paid thread budget across dataset chunks, multi-pass sweeps and search fanout.
// Each five slots take three busy discussions, a high-score post and a fresh post.
export function selectCommentThreads(pool: CommentCandidate[], limit: number): CommentCandidate[] {
  if (limit <= 0 || pool.length === 0) return [];
  const deduped = new Map<string, CommentCandidate>();
  for (const entry of pool) {
    const prev = deduped.get(entry.id);
    if (!prev || entry.count > prev.count || (entry.count === prev.count && (entry.score ?? 0) > (prev.score ?? 0))) {
      deduped.set(entry.id, entry);
    }
  }
  const uniquePool = [...deduped.values()];
  const busy = (a: CommentCandidate, b: CommentCandidate) => b.count - a.count || a.id.localeCompare(b.id);
  const discussion = uniquePool.sort(busy);
  if (uniquePool.length <= limit) return discussion;
  const score = [...uniquePool].sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || busy(a, b));
  const recent = [...uniquePool].sort((a, b) => (b.published ?? 0) - (a.published ?? 0) || busy(a, b));
  const hot = discussion.values();
  const lanes = [hot, score.values(), recent.values(), hot, hot];
  const selected = new Map<string, CommentCandidate>();
  while (selected.size < limit) {
    const lane = lanes[selected.size % lanes.length];
    let next = lane.next();
    while (!next.done && selected.has(next.value.id)) next = lane.next();
    if (next.done) break;
    selected.set(next.value.id, next.value);
  }
  return [...selected.values()];
}

export type Sweep = {
  phase: "sweep_passes";
  passIndex: number;
  acceptedCount: number;
  flairs: string[];
  candidates: CommentCandidate[];
  subreddits?: string[];
  seenPostIds?: string[];
};
export type Fanout = {
  phase: "fanout";
  subreddits: string[];
  subIndex: number;
  acceptedCount?: number;
  seenPostIds: string[];
  candidates: CommentCandidate[];
};
export type Hydrate = { phase: "hydrate_comments"; postIds: string[]; missingComments: boolean };
export type KaixStageCheckpoint = Sweep | Fanout | Hydrate;

function checkpointError(): never {
  throw new ContentProviderError("Invalid Kaix continuation checkpoint", false);
}

function uniqueStrings(value: unknown, pattern: RegExp, min: number, max: number): value is string[] {
  return Array.isArray(value) && value.length >= min && value.length <= max &&
    value.every((s) => typeof s === "string" && pattern.test(s)) && new Set(value).size === value.length;
}

function validCandidates(value: unknown, hydratePosts: number, seen?: Set<string>): value is CommentCandidate[] {
  if (!Array.isArray(value) || value.length > hydratePosts) return false;
  const ids = new Set<string>();
  for (const candidate of value as CommentCandidate[]) {
    if (
      !candidate || typeof candidate !== "object" ||
      !(Object.keys(candidate).length === 2 || (Object.keys(candidate).length === 4 &&
        Number.isFinite(candidate.score) && Number.isFinite(candidate.published))) ||
      !postId.test(candidate.id) ||
      (seen && !seen.has(candidate.id)) ||
      ids.has(candidate.id) ||
      !Number.isInteger(candidate.count) ||
      candidate.count <= 0
    ) {
      return false;
    }
    ids.add(candidate.id);
  }
  return true;
}

function parseCheckpoint(
  value: unknown,
  sweepPasses: number,
  fanoutPages: number,
  hydratePosts: number,
  limit: number,
  legacyFlat: boolean,
): KaixStageCheckpoint | null {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) return checkpointError();
  const c = value as Record<string, unknown>;
  if (c.phase === "hydrate_comments" && Object.keys(c).length === 3 &&
      uniqueStrings(c.postIds, postId, 1, hydratePosts) && typeof c.missingComments === "boolean") {
    return { phase: c.phase, postIds: c.postIds, missingComments: c.missingComments };
  }
  if (c.phase === "sweep_passes") {
    const keys = Object.keys(c);
    const allowedKeys = keys.every((k) => ["phase", "passIndex", "acceptedCount", "flairs", "candidates", "subreddits", "seenPostIds"].includes(k));
    if (
      allowedKeys &&
      typeof c.passIndex === "number" && Number.isInteger(c.passIndex) && c.passIndex >= 1 && c.passIndex < sweepPasses &&
      typeof c.acceptedCount === "number" && Number.isInteger(c.acceptedCount) && c.acceptedCount >= 0 && c.acceptedCount < limit &&
      uniqueStrings(c.flairs, safeFlair, 0, KAIX_DYNAMIC_FLAIR_SHARDS) &&
      validCandidates(c.candidates, hydratePosts) &&
      (c.seenPostIds === undefined || uniqueStrings(c.seenPostIds, postId, 0, KAIX_SEEN_POST_LIMIT)) &&
      (c.subreddits === undefined || uniqueStrings(c.subreddits, kaixCommunityName, 1, fanoutPages))
    ) {
      return {
        phase: "sweep_passes",
        passIndex: c.passIndex,
        acceptedCount: c.acceptedCount,
        flairs: c.flairs,
        candidates: c.candidates,
        ...(c.seenPostIds ? { seenPostIds: c.seenPostIds } : {}),
        ...(c.subreddits ? { subreddits: c.subreddits } : {}),
      };
    }
    return checkpointError();
  }
  const seenLimit = legacyFlat ? limit - 1 : Math.min(limit - 1, KAIX_SEEN_POST_LIMIT);
  if (c.phase === "fanout" && Object.keys(c).length === (c.acceptedCount === undefined ? 5 : 6) &&
      uniqueStrings(c.subreddits, kaixCommunityName, 1, Math.min(fanoutPages, KAIX_FANOUT_COMMUNITIES)) &&
      typeof c.subIndex === "number" && Number.isInteger(c.subIndex) && c.subIndex >= 0 && c.subIndex < c.subreddits.length &&
      uniqueStrings(c.seenPostIds, postId, c.subreddits.length, seenLimit) &&
      (c.acceptedCount === undefined || (typeof c.acceptedCount === "number" && Number.isInteger(c.acceptedCount) &&
        c.acceptedCount >= 0 && c.acceptedCount < limit)) &&
      validCandidates(c.candidates, hydratePosts, c.seenPostIds.length >= KAIX_SEEN_POST_LIMIT
        ? undefined : new Set(c.seenPostIds))) {
    return { phase: c.phase, subreddits: c.subreddits, subIndex: c.subIndex, seenPostIds: c.seenPostIds.slice(-KAIX_SEEN_POST_LIMIT),
      acceptedCount: c.acceptedCount ?? c.seenPostIds.length, candidates: c.candidates };
  }
  return checkpointError();
}

/** Resolve the same bounded paid input for both dispatch reservation and dataset reading. */
export function kaixPageScope(targetType: string, limit: number, request: CollectionOptions & {
  allThreads?: boolean;
  singleRun?: boolean;
  maxPages?: number;
}, checkpoint: unknown) {
  const budget = kaixCollectionBudget(targetType, limit, request);
  const allThreads = targetType === "community" && request.allThreads === true && request.includeComments && !request.singleRun;
  const hydratePosts = allThreads ? Number.MAX_SAFE_INTEGER : request.singleRun ? 0 : budget.hydratePosts;
  // Older admissions reserved one listing and at most five search supplements. Never
  // spend their comment runs on new rankings or change the size of a paid listing.
  const legacyFanout = targetType === "search" && limit > KAIX_FANOUT_PAGE_SIZE ? 5 : 0;
  const legacyFlat = request.maxPages !== budget.requests &&
    request.maxPages === 1 + legacyFanout + Math.ceil(hydratePosts / KAIX_COMMENT_BATCH_SIZE);
  const fanoutPages = request.singleRun ? 0 : legacyFlat ? legacyFanout : budget.fanoutPages;
  const passes = buildKaixSweepPasses(targetType, limit,
    request.singleRun || legacyFlat || allThreads ? { ...request, pinnedSort: true } : request);
  const stage = parseCheckpoint(checkpoint, passes.length, fanoutPages, hydratePosts, limit, legacyFlat);
  const thread = targetType === "post";
  const batchIds = stage?.phase === "hydrate_comments" ? stage.postIds.slice(0, KAIX_COMMENT_BATCH_SIZE) : [];
  const activePass = !stage ? passes[0] : stage.phase === "sweep_passes" ? passes[stage.passIndex] : undefined;
  const priorAccepted = stage && stage.phase !== "hydrate_comments" ? stage.acceptedCount ?? 0 : 0;
  const pageCap = stage?.phase === "fanout" ? KAIX_FANOUT_PAGE_SIZE : activePass?.maxItems ?? limit;
  const maxItems = targetType === "search" ? Math.min(pageCap, Math.max(1, limit - priorAccepted)) : pageCap;
  const comments = thread || batchIds.length > 0 || (Boolean(request.includeComments) && hydratePosts === 0);
  const commentLimit = requestedCommentLimit("kaix", targetType, limit, request) ?? request.maxCommentsPerPost ?? 15;
  if (!Number.isInteger(commentLimit) || commentLimit < 1 || commentLimit > 500) {
    throw new ContentProviderError("Kaix comments per post must be 1–500", false);
  }
  const maxRows = (thread ? 1 : batchIds.length || maxItems) * (comments ? 1 + commentLimit : 1);
  return { stage, priorAccepted, passes, activePass, batchIds, maxItems, comments, commentLimit, maxRows, fanoutPages, hydratePosts, allThreads };
}
