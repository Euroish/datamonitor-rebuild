import type { JsonValue } from "../../../packages/contracts/src/common";
import type { CollectionOptions } from "../../../packages/contracts/src/collection-budget";
import { xReplyHydrationBudget } from "../../../packages/contracts/src/collection-budget";
import { packXConversationBatches } from "../../connectors/x/twitterapis";
import type { CollectedPage } from "../../connectors/shared/content-provider.interface";

type PageJob = {
  provider: string;
  purpose: string;
  pages_committed: number;
  max_pages: number;
  request_json: CollectionOptions & { threadPlan?: string; allThreads?: boolean };
};

function candidateIds(candidates: JsonValue[]) {
  return candidates.flatMap(candidate =>
    candidate && typeof candidate === "object" && !Array.isArray(candidate) && typeof candidate.id === "string"
      ? [candidate.id] : []);
}

// A primary result limit may stop discovery while leaving paid thread work to do.
function checkpointAtLimit(job: PageJob, checkpoint: Record<string, JsonValue>, target: number): JsonValue {
  const { phase, candidates, replyCandidates } = checkpoint;
  if ((phase === "sweep_passes" || phase === "fanout") && Array.isArray(candidates) && candidates.length) {
    const postIds = candidateIds(candidates);
    return postIds.length ? { phase: "hydrate_comments", postIds, missingComments: false } : null;
  }
  if (job.provider !== "twitterapis" || !Array.isArray(replyCandidates) || !replyCandidates.length) return null;
  const batches = packXConversationBatches(candidateIds(replyCandidates));
  const budget = xReplyHydrationBudget(target, job.request_json ?? {});
  return batches.length ? {
    phase: "hydrate_replies", batches, batchIndex: 0, cursor: null,
    batchPages: 0, maxPagesPerBatch: budget.pagesPerBatch || 1,
  } : null;
}

function resolveCheckpoint(job: PageJob, page: CollectedPage, accepted: number | null, target: number) {
  const reached = accepted !== null && accepted >= target;
  const checkpoint = page.nextCheckpoint;
  const stop = reached && !page.continueAfterLimit;
  if (!checkpoint || typeof checkpoint !== "object" || Array.isArray(checkpoint)) return { checkpoint, stop };
  if (stop) {
    const hydration = checkpointAtLimit(job, checkpoint, target);
    return { checkpoint: hydration, stop: hydration === null };
  }
  if (!reached && accepted !== null && (checkpoint.phase === "sweep_passes" || checkpoint.phase === "fanout")) {
    return { checkpoint: { ...checkpoint, acceptedCount: accepted }, stop };
  }
  return { checkpoint, stop };
}

function mayContinue(job: PageJob, checkpoint: JsonValue, stop: boolean, scheduleEnabled: boolean) {
  if (job.provider === "feed" || checkpoint === null) return false;
  const withinPageBudget = job.pages_committed + 1 < job.max_pages;
  if (job.purpose !== "scheduled") return job.purpose === "collect" && withinPageBudget && !stop;
  if (!scheduleEnabled) return false;
  if (withinPageBudget) return true;
  // Only the opted-in comment queue can extend a schedule past its normal page budget.
  return job.provider === "kaix" && Boolean(job.request_json.threadPlan) && job.request_json.allThreads === true &&
    typeof checkpoint === "object" && !Array.isArray(checkpoint) && checkpoint.phase === "hydrate_comments";
}

type WindowCounts = { inWindowMatched: number; filteredOutOfWindow: number; rawScanned: number };

function terminalReason(job: PageJob, exhausted: boolean, counts: WindowCounts, active: boolean, checkpoint: JsonValue, stop: boolean) {
  if (job.purpose === "collect" && stop) return "limit_reached";
  if (job.provider === "kaix" && checkpoint === null) return "bounded_sample";
  if (exhausted) {
    if (counts.inWindowMatched === 0 && counts.filteredOutOfWindow > 0) return "post_filter_zero";
    return counts.rawScanned === 0 ? "upstream_empty" : "upstream_exhausted";
  }
  if (job.pages_committed + 1 >= job.max_pages) return "max_pages_reached";
  return active ? "partial_or_unknown" : "source_inactive";
}

export function pageDisposition(job: PageJob, page: CollectedPage, counts: WindowCounts,
  accepted: number | null, target: number, active: boolean, scheduleEnabled: boolean) {
  const { checkpoint, stop } = resolveCheckpoint(job, page, accepted, target);
  const failure = page.runChunk?.failure ?? null;
  const nextPage = !failure && active && mayContinue(job, checkpoint, stop, scheduleEnabled);
  const stopReason = failure ? "failed" : nextPage ? "in_progress_page"
    : terminalReason(job, page.exhausted, counts, active, checkpoint, stop);
  return { checkpoint, nextPage, stopReason, failure };
}
