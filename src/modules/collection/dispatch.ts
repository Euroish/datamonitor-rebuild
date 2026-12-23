import { automaticProviders } from "./worker-capabilities";
import { createApifyRelayProbe } from "../../connectors/apify/apify-fetch";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { JsonValue } from "../../../packages/contracts/src/common";
import { kaixPageScope } from "../../connectors/reddit/kaix-pages";
import { KAIX_SCHEDULED_COMMUNITY_POSTS, kaixTargetMeta, providerResourceReservation } from "../../../packages/contracts/src/collection-budget";
import { type CollectedPage, type ContentProvider } from "../../connectors/shared/content-provider.interface";
import { createCpuExecutor, type CpuExecutor } from "../../platform/cpu-executor";
import { createPgNotifier } from "../../platform/pg-notify";
import { fail } from "../../shared/errors";
import { transaction } from "../../storage/db";
import { cancelHydrationOutsideBudget, deferSocialCollectionOutsideBudget, lockSocialDispatchBudget } from "./automatic-hydration";
import { tryReserveHydrationPost } from "./hydrate";
import { findActor, getUserRoleStatus } from "../access/index";
import { isViewerJobStillAuthorized, recordUserExecutedRequest, requestedCommentLimit } from "./policy";
import {
  isApifyProvider,
  listApifyProviderNames,
  listBudgetedSocialProviders,
} from "./provider-registry";
import { purchaseAdmission, recordPurchase, uncappedMonitor, uncappedMonitorKeys } from "./purchase-budget";
import { delayedScanEnd, kaixCommunityScanSize, scheduleDueSourcesOnce, threadMonitorKeys } from "./schedule";
import { type BatchCommittedHook } from "./batches";
import { alignMonitorDue } from "./managed";
import { lockSource } from "./sql";

import { prepareAndCommitPage } from "./commit";
import { assertProviderReadyForJob, fetchProviderPage, handleJobError, jobLeaseSeconds, readFeedWithDeadline } from "./runner";

const workerActor = { allowedSourceIds: null } as Actor;
const hostCooldownMs = 1500;
const maxIdleWaitMs = 15_000;
const occupiedApifySlotsSql = (providersParam: string) => `FROM source_collection_job act
  WHERE act.provider = ANY(${providersParam}::text[])
    AND (act.status IN ('queued','retrying','running') OR act.provider_state->>'phase' IN ('starting','unknown','running','reading'))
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

// Claims serialize only for the duration of the transaction. The running lease
// and any server-requested cooldown are visible to every worker after commit.
const twitterBusy = `EXISTS (SELECT 1 FROM source_collection_job busy WHERE busy.provider='twitterapis'
  AND ((busy.status='running' AND busy.lease_until>now())
    OR (busy.status='retrying' AND busy.provider_state @> '{"providerCooldown":true}' AND busy.next_run_at>now())))`;

// Only wrap local transactions, never a connector call or an ambiguous commit.
async function retryLockConflict<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt=0;;attempt++) {
    try { return await run(); }
    catch (error) {
      if (attempt>=3 || !(error instanceof Error) || !("code" in error) ||
          !["40P01","40001","55P03"].includes(String(error.code))) throw error;
      await sleep((100 + Math.random()*100) * 2 ** attempt);
    }
  }
}

async function claimNextJob(
  pool: Pool,
  cooledHosts: string[],
  hostCooldown?: Map<string, number>,
  providers?: readonly ContentProvider[],
  automaticCollectionEnabled = true,
  sourceIds?: readonly string[],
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
            AND (NOT COALESCE(j.result_summary @> '{"paused":true}',false) OR j.status='running'
              OR j.provider_state->>'phase' IN ('starting','unknown','reading','running'))
            AND (($4::boolean AND ($5::uuid[] IS NULL OR (j.collection_source_id=ANY($5) AND j.provider=ANY($6::text[]))
              OR EXISTS (SELECT 1 FROM intel_monitor_source ms JOIN intel_monitor m ON m.id=ms.monitor_id
                JOIN collection_source bound ON bound.id=ms.collection_source_id
                WHERE ms.collection_source_id=j.collection_source_id AND m.enabled AND m.automatic_authorized
                  AND ms.authorization_scope=jsonb_build_object('target',bound.target,'provider',bound.primary_provider)))) OR (j.purpose<>'scheduled' AND NOT (j.request_json ? 'autoMonitorId')))
          ORDER BY j.collection_source_id,
            (j.status='running' AND COALESCE(j.lease_until,'-infinity')>NOW()) DESC,
            (j.status='running' OR j.provider_state->>'runId' IS NOT NULL
              OR COALESCE(j.provider_state->>'phase' IN ('starting','running','reading'),FALSE)) DESC,
            (j.next_run_at<=NOW() AND (j.status<>'running' OR COALESCE(j.lease_until,'-infinity')<=NOW())) DESC,
            ${dispatchOrder("j")},j.created_at,j.id
        ) head ON head.collection_source_id=cs.id AND head.next_run_at<=NOW() AND (head.status<>'running' OR COALESCE(head.lease_until,'-infinity')<=NOW())
        WHERE (cs.state='active' OR (cs.state IN ('paused','archived')
            AND COALESCE(head.provider_state->>'phase','') IN ('running','reading')
            AND head.provider_state->>'runId' IS NOT NULL))
          AND cs.delivery_mode='pull' AND (NOT cs.automatic_collection_blocked OR (
            COALESCE(head.provider_state->>'phase','') IN ('running','reading')
            AND head.provider_state->>'runId' IS NOT NULL))
          AND (head.provider<>'twitterapis' OR NOT ${twitterBusy})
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
        [cooledHosts, kaixMaxConcurrent, apifyProviderList, automaticCollectionEnabled, sourceIds ?? null, automaticProviders],
      )
    ).rows[0];
    if (!candidate) return null;
    if (candidate.provider === "twitterapis") {
      const lock = await client.query("SELECT pg_try_advisory_xact_lock(728419,12) AS acquired");
      if (!lock.rows[0].acquired || (await client.query(`SELECT ${twitterBusy} AS busy`)).rows[0].busy) return null;
    }
    const source = await lockSource(client, workerActor, candidate.id, false);
    const job = (
      await client.query(
        `SELECT * FROM source_collection_job WHERE id=$1 AND next_run_at<=NOW()
         AND (status IN ('queued','retrying') OR status='running' AND COALESCE(lease_until,'-infinity')<=NOW()) FOR UPDATE`,
        [candidate.job_id],
      )
    ).rows[0];
    if (!job || job.provider !== candidate.provider) return null;
    const maxConcurrent = providerMaxConcurrentRuns(candidate.provider, providers);
    if (maxConcurrent !== null) {
      // Serialize both remote-start and local-recovery admission across workers.
      await lockApifySlots(client, apifyProviderList);
      const reading = job.provider_state.phase === "reading";
      if ((reading || (!job.provider_state.runId && !["running", "starting", "unknown"].includes(job.provider_state.phase))) &&
          await apifyCapacityFull(client, candidate.job_id, maxConcurrent, reading, apifyProviderList)) return null;
    }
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
    job.attempts++;
    return { source, job, token };
  });
}

type DispatchJob = QueryResultRow & Parameters<typeof delayedScanEnd>[0] & {
  requested_by_user_id: string | null;
  requested_by_client_kind: string | null;
  purchase_batch_id: string | null;
  provider: string;
  collection_source_id: string;
  page_size: number;
};

function dispatchDemand(job: DispatchJob, source: QueryResultRow, provider: ContentProvider) {
  const refresh = Array.isArray(job.request_json.externalIds);
  const hydrate = job.operation === "hydrate";
  const threadPlan = job.purpose === "scheduled" ? job.request_json.threadPlan : undefined;
  const stagedKaix = job.provider === "kaix" && !refresh && !hydrate && (job.purpose === "collect" || threadPlan) && job.max_pages > 1;
  const stage = stagedKaix ? kaixPageScope(source.target.type, job.page_size, {
    ...job.request_json,
    allThreads: !!threadPlan && job.request_json.allThreads === true,
    from: job.from_at.toISOString(),
    to: job.to_at.toISOString(),
    ...kaixTargetMeta(source.target),
    maxPages: job.max_pages,
  }, job.checkpoint) : null;
  const resources = stage
    ? 1 + stage.maxRows
    : providerResourceReservation({
        provider: job.provider, targetType: source.target.type, pageSize: job.page_size,
        hydration: hydrate, refresh,
        includeComments: job.request_json.includeComments, maxCommentsPerPost: job.request_json.maxCommentsPerPost,
        requestResourceUpperBound: provider.capability.requestResourceUpperBound,
      });
  return { threadPlan, resources, refresh, hydrate, postIds: stage?.batchIds ?? [] };
}

type DispatchDemand = ReturnType<typeof dispatchDemand>;

// Acquire source and lease locks before any quota or billing decisions.
async function lockDispatchSource(client: PoolClient, job: DispatchJob, source: QueryResultRow,
  token: string, hooks: WorkerHooks, { refresh, hydrate }: DispatchDemand) {
  // Shared with other dispatchers, exclusive against monitor edits/deletes.
  if (job.purpose === "scheduled") await client.query("SELECT pg_advisory_xact_lock_shared(728419,4)");
  const currentSource = await lockSource(client, workerActor, source.id, false);
  const fenced = await client.query(`SELECT id FROM source_collection_job WHERE id=$1 AND lease_token=$2
    AND status='running' AND lease_until>clock_timestamp() FOR UPDATE`, [job.id, token]);
  if (!fenced.rowCount) return null;
  if (job.purpose === "scheduled" && (source.revision !== currentSource.revision ||
      job.provider !== currentSource.primary_provider && job.provider !== currentSource.fallback_provider)) {
    await client.query(`UPDATE source_collection_job SET status='cancelled',finished_at=now(),
      lease_token=NULL,lease_until=NULL,error='Source changed before scheduled dispatch' WHERE id=$1 AND lease_token=$2`,
      [job.id,token]);
    return null;
  }
  // A pause may have landed between claim and purchase admission.
  if (job.purchase_batch_id && (await client.query(
    `UPDATE source_collection_job SET status='queued',lease_token=NULL,lease_until=NULL
     WHERE id=$1 AND lease_token=$2 AND result_summary @> '{"paused":true}'`, [job.id, token],
  )).rowCount) return null;
  if (currentSource.state !== "active" || currentSource.automatic_collection_blocked ||
      (job.purpose === "scheduled" && !currentSource.schedule.enabled)) {
    await client.query(
      `UPDATE source_collection_job SET status='cancelled',finished_at=now(),
        lease_token=NULL,lease_until=NULL,attempts=GREATEST(0, attempts-1),
        error=CASE WHEN $3 THEN 'Source paused or blocked before dispatch' ELSE error END
      WHERE id=$1 AND lease_token=$2`,
      [job.id, token, currentSource.state !== "active" || Boolean(currentSource.automatic_collection_blocked)],
    );
    return null;
  }
  const commentLimit = refresh
    ? undefined
    : requestedCommentLimit(job.provider, hydrate ? "post" : currentSource.target.type, job.page_size, job.request_json);
  if ((job.request_json.approval && job.request_json.approval.sourceRevision !== currentSource.revision) ||
      ((job.purpose !== "scheduled" || !hooks.authorizeScheduledSourceDispatch) && !(await isViewerJobStillAuthorized(client, job, commentLimit)))) {
    await client.query(
      `UPDATE source_collection_job SET status='cancelled',finished_at=now(),
        lease_token=NULL,lease_until=NULL,error='Collection policy revoked before dispatch'
      WHERE id=$1 AND lease_token=$2`,
      [job.id, token],
    );
    return null;
  }
  return currentSource;
}

async function reserveDispatchCapacity(client: PoolClient, job: DispatchJob, token: string,
  providers: readonly ContentProvider[], { resources, postIds }: DispatchDemand) {
  for (const postId of [...postIds].sort()) {
    if (!(await tryReserveHydrationPost(client, postId, { jobId: job.id, stagedCreatedAt: job.created_at }))) {
      await client.query(
        `UPDATE source_collection_job SET status='queued',next_run_at=NOW()+interval '5 seconds',
           lease_token=NULL,lease_until=NULL,attempts=GREATEST(0, attempts-1),error='Waiting for comment hydration'
         WHERE id=$1 AND lease_token=$2`, [job.id, token],
      );
      return false;
    }
  }
  // Account locks precede provider usage locks, including shared scheduled sources.
  const principals = job.purpose === "scheduled"
    ? (await client.query<{owner_user_id:string}>(`SELECT DISTINCT m.owner_user_id FROM intel_monitor m JOIN intel_monitor_source ms ON ms.monitor_id=m.id WHERE ms.collection_source_id=$1 AND m.enabled ORDER BY m.owner_user_id`,[job.collection_source_id])).rows.map(r=>r.owner_user_id)
    : job.requested_by_user_id ? [job.requested_by_user_id] : [];
  for(const userId of principals)await getUserRoleStatus(client,userId,true);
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
  return !deferred.rowCount;
}

type MonitorPurchase = {
  id: string; revision: number; schedule_purchase_batch_id: string;
  staffWithoutResourceCap?: boolean; implicitCommunitySort?: boolean;
};

async function resolvePurchaseAuthority(client: PoolClient, job: DispatchJob, currentSource: QueryResultRow,
  token: string, hooks: WorkerHooks, apifyJob: boolean, { hydrate, resources, threadPlan }: DispatchDemand) {
  let batchId = job.purchase_batch_id;
  const autoMonitorId = hydrate && typeof job.request_json?.autoMonitorId === "string" ? job.request_json.autoMonitorId : undefined;
  const continuation = job.provider_state?.monitorIds as string[] | undefined;
  const monitorPurchase = job.purpose === 'scheduled' && apifyJob
    ? (await client.query<MonitorPurchase>(`SELECT m.id,m.revision,m.schedule_purchase_batch_id,
          u.role IN ('admin','owner') AND EXISTS (SELECT FROM source_global_budget WHERE id='default'
            AND daily_social_item_ceiling IS NULL) AS "staffWithoutResourceCap",
          m.kind='community_bundle' AND NOT m.config ?| ARRAY['sort','sourceId'] AS "implicitCommunitySort"
        FROM intel_monitor m JOIN intel_monitor_source ms ON ms.monitor_id=m.id JOIN app_user u ON u.id=m.owner_user_id
        WHERE ms.collection_source_id=$1 AND m.enabled AND m.automatic_authorized AND m.schedule_purchase_batch_id IS NOT NULL AND u.status='active'
          AND ms.authorization_scope=jsonb_build_object('target',$3::jsonb,'provider',$4::text)
          AND (($2::uuid IS NOT NULL AND $5::boolean) OR CASE WHEN m.config->>'scheduleMode'='per_source' THEN ms.next_due_at ELSE m.next_due_at END IS NULL
            OR CASE WHEN m.config->>'scheduleMode'='per_source' THEN ms.next_due_at ELSE m.next_due_at END<=now())
          AND ($2::uuid IS NULL OR m.schedule_purchase_batch_id=$2)
          AND ($8::text IS NULL OR concat(m.id,'@',m.revision)=$8)
        ORDER BY concat(m.id,'@',m.revision)=ANY($7::text[]) DESC,
          EXISTS (SELECT 1 FROM source_purchase_batch pb JOIN source_billing_price bp ON bp.provider=pb.provider
          WHERE pb.id=m.schedule_purchase_batch_id AND pb.provider=$4 AND pb.limit_usd>=bp.fixed_upper+bp.resource_upper*$6::int+
            COALESCE((SELECT sum(COALESCE(r.actual,r.reserved)) FROM source_purchase_receipt r WHERE r.purchase_batch_id=pb.id),0)) DESC,
          m.last_dispatched_at NULLS FIRST,m.id LIMIT 1`, [job.collection_source_id, batchId, currentSource.target, currentSource.primary_provider, Boolean(job.provider_state.monitorAuthorized || continuation),resources,uncappedMonitorKeys,threadPlan ?? null])).rows[0]
    : autoMonitorId && apifyJob
      ? (await client.query<MonitorPurchase>(`SELECT m.id,m.revision,m.schedule_purchase_batch_id
          FROM intel_monitor m JOIN app_user u ON u.id=m.owner_user_id
          WHERE m.id=$1 AND m.enabled AND m.automatic_authorized AND m.schedule_purchase_batch_id IS NOT NULL AND u.status='active'`,
          [autoMonitorId])).rows[0]
      : undefined;
  if (threadPlan && (!monitorPurchase || !threadMonitorKeys.includes(threadPlan) || !uncappedMonitorKeys.includes(threadPlan) ||
      currentSource.fetch_policy?.maxItems != null ||
      !(await client.query("SELECT FROM source_global_budget WHERE id='default' AND auto_hydration_enabled")).rowCount)) {
    await client.query(`UPDATE source_collection_job SET status='cancelled',finished_at=now(),lease_token=NULL,
      lease_until=NULL,error='Community thread plan changed or disabled' WHERE id=$1 AND lease_token=$2`, [job.id,token]);
    return null;
  }
  if (monitorPurchase) batchId = monitorPurchase.schedule_purchase_batch_id;
  if (job.purpose === "scheduled" && job.provider === "kaix" && hooks.automaticSourceIds && !monitorPurchase) {
    const buyer = hooks.automaticSourceIds.includes(job.collection_source_id) && hooks.scheduledKaixKey && await findActor(client, hooks.scheduledKaixKey, "machine");
    if (!buyer || buyer.role === "viewer" || !buyer.scopes.includes("collect") ||
        !buyer.allowedSourceIds?.includes(job.collection_source_id) || !hooks.authorizeScheduledSourceDispatch ||
        (batchId && batchId !== buyer.sessionId)) {
      await client.query(`UPDATE source_collection_job SET status='cancelled',finished_at=now(),
        lease_token=NULL,lease_until=NULL,error='Scheduled Kaix purchase authorization unavailable'
        WHERE id=$1 AND lease_token=$2`, [job.id, token]);
      return null;
    }
    batchId = buyer.sessionId;
  }
  const uncappedSchedule = monitorPurchase ? uncappedMonitor(monitorPurchase.id, monitorPurchase.revision)
    : job.purpose === "scheduled" && job.provider === "twitterapis" && uncappedMonitorKeys.length > 0 &&
      (await client.query(`SELECT bool_and(concat(m.id,'@',m.revision)=ANY($2::text[])) AS allowed
        FROM intel_monitor m JOIN intel_monitor_source ms ON ms.monitor_id=m.id
        WHERE ms.collection_source_id=$1 AND m.enabled AND m.automatic_authorized
          AND ms.authorization_scope=jsonb_build_object('target',$3::jsonb,'provider','twitterapis')`,
      [job.collection_source_id,uncappedMonitorKeys,currentSource.target])).rows[0].allowed === true;
  return { batchId, monitorPurchase, continuation, uncappedSchedule };
}

function isEditorialFeed(job: DispatchJob, source: QueryResultRow, hooks: WorkerHooks) {
  return hooks.automaticSourceIds?.includes(job.collection_source_id) && !source.user_managed &&
    !source.monitor_managed && source.usage_domain === "feed" && source.feed_lane !== "monitor_only" &&
    job.provider === "feed" && source.platform === "web" && source.target.type === "feed" && !source.target.list;
}

async function admitJobDispatch(
  pool: Pool,
  job: DispatchJob,
  source: QueryResultRow,
  provider: ContentProvider,
  token: string,
  hooks: WorkerHooks = {},
  providers: readonly ContentProvider[] = [],
) {
  // Include queued listings, but never resize an already purchased run or a comment continuation.
  if (job.provider === "kaix" && job.purpose === "scheduled" && job.operation === "radar" &&
      job.request_json.threadPlan && job.request_json.allThreads === true && source.target.type === "community" &&
      !job.checkpoint && job.pages_committed === 0 && job.request_count === 0) {
    job.page_size = KAIX_SCHEDULED_COMMUNITY_POSTS;
  }
  const demand = dispatchDemand(job, source, provider);
  const { threadPlan } = demand;
  const apifyJob = isApifyProvider(job.provider, providers);
  return transaction(pool, async (client) => {
    const currentSource = await lockDispatchSource(client, job, source, token, hooks, demand);
    if (!currentSource || !await reserveDispatchCapacity(client, job, token, providers, demand)) return false;
    const authority = await resolvePurchaseAuthority(client, job, currentSource, token, hooks, apifyJob, demand);
    if (!authority) return false;
    const { batchId, monitorPurchase, continuation, uncappedSchedule } = authority;
    const {quote,blocker,spend}=await purchaseAdmission(client,job.provider,demand.resources,{lock:true,sourceId:source.id,jobId:job.id,batchId,providers,uncappedSchedule});
    if(blocker){
      await client.query("UPDATE source_collection_job SET status='cancelled',finished_at=now(),lease_token=NULL,lease_until=NULL,error=$3 WHERE id=$1 AND lease_token=$2",[job.id,token,blocker]);
      return false;
    }
    let resources = demand.resources;
    let pageSize = job.page_size;
    let queryHints: { sort: "new" } | undefined;
    if (job.purpose === "scheduled" && job.provider === "kaix" && job.operation === "radar" &&
        currentSource.target.type === "community" && !currentSource.target.query && !threadPlan &&
        !job.request_json.includeComments && !job.checkpoint && job.pages_committed === 0) {
      // Principal, account, tariff and social budget are locked. Only a flat
      // tariff leaves the approved USD maximum unchanged at a greater depth.
      const size = kaixCommunityScanSize({ schedule: currentSource.schedule, maxItems: currentSource.fetch_policy?.maxItems,
        managed: currentSource.monitor_managed, providerCap: provider.capability.requestResourceUpperBound ?? 100,
        fixedPriceStaff: Boolean(monitorPurchase?.staffWithoutResourceCap && hooks.authorizeScheduledSourceDispatch &&
          quote?.unit === "USD" && Number(spend?.resource) === 0) });
      if (job.request_count === 0) {
        pageSize = job.page_size === currentSource.schedule.pageSize ? size : Math.min(size, job.page_size);
        if (currentSource.monitor_managed && monitorPurchase?.implicitCommunitySort && currentSource.target.sort === "hot" &&
            !job.request_json.queryHints) queryHints = { sort: "new" };
      } else if (pageSize > size) {
        await client.query(`UPDATE source_collection_job SET status='cancelled',finished_at=now(),lease_token=NULL,
          lease_until=NULL,error='Community listing authorization changed' WHERE id=$1 AND lease_token=$2`, [job.id,token]);
        return false;
      }
      resources = pageSize + 1;
    }
    // This hook debits monitor/viewer usage and advances due times. Run it only
    // after system/provider budgets admit dispatch, in the same transaction.
    let monitorAuthorized = Boolean(job.provider_state?.monitorAuthorized);
    let monitorIds = continuation;
    if (job.purpose === "scheduled" && hooks.authorizeScheduledSourceDispatch) {
      const auth = await hooks.authorizeScheduledSourceDispatch(client, {
        sourceId: source.id,
        editorial: isEditorialFeed(job, currentSource, hooks),
        jobId: job.id,
        monitorId: monitorPurchase?.id,
        continuation,
        retryOwner: monitorAuthorized ? job.requested_by_user_id ?? undefined : undefined,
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
      monitorIds = auth.monitorIds;
      if (monitorIds?.length && !continuation) await alignMonitorDue(client,[source.id],false);
    }
    const completedRuns = Array.isArray(job.provider_state?.completedRuns) ? job.provider_state.completedRuns : [];
    const dispatchId=quote?randomUUID():undefined;
    if(quote&&dispatchId)await recordPurchase(client,dispatchId,job.id,job.provider,quote);
    const scanEnd = delayedScanEnd(job, currentSource.schedule.maxCatchupHours, Date.now());
    const startingState = { phase: "starting", ...(dispatchId ? { dispatchId } : {}),
      ...(uncappedSchedule ? { uncappedSchedule: true } : {}),
      ...(apifyJob && !uncappedSchedule && quote?.unit === "USD" ? { maxTotalChargeUsd: quote.actorChargeMaximum ?? quote.maximum } : {}),
      ...(monitorIds?.length && (!apifyJob || threadPlan) && job.max_pages > 1 ? { monitorIds } : {}),
      ...(monitorAuthorized ? { monitorAuthorized } : {}), ...(completedRuns.length ? { completedRuns } : {}) };
    const updated = await client.query(
      `UPDATE source_collection_job SET provider_state=$4,error=NULL,failure_kind=NULL,purchase_batch_id=$5,
        to_at=COALESCE($6::timestamptz,to_at),page_size=$7,
        request_json=CASE WHEN $8::jsonb IS NULL THEN request_json ELSE jsonb_set(request_json,'{queryHints}',$8::jsonb) END,
        request_count=request_count+1,page_request_attempts=page_request_attempts+1,lease_until=NOW()+make_interval(secs=>$3)
       WHERE id=$1 AND lease_token=$2 AND status='running' AND lease_until>clock_timestamp() RETURNING id`,
      [job.id, token, jobLeaseSeconds, startingState, batchId, scanEnd, pageSize, queryHints ?? null],
    );
    if (!updated.rowCount) fail(409, "Collection lease lost");
    await client.query(
      `INSERT INTO source_provider_usage(provider,day,requests,resources_reserved)
       VALUES($1,(NOW() AT TIME ZONE 'UTC')::date,1,$2)
       ON CONFLICT(provider,day) DO UPDATE SET requests=source_provider_usage.requests+1,
         resources_reserved=source_provider_usage.resources_reserved+EXCLUDED.resources_reserved`,
      [job.provider, resources],
    );
    await client.query("UPDATE source_provider_budget SET last_request_at=clock_timestamp() WHERE provider=$1", [job.provider]);
    await recordUserExecutedRequest(client, job.id, job.provider);
    return { startingState, scanEnd, pageSize, queryHints };
  });
}

export type WorkerHooks = {
  probeApify?: () => Promise<string | null>;
  automaticCollectionEnabled?: boolean;
  automaticSourceIds?: readonly string[];
  scheduledKaixKey?: string;
  onLeaseError?: (error: unknown) => void;
  controlPool?: Pool;
  refreshCredentials?: () => Promise<void>;
  // Runs in the content transaction: a failed project attachment rolls back the page.
  onProjectBatchCommitted?: BatchCommittedHook;
  // Runs in the admission transaction for scheduled jobs before charging upstream.
  authorizeScheduledSourceDispatch?: (
    client: PoolClient,
    info: { sourceId: string; provider: string; resources: number; jobId?: string; editorial?: boolean; monitorId?: string; continuation?: string[]; retryOwner?: string },
  ) => Promise<{ admitted: boolean; monitorIds?: string[]; deferReason?: string; deferUntilIso?: string }>;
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
  const claim = await retryLockConflict(() => claimNextJob(pool, pruneCooldownHosts(hostCooldown), hostCooldown,
    providers, hooks.automaticCollectionEnabled, hooks.automaticSourceIds));
  if (!claim) return false;
  const { source, job, token } = claim;
  if(job.purpose==='scheduled')console.info(JSON.stringify({event:'collection_claim',jobId:job.id,queueMs:Date.now()-job.created_at.getTime(),scheduledFor:job.request_json.scheduledFor}));
  const provider = providers.find((item) => item.capability.provider === job.provider && item.capability.platform === source.platform);
  const saveState = async (state: JsonValue) =>
    retryLockConflict(() => transaction(pool, async (client) => {
      await lockSource(client, workerActor, source.id, false);
      const nextState = state && typeof state === "object" && !Array.isArray(state)
        ? { ...job.provider_state, ...state }
        : state;
      const updated = await client.query(
        "UPDATE source_collection_job SET provider_state=$3,provider_run_id=$3::jsonb->>'runId',lease_until=NOW()+make_interval(secs=>$4) WHERE id=$1 AND lease_token=$2 AND status='running' AND lease_until>clock_timestamp() RETURNING id",
        [job.id, token, nextState, jobLeaseSeconds],
      );
      if (!updated.rowCount) fail(409, "Collection lease lost");
      job.provider_state = nextState;
    }));
  const lease = new AbortController(), commitLease = {locked:false};
  const execution = signal ? AbortSignal.any([signal, lease.signal]) : lease.signal;
  let renewal: Promise<void> | undefined;
  let validUntil = Date.now() + jobLeaseSeconds * 1000;
  const heartbeat = setInterval(() => {
    if (renewal || commitLease.locked) return;
    const started = Date.now();
    renewal = (hooks.controlPool ?? pool).query(
      "UPDATE source_collection_job SET lease_until=clock_timestamp()+make_interval(secs=>$3) WHERE id=$1 AND lease_token=$2 AND status='running' AND lease_until>clock_timestamp() RETURNING id",
      [job.id, token, jobLeaseSeconds],
    ).then(result => {
      if (!result.rowCount) throw new Error("Collection lease lost");
      console.info(JSON.stringify({event:'collection_lease_renew',jobId:job.id,elapsedMs:Date.now()-started,remainingMs:validUntil-Date.now()}));
      validUntil = started + jobLeaseSeconds * 1000;
    }).catch(error => {
      // The content transaction owns the job row after its token fence.
      if(commitLease.locked)return;
      lease.abort();
      hooks.onLeaseError?.({jobId:job.id, remainingMs:validUntil-Date.now(), error});
    }).finally(() => { renewal = undefined; });
  }, 15000);
  heartbeat.unref();
  let elapsedMs = 0;
  const feedHost = job.provider === "feed" ? new URL(source.target.url).hostname : null;
  try {
    assertProviderReadyForJob(job, provider, providers);
    const phase = job.provider_state.phase;
    if (!job.provider_state.runId && (!phase || (phase === "starting" && provider.capability.automaticRequestReplay !== false))) {
      // Probe outside the admission transaction, before reserving budget or
      // advancing the monitor clock. Known runs always resume without a probe.
      if (!phase && hooks.probeApify && isApifyProvider(job.provider, providers) &&
          (job.purpose === "scheduled" || job.request_json.autoMonitorId)) {
        const error = await hooks.probeApify();
        if (error) {
          await pool.query(`UPDATE source_collection_job SET status='queued',error=$3,
            next_run_at=clock_timestamp()+interval '1 minute',lease_token=NULL,lease_until=NULL,
            attempts=GREATEST(0,attempts-1)
            WHERE id=$1 AND lease_token=$2 AND status='running' AND lease_until>clock_timestamp()`,
          [job.id,token,error]);
          return true;
        }
        execution.throwIfAborted();
      }
      const admission = await retryLockConflict(() => admitJobDispatch(pool,
        job as Parameters<typeof admitJobDispatch>[1], source, provider, token, hooks, providers));
      if (!admission) return true;
      job.provider_state = admission.startingState;
      if (admission.scanEnd) job.to_at = admission.scanEnd;
      job.page_size = admission.pageSize;
      if (admission.queryHints) job.request_json.queryHints = admission.queryHints;
      job.page_request_attempts++;
    }
    execution.throwIfAborted();
    const reqStart = performance.now();
    if (feedHost && hostCooldown) hostCooldown.set(feedHost, Date.now() + hostCooldownMs);
    let page: CollectedPage;
    const dispatchId = phase !== "running" && phase !== "reading" ? job.provider_state.dispatchId : undefined;
    try {
      const fetchPage = (signal: AbortSignal) => fetchProviderPage(pool, job, source, provider, saveState, providers, signal);
      page = job.provider === "feed" ? await readFeedWithDeadline(fetchPage, execution) : await fetchPage(execution);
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
        "UPDATE source_collection_job SET status='queued',next_run_at=NOW()+interval '2 seconds',lease_token=NULL,lease_until=NULL,request_duration_ms=request_duration_ms+$3 WHERE id=$1 AND lease_token=$2 AND lease_until>clock_timestamp()",
        [job.id, token, elapsedMs],
      );
      return true;
    }
    const dirty = await prepareAndCommitPage(pool, job, source, provider, token, page, elapsedMs, providers,
      execution, hooks.cpuExecutor, hooks.onProjectBatchCommitted,commitLease);
    const onSourceContentCommitted = hooks.onSourceContentCommitted;
    if (onSourceContentCommitted && (dirty || source.target.type === "community")) {
      await Promise.resolve().then(() => onSourceContentCommitted(source.id, {
        changed: dirty,
        // Explicit staged hydration owns comment fetching for this job.
        hydration: job.operation === "hydrate" ||
          (job.provider === "kaix" && job.max_pages > 1 && job.request_json.includeComments === true),
      })).catch(() => {});
    }
  } catch (error) {
    await retryLockConflict(() => transaction(pool, (client) =>
      handleJobError(client, providers, job, source, provider, token, error, elapsedMs, signal)));
  } finally {
    clearInterval(heartbeat);
    await renewal;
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
  const executor = hooks.cpuExecutor ?? createCpuExecutor();
  const workerHooks = { automaticCollectionEnabled:false, probeApify:createApifyRelayProbe(process.env), ...hooks, onLeaseError: onError, cpuExecutor: executor };
  const startedAt = new Date();
  const hostCooldown = new Map<string, number>();
  const concurrency = Math.min(12, Math.max(1, Number(process.env.WORKER_CONCURRENCY ?? 3) || 3));
  const waiters = new Set<() => void>();
  let generation = 0;
  const wakeAll = () => {
    generation++;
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
    (hooks.controlPool ?? pool).query(
      `INSERT INTO source_worker_heartbeat(id,started_at,last_heartbeat_at,state,enabled_providers,automatic_enabled,automatic_source_ids)
       VALUES('unified-collection',$1,now(),$2,$3,$4,$5)
       ON CONFLICT (id) DO UPDATE SET started_at=EXCLUDED.started_at,last_heartbeat_at=EXCLUDED.last_heartbeat_at,state=EXCLUDED.state,enabled_providers=EXCLUDED.enabled_providers,
         automatic_enabled=EXCLUDED.automatic_enabled,automatic_source_ids=EXCLUDED.automatic_source_ids
       WHERE source_worker_heartbeat.started_at<=EXCLUDED.started_at`,
      [startedAt, state, providers.filter(p=>p.capability.enabled).map(p=>p.capability.provider),workerHooks.automaticCollectionEnabled,workerHooks.automaticSourceIds ?? null],
    ).catch((error) => onError?.(error));

  const reportLiveness = async () => {
    while (!controller.signal.aborted) {
      await heartbeat("active");
      await sleep(30000, undefined, { signal: controller.signal }).catch(() => {});
    }
  };

  const scan = async () => {
    while (!controller.signal.aborted) {
      if (hooks.automaticCollectionEnabled === true) {
        const result = await scheduleDueSourcesOnce(pool, providers, hooks.automaticSourceIds).catch(onError ?? console.error);
        if (result?.enqueuedCount) wakeAll();
      }
      await sleep(5000, undefined, {signal: controller.signal}).catch(() => {});
    }
  };
  let nextRefresh = 0, refresh: Promise<void> | undefined;
  const run = async () => {
    while (!controller.signal.aborted) {
      const beforeClaim = generation;
      if (Date.now() >= nextRefresh && hooks.refreshCredentials) {
        nextRefresh = Infinity;
        refresh = hooks.refreshCredentials().finally(() => { nextRefresh = Date.now()+15000; });
      }
      const worked = await Promise.resolve(refresh).then(() => workOnce(pool, providers, controller.signal, hostCooldown, workerHooks)).catch(error => {
        onError?.(error);
        return false;
      });
      if (!worked) {
        const delay = await computeIdleWaitMs(pool).catch(() => maxIdleWaitMs);
        if (generation === beforeClaim) await waitForWake(delay);
      }
    }
  };

  const active = Promise.all([reportLiveness(), scan(), ...Array.from({ length: concurrency }, run)]);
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


// Preserve idempotency receipts and unresolved paid runs while trimming settled history.
export async function pruneCollectionJobs(pool: Pool) {
  const result = await pool.query(
    `WITH expired AS (
       SELECT j.id FROM source_collection_job j
       WHERE j.status IN ('succeeded','failed','cancelled') AND j.finished_at<NOW()-interval '90 days'
         AND j.request_key IS NULL AND j.ingest_key IS NULL
         AND COALESCE(j.provider_state->>'phase','') NOT IN ('starting','unknown','resolved','running','reading')
         AND j.provider_run_id IS NULL AND j.provider_state->>'runId' IS NULL
         AND COALESCE(j.provider_state->'completedRuns','[]'::jsonb)='[]'::jsonb
         AND NOT EXISTS (SELECT 1 FROM source_collection_job child
           WHERE child.parent_job_id=j.id OR child.fallback_of_job_id=j.id)
       ORDER BY j.finished_at,j.id LIMIT 100 FOR UPDATE SKIP LOCKED
     ) DELETE FROM source_collection_job j USING expired WHERE j.id=expired.id`,
  );
  return result.rowCount ?? 0;
}

export async function readCollectionWorkerHealth(pool: Pool) {
  const { rows: [worker] } = await pool.query<{ state: string; lastHeartbeatAt: Date; heartbeatFresh: boolean }>(
    `SELECT state, last_heartbeat_at AS "lastHeartbeatAt",
       last_heartbeat_at > now() - interval '90 seconds' AS "heartbeatFresh"
     FROM source_worker_heartbeat WHERE id='unified-collection'`,
  );
  return worker ?? null;
}
