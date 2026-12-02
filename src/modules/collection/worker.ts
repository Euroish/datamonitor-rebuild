import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { JsonValue } from "../../../packages/contracts/src/common";
import { kaixPageScope } from "../../connectors/reddit/kaix-pages";
import { providerResourceReservation } from "../../../packages/contracts/src/collection-budget";
import { ContentProviderError, type CollectedPage, type ContentProvider } from "../../connectors/shared/content-provider.interface";
import { createCpuExecutor, CpuExecutorBusyError, type CpuExecutor } from "../../platform/cpu-executor";
import { createPgNotifier } from "../../platform/pg-notify";
import { AppError, fail } from "../../shared/errors";
import { transaction } from "../../storage/db";
import { commitContentBatch, prepareContentBatch } from "../content/index";
import { cancelHydrationOutsideBudget, deferSocialCollectionOutsideBudget, lockSocialDispatchBudget } from "./automatic-hydration";
import { tryReserveHydrationPost } from "./hydrate";
import { isViewerJobStillAuthorized, recordUserExecutedRequest, requestedCommentLimit } from "./policy";
import {
  isApifyProvider,
  listApifyProviderNames,
  listBudgetedSocialProviders,
  providerCapsPrimaryTargets,
  providerTimeWindowFilterMode,
  providerUsesDeferredDataset,
} from "./provider-registry";
import type { PreparePageJob, PreparePageReply, PreparedPage } from "./prepare-page-worker";
import { persistRawChunk } from "./raw-archive";
import { scheduleDueSourcesOnce } from "./schedule";
import { recordCommittedBatch, type BatchCommittedHook } from "./batches";
import { lockSource, sourceFromRow } from "./sql";

const workerActor = { allowedSourceIds: null } as Actor;
const hostCooldownMs = 1500;
const cleanupIntervalMs = 3600_000;
const jobLeaseSeconds = 180; // Allow the supported 120s provider timeout plus local work.
const maxIdleWaitMs = 15_000;
const maxReadRetries = 12;
const occupiedApifySlotsSql = (providersParam: string) => `FROM source_collection_job act
  WHERE act.provider = ANY(${providersParam}::text[])
    AND COALESCE(act.provider_state->>'phase','') <> 'reading'
    AND ((act.status IN ('queued','retrying','running') AND
      (act.provider_state->>'runId' IS NOT NULL
        OR COALESCE(act.provider_state->>'phase','') = 'running'
        OR (act.status='running' AND act.lease_until>NOW())))
      OR (act.status IN ('queued','retrying','running','failed','cancelled')
        AND act.provider_state->>'phase' IN ('starting','unknown'))
      OR (act.status IN ('failed','cancelled') AND act.provider_state->>'phase'='running'
        AND act.provider_state->>'runId' IS NOT NULL))`;
const pendingApifyReadsSql = (providersParam: string) => `FROM source_collection_job act
  WHERE act.provider = ANY(${providersParam}::text[]) AND act.status IN ('queued','retrying','running')
    AND act.provider_state->>'phase'='reading'`;
const activeApifyReadsSql = (providersParam: string) =>
  `${pendingApifyReadsSql(providersParam)} AND act.status='running' AND act.lease_until>NOW()`;

// A bounded head start for paid recovery and recent scans, not a strict
// priority: a waiting backfill eventually sorts before newer work.
const dispatchOrder = (alias: "j" | "head") => `${alias}.next_run_at + CASE
  WHEN ${alias}.provider_state->>'runId' IS NOT NULL OR ${alias}.provider_state->>'phase' IN ('running','reading') THEN interval '-5 seconds'
  WHEN ${alias}.purpose='scheduled' THEN interval '0 seconds'
  ELSE interval '15 seconds' END`;

export function providerMaxConcurrentRuns(provider: string, providers?: readonly ContentProvider[]): number | null {
  if (!isApifyProvider(provider, providers)) return null;
  const raw = process.env.KAIX_MAX_CONCURRENT_JOBS?.trim();
  const configured = raw && /^[+-]?\d+$/.test(raw) ? Number(raw) : NaN;
  return Number.isInteger(configured) ? Math.min(6, Math.max(1, configured)) : 2;
}

async function lockApifySlots(client: PoolClient, apifyProviderList: readonly string[]) {
  await client.query("SELECT pg_advisory_xact_lock(728419, 11)");
  await client.query(
    "SELECT provider FROM source_provider_budget WHERE provider = ANY($1::text[]) ORDER BY provider FOR UPDATE",
    [apifyProviderList],
  );
}

async function apifyCapacityFull(
  client: PoolClient,
  jobId: string,
  maxConcurrent: number,
  reading: boolean,
  apifyProviderList: readonly string[],
) {
  const { rows: [row] } = await client.query<{ full: boolean }>(
    reading
      ? `SELECT COUNT(*) >= $2 AS full ${activeApifyReadsSql("$3")} AND act.id<>$1`
      : `SELECT (SELECT COUNT(*) ${occupiedApifySlotsSql("$3")} AND act.id<>$1) >= $2
          OR (SELECT COUNT(*) ${pendingApifyReadsSql("$3")} AND act.id<>$1) >= $2 * 2 AS full`,
    [jobId, maxConcurrent, apifyProviderList],
  );
  return row.full;
}

function pruneCooldownHosts(hostCooldown?: Map<string, number>) {
  const cooledHosts: string[] = [];
  if (!hostCooldown) return cooledHosts;
  const nowMs = Date.now();
  for (const [host, until] of hostCooldown) {
    if (until <= nowMs) hostCooldown.delete(host);
    else cooledHosts.push(host);
  }
  return cooledHosts;
}

async function claimNextJob(
  pool: Pool,
  cooledHosts: string[],
  hostCooldown?: Map<string, number>,
  providers?: readonly ContentProvider[],
) {
  const apifyProviderList = listApifyProviderNames(providers);
  const kaixMaxConcurrent = providerMaxConcurrentRuns("kaix", providers) ?? 6;
  return transaction(pool, async (client) => {
    const candidate = (
      await client.query(
        `SELECT cs.id,head.id AS job_id,head.provider,head.provider_state FROM collection_source cs
        JOIN (
          SELECT DISTINCT ON (j.collection_source_id) j.collection_source_id,j.id,j.status,j.purpose,j.provider,j.provider_state,
            j.next_run_at,j.lease_until,j.created_at
          FROM source_collection_job j WHERE j.status IN ('queued','retrying','running')
          ORDER BY j.collection_source_id,
            (j.status='running' AND j.lease_until>NOW()) DESC,
            (j.status='running' OR j.provider_state->>'runId' IS NOT NULL
              OR COALESCE(j.provider_state->>'phase' IN ('starting','running','reading'),FALSE)) DESC,
            (j.next_run_at<=NOW() AND (j.status<>'running' OR j.lease_until<NOW())) DESC,
            ${dispatchOrder("j")},j.created_at,j.id
        ) head ON head.collection_source_id=cs.id AND head.next_run_at<=NOW() AND (head.status<>'running' OR head.lease_until<NOW())
        WHERE (cs.state='active' OR (cs.state IN ('paused','archived')
            AND COALESCE(head.provider_state->>'phase','') IN ('running','reading')
            AND head.provider_state->>'runId' IS NOT NULL))
          AND cs.delivery_mode='pull' AND (NOT cs.automatic_collection_blocked OR (
            COALESCE(head.provider_state->>'phase','') IN ('running','reading')
            AND head.provider_state->>'runId' IS NOT NULL))
          AND (cs.primary_provider<>'feed' OR (
            NOT (split_part(cs.target->>'url','/',3)=ANY($1::text[]))
            AND NOT EXISTS (
              SELECT 1 FROM source_collection_job j JOIN collection_source peer ON peer.id=j.collection_source_id
              WHERE j.provider='feed' AND j.status='running' AND j.lease_until>now() AND peer.id<>cs.id
                AND split_part(peer.target->>'url','/',3)=split_part(cs.target->>'url','/',3))
          ))
          AND (
            NOT (head.provider = ANY($3::text[]))
            OR (head.provider_state->>'phase'='reading' AND (SELECT COUNT(*) ${activeApifyReadsSql("$3")}) < $2)
            OR (COALESCE(head.provider_state->>'phase','') <> 'reading' AND (
              head.provider_state->>'runId' IS NOT NULL
              OR head.provider_state->>'phase' IN ('running','starting','unknown')
              OR ((SELECT COUNT(*) ${occupiedApifySlotsSql("$3")}) < $2 AND (SELECT COUNT(*) ${pendingApifyReadsSql("$3")}) < $2 * 2)
            ))
          )
        ORDER BY ${dispatchOrder("head")},head.created_at,cs.id FOR UPDATE OF cs SKIP LOCKED LIMIT 1`,
        [cooledHosts, kaixMaxConcurrent, apifyProviderList],
      )
    ).rows[0];
    if (!candidate) return null;
    const source = await lockSource(client, workerActor, candidate.id, false);
    const maxConcurrent = providerMaxConcurrentRuns(candidate.provider, providers);
    if (maxConcurrent !== null) {
      // Serialize both remote-start and local-recovery admission across workers.
      await lockApifySlots(client, apifyProviderList);
      const reading = candidate.provider_state.phase === "reading";
      if ((reading || (!candidate.provider_state.runId && !["running", "starting", "unknown"].includes(candidate.provider_state.phase))) &&
          await apifyCapacityFull(client, candidate.job_id, maxConcurrent, reading, apifyProviderList)) return null;
    }
    const job = (
      await client.query(
        `SELECT * FROM source_collection_job WHERE id=$1 AND next_run_at<=NOW()
         AND (status IN ('queued','retrying') OR status='running' AND lease_until<NOW()) FOR UPDATE`,
        [candidate.job_id],
      )
    ).rows[0];
    if (!job) return null;
    if (job.provider === "feed") {
      const host = new URL(source.target.url).hostname;
      if (hostCooldown && (hostCooldown.get(host) ?? 0) > Date.now()) return null;
      const { rows: [lock] } = await client.query(
        "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired",
        [`feed:${host}`],
      );
      if (!lock.acquired) return null;
      const busy = await client.query(
        `SELECT 1 FROM source_collection_job j JOIN collection_source cs ON cs.id=j.collection_source_id
        WHERE j.provider='feed' AND j.status='running' AND j.lease_until>now() AND cs.id<>$1
          AND split_part(cs.target->>'url','/',3)=$2 LIMIT 1`,
        [source.id, host],
      );
      if (busy.rowCount) return null;
    }
    const token = randomUUID();
    await client.query(
      "UPDATE source_collection_job SET status='running',lease_token=$2,lease_until=NOW()+make_interval(secs=>$3),attempts=attempts+1 WHERE id=$1",
      [job.id, token, jobLeaseSeconds],
    );
    return { source, job, token };
  });
}

async function admitJobDispatch(
  pool: Pool,
  job: QueryResultRow & {
    requested_by_user_id: string | null;
    requested_by_client_kind: string | null;
    provider: string;
    collection_source_id: string;
    page_size: number;
  },
  source: QueryResultRow,
  provider: ContentProvider,
  token: string,
  hooks: WorkerHooks = {},
  providers: readonly ContentProvider[] = [],
) {
  const refresh = Array.isArray(job.request_json.externalIds);
  const hydrate = job.operation === "hydrate";
  const stagedKaix = job.provider === "kaix" && !refresh && !hydrate && job.purpose === "collect" && job.max_pages > 1;
  const stage = stagedKaix ? kaixPageScope(source.target.type, job.page_size, job.request_json, job.checkpoint) : null;
  const resources = stage
    ? 1 + stage.maxRows
    : providerResourceReservation({
        provider: job.provider, targetType: source.target.type, pageSize: job.page_size,
        hydration: hydrate, refresh,
        includeComments: job.request_json.includeComments, maxCommentsPerPost: job.request_json.maxCommentsPerPost,
        requestResourceUpperBound: provider.capability.requestResourceUpperBound,
      });
  return transaction(pool, async (client) => {
    const currentSource = await lockSource(client, workerActor, source.id, false);
    if (currentSource.state !== "active" || currentSource.automatic_collection_blocked ||
        (job.purpose === "scheduled" && !currentSource.schedule.enabled)) {
      await client.query(
        `UPDATE source_collection_job SET status='cancelled',finished_at=now(),
          lease_token=NULL,lease_until=NULL,attempts=GREATEST(0, attempts-1),
          error=CASE WHEN $3 THEN 'Source paused or blocked before dispatch' ELSE error END
        WHERE id=$1 AND lease_token=$2`,
        [job.id, token, currentSource.state !== "active" || Boolean(currentSource.automatic_collection_blocked)],
      );
      return false;
    }
    const commentLimit = refresh
      ? undefined
      : requestedCommentLimit(job.provider, hydrate ? "post" : currentSource.target.type, job.page_size, job.request_json);
    if (!(await isViewerJobStillAuthorized(client, job, commentLimit))) {
      await client.query(
        `UPDATE source_collection_job SET status='cancelled',finished_at=now(),
          lease_token=NULL,lease_until=NULL,error='Collection policy revoked before dispatch'
        WHERE id=$1 AND lease_token=$2`,
        [job.id, token],
      );
      return false;
    }
    for (const postId of [...(stage?.batchIds ?? [])].sort()) {
      if (!(await tryReserveHydrationPost(client, postId, { jobId: job.id, stagedCreatedAt: job.created_at }))) {
        await client.query(
          `UPDATE source_collection_job SET status='queued',next_run_at=NOW()+interval '5 seconds',
             lease_token=NULL,lease_until=NULL,attempts=GREATEST(0, attempts-1),error='Waiting for comment hydration'
           WHERE id=$1 AND lease_token=$2`, [job.id, token],
        );
        return false;
      }
    }
    const socialProvider = listBudgetedSocialProviders(providers).includes(job.provider);
    if (socialProvider) await lockSocialDispatchBudget(client);
    const maxConcurrent = providerMaxConcurrentRuns(job.provider, providers);
    if (maxConcurrent === null) {
      await client.query("SELECT 1 FROM source_provider_budget WHERE provider=$1 FOR UPDATE", [job.provider]);
    } else {
      const apifyProviderList = listApifyProviderNames(providers);
      await lockApifySlots(client, apifyProviderList);
      if (await apifyCapacityFull(client, job.id, maxConcurrent, false, apifyProviderList)) {
        await client.query(
          `UPDATE source_collection_job
           SET status='queued', next_run_at=NOW() + interval '15 seconds',
               lease_token=NULL, lease_until=NULL,
               attempts=GREATEST(0, attempts-1),
               error='Waiting for provider concurrency slot'
           WHERE id=$1 AND lease_token=$2`,
          [job.id, token],
        );
        return false;
      }
    }
    if (job.request_json.autoMonitorId) {
      if (await cancelHydrationOutsideBudget(client, job.id, token, resources)) return false;
    } else if (socialProvider && await deferSocialCollectionOutsideBudget(client, job.id, token, resources)) {
      return false;
    }
    const deferred = await client.query(
      `UPDATE source_collection_job SET status='queued',next_run_at=ready.at,lease_token=NULL,lease_until=NULL,
        attempts=attempts-1,error='Waiting for provider budget'
       FROM (SELECT provider_ready_at($3,$4) AS at) ready
       WHERE id=$1 AND lease_token=$2 AND ready.at>now()`,
      [job.id, token, job.provider, resources],
    );
    if (deferred.rowCount) return false;
    // This hook debits monitor/viewer usage and advances due times. Run it only
    // after system/provider budgets admit dispatch, in the same transaction.
    let monitorAuthorized = Boolean(job.provider_state?.monitorAuthorized);
    if (job.purpose === "scheduled" && !monitorAuthorized && hooks.authorizeScheduledSourceDispatch) {
      const auth = await hooks.authorizeScheduledSourceDispatch(client, {
        sourceId: source.id,
        provider: job.provider,
        resources,
      });
      if (!auth.admitted) {
        if (auth.deferUntilIso) {
          await client.query(
            `UPDATE source_collection_job SET status='queued',next_run_at=$3,lease_token=NULL,lease_until=NULL,
              attempts=GREATEST(0, attempts-1),error=$4
            WHERE id=$1 AND lease_token=$2`,
            [job.id, token, auth.deferUntilIso, auth.deferReason ?? "Waiting for monitor daily budget"],
          );
        } else {
          await client.query(
            `UPDATE source_collection_job SET status='cancelled',finished_at=now(),lease_token=NULL,lease_until=NULL,
              attempts=GREATEST(0, attempts-1),error=$3
            WHERE id=$1 AND lease_token=$2`,
            [job.id, token, auth.deferReason ?? "Monitor entitlement revoked before dispatch"],
          );
        }
        return false;
      }
      monitorAuthorized = true;
    }
    const completedRuns = Array.isArray(job.provider_state?.completedRuns) ? job.provider_state.completedRuns : [];
    const startingState = { phase: "starting", ...(isApifyProvider(job.provider, providers) ? { dispatchId: randomUUID() } : {}),
      ...(monitorAuthorized ? { monitorAuthorized } : {}), ...(completedRuns.length ? { completedRuns } : {}) };
    const updated = await client.query(
      `UPDATE source_collection_job SET provider_state=$4,error=NULL,
        request_count=request_count+1,page_request_attempts=page_request_attempts+1,lease_until=NOW()+make_interval(secs=>$3)
       WHERE id=$1 AND lease_token=$2 AND status='running' RETURNING id`,
      [job.id, token, jobLeaseSeconds, startingState],
    );
    if (!updated.rowCount) fail(409, "Collection lease lost");
    await client.query(
      `INSERT INTO source_provider_usage(provider,day,requests,resources_reserved)
       VALUES($1,(NOW() AT TIME ZONE 'UTC')::date,1,$2)
       ON CONFLICT(provider,day) DO UPDATE SET requests=source_provider_usage.requests+1,
         resources_reserved=source_provider_usage.resources_reserved+EXCLUDED.resources_reserved`,
      [job.provider, resources],
    );
    await client.query("UPDATE source_provider_budget SET last_request_at=NOW() WHERE provider=$1", [job.provider]);
    await recordUserExecutedRequest(client, job.id, job.provider);
    return startingState;
  });
}

function computeNextScheduleInterval(
  job: QueryResultRow,
  schedule: { cadenceSeconds?: number; intervalSeconds?: number },
  page: CollectedPage,
  addedCount: number,
) {
  const cadence = schedule.cadenceSeconds ?? 3600;
  const previous = schedule.intervalSeconds ?? cadence;
  if (page.warning || job.provider === "newsnow") return cadence;
  if (!page.exhausted) return job.provider === "feed" ? cadence : Math.max(120, Math.floor(previous / 2));
  if (page.notModified || job.records_inserted + addedCount === 0) {
    return Math.min(Math.max(cadence, 14400), Math.ceil(previous * 1.25));
  }
  return cadence;
}

function resolveCommittedBatchVisibility(rawProjectVis: unknown, projectId: unknown): "private" | "shared" | undefined {
  if (rawProjectVis === "private" || rawProjectVis === "shared") return rawProjectVis;
  return typeof projectId === "string" ? "private" : undefined;
}

function capsPrimaryItems(job: QueryResultRow, providers: readonly ContentProvider[]) {
  return job.purpose === "collect" && job.operation !== "hydrate" &&
    !Array.isArray(job.request_json?.externalIds) && providerCapsPrimaryTargets(job.provider, providers);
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
        workerData: job, timeoutMs: 10_000, memoryMb: 256, preAdmitted: true,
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
  onBatchCommitted?: BatchCommittedHook,
) {
  const finishingSource = await lockSource(client, workerActor, source.id, false);
  const current = (
    await client.query(
      "SELECT * FROM source_collection_job WHERE id=$1 AND lease_token=$2 AND status='running' AND lease_until>NOW() FOR UPDATE",
      [job.id, token],
    )
  ).rows[0];
  if (!current) fail(409, "Collection lease lost");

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
  let added = 0;
  let updated = 0;
  const contentIds: string[] = [];
  for (const batch of batches) {
    const part = await commitContentBatch(client, sourceMeta, batch, committedAt);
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
  const primaryAccepted = acceptedItems.filter((item) => item.kind === source.content_kind).length;
  const accounting = mergeJobAccounting(current.result_summary, {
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
  const reachedTargetLimit = capsPrimary
    ? totalJobPrimaryAccepted >= targetLimit
    : job.records_processed + acceptedItems.length >= targetLimit;
  const nextPage =
    !runFailure && finishingSource.state === "active" &&
    job.provider !== "feed" &&
    page.nextCheckpoint !== null &&
    job.pages_committed + 1 < job.max_pages &&
    (scheduled
      ? Boolean(finishingSource.schedule.enabled)
      : job.purpose === "collect" && (page.continueAfterLimit || !reachedTargetLimit));

  const stopReason = runFailure
    ? "failed"
    : nextPage
      ? "in_progress_page"
      : (job.purpose === "collect" && reachedTargetLimit && !page.continueAfterLimit)
        ? "limit_reached"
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

  const summary = {
    ...(runFailure || page.warning ? { warning: runFailure ?? page.warning ?? undefined } : {}),
    ...(page.creditsUsed !== undefined ? { creditsUsed: page.creditsUsed } : {}),
    stopReason,
    accounting,
  };
  await client.query(
    `UPDATE source_collection_job SET status=CASE WHEN $12::text IS NOT NULL THEN 'failed' WHEN $9 THEN 'queued' ELSE 'succeeded' END,
      error=$12::text,
      provider_state=CASE WHEN $9 AND $11::jsonb IS NOT NULL THEN jsonb_build_object(
          'completedRuns',COALESCE(provider_state->'completedRuns','[]'::jsonb)||jsonb_build_array(
            (provider_state-'completedRuns'-'readRetries'-'kaixProgress')||$11::jsonb||'{"phase":"committed"}'::jsonb))
        WHEN $9 THEN '{}' ELSE (provider_state-'readRetries'-'kaixProgress')||COALESCE($11::jsonb,'{}'::jsonb)||'{"phase":"committed"}' END,
      provider_run_id=CASE WHEN $9 THEN NULL ELSE provider_run_id END,
      page_request_attempts=CASE WHEN $9 THEN 0 ELSE page_request_attempts END,
      checkpoint=$3,pages_committed=pages_committed+1,records_processed=records_processed+$4,
      records_inserted=records_inserted+$5,records_updated=records_updated+$6,result_summary=$8,
      coverage='partial',exhausted=$7,finished_at=CASE WHEN NOT $9 THEN now() END,
      lease_token=NULL,lease_until=NULL,next_run_at=now(),
      request_duration_ms=request_duration_ms+$10 WHERE id=$1 AND lease_token=$2`,
    [job.id, token, page.nextCheckpoint, acceptedItems.length, counts.added, counts.updated, page.exhausted, summary, nextPage, elapsedMs,
      committedState ? JSON.stringify(committedState) : null, runFailure],
  );
  const interval = computeNextScheduleInterval(job, finishingSource.schedule, page, counts.added);
  const advanceCursor = scheduled && job.operation !== "hydrate" &&
    (page.exhausted || (job.provider === "feed" && page.items.length > 0));
  const updateSchedule = scheduled && !nextPage && finishingSource.schedule.enabled && finishingSource.state === "active";
  await client.query(
    `UPDATE collection_source SET last_checked_at=now(),coverage='partial',
      last_success_at=CASE WHEN $4 OR $13::text IS NOT NULL THEN last_success_at ELSE now() END,
      incremental_to=CASE WHEN $3 THEN GREATEST(incremental_to,$2) ELSE incremental_to END,
      next_due_at=CASE WHEN $5 THEN now()+make_interval(secs => $6) ELSE next_due_at END,
      schedule=CASE WHEN $5 THEN schedule||jsonb_build_object('intervalSeconds',$6::int) ELSE schedule END,
      http_etag=COALESCE($7::text,http_etag),
      http_last_modified=COALESCE($8::text,http_last_modified),
      health=COALESCE(health,'{}'::jsonb)||jsonb_build_object(
        'consecutiveFailures',CASE WHEN $13::text IS NULL THEN 0 ELSE COALESCE((health->>'consecutiveFailures')::int,0)+1 END,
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
      page.runChunk ? runProcessed : page.items.length, page.runChunk ? runInserted : counts.added, runFailure,
    ],
  );
  return counts.added + counts.updated > 0;
}

function isTransientCollectionError(error: unknown) {
  if (error instanceof ContentProviderError) return error.retryable;
  return error instanceof TypeError || (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"));
}

function findFallbackProvider(
  providers: ContentProvider[],
  job: QueryResultRow,
  failedSource: QueryResultRow,
  phase: string,
  hasRunId: boolean,
  httpStatus: number | undefined,
) {
  if (
    job.purpose !== "scheduled" ||
    failedSource.state !== "active" ||
    !failedSource.schedule.enabled ||
    job.provider !== failedSource.primary_provider ||
    job.pages_committed !== 0 ||
    phase !== "starting" ||
    hasRunId ||
    httpStatus !== 429
  ) {
    return undefined;
  }
  return providers.find(
    ({ capability }) =>
      capability.enabled &&
      capability.provider === failedSource.fallback_provider &&
      capability.platform === failedSource.platform,
  );
}

export function classifyJobFailure(
  providers: ContentProvider[],
  job: QueryResultRow,
  failedSource: QueryResultRow,
  provider: ContentProvider | undefined,
  phase: string,
  hasRunId: boolean,
  error: unknown,
) {
  const providerError = error instanceof ContentProviderError ? error : undefined;
  const httpStatus = providerError?.httpStatus;
  const transient = isTransientCollectionError(error);
  const confirmedCapacity = httpStatus === 402 && providerError?.startOutcome?.confirmedPreStartRejection === true;
  const rejected = httpStatus === 402
    ? confirmedCapacity || providerError?.startOutcome?.outcomeUnknown === false
    : httpStatus !== undefined && httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408;
  const uncharged = rejected || (job.provider === "scrapebadger" && (httpStatus ?? 0) >= 500);
  const paidStart = (provider?.capability.automaticRequestReplay === false || isApifyProvider(job.provider, providers)) &&
    phase === "starting" && !hasRunId;
  const unknown = phase === "unknown" || (paidStart && !uncharged);
  const retryRejectedCapacity = !unknown && phase === "starting" && !hasRunId &&
    confirmedCapacity && transient && job.page_request_attempts < 6;
  const retryStart = !unknown && !hasRunId && (retryRejectedCapacity ||
    (httpStatus !== 402 && provider?.capability.automaticRequestReplay !== false && transient && job.page_request_attempts < 3));
  const canRetryRead = !unknown && hasRunId && (phase === "running" || phase === "reading") &&
    httpStatus !== 402 && (transient || httpStatus === 429 || (httpStatus ?? 0) >= 500);
  const readRetries = Number(job.provider_state?.readRetries ?? 0);
  const readRetryExhausted = canRetryRead && readRetries >= maxReadRetries;
  const retryRead = canRetryRead && !readRetryExhausted;
  const fallback = findFallbackProvider(providers, job, failedSource, phase, hasRunId, httpStatus);
  return { retryStart, retryRejectedCapacity, retryRead, readRetryExhausted, fallback, unknown };
}

async function handleJobError(
  client: PoolClient,
  providers: ContentProvider[],
  job: QueryResultRow,
  source: QueryResultRow,
  provider: ContentProvider | undefined,
  token: string,
  error: unknown,
  elapsedMs: number,
  signal?: AbortSignal,
) {
  const failedSource = await lockSource(client, workerActor, source.id, false);
  const current = (
    await client.query("SELECT provider_state FROM source_collection_job WHERE id=$1 AND lease_token=$2 AND status='running' AND lease_until>NOW() FOR UPDATE", [
      job.id, token,
    ])
  ).rows[0];
  if (!current) return;
  const state = current.provider_state;
  const phase = state.phase as string;
  const hasRunId = Boolean(state.runId);
  // A shutdown cannot turn an unresolved paid POST into a fresh attempt.
  if (signal?.aborted && phase !== "unknown" &&
      !(phase === "starting" && !hasRunId &&
        (provider?.capability.automaticRequestReplay === false || isApifyProvider(job.provider, providers)))) {
    await client.query(
      "UPDATE source_collection_job SET status='queued',next_run_at=NOW(),lease_token=NULL,lease_until=NULL,error=NULL WHERE id=$1 AND lease_token=$2",
      [job.id, token],
    );
    return;
  }
  const plan = classifyJobFailure(providers, { ...job, provider_state: state }, failedSource, provider, phase, hasRunId, error);
  if (plan.retryStart || plan.retryRead) {
    const retryAfter = plan.retryRejectedCapacity
      ? Math.min(175, 25 * 2 ** (job.page_request_attempts - 1)) + Math.random() * 5
      : error instanceof ContentProviderError ? error.retryAfterSeconds : 30;
    const retryState = plan.retryRead
      ? { ...state, readRetries: Number(state.readRetries ?? 0) + 1 }
      : { ...(Array.isArray(state.completedRuns) && state.completedRuns.length ? { completedRuns: state.completedRuns } : {}),
          ...(plan.retryRejectedCapacity && state.monitorAuthorized === true ? { monitorAuthorized: true } : {}) };
    await client.query(
      `UPDATE source_collection_job SET status='retrying',provider_state=$4,next_run_at=now()+make_interval(secs => $3),
        lease_token=NULL,lease_until=NULL,request_duration_ms=request_duration_ms+$5 WHERE id=$1 AND lease_token=$2`,
      [job.id, token, retryAfter, retryState, elapsedMs],
    );
    return;
  }
  if (plan.fallback) {
    await client.query(
      `UPDATE source_collection_job SET provider=$3,status='queued',provider_state='{}',provider_run_id=NULL,
        page_request_attempts=0,lease_token=NULL,lease_until=NULL,next_run_at=now(),error=NULL,
        request_duration_ms=request_duration_ms+$4 WHERE id=$1 AND lease_token=$2`,
      [job.id, token, plan.fallback.capability.provider, elapsedMs],
    );
    return;
  }
  const errorMessage = error instanceof Error ? error.message : "Collection failed";
  const nextPhase = plan.unknown ? "unknown" : plan.readRetryExhausted ? "reading"
    : phase === "running" || phase === "reading" ? phase : "failed";
  await client.query(
    `UPDATE source_collection_job SET status='failed',error=$3,provider_state=provider_state||$4::jsonb,
      finished_at=NOW(),lease_token=NULL,lease_until=NULL,request_duration_ms=request_duration_ms+$5
     WHERE id=$1 AND lease_token=$2`,
    [job.id, token, errorMessage, JSON.stringify({ phase: nextPhase }), elapsedMs],
  );
  await client.query(
    `UPDATE collection_source SET
      automatic_collection_blocked=CASE WHEN $4 THEN TRUE ELSE automatic_collection_blocked END,
      health=COALESCE(health,'{}'::jsonb)||jsonb_build_object(
        'consecutiveFailures',COALESCE((health->>'consecutiveFailures')::int,0)+1,
        'lastError',$2::text,'lastStatus','failed','lastDurationMs',$3::double precision,
        'totalRuns',COALESCE((health->>'totalRuns')::int,0)+1
      ) WHERE id=$1`,
    [source.id, errorMessage, elapsedMs, plan.unknown],
  );
}

async function fetchProviderPage(
  pool: Pool,
  job: QueryResultRow,
  source: QueryResultRow,
  provider: ContentProvider,
  saveState: (state: JsonValue) => Promise<void>,
  providers: readonly ContentProvider[],
  signal?: AbortSignal,
) {
  const collectionSource = {
    ...sourceFromRow(source),
    primaryProvider: job.provider,
    fetchPolicy: source.fetch_policy ?? {},
  };
  const hints = job.request_json?.queryHints;
  if (hints && typeof hints === "object" && !Array.isArray(hints) && collectionSource.target.type !== "post" && collectionSource.target.type !== "feed") {
    collectionSource.target = { ...collectionSource.target, ...hints };
  }
  const externalIds = job.request_json.externalIds;
  if (job.operation === "hydrate" && !externalIds) {
    collectionSource.target = { type: "post", postId: job.request_json.postId };
    collectionSource.contentKind = "comment";
  }
  if (externalIds && !provider.refreshIds) fail(422, "Provider does not support ID refresh");
  const checkpoint =
    job.provider === "feed"
      ? ((
          await pool.query(
            "SELECT checkpoint FROM source_collection_job WHERE collection_source_id=$1 AND provider='feed' AND status='succeeded' ORDER BY created_at DESC LIMIT 1",
            [source.id],
          )
        ).rows[0]?.checkpoint ?? null)
      : job.checkpoint;
  return externalIds
    ? provider.refreshIds!({ source: collectionSource, externalIds, signal })
    : provider.collectPage({
        source: collectionSource,
        from: job.from_at.toISOString(),
        to: job.to_at.toISOString(),
        limit: job.page_size,
        maxPages: job.max_pages,
        checkpoint,
        deferDataset: providerUsesDeferredDataset(job.provider, providers),
        singleRun: job.provider === "kaix" && (job.purpose !== "collect" || job.max_pages === 1),
        httpEtag: source.http_etag ?? null,
        httpLastModified: source.http_last_modified ?? null,
        signal,
        includeComments: job.request_json.includeComments,
        commentSort: job.operation === "hydrate" ? "top" : undefined,
        maxCommentsPerPost: job.request_json.maxCommentsPerPost,
        execution: { state: job.provider_state, saveState },
      });
}

function assertProviderReadyForJob(
  job: QueryResultRow,
  provider: ContentProvider | undefined,
  providers: readonly ContentProvider[],
): asserts provider is ContentProvider {
  if (!provider?.capability.enabled) fail(422, "Provider is disabled");
  const phase = job.provider_state.phase;
  const maxAttempts = providerMaxConcurrentRuns(provider.capability.provider, providers) !== null ? 6 : 3;
  if (job.page_request_attempts >= maxAttempts && phase !== "running" && phase !== "reading") {
    fail(409, "Page request attempt limit reached");
  }
  if (phase === "unknown" || (phase === "starting" && !job.provider_state.runId && provider.capability.automaticRequestReplay === false)) {
    fail(409, "Unresolved paid request; inspect provider console");
  }
}

export type WorkerHooks = {
  // Runs in the content transaction: a failed project attachment rolls back the page.
  onProjectBatchCommitted?: BatchCommittedHook;
  // Runs in the admission transaction for scheduled jobs before charging upstream.
  authorizeScheduledSourceDispatch?: (
    client: PoolClient,
    info: { sourceId: string; provider: string; resources: number },
  ) => Promise<{ admitted: boolean; deferReason?: string; deferUntilIso?: string }>;
  // Runs after commit: failures must never replay an already charged collection.
  onSourceContentCommitted?: (sourceId: string, result: { changed: boolean; hydration: boolean }) => void | Promise<void>;
  cpuExecutor?: CpuExecutor;
};

export async function workOnce(
  pool: Pool,
  providers: ContentProvider[],
  signal?: AbortSignal,
  hostCooldown?: Map<string, number>,
  hooks: WorkerHooks = {},
) {
  if (signal?.aborted) return false;
  const claim = await claimNextJob(pool, pruneCooldownHosts(hostCooldown), hostCooldown, providers);
  if (!claim) return false;
  const { source, job, token } = claim;
  const provider = providers.find((item) => item.capability.provider === job.provider && item.capability.platform === source.platform);
  const saveState = async (state: JsonValue) =>
    transaction(pool, async (client) => {
      await lockSource(client, workerActor, source.id, false);
      const nextState = state && typeof state === "object" && !Array.isArray(state)
        ? { ...job.provider_state, ...state }
        : state;
      const updated = await client.query(
        "UPDATE source_collection_job SET provider_state=$3,provider_run_id=$3::jsonb->>'runId',lease_until=NOW()+make_interval(secs=>$4) WHERE id=$1 AND lease_token=$2 AND status='running' AND lease_until>NOW() RETURNING id",
        [job.id, token, nextState, jobLeaseSeconds],
      );
      if (!updated.rowCount) fail(409, "Collection lease lost");
      job.provider_state = nextState;
    });
  let elapsedMs = 0;
  const feedHost = job.provider === "feed" ? new URL(source.target.url).hostname : null;
  try {
    assertProviderReadyForJob(job, provider, providers);
    const phase = job.provider_state.phase;
    if (!job.provider_state.runId && (!phase || (phase === "starting" && provider.capability.automaticRequestReplay !== false))) {
      const startingState = await admitJobDispatch(pool, job as Parameters<typeof admitJobDispatch>[1], source, provider, token, hooks, providers);
      if (!startingState) return true;
      job.provider_state = startingState;
      job.page_request_attempts++;
    }
    const reqStart = performance.now();
    if (feedHost && hostCooldown) hostCooldown.set(feedHost, Date.now() + hostCooldownMs);
    let page: CollectedPage;
    const dispatchId = phase !== "running" && phase !== "reading" ? job.provider_state.dispatchId : undefined;
    try {
      page = await fetchProviderPage(pool, job, source, provider, saveState, providers, signal);
    } finally {
      if (dispatchId) {
        await pool.query(
          `UPDATE source_collection_job SET provider_state=provider_state||'{"dispatchSettled":true}'::jsonb
           WHERE id=$1 AND provider_state->>'dispatchId'=$2 AND provider_state->>'phase' IN ('starting','unknown')`,
          [job.id, dispatchId],
        );
      }
      elapsedMs = Math.max(0, Math.round((performance.now() - reqStart) * 10) / 10);
      if (feedHost && hostCooldown) hostCooldown.set(feedHost, Date.now() + hostCooldownMs);
    }
    if (page.pending) {
      await pool.query(
        "UPDATE source_collection_job SET status='queued',next_run_at=NOW()+interval '2 seconds',lease_token=NULL,lease_until=NULL,request_duration_ms=request_duration_ms+$3 WHERE id=$1 AND lease_token=$2 AND lease_until>NOW()",
        [job.id, token, elapsedMs],
      );
      return true;
    }
    const executor = hooks.cpuExecutor ?? createCpuExecutor({ concurrency: 1, maxQueued: 2 });
    const leaseController = new AbortController();
    let renewal: Promise<void> | undefined;
    const renew = () => pool.query(
      `UPDATE source_collection_job SET lease_until=clock_timestamp()+make_interval(secs=>$3)
       WHERE id=$1 AND lease_token=$2 AND status='running' AND lease_until>clock_timestamp() RETURNING id`,
      [job.id, token, jobLeaseSeconds],
    ).then((result) => { if (!result.rowCount) leaseController.abort(); });
    await renew();
    if (leaseController.signal.aborted) fail(409, "Collection lease lost");
    const heartbeat = setInterval(() => {
      if (!renewal) renewal = renew().catch(() => {}).finally(() => { renewal = undefined; });
    }, 15_000);
    heartbeat.unref();
    let dirty: boolean | undefined;
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const acceptedItems = capsPrimaryItems(job, providers) ? (await selectCappedItems(pool, job, source, page)).acceptedItems : page.items;
        const prepared = await preparePage(executor, { items: page.items, acceptedItems, rawCapture: page.rawCapture }, leaseController.signal);
        if (leaseController.signal.aborted) fail(409, "Collection lease lost");
        try {
          dirty = await transaction(pool, (client) => commitCollectedPage(client, job, source, provider, token, page,
            prepared.batches, acceptedItems, prepared.raw, elapsedMs, providers, hooks.onProjectBatchCommitted));
          break;
        } catch (error) {
          if (!(error instanceof CollectionSelectionChanged) || attempt === 2 || signal?.aborted) throw error;
        }
      }
    } finally {
      clearInterval(heartbeat);
      await renewal;
      if (!hooks.cpuExecutor) await executor.stop();
    }
    if (dirty === undefined) fail(409, "Collection membership changed during preparation");
    const onSourceContentCommitted = hooks.onSourceContentCommitted;
    if (onSourceContentCommitted && (dirty || source.target.type === "community")) {
      await Promise.resolve().then(() => onSourceContentCommitted(source.id, {
        changed: dirty,
        // Explicit staged hydration owns comment fetching for this job.
        hydration: job.operation === "hydrate" ||
          (job.provider === "kaix" && job.purpose === "collect" && job.max_pages > 1 && job.request_json.includeComments === true),
      })).catch(() => {});
    }
  } catch (error) {
    await transaction(pool, (client) => handleJobError(client, providers, job, source, provider, token, error, elapsedMs, signal));
  }
  return true;
}

async function computeIdleWaitMs(pool: Pool): Promise<number> {
  const { rows } = await pool.query<{ wait_ms: number | null }>(
    `SELECT LEAST(
       (SELECT EXTRACT(EPOCH FROM (MIN(next_run_at) - now())) * 1000
        FROM source_collection_job WHERE status IN ('queued','retrying')),
       (SELECT EXTRACT(EPOCH FROM (MIN(next_due_at) - now())) * 1000
        FROM collection_source
        WHERE state='active' AND delivery_mode='pull' AND NOT automatic_collection_blocked
          AND schedule @> '{"enabled":true}')
     )::double precision AS wait_ms`,
  );
  const raw = rows[0]?.wait_ms;
  if (raw === null || raw === undefined || !Number.isFinite(raw)) return maxIdleWaitMs;
  if (raw <= 0) return 5_000;
  return Math.min(maxIdleWaitMs, Math.max(500, Math.ceil(raw)));
}

export function startWorker(pool: Pool, providers: ContentProvider[], onError?: (error: unknown) => void, hooks: WorkerHooks = {}) {
  const controller = new AbortController();
  const executor = hooks.cpuExecutor ?? createCpuExecutor({ concurrency: 1, maxQueued: 2 });
  const workerHooks = { ...hooks, cpuExecutor: executor };
  const startedAt = new Date();
  const hostCooldown = new Map<string, number>();
  const concurrency = Math.min(12, Math.max(1, Number(process.env.WORKER_CONCURRENCY ?? 6) || 6));
  const waiters = new Set<() => void>();
  const wakeAll = () => {
    for (const resolve of [...waiters]) {
      waiters.delete(resolve);
      resolve();
    }
  };
  const waitForWake = (ms: number) =>
    new Promise<void>((resolve) => {
      if (controller.signal.aborted) {
        resolve();
        return;
      }
      let timer: ReturnType<typeof setTimeout> | null = null;
      const done = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        waiters.delete(done);
        controller.signal.removeEventListener("abort", done);
        resolve();
      };
      waiters.add(done);
      controller.signal.addEventListener("abort", done, { once: true });
      timer = setTimeout(done, ms);
      timer.unref();
    });

  const connStr = (pool as { options?: { connectionString?: string } }).options?.connectionString ?? process.env.DATABASE_URL;
  const notifier = createPgNotifier(connStr, "collection_jobs_ready", wakeAll, onError);

  const heartbeat = (state: "active" | "stopped") =>
    pool.query(
      `INSERT INTO source_worker_heartbeat(id,started_at,last_heartbeat_at,state)
       VALUES('unified-collection',$1,now(),$2)
       ON CONFLICT (id) DO UPDATE SET started_at=EXCLUDED.started_at,last_heartbeat_at=EXCLUDED.last_heartbeat_at,state=EXCLUDED.state
       WHERE source_worker_heartbeat.started_at<=EXCLUDED.started_at`,
      [startedAt, state],
    ).catch((error) => onError?.(error));

  const cleanupOldJobs = () =>
    pool.query(
      `WITH ranked AS (
         SELECT id,status,finished_at,created_at,
           ROW_NUMBER() OVER (PARTITION BY collection_source_id ORDER BY finished_at DESC NULLS LAST,created_at DESC) AS rn
         FROM source_collection_job
       )
       DELETE FROM source_collection_job j USING ranked r
       WHERE j.id=r.id AND r.rn>5 AND r.status IN ('succeeded','failed','cancelled')
         AND COALESCE(r.finished_at,r.created_at)<now()-interval '14 days'
         AND j.request_key IS NULL AND j.ingest_key IS NULL
         AND COALESCE(j.provider_state->>'phase','') NOT IN ('starting','unknown','resolved','running','reading')
         AND j.provider_run_id IS NULL AND j.provider_state->>'runId' IS NULL
         AND COALESCE(j.provider_state->'completedRuns','[]'::jsonb)='[]'::jsonb
         AND NOT EXISTS (
           SELECT 1 FROM source_collection_job child
           WHERE child.parent_job_id=j.id OR child.fallback_of_job_id=j.id
         )`,
    ).catch((error) => onError?.(error));

  let cleanupAt = 0;
  const reportLiveness = async () => {
    while (!controller.signal.aborted) {
      await heartbeat("active");
      if (Date.now() >= cleanupAt) {
        cleanupAt = Date.now() + cleanupIntervalMs;
        await cleanupOldJobs();
      }
      await sleep(30000, undefined, { signal: controller.signal }).catch(() => {});
    }
  };

  const run = async (leader: boolean) => {
    let scanAt = 0;
    while (!controller.signal.aborted) {
      if (leader && Date.now() >= scanAt) {
        scanAt = Date.now() + 5000;
        const scheduled = await scheduleDueSourcesOnce(pool, providers).catch((error) => {
          onError?.(error);
          return { enqueuedCount: 0 };
        });
        if (scheduled.enqueuedCount > 0) wakeAll();
      }
      const worked = await workOnce(pool, providers, controller.signal, hostCooldown, workerHooks).catch((error) => {
        onError?.(error);
        return false;
      });
      if (!worked) {
        const waitMs = leader ? await computeIdleWaitMs(pool).catch(() => maxIdleWaitMs) : maxIdleWaitMs;
        await waitForWake(waitMs);
      }
    }
  };

  const active = Promise.all([reportLiveness(), run(true), ...Array.from({ length: concurrency - 1 }, () => run(false))]);
  return {
    stop: async () => {
      controller.abort();
      wakeAll();
      await notifier.close();
      await active;
      if (!hooks.cpuExecutor) await executor.stop();
      await heartbeat("stopped");
    },
  };
}


export async function readCollectionWorkerHealth(pool: Pool) {
  const { rows: [worker] } = await pool.query<{ state: string; lastHeartbeatAt: Date; heartbeatFresh: boolean }>(
    `SELECT state, last_heartbeat_at AS "lastHeartbeatAt",
       last_heartbeat_at > now() - interval '90 seconds' AS "heartbeatFresh"
     FROM source_worker_heartbeat WHERE id='unified-collection'`,
  );
  return worker ?? null;
}
