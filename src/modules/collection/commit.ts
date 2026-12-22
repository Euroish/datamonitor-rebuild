import { setTimeout as sleep } from "node:timers/promises";
import { DatabaseError, type Pool, type PoolClient, type QueryResultRow } from "pg";
import type { CollectionStage } from "../../../packages/contracts/src/collection";
import { xReplyHydrationBudget } from "../../../packages/contracts/src/collection-budget";
import type { Actor } from "../../../packages/contracts/src/access";
import type { JsonValue } from "../../../packages/contracts/src/common";
import type { CollectedPage, ContentProvider } from "../../connectors/shared/content-provider.interface";
import { packXConversationBatches } from "../../connectors/x/twitterapis";
import { createCpuExecutor, CpuExecutorBusyError, type CpuExecutor } from "../../platform/cpu-executor";
import { AppError, fail } from "../../shared/errors";
import { notifyChannel } from "../../platform/pg-notify";
import { transaction } from "../../storage/db";
import { commitContentBatch, prepareContentBatch } from "../content/index";
import { providerCapsPrimaryTargets, providerTimeWindowFilterMode } from "./provider-registry";
import type { PreparePageJob, PreparePageReply, PreparedPage } from "./prepare-page-worker";
import { persistRawChunk } from "./raw-archive";
import { recordCommittedBatch, type BatchCommittedHook } from "./batches";
import { lockSource } from "./sql";


const workerActor = { allowedSourceIds: null } as Actor;

function computeNextScheduleInterval(
  job: QueryResultRow,
  schedule: { cadenceSeconds?: number; intervalSeconds?: number },
  page: CollectedPage,
  addedCount: number,
) {
  const cadence = schedule.cadenceSeconds ?? 3600;
  const previous = schedule.intervalSeconds ?? cadence;
  if (!page.exhausted && job.provider === "feed") return cadence;
  if (page.warning || job.provider === "newsnow") return cadence;
  // A bounded paid sample stays partial even when all purchased rows were read.
  if (job.provider === "kaix") {
    return job.records_inserted + addedCount ? cadence : Math.min(Math.max(cadence, 86400), Math.ceil(previous * 1.5));
  }
  if (!page.exhausted) return Math.max(120, Math.floor(previous / 2));
  if (page.notModified || job.records_inserted + addedCount === 0) {
    if (job.provider === "feed") return Math.min(Math.max(cadence, 86400), Math.ceil(previous * 1.5));
    return Math.min(Math.max(cadence, 14400), Math.ceil(previous * 1.25));
  }
  return cadence;
}

function resolveCommittedBatchVisibility(rawProjectVis: unknown, projectId: unknown): "private" | "shared" | undefined {
  if (rawProjectVis === "private" || rawProjectVis === "shared") return rawProjectVis;
  return typeof projectId === "string" ? "private" : undefined;
}

function capsPrimaryItems(job: QueryResultRow, providers: readonly ContentProvider[]) {
  const phase = job.checkpoint && typeof job.checkpoint === "object" && !Array.isArray(job.checkpoint)
    ? (job.checkpoint as Record<string, unknown>).phase : undefined;
  if (phase === "hydrate_comments" || phase === "hydrate_replies") return false;
  return job.purpose === "collect" && job.operation !== "hydrate" &&
    !Array.isArray(job.request_json?.externalIds) &&
    (providerCapsPrimaryTargets(job.provider, providers) || (job.provider === "kaix" && job.max_pages > 1));
}

async function selectCappedItems(db: Pool | PoolClient, job: QueryResultRow, source: QueryResultRow, page: CollectedPage) {
  const { rows: existingMembers } = await db.query<{ item_count: number; kind: string | null; external_id: string | null }>(
    `SELECT cb.item_count, found.kind, found.external_id
     FROM collection_batch cb
     LEFT JOIN LATERAL (
       SELECT c.kind, c.external_id
       FROM unnest($3::text[], $4::text[]) AS input(kind, external_id)
       JOIN content c ON c.source_id=$2 AND c.kind=input.kind AND c.external_id=input.external_id
       JOIN collection_batch_item cbi ON cbi.batch_id=cb.id AND cbi.content_id=c.id
     ) found ON true
     WHERE cb.job_id=$1`,
    [job.id, source.platform_id, page.items.map((item) => item.kind), page.items.map((item) => item.externalId)],
  );
  const seenKeys = new Set(existingMembers.filter((row) => row.kind !== null).map((row) => `${row.kind}:${row.external_id}`));
  const targetLimit = typeof job.request_json?.limit === "number" ? job.request_json.limit : job.page_size * job.max_pages;
  let primaryCount = Number(existingMembers[0]?.item_count ?? 0), duplicatesSkipped = 0, overflowCount = 0;
  const acceptedItems: CollectedPage["items"] = [];
  for (const item of page.items) {
    const key = `${item.kind}:${item.externalId}`;
    if (seenKeys.has(key)) { duplicatesSkipped++; continue; }
    if (primaryCount >= targetLimit) { overflowCount++; continue; }
    seenKeys.add(key);
    primaryCount++;
    acceptedItems.push(item);
  }
  return { acceptedItems, primaryCount, duplicatesSkipped, overflowCount };
}

class CollectionSelectionChanged extends Error {}

async function preparePage(executor: CpuExecutor, job: PreparePageJob, leaseSignal: AbortSignal): Promise<PreparedPage> {
  for (;;) {
    if (leaseSignal.aborted) fail(409, "Collection lease lost");
    try {
      const reply = await executor.run<PreparePageReply>({
        sourceEntry: "src/modules/collection/prepare-page-worker.ts",
        compiledEntry: "dist/src/modules/collection/prepare-page-worker.js",
        workerData: job, timeoutMs: 30_000, lane: "interactive", preAdmitted: true,
      }, leaseSignal);
      if (!reply.ok) throw new AppError(reply.statusCode, reply.message);
      if (reply.page.raw) reply.page.raw.compressed = Buffer.from(reply.page.raw.compressed);
      return reply.page;
    } catch (error) {
      if (leaseSignal.aborted) fail(409, "Collection lease lost");
      if (!(error instanceof CpuExecutorBusyError)) throw error;
      await sleep(250);
    }
  }
}

type JobSliceAccounting = {
  index: number;
  from: string;
  to: string;
  pages: number;
  rawScanned: number;
  inWindowMatched: number;
  acceptedPrimary: number;
  duplicatesSkipped: number;
  warning?: string;
};

type JobAccountingSummary = {
  accountingVersion: 2;
  commentSample?: { requested: number; covered: number };
  rawScanned: number;
  parsedValid: number;
  inWindowMatched: number;
  filteredOutOfWindow: number;
  acceptedPrimary: number | null;
  acceptedSecondary: number | null;
  legacyUnclassifiedAccepted?: number;
  legacyWorkerDuplicatesSkipped?: number;
  legacyWorkerOverflowCount?: number;
  duplicatesSkipped: number | null;
  overflowCount: number | null;
  canonicalInserted: number;
  canonicalUpdated: number;
  timeWindowMode: string;
  rawChunkIds: string[];
  timeSlices?: { total: number; earlierPagesUnknown: boolean; queried: JobSliceAccounting[] };
};

function mergeJobAccounting(
  previous: unknown,
  delta: {
    commentSample?: JobAccountingSummary["commentSample"];
    rawScanned: number;
    parsedValid: number;
    inWindowMatched: number;
    filteredOutOfWindow: number;
    acceptedPrimary: number;
    acceptedSecondary: number;
    duplicatesSkipped: number;
    overflowCount: number;
    canonicalInserted: number;
    canonicalUpdated: number;
    timeWindowMode: string;
    rawChunkId?: string;
    slice?: { index: number; total: number; from: string; to: string; earlierPages: number; warning?: string };
  },
): JobAccountingSummary {
  const prevObj = previous && typeof previous === "object" && !Array.isArray(previous)
    ? (previous as Record<string, unknown>)
    : {};
  const prevAcc = prevObj.accounting && typeof prevObj.accounting === "object" && !Array.isArray(prevObj.accounting)
    ? (prevObj.accounting as Record<string, unknown>)
    : {};
  const previousSample = prevAcc.commentSample as JobAccountingSummary["commentSample"];
  const sample = delta.commentSample;
  const legacyCounts = prevAcc.acceptedPrimary !== undefined && prevAcc.accountingVersion !== 2;
  const primaryUnknown = legacyCounts || prevAcc.acceptedPrimary === null;
  const secondaryUnknown = legacyCounts || prevAcc.acceptedSecondary === null;
  const legacyUnclassifiedAccepted = legacyCounts ? Number(prevAcc.acceptedPrimary) : prevAcc.legacyUnclassifiedAccepted;
  const legacyWorkerDuplicatesSkipped = legacyCounts ? Number(prevAcc.duplicatesSkipped ?? 0) : prevAcc.legacyWorkerDuplicatesSkipped;
  const legacyWorkerOverflowCount = legacyCounts ? Number(prevAcc.overflowCount ?? 0) : prevAcc.legacyWorkerOverflowCount;
  const prevIds = Array.isArray(prevAcc.rawChunkIds)
    ? prevAcc.rawChunkIds.filter((v): v is string => typeof v === "string")
    : [];
  const rawChunkIds = delta.rawChunkId && !prevIds.includes(delta.rawChunkId)
    ? [...prevIds, delta.rawChunkId]
    : prevIds;
  const previousSlices = prevAcc.timeSlices as JobAccountingSummary["timeSlices"];
  let timeSlices = previousSlices;
  if (delta.slice) {
    const { index, total, from, to, earlierPages } = delta.slice;
    const queried = [...(previousSlices?.queried ?? [])];
    const existing = queried.find((entry) => entry.index === index);
    const updated: JobSliceAccounting = {
      index, from, to, pages: (existing?.pages ?? 0) + 1,
      rawScanned: (existing?.rawScanned ?? 0) + delta.rawScanned,
      inWindowMatched: (existing?.inWindowMatched ?? 0) + delta.inWindowMatched,
      acceptedPrimary: (existing?.acceptedPrimary ?? 0) + delta.acceptedPrimary,
      duplicatesSkipped: (existing?.duplicatesSkipped ?? 0) + delta.duplicatesSkipped,
      ...(delta.slice.warning || existing?.warning ? { warning: delta.slice.warning ?? existing?.warning } : {}),
    };
    if (existing) queried[queried.indexOf(existing)] = updated;
    else queried.push(updated);
    queried.sort((a, b) => a.index - b.index);
    timeSlices = { total, earlierPagesUnknown: previousSlices?.earlierPagesUnknown ?? earlierPages > 0, queried };
  }
  return {
    accountingVersion: 2,
    ...(previousSample || sample?.requested ? { commentSample: {
      requested: (previousSample?.requested ?? 0) + (sample?.requested ?? 0),
      covered: (previousSample?.covered ?? 0) + (sample?.covered ?? 0),
    } } : {}),
    rawScanned: Number(prevAcc.rawScanned ?? 0) + delta.rawScanned,
    parsedValid: Number(prevAcc.parsedValid ?? 0) + delta.parsedValid,
    inWindowMatched: Number(prevAcc.inWindowMatched ?? 0) + delta.inWindowMatched,
    filteredOutOfWindow: Number(prevAcc.filteredOutOfWindow ?? 0) + delta.filteredOutOfWindow,
    acceptedPrimary: primaryUnknown ? null : Number(prevAcc.acceptedPrimary ?? 0) + delta.acceptedPrimary,
    acceptedSecondary: secondaryUnknown ? null : Number(prevAcc.acceptedSecondary ?? 0) + delta.acceptedSecondary,
    ...(typeof legacyUnclassifiedAccepted === "number" ? { legacyUnclassifiedAccepted } : {}),
    ...(typeof legacyWorkerDuplicatesSkipped === "number" ? { legacyWorkerDuplicatesSkipped } : {}),
    ...(typeof legacyWorkerOverflowCount === "number" ? { legacyWorkerOverflowCount } : {}),
    duplicatesSkipped: legacyCounts || prevAcc.duplicatesSkipped === null ? null : Number(prevAcc.duplicatesSkipped ?? 0) + delta.duplicatesSkipped,
    overflowCount: legacyCounts || prevAcc.overflowCount === null ? null : Number(prevAcc.overflowCount ?? 0) + delta.overflowCount,
    canonicalInserted: Number(prevAcc.canonicalInserted ?? 0) + delta.canonicalInserted,
    canonicalUpdated: Number(prevAcc.canonicalUpdated ?? 0) + delta.canonicalUpdated,
    timeWindowMode: delta.timeWindowMode,
    rawChunkIds,
    ...(timeSlices ? { timeSlices } : {}),
  };
}

async function commitCollectedPage(
  client: PoolClient,
  job: QueryResultRow,
  source: QueryResultRow,
  provider: ContentProvider,
  token: string,
  page: CollectedPage,
  batches: Array<ReturnType<typeof prepareContentBatch>>,
  preparedItems: CollectedPage["items"],
  raw: PreparedPage["raw"],
  elapsedMs: number,
  providers: readonly ContentProvider[],
  onBatchCommitted: BatchCommittedHook|undefined,
  times:{connected:number;locked:number},commitLease:{locked:boolean},
) {
  times.connected=performance.now();
  await client.query("SET LOCAL lock_timeout = '15s'");
  const finishingSource = await lockSource(client, workerActor, source.id, false);
  const current = (
    await client.query(
      "SELECT * FROM source_collection_job WHERE id=$1 AND lease_token=$2 AND status='running' AND lease_until>clock_timestamp() FOR UPDATE",
      [job.id, token],
    )
  ).rows[0];
  if (!current) fail(409, "Collection lease lost");
  times.locked=performance.now();commitLease.locked=true;

  if(current.provider_state.dispatchId && page.creditsUsed!==undefined){
    await client.query("UPDATE source_purchase_receipt SET actual=$2,settlement_reference='provider-page-credits' WHERE dispatch_id=$1 AND unit='credits' AND actual IS NULL",[current.provider_state.dispatchId,page.creditsUsed]);
  }
  if (current.provider_state.dispatchId && !page.runChunk?.hasMore) {
    const chunkObj = page.runChunk?.state && typeof page.runChunk.state === "object" && !Array.isArray(page.runChunk.state)
      ? (page.runChunk.state as Record<string, unknown>) : null;
    const usageUsd = chunkObj?.usageTotalUsd ?? current.provider_state?.usageTotalUsd;
    const settledRunId = chunkObj?.runId ?? current.provider_state?.runId ?? current.provider_run_id;
    if (typeof usageUsd === "number" && Number.isFinite(usageUsd) && usageUsd >= 0 && typeof settledRunId === "string" && settledRunId) {
      await client.query(
        `UPDATE source_purchase_receipt
         SET actual=ROUND($2::numeric, 6), settlement_reference=$3
         WHERE dispatch_id=$1 AND unit='USD' AND actual IS NULL`,
        [current.provider_state.dispatchId, Math.max(0, usageUsd), `apify:run:${settledRunId}:usageTotalUsd`],
      );
    } else if (job.provider === "twitterapis") {
      await client.query(
        `UPDATE source_purchase_receipt
         SET actual=reserved, settlement_reference='http-200-fixed-tariff'
         WHERE dispatch_id=$1 AND provider='twitterapis' AND actual IS NULL`,
        [current.provider_state.dispatchId],
      );
    }
  }

  // Recheck the exact prepared membership after taking the source/job locks.
  const targetLimit = typeof job.request_json?.limit === "number" ? job.request_json.limit : job.page_size * job.max_pages;
  const capsPrimary = capsPrimaryItems(job, providers);
  const selected = capsPrimary ? await selectCappedItems(client, job, source, page) : null;
  const acceptedItems = selected?.acceptedItems ?? page.items;
  if (acceptedItems.length !== preparedItems.length || acceptedItems.some((item, index) =>
    item.kind !== preparedItems[index].kind || item.externalId !== preparedItems[index].externalId)) {
    throw new CollectionSelectionChanged();
  }
  const duplicatesSkipped = selected?.duplicatesSkipped ?? 0;
  const overflowCount = selected?.overflowCount ?? 0;
  const totalJobPrimaryAccepted = selected?.primaryCount ?? Number(current.records_processed ?? 0) + page.items.length;

  // Persist the full purchased raw payload, even when only part is admitted as members.
  let rawChunkId: string | undefined;
  if (page.rawCapture && raw) {
    const persisted = await persistRawChunk(client, {
      jobId: job.id, sourceId: source.id, provider: job.provider, capture: page.rawCapture, prepared: raw,
    });
    rawChunkId = persisted.id;
  }

  const committedAt = new Date().toISOString();
  const sourceMeta = { id: source.id, platformId: source.platform_id, platform: source.platform, provider: job.provider, contentKinds: provider.capability.contentKinds };
  let insertedEligibleText = 0;
  let added = 0;
  let updated = 0;
  const contentIds: string[] = [];
  for (const batch of batches) {
    const part = await commitContentBatch(client, sourceMeta, batch, committedAt);
    insertedEligibleText += part.insertedEligibleText;
    added += part.added;
    updated += part.updated;
    contentIds.push(...part.contentIds);
  }
  const counts = { added, updated, contentIds };
  const projectId = job.request_json?.projectId;
  const committed = await recordCommittedBatch(client, {
    jobId: job.id,
    sourceId: source.id,
    sourceLabel: source.label,
    userId: job.requested_by_user_id ?? null,
    contentIds: counts.contentIds,
    visibility: resolveCommittedBatchVisibility(job.request_json?.projectVisibility, projectId),
  });
  if (typeof projectId === "string" && onBatchCommitted) {
    await onBatchCommitted(client, {
      batchId: committed.batchId, projectId, userId: job.requested_by_user_id ?? null,
    });
  }
  const diag = page.diagnostics;
  const isSecondaryHydration = job.checkpoint?.phase === "hydrate_comments" || job.checkpoint?.phase === "hydrate_replies";
  const primaryAccepted = isSecondaryHydration ? 0 : acceptedItems.filter((item) => item.kind === source.content_kind).length;
  const accounting = mergeJobAccounting(current.result_summary, {
    commentSample: diag?.commentSample,
    rawScanned: diag?.rawScanned ?? page.items.length,
    parsedValid: diag?.parsedValid ?? page.items.length,
    inWindowMatched: diag?.inWindowMatched ?? page.items.length,
    filteredOutOfWindow: diag?.filteredOutOfWindow ?? 0,
    acceptedPrimary: primaryAccepted,
    acceptedSecondary: acceptedItems.length - primaryAccepted,
    duplicatesSkipped: duplicatesSkipped + (diag?.duplicatesSkipped ?? 0),
    overflowCount: overflowCount + (diag?.overflowCount ?? 0),
    canonicalInserted: counts.added,
    canonicalUpdated: counts.updated,
    timeWindowMode: diag?.timeWindowMode ?? providerTimeWindowFilterMode(job.provider, providers),
    rawChunkId,
    ...(diag?.activeSliceIndex !== undefined && diag.sliceCount !== undefined && diag.sliceFrom && diag.sliceTo ? {
      slice: { index: diag.activeSliceIndex, total: diag.sliceCount, from: diag.sliceFrom, to: diag.sliceTo,
        earlierPages: Number(current.pages_committed), ...(diag.sliceWarning ? { warning: diag.sliceWarning } : {}) },
    } : {}),
  });

  // Older in-flight jobs have no per-run baseline. Never attribute previous rows to this chunk.
  const prior = current.result_summary;
  const stages: CollectionStage[] | null = job.provider === "kaix" && job.purpose === "collect" && source.content_kind === "post"
    ? prior?.stages ?? (current.records_processed || prior?.accounting ? null : []) : null;
  const run = current.pages_committed + 1;
  const stage = stages && (stages[run - 1] ??= {
    run, stage: job.checkpoint?.phase === "hydrate_comments" ? "comments" : job.checkpoint?.phase === "fanout" ? "fanout" : "posts",
    target: diag?.runTarget ?? targetLimit, rawScanned: 0, filteredOutOfWindow: 0, filteredByCondition: 0,
    repeatedRoots: 0, duplicatesSkipped: 0, overflowCount: 0, accepted: 0, inserted: 0, updated: 0,
    unchanged: 0, insertedEligibleText: 0, observedFrom: null, observedTo: null, stopReason: "in_progress_chunk",
  });
  if (stage) {
    stage.rawScanned += diag?.rawScanned ?? page.items.length;
    stage.filteredOutOfWindow += diag?.filteredOutOfWindow ?? 0;
    stage.duplicatesSkipped += duplicatesSkipped + (diag?.duplicatesSkipped ?? 0);
    stage.overflowCount += overflowCount + (diag?.overflowCount ?? 0);
    stage.repeatedRoots += diag?.repeatedRoots ?? 0;
    stage.accepted += acceptedItems.length;
    stage.filteredByCondition = stage.rawScanned - stage.filteredOutOfWindow - stage.duplicatesSkipped - stage.overflowCount - stage.repeatedRoots - stage.accepted;
    stage.inserted += added;
    stage.updated += updated;
    stage.unchanged += acceptedItems.length - added - updated;
    stage.insertedEligibleText += insertedEligibleText;
  }
  const progress = {
    committedAt, stages, ...(prior?.paused ? { paused: true } : {}),
    insertedEligibleText: current.records_inserted && prior?.insertedEligibleText == null ? null
      : (prior?.insertedEligibleText ?? 0) + insertedEligibleText,
    lastInsertedAt: added ? committedAt : current.result_summary?.lastInsertedAt ?? null,
    observedFrom: current.result_summary?.observedFrom ?? null,
    observedTo: current.result_summary?.observedTo ?? null,
  };
  for (const { publishedAt } of acceptedItems) {
    if (!publishedAt) continue;
    if (stage && (!stage.observedFrom || publishedAt < stage.observedFrom)) stage.observedFrom = publishedAt;
    if (stage && (!stage.observedTo || publishedAt > stage.observedTo)) stage.observedTo = publishedAt;
    if (!progress.observedFrom || publishedAt < progress.observedFrom) progress.observedFrom = publishedAt;
    if (!progress.observedTo || publishedAt > progress.observedTo) progress.observedTo = publishedAt;
  }
  const chunkState = page.runChunk?.state;
  if (page.runChunk && (!chunkState || typeof chunkState !== "object" || Array.isArray(chunkState)))
    fail(422, "Invalid collection chunk state");
  const runProcessed = Number(current.provider_state.runRecordsProcessed ?? 0) + acceptedItems.length;
  const runInserted = Number(current.provider_state.runRecordsInserted ?? 0) + counts.added;
  const datasetChunksCommitted = Number(current.provider_state.datasetChunksCommitted ?? 0) +
    (chunkState && typeof chunkState === "object" && !Array.isArray(chunkState) &&
      Number(chunkState.datasetOffset) > Number(current.provider_state.datasetOffset ?? 0) ? 1 : 0);
  const committedState = chunkState && typeof chunkState === "object" && !Array.isArray(chunkState)
    ? { ...chunkState, runRecordsProcessed: runProcessed, runRecordsInserted: runInserted, datasetChunksCommitted }
    : null;
  if (page.runChunk?.hasMore) {
    const chunkSummary = {
      ...progress,
      ...(page.warning ? { warning: page.warning } : {}),
      ...(page.creditsUsed !== undefined ? { creditsUsed: page.creditsUsed } : {}),
      stopReason: "in_progress_chunk",
      accounting,
    };
    await client.query(
      `UPDATE source_collection_job SET status='queued',
        provider_state=(provider_state-'readRetries')||$3::jsonb,
        records_processed=records_processed+$4,records_inserted=records_inserted+$5,records_updated=records_updated+$6,
        result_summary=$8,
        lease_token=NULL,lease_until=NULL,next_run_at=now(),request_duration_ms=request_duration_ms+$7
       WHERE id=$1 AND lease_token=$2`,
      [job.id, token, JSON.stringify(committedState), acceptedItems.length, counts.added, counts.updated, elapsedMs, chunkSummary],
    );
    return counts.added + counts.updated > 0;
  }
  const runFailure = page.runChunk?.failure ?? null;
  const scheduled = job.purpose === "scheduled";
  const acceptedForLimit = job.provider === "kaix" && source.content_kind === "post"
    ? accounting.acceptedPrimary
    : capsPrimary ? totalJobPrimaryAccepted : job.records_processed + acceptedItems.length;
  const reachedTargetLimit = acceptedForLimit !== null && acceptedForLimit >= targetLimit;

  let effectiveCheckpoint: JsonValue = page.nextCheckpoint;
  let effectiveContinueAfterLimit = Boolean(page.continueAfterLimit);
  if (effectiveCheckpoint && typeof effectiveCheckpoint === "object" && !Array.isArray(effectiveCheckpoint)) {
    const cpObj = effectiveCheckpoint as Record<string, unknown>;
    if ((cpObj.phase === "sweep_passes" || cpObj.phase === "fanout") && acceptedForLimit !== null && acceptedForLimit < targetLimit) {
      effectiveCheckpoint = { ...(cpObj as Record<string, JsonValue>), acceptedCount: acceptedForLimit };
    }
    if (reachedTargetLimit && !effectiveContinueAfterLimit) {
      if ((cpObj.phase === "sweep_passes" || cpObj.phase === "fanout") && Array.isArray(cpObj.candidates) && cpObj.candidates.length > 0) {
        const postIds = cpObj.candidates
          .map((c) => (c && typeof c === "object" ? (c as { id?: unknown }).id : null))
          .filter((id): id is string => typeof id === "string");
        effectiveCheckpoint = postIds.length ? { phase: "hydrate_comments", postIds, missingComments: false } : null;
        effectiveContinueAfterLimit = postIds.length > 0;
      } else if (job.provider === "twitterapis" && Array.isArray(cpObj.replyCandidates) && cpObj.replyCandidates.length > 0) {
        const ids = cpObj.replyCandidates
          .map((c) => (c && typeof c === "object" ? (c as { id?: unknown }).id : null))
          .filter((id): id is string => typeof id === "string");
        const batches = packXConversationBatches(ids);
        const replyBudget = xReplyHydrationBudget(targetLimit, job.request_json ?? {});
        effectiveCheckpoint = batches.length ? {
          phase: "hydrate_replies", batches, batchIndex: 0, cursor: null,
          batchPages: 0, maxPagesPerBatch: replyBudget.pagesPerBatch || 1,
        } : null;
        effectiveContinueAfterLimit = batches.length > 0;
      } else {
        effectiveCheckpoint = null;
      }
    }
  }

  const nextPage =
    !runFailure && finishingSource.state === "active" &&
    job.provider !== "feed" &&
    effectiveCheckpoint !== null &&
    (job.pages_committed + 1 < job.max_pages ||
      (scheduled && job.provider === "kaix" && job.request_json.threadPlan && job.request_json.allThreads === true &&
        typeof effectiveCheckpoint === "object" && !Array.isArray(effectiveCheckpoint) && effectiveCheckpoint.phase === "hydrate_comments")) &&
    (scheduled
      ? Boolean(finishingSource.schedule.enabled)
      : job.purpose === "collect" && (effectiveContinueAfterLimit || !reachedTargetLimit));

  const stopReason = runFailure
    ? "failed"
    : nextPage
      ? "in_progress_page"
      : (job.purpose === "collect" && reachedTargetLimit && !effectiveContinueAfterLimit)
        ? "limit_reached"
        : job.provider === "kaix" && effectiveCheckpoint === null ? "bounded_sample"
        : page.exhausted
          ? (accounting.inWindowMatched === 0 && accounting.filteredOutOfWindow > 0
              ? "post_filter_zero"
              : accounting.rawScanned === 0
                ? "upstream_empty"
                : "upstream_exhausted")
          : job.pages_committed + 1 >= job.max_pages
            ? "max_pages_reached"
            : finishingSource.state !== "active"
              ? "source_inactive"
              : "partial_or_unknown";

  if (stage) stage.stopReason = nextPage ? "run_committed" : stopReason;
  const summary = {
    ...progress,
    ...(runFailure || page.warning ? { warning: runFailure ?? page.warning ?? undefined } : {}),
    ...(page.creditsUsed !== undefined ? { creditsUsed: page.creditsUsed } : {}),
    stopReason,
    accounting,
  };
  await client.query(
    `UPDATE source_collection_job SET status=CASE WHEN $12::text IS NOT NULL THEN 'failed' WHEN $9 THEN 'queued' ELSE 'succeeded' END,
      error=$12::text,failure_kind=CASE WHEN $12::text IS NOT NULL THEN 'permanent' END,
      provider_state=CASE WHEN $9 AND $11::jsonb IS NOT NULL THEN
        (CASE WHEN provider_state ? 'monitorIds' THEN jsonb_build_object('monitorIds',provider_state->'monitorIds')
          ELSE '{}'::jsonb END) || jsonb_build_object(
          'completedRuns',COALESCE(provider_state->'completedRuns','[]'::jsonb)||jsonb_build_array(
            (provider_state-'completedRuns'-'readRetries'-'kaixProgress')||$11::jsonb||'{"phase":"committed"}'::jsonb))
        WHEN $9 AND provider_state ? 'monitorIds' THEN jsonb_build_object('monitorIds',provider_state->'monitorIds')
        WHEN $9 THEN '{}' ELSE (provider_state-'readRetries'-'kaixProgress')||COALESCE($11::jsonb,'{}'::jsonb)||'{"phase":"committed"}' END,
      provider_run_id=CASE WHEN $9 THEN NULL ELSE provider_run_id END,
      page_request_attempts=CASE WHEN $9 THEN 0 ELSE page_request_attempts END,
      checkpoint=$3,pages_committed=pages_committed+1,records_processed=records_processed+$4,
      records_inserted=records_inserted+$5,records_updated=records_updated+$6,result_summary=$8,
      coverage='partial',exhausted=$7,finished_at=CASE WHEN NOT $9 THEN now() END,
      lease_token=NULL,lease_until=NULL,next_run_at=now(),
      request_duration_ms=request_duration_ms+$10 WHERE id=$1 AND lease_token=$2`,
    [job.id, token, effectiveCheckpoint, acceptedItems.length, counts.added, counts.updated, page.exhausted, summary, nextPage, elapsedMs,
      committedState ? JSON.stringify(committedState) : null, runFailure],
  );
  const interval = computeNextScheduleInterval(job, finishingSource.schedule, page, counts.added);
  // incremental_to tracks the scheduled scan, not upstream completeness.
  const advanceCursor = scheduled && job.operation !== "hydrate" && !nextPage &&
    !runFailure && (page.exhausted || job.provider === "kaix");
  // Monitor cadence was advanced atomically with admission. Do not replace
  // it with an adaptive interval measured from the last page's completion.
  const updateSchedule = scheduled && !(current.provider_state.monitorAuthorized && current.requested_by_user_id) && !nextPage && finishingSource.schedule.enabled && finishingSource.state === "active";
  await client.query(
    `UPDATE collection_source SET last_checked_at=now(),coverage='partial',
      last_success_at=CASE WHEN $13::text IS NOT NULL OR $14 THEN last_success_at ELSE now() END,
      incremental_to=CASE WHEN $3 THEN GREATEST(incremental_to,$2) ELSE incremental_to END,
      next_due_at=CASE WHEN $5 THEN now()+make_interval(secs => $6) ELSE next_due_at END,
      schedule=CASE WHEN $5 THEN schedule||jsonb_build_object('intervalSeconds',$6::int) ELSE schedule END,
      http_etag=COALESCE($7::text,http_etag),
      http_last_modified=COALESCE($8::text,http_last_modified),
      health=COALESCE(health,'{}'::jsonb)||jsonb_build_object(
        'formatFailures',0,'consecutiveFailures',CASE WHEN $13::text IS NULL THEN 0 ELSE COALESCE((health->>'consecutiveFailures')::int,0)+1 END,
        'lastError',$13::text,'lastStatus',CASE WHEN $13::text IS NULL THEN 'succeeded' ELSE 'failed' END,
        'lastDurationMs',$9::double precision,'lastTruncated',$10::boolean,'lastNotModified',$4::boolean,
        'lastFetchedCount',$11::int,'lastInsertedCount',$12::int,
        'totalRuns',COALESCE((health->>'totalRuns')::int,0)+1,
        'truncatedRuns',COALESCE((health->>'truncatedRuns')::int,0)+CASE WHEN $10::boolean THEN 1 ELSE 0 END,
        'notModifiedRuns',COALESCE((health->>'notModifiedRuns')::int,0)+CASE WHEN $4::boolean THEN 1 ELSE 0 END
      ) WHERE id=$1`,
    [
      source.id, job.to_at, advanceCursor, page.notModified ?? false, updateSchedule, interval,
      page.httpEtag ?? null, page.httpLastModified ?? null, elapsedMs, !page.exhausted,
      page.runChunk ? runProcessed : page.items.length, page.runChunk ? runInserted : counts.added, runFailure, nextPage,
    ],
  );
  if (!nextPage) await notifyChannel(client, "research_tasks_ready");
  return counts.added + counts.updated > 0;
}


export async function prepareAndCommitPage(
  pool: Pool, job: QueryResultRow, source: QueryResultRow, provider: ContentProvider, token: string,
  page: CollectedPage, elapsedMs: number, providers: readonly ContentProvider[],
  signal?: AbortSignal, executorOverride?: CpuExecutor, onBatchCommitted?: BatchCommittedHook, commitLease={locked:false},
) {
  const executor = executorOverride ?? createCpuExecutor();
  const leaseSignal = signal ?? new AbortController().signal;
  const prepare = async () => {
    const acceptedItems = capsPrimaryItems(job, providers)
      ? (await selectCappedItems(pool, job, source, page)).acceptedItems : page.items;
    const started = performance.now();
    const prepared = await preparePage(executor, { acceptedItems, rawCapture: page.rawCapture }, leaseSignal);
    const cpuQueueAndTransferMs = Math.max(0, Math.round(performance.now() - started) - prepared.cpuMs);
    return { acceptedItems, prepared, cpuQueueAndTransferMs };
  };

  try {
    let input = await prepare();
    for (let attempt = 0; ; attempt++) {
      if (leaseSignal.aborted) fail(409, "Collection lease lost");
      const { acceptedItems, prepared, cpuQueueAndTransferMs } = input;
      const started = performance.now(), times = { connected: 0, locked: 0 };
      let dirty: boolean;
      try {
        dirty = await transaction(pool, client => commitCollectedPage(client, job, source, provider, token, page,
          prepared.batches, acceptedItems, prepared.raw, elapsedMs, providers, onBatchCommitted, times, commitLease), leaseSignal);
      } catch (error) {
        commitLease.locked = false;
        if (attempt >= 4 || leaseSignal.aborted) throw error;
        if (error instanceof CollectionSelectionChanged) {
          input = await prepare();
          continue;
        }
        // PostgreSQL aborted this transaction. Reuse the purchased page; the next
        // transaction rechecks the lease and membership under the source/job locks.
        if (!(error instanceof DatabaseError) || !["55P03", "40P01", "40001"].includes(error.code ?? "")) throw error;
        await sleep(200 * 2 ** attempt + Math.random() * 150, undefined, { signal: leaseSignal });
        continue;
      }
      console.info(JSON.stringify({
        event: "collection_page_commit", jobId: job.id, networkMs: elapsedMs, commitRetries: attempt,
        prepareMs: prepared.cpuMs, cpuQueueAndTransferMs,
        connectionAndBeginMs: Math.round(times.connected - started), lockWaitMs: Math.round(times.locked - times.connected),
        lockedCommitMs: Math.round(performance.now() - times.locked),
      }));
      return dirty;
    }
  } finally {
    if (!executorOverride) await executor.stop();
  }
}
