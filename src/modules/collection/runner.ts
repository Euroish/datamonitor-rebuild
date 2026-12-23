import type { Pool, PoolClient, QueryResultRow } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { JsonValue } from "../../../packages/contracts/src/common";
import { ContentProviderError, FeedFormatError, type ContentProvider } from "../../connectors/shared/content-provider.interface";
import { fail } from "../../shared/errors";
import { listConnectorsByCredentialVendor, providerCredentialVendor, isApifyProvider, providerUsesDeferredDataset } from "./provider-registry";
import { lockSource, sourceFromRow } from "./sql";

const workerActor = { allowedSourceIds: null } as Actor;
const maxReadRetries = 12;
const twitterCapacityAttempts = 15;
export const jobLeaseSeconds = 180; // Supported 120s provider timeout plus local work.

export function retryDelaySeconds(attempt: number, retryAfter = 0, random = Math.random(), extended = false) {
  const cap = extended ? 900 : 300;
  const backoff = Math.min(cap, 5 * 2 ** Math.min(8, Math.max(0, attempt - 1)));
  const delay = Math.max(backoff, retryAfter) + random * backoff / 2;
  return Math.ceil(extended ? Math.max(retryAfter, Math.min(cap, delay)) : delay);
}

function isTransientCollectionError(error: unknown) {
  if (error instanceof ContentProviderError) return error.retryable;
  const pgCode = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code) : "";
  if (pgCode === "40P01" || pgCode === "40001" || pgCode === "55P03") return true;
  return error instanceof TypeError || (error instanceof Error && (
    error.name === "TimeoutError" ||
    error.name === "AbortError" ||
    /timeout exceeded when trying to connect|deadlock detected|canceling statement due to lock timeout|could not serialize access/i.test(error.message)
  ));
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
      !providerCredentialVendor(capability.provider, providers) &&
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
  // PostgreSQL aborted the local transaction. Only an already identified
  // dataset may resume at its last committed offset after a statement timeout.
  const transient = isTransientCollectionError(error) || (hasRunId && phase === "reading" &&
    error instanceof Error && "code" in error && error.code === "57014" && /statement timeout/i.test(error.message));
  const confirmedCapacity = providerError?.startOutcome?.confirmedPreStartRejection === true &&
    (httpStatus === 402 || (!isApifyProvider(job.provider, providers) && (httpStatus === 429 || httpStatus === 502 || httpStatus === 503)));
  const rejected = httpStatus === 402
    ? confirmedCapacity || providerError?.startOutcome?.outcomeUnknown === false
    : confirmedCapacity || (httpStatus !== undefined && httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408);
  const uncharged = rejected && providerError?.startOutcome?.outcomeUnknown !== true;
  const paidStart = (provider?.capability.automaticRequestReplay === false || isApifyProvider(job.provider, providers) ||
    (!provider && providerCredentialVendor(job.provider, providers) !== null)) &&
    phase === "starting" && !hasRunId;
  const unknown = phase === "unknown" || (paidStart && !uncharged);
  const extendedBackoff = job.provider === "twitterapis" && (httpStatus === 429 || httpStatus === 503);
  const retryRejectedCapacity = !unknown && phase === "starting" && !hasRunId &&
    confirmedCapacity && transient && job.page_request_attempts < (extendedBackoff ? twitterCapacityAttempts : 6);
  const preStartTransient = !unknown && !phase && !hasRunId && transient && Number(job.attempts ?? 0) < 5;
  const retryStart = !unknown && !hasRunId && (preStartTransient || retryRejectedCapacity ||
    (phase === "starting" && httpStatus !== 402 && provider?.capability.automaticRequestReplay !== false && transient && job.page_request_attempts < 3));
  const canRetryRead = !unknown && hasRunId && (phase === "running" || phase === "reading") &&
    httpStatus !== 402 && (transient || httpStatus === 429 || (httpStatus ?? 0) >= 500);
  const readRetries = Number(job.provider_state?.readRetries ?? 0);
  const retryRead = canRetryRead && readRetries < maxReadRetries;
  const fallback = unknown ? undefined : findFallbackProvider(providers, job, failedSource, phase, hasRunId, httpStatus);
  return { retryStart, retryRejectedCapacity, extendedBackoff, preStartTransient, retryRead, fallback, unknown,
    failureKind: transient && !unknown ? "transient" : "permanent" };
}

export async function handleJobError(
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
    await client.query("SELECT provider_state FROM source_collection_job WHERE id=$1 AND lease_token=$2 AND status='running' AND lease_until>clock_timestamp() FOR UPDATE", [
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
        (provider?.capability.automaticRequestReplay === false || isApifyProvider(job.provider, providers) ||
          (!provider && providerCredentialVendor(job.provider, providers) !== null)))) {
    await client.query(
      "UPDATE source_collection_job SET status='queued',next_run_at=NOW(),lease_token=NULL,lease_until=NULL,error=NULL WHERE id=$1 AND lease_token=$2",
      [job.id, token],
    );
    return;
  }
  const vendor = providerCredentialVendor(job.provider, providers);
  if (vendor && error instanceof ContentProviderError && error.httpStatus === 402 &&
      !error.startOutcome?.confirmedPreStartRejection && (vendor !== "apify" || error.startOutcome?.outcomeUnknown === false)) {
    await client.query("UPDATE source_provider_budget SET enabled=false WHERE provider=ANY($1::text[])", [listConnectorsByCredentialVendor(vendor, providers)]);
  }
  if(state.dispatchId && error instanceof ContentProviderError && phase==='starting' && !hasRunId &&
      error.startOutcome?.outcomeUnknown!==true &&
      (error.startOutcome?.confirmedPreStartRejection || error.startOutcome?.outcomeUnknown===false)){
    await client.query("UPDATE source_purchase_receipt SET actual=0,settlement_reference='confirmed-prestart-rejection' WHERE dispatch_id=$1 AND actual IS NULL",[state.dispatchId]);
  }
  const plan = classifyJobFailure(providers, { ...job, provider_state: state }, failedSource, provider, phase, hasRunId, error);
  if (plan.retryStart || plan.retryRead) {
    const attempt = plan.retryRead ? Number(state.readRetries ?? 0) + 1
      : plan.preStartTransient ? Number(job.attempts) : job.page_request_attempts;
    const retryAfter = error instanceof ContentProviderError && error.httpStatus === 402 && plan.retryRejectedCapacity
      ? Math.ceil(Math.max(error.retryAfterSeconds, Math.min(175, 25 * 2 ** (attempt - 1))) + Math.random() * 5)
      : retryDelaySeconds(attempt, error instanceof ContentProviderError ? error.retryAfterSeconds : 0, Math.random(), plan.extendedBackoff);
    const retryState = plan.retryRead
      ? { ...state, readRetries: Number(state.readRetries ?? 0) + 1 }
      : { ...(Array.isArray(state.completedRuns) && state.completedRuns.length ? { completedRuns: state.completedRuns } : {}),
          ...(state.monitorAuthorized === true ? { monitorAuthorized: true } : {}),
          ...(state.monitorIds ? {monitorIds:state.monitorIds} : {}),
          ...(job.provider === "twitterapis" && plan.retryRejectedCapacity ? {providerCooldown:true} : {}) };
    const retryReason = error instanceof ContentProviderError && error.httpStatus
      ? `${job.provider} HTTP ${error.httpStatus}, retry after ${retryAfter}s`
      : plan.retryRead ? "Retrying existing provider run" : "Waiting to retry provider request";
    await client.query(
      `UPDATE source_collection_job SET status='retrying',failure_kind='transient',provider_state=$4,error=$6,next_run_at=clock_timestamp()+make_interval(secs => $3),
        lease_token=NULL,lease_until=NULL,request_duration_ms=request_duration_ms+$5 WHERE id=$1 AND lease_token=$2`,
      [job.id, token, retryAfter, retryState, elapsedMs, retryReason],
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
  const nextPhase = plan.unknown ? "unknown"
    : phase === "running" || phase === "reading" ? phase : "failed";
  await client.query(
    `UPDATE source_collection_job SET status='failed',failure_kind=$6,error=$3,provider_state=provider_state||$4::jsonb,
      finished_at=NOW(),lease_token=NULL,lease_until=NULL,request_duration_ms=request_duration_ms+$5
     WHERE id=$1 AND lease_token=$2`,
    [job.id, token, errorMessage, JSON.stringify({ phase: nextPhase }), elapsedMs, plan.failureKind],
  );
  await client.query(
    `UPDATE collection_source SET
      state=CASE WHEN $5 AND COALESCE((health->>'formatFailures')::int,0)>=2 THEN 'paused' ELSE state END,
      automatic_collection_blocked=CASE WHEN $4 THEN TRUE ELSE automatic_collection_blocked END,
      health=COALESCE(health,'{}'::jsonb)||jsonb_build_object(
        'formatFailures',CASE WHEN $5 THEN COALESCE((health->>'formatFailures')::int,0)+1 ELSE 0 END,
        'consecutiveFailures',COALESCE((health->>'consecutiveFailures')::int,0)+1,
        'lastError',$2::text,'lastStatus','failed','lastDurationMs',$3::double precision,
        'totalRuns',COALESCE((health->>'totalRuns')::int,0)+1
      ) WHERE id=$1`,
    [source.id, errorMessage, elapsedMs, plan.unknown, job.provider==='feed' && error instanceof FeedFormatError],
  );
}

// A stalled HTTP stream may never settle even after the connector's own
// timeout. Only read-only feed requests may relinquish their lease this way.
export async function readFeedWithDeadline<T>(read: (signal: AbortSignal) => Promise<T>, parent?: AbortSignal) {
  const deadline = AbortSignal.timeout(45_000);
  const signal = parent ? AbortSignal.any([parent, deadline]) : deadline;
  signal.throwIfAborted();
  let cancel: () => void;
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => reject(parent?.aborted ? parent.reason : new ContentProviderError("Feed read timed out", true));
    signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    return await Promise.race([aborted, read(signal)]);
  } finally {
    signal.removeEventListener("abort", cancel!);
  }
}

export async function fetchProviderPage(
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
  if (hints && typeof hints === "object" && !Array.isArray(hints) && collectionSource.target.type !== "feed") {
    const { replaceEngagementFilters, ...overrides } = hints;
    const target = { ...collectionSource.target };
    if (replaceEngagementFilters && target.type === "community") {
      delete target.minLikes;
      delete target.minComments;
      delete target.minCommentScore;
      delete target.minCommentReplies;
    }
    collectionSource.target = { ...target, ...overrides };
  }
  const externalIds = job.request_json.externalIds;
  if (job.operation === "hydrate" && !externalIds) {
    const target = collectionSource.target;
    collectionSource.target = { type: "post", postId: job.request_json.postId,
      ...("minCommentScore" in target ? { minCommentScore: target.minCommentScore } : {}),
      ...("minCommentReplies" in target ? { minCommentReplies: target.minCommentReplies } : {}) };
    collectionSource.contentKind = "comment";
  }
  if (externalIds && !provider.refreshIds) fail(422, "Provider does not support ID refresh");
  const checkpoint =
    job.provider === "feed" && job.purpose === "scheduled"
      ? ((
          await pool.query(
            "SELECT checkpoint FROM source_collection_job WHERE collection_source_id=$1 AND provider='feed' AND purpose='scheduled' AND status='succeeded' ORDER BY finished_at DESC LIMIT 1",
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
        allThreads: job.purpose === "scheduled" && !!job.request_json.threadPlan && job.request_json.allThreads === true,
        checkpoint,
        deferDataset: providerUsesDeferredDataset(job.provider, providers),
        singleRun: job.provider === "kaix" && (job.max_pages === 1 || (job.purpose !== "collect" && !job.request_json.threadPlan)),
        pinnedSort: Boolean(hints?.sort),
        scheduledDiscovery: job.provider === "feed" && job.purpose === "scheduled",
        signal,
        includeComments: job.request_json.includeComments,
        maxCommentPosts: job.request_json.maxCommentPosts,
        commentSort: job.operation === "hydrate" ? "top" : undefined,
        maxCommentsPerPost: job.request_json.maxCommentsPerPost,
        execution: { state: job.provider_state, saveState },
      });
}

export function assertProviderReadyForJob(
  job: QueryResultRow,
  provider: ContentProvider | undefined,
  providers: readonly ContentProvider[],
): asserts provider is ContentProvider {
  if (!provider?.capability.enabled) fail(422, "Provider is disabled");
  const phase = job.provider_state.phase;
  const maxAttempts = provider.capability.provider === "twitterapis" ? twitterCapacityAttempts
    : isApifyProvider(provider.capability.provider, providers) ||
    providerCredentialVendor(provider.capability.provider, providers) !== null ? 6 : 3;
  if (job.page_request_attempts >= maxAttempts && phase !== "running" && phase !== "reading") {
    fail(409, "Page request attempt limit reached");
  }
  if (phase === "unknown" || (phase === "starting" && !job.provider_state.runId && provider.capability.automaticRequestReplay === false)) {
    fail(409, "Unresolved paid request; inspect provider console");
  }
}
