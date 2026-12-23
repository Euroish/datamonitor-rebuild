import { Type } from "@sinclair/typebox";
import type { FastifyInstance } from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { Pool } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import { ParamsId } from "../../../packages/contracts/src/common";
import { RecentJobsQuery, JobStatusQuery, type CollectionReceipt, type CollectionStage } from "../../../packages/contracts/src/collection";
import { notifyChannel } from "../../platform/pg-notify";
import { fail } from "../../shared/errors";
import { transaction } from "../../storage/db";
import { getUserEmailsByIds } from "../access/index";
import { tryReserveHydrationPost } from "./hydrate";
import { admitViewerCollection, viewerCollectionDemand } from "./policy";
import type { ContentProvider } from "../../connectors/shared/content-provider.interface";
import { isApifyProvider, providerCredentialVendor, providerSupportsRunReconcile } from "./provider-registry";
import { assertSource, audit, jobStopReason, lockSource } from "./sql";
import { personalBatchSql, researchJobJoinSql } from "../../shared/research-history";

export async function jobRoutes(
  app: FastifyInstance,
  pool: Pool,
  listProjectBatches?: (db: Pool, actor: Actor, id: string) => Promise<string[]>,
  providers?: readonly ContentProvider[],
) {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  api.get("/v1/sources/purchases", { config: { auth: { access: "admin", browserOnly: true } } }, async request => {
    const actor = request.actor!;
    if (actor.clientKind !== "browser" || actor.role === "viewer" || actor.allowedSourceIds !== null)
      fail(403, "Unrestricted administrator browser session required");
    const { rows: accounts } = await pool.query(
      `SELECT a.account,a.unit,a.daily_limit AS "dailyLimit",u.settled,u.unsettled,
          a.daily_limit-u.settled-u.unsettled AS remaining
       FROM source_billing_account a CROSS JOIN LATERAL (
         SELECT COALESCE(sum(actual),0) settled,
                COALESCE(sum(reserved) FILTER (WHERE actual IS NULL),0) unsettled
         FROM source_purchase_receipt WHERE account=a.account
           AND (actual IS NULL OR day=(now() AT TIME ZONE 'UTC')::date)
       ) u ORDER BY a.account`,
    );
    const { rows: receipts } = await pool.query(
      `SELECT r.dispatch_id AS "dispatchId", r.job_id AS "jobId",r.provider,r.account,r.unit,
          r.day::text AS day,r.reserved,r.actual,r.purchase_batch_id AS "batchId",
          j.status,j.provider_state->>'phase' AS phase,j.provider_run_id AS "runId",cs.label
        FROM source_purchase_receipt r
        LEFT JOIN source_collection_job j ON j.id=r.job_id
        LEFT JOIN collection_source cs ON cs.id=j.collection_source_id
        ORDER BY (r.actual IS NULL) DESC,r.day DESC,j.created_at DESC,r.dispatch_id LIMIT 100`,
    );
    const { rows: unresolved } = await pool.query(
      `SELECT j.id AS "jobId",j.provider,cs.label,j.created_at AS "createdAt"
       FROM source_collection_job j JOIN collection_source cs ON cs.id=j.collection_source_id
       WHERE j.provider_state->>'phase'='unknown' ORDER BY j.created_at DESC LIMIT 100`,
    );
    return { accounts, receipts, unresolved };
  });
  api.get("/v1/source-jobs/recent", { config: { auth: { access: "authenticated", machineScope: "read" } }, schema: { querystring: RecentJobsQuery } }, async (request) => {
    const actor = request.actor!;
    const limit = request.query.limit ?? 30;
    const offset = request.query.offset ?? 0;
    const isAdmin = actor.role === "owner" || actor.role === "admin";
    const grouped = request.query.groupResearch;
    if (grouped && actor.clientKind !== "browser") fail(403, "Research history requires a browser session");
    const projectId = request.query.projectId;
    if (projectId && (!listProjectBatches || actor.clientKind !== "browser")) fail(403, "Project job history requires a browser session");
    const batchIds = projectId && listProjectBatches ? await listProjectBatches(pool, actor, projectId) : [];
    // collection_batch.job_id is unique. Keep discarded or inaccessible batches
    // out of both the complete group and each receipt without dropping the job.
    const batchJoin = `LEFT JOIN collection_batch cb ON cb.job_id=j.id AND cb.collection_source_id=j.collection_source_id
      AND cb.discarded_at IS NULL AND (($4 AND $13::text IS NULL) OR ${personalBatchSql("$5")})
      AND ($15 OR cb.visibility='shared' OR cb.created_by_user_id=$5)`;
    const { rows } = await pool.query(
      `WITH visible AS (
         SELECT j.id, j.created_at, p.code AS platform, research.keyword, research.id AS research_id${grouped ? `,
           j.collection_source_id AS source_id,
           cb.id AS valid_batch_id,
           cb.item_count AS valid_item_count,
           j.status,
           j.provider_state->>'phase' AS phase,
           (COALESCE(j.result_summary @> '{"paused":true}', false) AND j.status IN ('queued','running','retrying')) AS paused` : ""}
       FROM source_collection_job j
       JOIN collection_source cs ON cs.id = j.collection_source_id
       JOIN source p ON p.id = cs.platform_id
       ${researchJobJoinSql("$12", "$5")}
       ${batchJoin}
       WHERE ($1::uuid[] IS NULL OR j.collection_source_id = ANY($1::uuid[]))
         AND ($2::text IS NULL OR j.status = $2)
         AND ($3::uuid IS NULL OR j.collection_source_id = $3)
         AND ($4 OR (j.requested_by_user_id = $5 AND j.requested_by_client_kind = 'browser'))
         AND ($8::uuid IS NULL OR j.request_json->>'projectId' = $8::text OR cb.id=ANY($9::uuid[]))
         AND ($10::uuid IS NULL OR j.id = $10)
         AND ($13::text IS NULL OR research.id = $13)
         AND ($14::text IS NULL
           OR ($14 = 'collect' AND j.purpose = 'collect')
           OR ($14 = 'scheduled' AND j.purpose = 'scheduled')
           OR ($14 = 'research' AND j.purpose IN ('collect', 'scheduled') AND j.operation = 'radar' AND p.code IN ('reddit', 'x')))
       ), page AS (
         ${grouped ? `SELECT (array_agg(id ORDER BY created_at DESC, id DESC))[1] AS id,
           (array_agg(keyword ORDER BY created_at DESC, id DESC))[1] AS keyword,
           max(research_id) AS research_id, max(created_at) AS created_at, count(*)::int AS "researchJobCount",
           array_agg(DISTINCT platform ORDER BY platform) AS "researchPlatforms",
           COALESCE(
             array_agg(valid_batch_id ORDER BY (valid_item_count > 0) DESC, created_at DESC, id DESC)
               FILTER (WHERE valid_batch_id IS NOT NULL),
             ARRAY[]::uuid[]
           ) AS "researchBatchIds",
           array_agg(DISTINCT source_id ORDER BY source_id) AS "researchSourceIds",
           count(*) FILTER (WHERE status IN ('queued','running','retrying') AND NOT paused AND phase IS DISTINCT FROM 'unknown')::int AS "researchActiveCount",
           (array_agg(id ORDER BY created_at DESC, id DESC))[1:50] AS run_ids
           FROM visible GROUP BY coalesce(research_id, id::text)` : "SELECT id, created_at, keyword, research_id FROM visible"}
         ORDER BY created_at DESC, id DESC LIMIT $6 OFFSET $7
       )
       SELECT j.id, j.collection_source_id AS "sourceId", cs.label AS "sourceLabel",
         page.keyword AS "researchKeyword", page.research_id AS "researchId",
         ${grouped ? `page."researchJobCount", page."researchPlatforms", page."researchBatchIds", page."researchSourceIds", page."researchActiveCount",
           COALESCE(totals.item_count, 0) AS "researchTotalItems", totals."publishedFrom", totals."publishedTo", runs."researchRuns",` : ""}
         p.code AS platform, j.status, j.purpose, j.operation, j.provider,
         j.provider_state->>'phase' AS phase, j.page_size AS "pageSize",
         j.records_processed AS "recordsProcessed", j.records_inserted AS "recordsInserted",
         j.records_updated AS "recordsUpdated", j.request_count AS "requestCount",
         j.request_duration_ms AS "requestDurationMs", j.error, j.failure_kind AS "failureKind",
         ${jobStopReason} AS "stopReason",
         j.from_at AS "from", j.to_at AS "to", j.exhausted,
         CASE WHEN j.provider='kaix' AND cs.target->>'type'='community' AND NOT cs.target ? 'query'
           AND j.request_json#>>'{approval,sourceRevision}'=cs.revision::text
           AND j.request_json#>>'{queryHints,replaceEngagementFilters}'='true'
           AND NOT (j.request_json->'queryHints' ?| ARRAY['minLikes','minComments','minCommentScore','minCommentReplies'])
           THEN cs.target->>'community' END AS "communityScope",
         j.result_summary->>'committedAt' AS "committedAt",
         j.result_summary->>'observedFrom' AS "observedFrom", j.result_summary->>'observedTo' AS "observedTo",
         j.provider_state->'datasetOffset' AS "datasetOffset",
         COALESCE(j.purchase_batch_id=j.id AND j.requested_by_user_id=$5 AND j.requested_by_client_kind='browser'
           AND j.purpose='collect' AND j.provider='kaix',false) AS "ownApproval",
         COALESCE(j.checkpoint->>'phase' IN ('hydrate_comments','sweep_passes','fanout') AND j.provider_run_id IS NULL AND j.provider_state->>'runId' IS NULL
           AND j.pages_committed>0 AND j.pages_committed<j.max_pages
           AND CASE WHEN jsonb_typeof(j.provider_state->'completedRuns')='array'
             THEN jsonb_array_length(j.provider_state->'completedRuns')=j.pages_committed ELSE false END
           AND j.request_json#>>'{approval,sourceRevision}'=cs.revision::text,false) AS "nextGroup",
         COALESCE(j.result_summary @> '{"paused":true}',false) AND j.status IN ('queued','running','retrying') AS paused,
         j.request_json->'limit' AS "targetPosts", j.request_json->'maxCommentPosts' AS "targetThreads",
         j.result_summary->'stages' AS stages, j.result_summary->'insertedEligibleText' AS "insertedEligibleText",
         CASE WHEN jsonb_typeof(j.checkpoint->'postIds')='array' THEN jsonb_array_length(j.checkpoint->'postIds') ELSE 0 END AS "remainingThreads",
         CASE WHEN $11 AND j.purchase_batch_id IS NOT NULL THEN (
           SELECT (b.limit_usd-COALESCE(sum(COALESCE(r.actual,r.reserved)),0))::text
           FROM source_purchase_batch b LEFT JOIN source_purchase_receipt r ON r.purchase_batch_id=b.id
           WHERE b.id=j.purchase_batch_id GROUP BY b.id
         ) END AS "batchRemainingUsd",
         j.result_summary->'accounting'->'filteredOutOfWindow' AS "filteredOutOfWindow",
         j.result_summary->'accounting'->'duplicatesSkipped' AS "duplicatesSkipped",
         j.result_summary->'accounting'->'overflowCount' AS "overflowCount",
         j.records_processed-j.records_inserted-j.records_updated AS unchanged,
         cb.item_count AS "uniqueItems",
         CASE WHEN cb.id IS NOT NULL AND $10::uuid IS NOT NULL THEN (
           SELECT count(*)::int FROM collection_batch_item i JOIN content c ON c.id=i.content_id
           WHERE i.batch_id=cb.id AND c.availability='available' AND c.eligible_text
         ) END AS "eligibleText",
         CASE WHEN $11 THEN (SELECT jsonb_agg(totals) FROM (
           SELECT unit, sum(actual)::text AS settled, count(*) FILTER (WHERE actual IS NULL)::int AS pending
           FROM source_purchase_receipt WHERE job_id=j.id GROUP BY unit ORDER BY unit
         ) totals) END AS charges,
         j.pages_committed AS "pagesCommitted",
         j.result_summary->'accounting'->'rawScanned' AS "rawScanned",
         j.result_summary->'accounting'->'commentSample' AS "commentSample",
         CASE WHEN j.provider='kaix' AND j.purpose='collect' AND cs.content_kind='post'
           THEN j.result_summary->'accounting'->'acceptedPrimary' END AS "acceptedPosts",
         CASE WHEN j.provider='kaix' AND j.purpose='collect' AND cs.content_kind='post'
           THEN j.result_summary->'accounting'->'acceptedSecondary' END AS "acceptedComments",
         j.created_at AS "createdAt", j.finished_at AS "finishedAt",
         j.requested_by_user_id AS "requestedByUserId",
         j.requested_by_client_kind AS "requestedByClientKind",
         cb.id AS "batchId",
         j.request_json->>'projectId' AS "projectId"
       FROM page
       JOIN source_collection_job j ON j.id=page.id
       JOIN collection_source cs ON cs.id=j.collection_source_id
       JOIN source p ON p.id=cs.platform_id
       ${batchJoin}
       ${grouped ? `LEFT JOIN (
         SELECT head_id, count(*)::int AS item_count, min(published) AS "publishedFrom", max(published) AS "publishedTo"
         FROM (
           SELECT members.head_id, COALESCE(c.created_at_source, min(d.first_fetched_at)) AS published
           FROM (
             -- Aggregate the page together, excluding the lookahead. Repeated runs
             -- of the same source only need one discovery lookup per content item.
             SELECT DISTINCT heads.id AS head_id, b.collection_source_id, i.content_id
             FROM (SELECT id, "researchBatchIds" FROM page ORDER BY created_at DESC, id DESC LIMIT ($6::int - 1)) heads
             CROSS JOIN LATERAL unnest(heads."researchBatchIds") AS batches(batch_id)
             JOIN collection_batch b ON b.id=batches.batch_id
             JOIN collection_batch_item i ON i.batch_id=b.id
           ) members
           JOIN content c ON c.id=members.content_id AND c.availability='available'
           JOIN content_discovery d ON d.content_id=c.id AND d.collection_source_id=members.collection_source_id
           GROUP BY members.head_id, c.id
         ) items
         GROUP BY head_id
       ) totals ON totals.head_id=page.id
       CROSS JOIN LATERAL (
         SELECT jsonb_agg(jsonb_build_object(
             'id', j.id,
             'sourceId', j.collection_source_id,
             'sourceLabel', cs.label,
             'platform', p.code,
             'purpose', j.purpose,
             'status', j.status,
             'phase', j.provider_state->>'phase',
             'paused', (COALESCE(j.result_summary @> '{"paused":true}', false) AND j.status IN ('queued','running','retrying')),
             'recordsProcessed', COALESCE(j.records_processed, 0),
             'recordsInserted', COALESCE(j.records_inserted, 0),
             'batchId', cb.id,
             'uniqueItems', cb.item_count,
             'from', to_char(j.from_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
             'to', to_char(j.to_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
             'createdAt', to_char(j.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
             'finishedAt', to_char(j.finished_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
           ) ORDER BY j.created_at DESC, j.id DESC) AS "researchRuns"
         FROM source_collection_job j
         JOIN collection_source cs ON cs.id=j.collection_source_id
         JOIN source p ON p.id=cs.platform_id
         ${batchJoin}
         WHERE j.id=ANY(page.run_ids)
       ) runs` : ""}
       ORDER BY j.created_at DESC, j.id DESC`,
      [
        actor.allowedSourceIds,
        request.query.status ?? null,
        request.query.sourceId ?? null,
        isAdmin && !request.query.mine && !grouped,
        actor.userId,
        limit + 1,
        offset,
        projectId ?? null,
        batchIds,
        request.query.jobId ?? null,
        isAdmin && actor.clientKind === "browser",
        actor.clientKind === "browser",
        request.query.researchId ?? null,
        request.query.purpose ?? null,
        isAdmin,
      ],
    );
    const nextOffset = rows.length > limit ? offset + limit : null;
    if (nextOffset !== null) rows.pop();
    const emails = isAdmin
      ? await getUserEmailsByIds(
          pool,
          rows.map((r) => r.requestedByUserId).filter((v): v is string => Boolean(v)),
        )
      : new Map<string, string>();
    const jobs = rows.map(r => {
      const stages: CollectionStage[] | null = Array.isArray(r.stages) ? r.stages : null;
      const charges: { unit: string; settled: string | null; pending: number }[] = r.charges ?? [];
      const pending = charges.some(c => c.pending > 0);
      const active = ["queued", "running", "retrying"].includes(r.status);
      const gaps: string[] = [];
      if (r.provider === "kaix") gaps.push("bounded_sample");
      if (r.acceptedPosts != null && r.acceptedPosts < r.targetPosts) gaps.push("post_target_shortfall");
      if (r.commentSample?.covered < r.commentSample?.requested) gaps.push("missing_replies");
      if (r.remainingThreads) gaps.push("pending_threads");
      if (r.overflowCount) gaps.push("overflow");
      if (r.filteredOutOfWindow) gaps.push("outside_window");
      const costStatus = charges.length !== 1 ? "unavailable" : pending ? "pending" : active ? "in_progress"
        : r.insertedEligibleText == null ? "legacy" : r.insertedEligibleText === 0 ? "no_new_text" : "settled";
      const {ownApproval, nextGroup, ...summary} = r;
      const buyer = ownApproval && actor.role !== "viewer" && actor.clientKind === "browser";
      const receipt: CollectionReceipt = {
        canPause: buyer && active && !r.paused && r.phase !== "unknown",
        stages, paused: r.paused, coverageGaps: gaps, remainingThreads: r.remainingThreads,
        completedGroups: stages?.filter(s => s.stage === "comments" && !["in_progress_chunk", "failed"].includes(s.stopReason)).length ?? null,
        insertedEligibleText: r.insertedEligibleText, costStatus,
        costPerInsertedEligibleText: costStatus === "settled"
          ? { unit: charges[0].unit, amount: (Number(charges[0].settled) / r.insertedEligibleText).toFixed(10) } : null,
        resumeAction: r.phase === "unknown" ? "reconcile" : r.paused && buyer ? "resume" : active ? "wait"
          : ["running","reading"].includes(r.phase) ? "continue_run" : pending ? "reconcile"
          : r.status === "cancelled" && !r.phase && r.remainingThreads && buyer && nextGroup &&
            charges.length && Number(r.batchRemainingUsd)>0 ? "confirm_next_group" : null,
      };
      return { ...summary, ...receipt, requesterEmail: isAdmin && r.requestedByUserId ? (emails.get(r.requestedByUserId) ?? null) : null };
    });
    return { jobs, nextOffset, scope: isAdmin && !request.query.mine && !grouped ? "all" : "personal" };
  });
  api.get("/v1/source-jobs", { config: { auth: { access: "authenticated", machineScope: "read" } }, schema: { querystring: JobStatusQuery } }, async (request) => {
    const isViewer = request.actor!.role === "viewer";
    const { rows } = await pool.query(
      `SELECT id,status,provider,provider_state->>'phase' AS phase,error,next_run_at,
        request_count,records_processed,records_inserted,records_updated
       FROM source_collection_job
       WHERE id=ANY($1::uuid[])
         AND ($2::uuid[] IS NULL OR collection_source_id=ANY($2::uuid[]))
         AND ($3 OR (requested_by_user_id=$4 AND requested_by_client_kind='browser'))`,
      [request.query.ids.split(","), request.actor!.allowedSourceIds, !isViewer, request.actor!.userId],
    );
    return { jobs: rows };
  });
  api.get(
    "/v1/source-jobs/:id",
    { config: { auth: { access: "authenticated", machineScope: "read" } }, schema: { params: ParamsId } },
    async (request) => {
      const job = (
        await pool.query("SELECT * FROM source_collection_job WHERE id=$1", [
          request.params.id,
        ])
      ).rows[0];
      if (!job) fail(404, "Job not found");
      assertSource(request.actor!, job.collection_source_id);
      if (
        request.actor!.role === "viewer" &&
        (job.requested_by_user_id !== request.actor!.userId || job.requested_by_client_kind !== "browser")
      ) {
        fail(403, "You can only inspect your own collection jobs");
      }
      if(request.actor!.clientKind==='browser' && request.actor!.role!=='viewer'){
        const {rows:purchases}=await pool.query('SELECT dispatch_id,provider,day,unit,estimated,reserved,actual,settlement_reference FROM source_purchase_receipt WHERE job_id=$1 ORDER BY day,dispatch_id',[job.id]);
        return {job,purchases};
      }
      return { job };
    },
  );
  api.post(
    "/v1/source-jobs/:id/reconcile",
    {
      config: { auth: { access: "admin_mfa", browserOnly: true } },
      schema: {
        params: ParamsId,
        body: Type.Union([
          Type.Object({ runId: Type.String({ pattern: "^[A-Za-z0-9]{1,64}$" }), verifiedRunBelongsToJob: Type.Literal(true) }, { additionalProperties: false }),
          Type.Object({ confirmedRemoteTerminal: Type.Literal(true) }, { additionalProperties: false }),
          Type.Object({ confirmedRemoteRunAbsent: Type.Literal(true) }, { additionalProperties: false }),
          Type.Object({dispatchId:Type.String({format:"uuid"}),unit:Type.Union([Type.Literal("USD"),Type.Literal("credits")]),actual:Type.Number({minimum:0,maximum:1000000000}),invoiceReference:Type.String({minLength:1,maxLength:160})},{additionalProperties:false}),
        ]),
      },
    },
    async (request) => {
      const result = await transaction(pool, async (client) => {
        const { rows: [found] } = await client.query("SELECT collection_source_id FROM source_collection_job WHERE id=$1", [request.params.id]);
        if (!found) fail(404, "Job not found");
        await lockSource(client, request.actor!, found.collection_source_id, false);
        const { rows: [job] } = await client.query(
          "SELECT *,lease_until>now() AS leased FROM source_collection_job WHERE id=$1 FOR UPDATE", [request.params.id],
        );
        if ("invoiceReference" in request.body) {
          const b=request.body;
          if(job.leased)fail(409,"Dispatch is still running");
          const receipt=await client.query("UPDATE source_purchase_receipt SET actual=$4,settlement_reference=$5 WHERE job_id=$1 AND dispatch_id=$2 AND unit=$3 AND actual IS NULL RETURNING dispatch_id",[job.id,b.dispatchId,b.unit,b.actual,b.invoiceReference]);
          if(!receipt.rowCount)fail(409,"No unsettled purchase matching this job, dispatch and billing unit");
          await audit(client,request.actor!,"collection.settle_invoice",job.id);
          return {jobId:job.id,recoveryQueued:false};
        }
        const unknownStart = job && ["starting", "unknown"].includes(job.provider_state.phase) &&
          !job.provider_state.runId && !job.provider_run_id;
        const terminalKnownRun = job && "confirmedRemoteTerminal" in request.body &&
          ["failed", "cancelled"].includes(job.status) && job.provider_state.phase === "running" &&
          (job.provider_state.runId || job.provider_run_id);
        const supportsRun = job ? providerSupportsRunReconcile(job.provider, providers) : false;
        const supportsHttpReceipt = Boolean(job && !supportsRun && providerCredentialVendor(job.provider, providers) !== null && unknownStart && !("runId" in request.body));
        if (!job || (!supportsRun && !supportsHttpReceipt) || job.leased ||
            ("confirmedRemoteRunAbsent" in request.body && job.provider_state.dispatchSettled !== true) ||
            (!unknownStart && !terminalKnownRun))
          fail(409, "Job has no reconcilable Apify receipt");
        if ("runId" in request.body) {
          await client.query(
            `UPDATE source_collection_job SET status='queued',provider_run_id=$2,
              provider_state=(provider_state-'datasetId'-'remoteStatus')||jsonb_build_object('phase','running','runId',$2::text),
              next_run_at=now(),lease_token=NULL,lease_until=NULL,finished_at=NULL,error=NULL WHERE id=$1`,
            [job.id, request.body.runId],
          );
          await audit(client, request.actor!, "collection.reconcile_run", job.id);
        } else {
          const absent = "confirmedRemoteRunAbsent" in request.body;
          if(absent&&job.provider_state.dispatchId)await client.query("UPDATE source_purchase_receipt SET actual=0,settlement_reference='admin-confirmed-no-run' WHERE job_id=$1 AND dispatch_id=$2 AND actual IS NULL",[job.id,job.provider_state.dispatchId]);
          else if (supportsHttpReceipt && job.provider_state.dispatchId) {
            await client.query("UPDATE source_purchase_receipt SET actual=reserved,settlement_reference='admin-confirmed-terminal' WHERE job_id=$1 AND dispatch_id=$2 AND actual IS NULL",[job.id,job.provider_state.dispatchId]);
          }
          await client.query(
            `UPDATE source_collection_job SET status=CASE WHEN status='cancelled' THEN 'cancelled' ELSE 'failed' END,
              provider_state=provider_state||jsonb_build_object('phase','resolved','resolution',$2::text,'resolvedAt',now()),
              lease_token=NULL,lease_until=NULL,finished_at=COALESCE(finished_at,now()) WHERE id=$1`,
            [job.id, absent ? "remote_run_absent_confirmed" : "remote_terminal_confirmed"],
          );
          await client.query(
            `UPDATE collection_source SET automatic_collection_blocked=FALSE WHERE id=$1
             AND NOT EXISTS (SELECT 1 FROM source_collection_job WHERE collection_source_id=$1
               AND provider_state->>'phase' IN ('starting','unknown'))`,
            [found.collection_source_id],
          );
          await audit(client, request.actor!, absent ? "collection.reconcile_absent" : "collection.reconcile_terminal", job.id);
        }
        return { jobId: job.id, recoveryQueued: "runId" in request.body };
      });
      if (result.recoveryQueued) await notifyChannel(pool, "collection_jobs_ready");
      return result;
    },
  );
  for (const action of ["cancel", "retry", "continue", "pause", "resume"] as const) {
    api.post(
      `/v1/source-jobs/:id/${action}`,
      {
        config: { auth: { access: "viewer_write", machineScope: "collect" } },
        schema: {
          params: ParamsId,
          body: Type.Object(
            {
              acknowledgePotentialCharge: Type.Optional(Type.Boolean()),
            },
            { additionalProperties: false },
          ),
        },
      },
      async (request) => {
        const res = await transaction(pool, async (client) => {
          const found = (
            await client.query(
              "SELECT collection_source_id FROM source_collection_job WHERE id=$1",
              [request.params.id],
            )
          ).rows[0];
          if (!found) fail(404, "Job not found");
          const source = await lockSource(
            client,
            request.actor!,
            found.collection_source_id,
          );
          const job = (
            await client.query(
              "SELECT * FROM source_collection_job WHERE id=$1 FOR UPDATE",
              [request.params.id],
            )
          ).rows[0];
          if (
            request.actor!.role === "viewer" &&
            (job.requested_by_user_id !== request.actor!.userId || job.requested_by_client_kind !== "browser")
          ) {
            fail(403, "You can only manage your own collection jobs");
          }
          const phase = job.provider_state.phase;
          const unresolved = ["starting", "unknown"].includes(phase);
          if (action === "pause" || action === "resume") {
            const actor = request.actor!;
            const originalBuyer = actor.userId === job.requested_by_user_id && actor.clientKind === job.requested_by_client_kind &&
              (actor.clientKind === "machine" ? actor.sessionId === job.purchase_batch_id :
                actor.role !== "viewer" && job.purchase_batch_id === job.id);
            if (!originalBuyer) fail(403, "Original buyer required");
            if (job.provider !== "kaix" || !job.purchase_batch_id || job.purpose !== "collect" ||
                !["queued","running","retrying"].includes(job.status) || phase === "unknown")
              fail(409, "Only an active Kaix purchase can be paused or resumed");
            await client.query(
              `UPDATE source_collection_job SET result_summary=CASE WHEN $2 THEN
                COALESCE(result_summary,'{}')||'{"paused":true}'::jsonb ELSE result_summary-'paused' END WHERE id=$1`,
              [job.id, action === "pause"],
            );
          } else if (action === "cancel") {
            if (unresolved)
              await client.query(
                "UPDATE collection_source SET automatic_collection_blocked=TRUE WHERE id=$1",
                [source.id],
              );
            await client.query(
              "UPDATE source_collection_job SET status='cancelled',lease_token=NULL,lease_until=NULL,finished_at=NOW() WHERE id=$1",
              [job.id],
            );
          } else {
            if (
              !["failed", "cancelled", "queued", "retrying"].includes(
                job.status,
              )
            )
              fail(409, "Job cannot be resumed in its current state");
            if (job.status === "retrying" && job.provider_state.providerCooldown)
              fail(409, "Provider cooldown in progress; the worker will resume automatically");
            // Between paid pages there is no current Run. Only the original buyer can
            // explicitly authorize the next unstarted page after settling prior receipts.
            const actor = request.actor!;
            const checkpointPhase = job.checkpoint && typeof job.checkpoint === "object" && !Array.isArray(job.checkpoint)
              ? (job.checkpoint as Record<string, unknown>).phase : undefined;
            const nextKaixStage = action === "continue" && request.body.acknowledgePotentialCharge === true &&
              job.provider === "kaix" && job.status === "cancelled" && job.purpose === "collect" &&
              !phase && !job.provider_run_id && !job.provider_state.runId &&
              ["hydrate_comments", "sweep_passes", "fanout"].includes(String(checkpointPhase)) &&
              job.pages_committed > 0 && job.pages_committed < job.max_pages &&
              job.provider_state.completedRuns?.length === job.pages_committed &&
              actor.userId === job.requested_by_user_id && actor.clientKind === job.requested_by_client_kind &&
              (actor.clientKind === "machine" ? job.purchase_batch_id === actor.sessionId :
                actor.role !== "viewer" && job.purchase_batch_id === job.id && job.request_json.approval?.sourceRevision === source.revision);
            const nextHttpStage = action === "continue" && request.body.acknowledgePotentialCharge === true &&
              !isApifyProvider(job.provider, providers) && providerCredentialVendor(job.provider, providers) !== null &&
              ["failed", "cancelled"].includes(job.status) && job.purpose === "collect" &&
              !unresolved && !job.provider_run_id && !job.provider_state.runId &&
              job.checkpoint !== null && job.pages_committed > 0 && job.pages_committed < job.max_pages &&
              actor.userId === job.requested_by_user_id && actor.clientKind === job.requested_by_client_kind;
            const nextStage = nextKaixStage || nextHttpStage;
            if (nextKaixStage) {
              const { rows: [ledger] } = await client.query(
                `SELECT count(*)::int AS settled FROM source_purchase_receipt
                 WHERE job_id=$1 AND purchase_batch_id=$2 AND actual IS NOT NULL`, [job.id, job.purchase_batch_id]);
              if (ledger.settled !== job.request_count) fail(409, "Settle previous purchases before advancing the batch");
            }
            if (action === "continue" && !nextStage && !["running", "reading"].includes(phase))
              fail(409, "No persisted run to continue");
            if (unresolved)
              fail(409, "Reconcile the unknown paid run before retrying");
            if (job.operation === "hydrate" && typeof job.request_json?.postId === "string" &&
                !(await tryReserveHydrationPost(client, job.request_json.postId, { jobId: job.id }))) {
              fail(409, "A hydration for this post is already active or awaiting recovery");
            }
            const resume = ["running", "reading"].includes(phase);
            if (!resume && !nextStage && (phase === "resolved" || job.provider_run_id || job.provider_state.runId ||
                (Array.isArray(job.provider_state.completedRuns) && job.provider_state.completedRuns.length)))
              fail(409, "Create a new job for a new paid run; this receipt is retained");
            if (!resume && (await client.query(
              `SELECT 1 FROM source_collection_job WHERE collection_source_id=$1
               AND provider_state->>'phase' IN ('starting','unknown') LIMIT 1`, [source.id],
            )).rowCount) fail(409, "Reconcile the unknown paid run before retrying");
            if (!resume && request.actor!.role === "viewer") {
              const pageSize = job.page_size ?? 20;
              const refresh = Array.isArray(job.request_json?.externalIds);
              const targetType = job.operation === "hydrate" ? "post" : source.target.type;
              const demand = refresh
                ? { provider: job.provider, limit: pageSize, resources: pageSize }
                : viewerCollectionDemand(job.provider, targetType, pageSize, job.request_json ?? {}, job.max_pages === 1);
              await admitViewerCollection(client, request.actor!, { sourceId: source.id, ...demand });
            }
            await client.query(
              `UPDATE source_collection_job SET status='queued',provider_state=$2,provider_run_id=$3,
          next_run_at=NOW(),lease_token=NULL,lease_until=NULL,finished_at=NULL,error=NULL,failure_kind=NULL,page_request_attempts=CASE WHEN $4 THEN page_request_attempts ELSE 0 END WHERE id=$1`,
              [
                job.id,
                resume || nextKaixStage ? job.provider_state : {},
                resume ? job.provider_run_id : null,
                resume,
              ],
            );
            await client.query(
              `UPDATE collection_source SET automatic_collection_blocked=FALSE WHERE id=$1
               AND NOT EXISTS (SELECT 1 FROM source_collection_job WHERE collection_source_id=$1
                 AND provider_state->>'phase' IN ('starting','unknown'))`,
              [source.id],
            );
          }
          await audit(client, request.actor!, `collection.${action}`, job.id);
          return { jobId: job.id };
        });
        if (action !== "cancel") await notifyChannel(pool, "collection_jobs_ready");
        return res;
      },
    );
  }
  api.post(
    "/v1/sources/:id/unblock",
    {
      config: { auth: { access: "admin", machineScope: "collect" } },
      schema: {
        params: ParamsId,
        body: Type.Object(
          { acknowledgePotentialCharge: Type.Boolean() },
          { additionalProperties: false },
        ),
      },
    },
    async (request) =>
      transaction(pool, async (client) => {
        const source = await lockSource(
          client,
          request.actor!,
          request.params.id,
        );
        const unresolved = (
          await client.query(
            `SELECT 1 FROM source_collection_job WHERE collection_source_id=$1
      AND provider_state->>'phase' IN ('starting','unknown')`,
            [source.id],
          )
        ).rowCount;
        if (unresolved)
          fail(409, "Reconcile the unknown paid run before unblocking");
        await client.query(
          "UPDATE collection_source SET automatic_collection_blocked=FALSE WHERE id=$1",
          [source.id],
        );
        await audit(client, request.actor!, "collection.unblock", source.id);
        return { unblocked: true };
      }),
  );
}
