import { providerBudgetBounds } from "../../../packages/contracts/src/collection-budget";
import { createHash, randomUUID } from "node:crypto";
import { Type, type Static } from "@sinclair/typebox";
import type { FastifyInstance } from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import { IdempotencyHeaders, NullableText, ParamsId, SourceGroup, SourceLocale, SourceTier } from "../../../packages/contracts/src/common";
import {
  Collect,
  FallbackProvider,
  FeedLane,
  ReaderPolicy,
  Ingest,
  PublicSourceDirectory,
  Source,
  SourceBatchUpdateBody,
  SourceFetchPolicy,
  SourceInput,
  SourceListQuery,
  SourceCoverageQuery,
  type SourceCoverage,
  SourceOwner,
  SourceSchedule,
  SourceTags,
} from "../../../packages/contracts/src/collection";
import type { ContentProvider } from "../../connectors/shared/content-provider.interface";
import { notifyChannel } from "../../platform/pg-notify";
import { fail } from "../../shared/errors";
import { transaction } from "../../storage/db";
import { canonical, commitContentBatch, prepareContentBatch, sourceDiscoveryDays } from "../content/index";
import { getGlobalSocialBudget, socialResourcesReservedToday, updateGlobalSocialBudget } from "./automatic-hydration";
import { sourcePreviewRoute, validateDomainLane, validateFallback, validateSource } from "./config";
import { batchRoutes, contentVisibility, recordCommittedBatch, type RequireWritableProject } from "./batches";
import { planRoutes } from "./plans";
import { sourceImportRoute } from "./import";
import { subscriptionRoutes } from "./subscriptions";
import { enqueueCollectionForSource } from "./managed";
import { assertSource, audit, insertSource, jobStopReason, listPublicSources, listSources, lockSource, removeOrArchiveSource, sourceSelect } from "./sql";

const PatchSourceBody = Type.Object(
  {
    label: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
    sourceGroup: Type.Optional(SourceGroup),
    tags: Type.Optional(SourceTags),
    locale: Type.Optional(SourceLocale),
    fetchPolicy: Type.Optional(SourceFetchPolicy),
    fallbackProvider: Type.Optional(Type.Union([FallbackProvider, Type.Null()])),
    schedule: Type.Optional(SourceSchedule),
    tier: Type.Optional(SourceTier),
    ownerEntityId: Type.Optional(SourceOwner),
    feedLane: Type.Optional(FeedLane),
    readerPolicy: Type.Optional(ReaderPolicy),
    qualityGrade: Type.Optional(NullableText),
    state: Type.Optional(Type.Union([Type.Literal("active"), Type.Literal("paused"), Type.Literal("archived")])),
    revision: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);

async function applySourcePatch(
  client: PoolClient,
  actor: Actor,
  sourceId: string,
  body: Static<typeof PatchSourceBody>,
  providers: ContentProvider[],
) {
  assertSource(actor, sourceId);
  const source = (await client.query("SELECT * FROM collection_source WHERE id=$1 FOR UPDATE", [sourceId])).rows[0];
  if (!source) fail(404, "Source not found");
  if (source.revision !== body.revision) fail(409, "Source changed; reload before saving");
  if (["arctic_shift", "twitterapi_io"].includes(source.primary_provider)) {
    fail(409, "Retired provider cannot be reactivated");
  }
  if (body.label !== undefined && !body.label.trim()) fail(422, "Source label cannot be blank");
  if ((body.schedule || body.tier || body.ownerEntityId !== undefined) && actor.clientKind !== "browser") {
    fail(403, "Configure scheduling and authority from a browser administrator session");
  }
  if (body.schedule?.enabled && source.delivery_mode !== "pull") {
    fail(422, "Automatic scheduling requires a pull source");
  }
  validateDomainLane(source.platform, body.feedLane ?? source.feed_lane);
  if (body.fallbackProvider) {
    validateFallback(providers, {
      primary: source.primary_provider,
      fallback: body.fallbackProvider,
      delivery: source.delivery_mode,
      target: source.target,
      kind: source.content_kind,
    });
  }
  const pick = <T>(val: T | undefined, prev: T) => (val === undefined ? prev : val);
  await client.query(
    `UPDATE collection_source SET label=$2,state=$3,fallback_provider=$4,revision=revision+1,updated_at=NOW(),
      schedule=COALESCE($5::jsonb,schedule),next_due_at=CASE WHEN $5::jsonb IS NULL THEN next_due_at
        WHEN $5::jsonb @> '{"enabled":true}' THEN now() END,
      tier=COALESCE($6,tier),owner_entity_id=$7,source_group=$8,tags=$9,locale=$10,fetch_policy=$11::jsonb,
      feed_lane=COALESCE($12,feed_lane),quality_grade=$13,reader_policy=COALESCE($14,reader_policy)
      WHERE id=$1`,
    [
      source.id, body.label ?? source.label, body.state ?? source.state,
      pick(body.fallbackProvider, source.fallback_provider), body.schedule ?? null, body.tier ?? null,
      pick(body.ownerEntityId, source.owner_entity_id), pick(body.sourceGroup, source.source_group),
      pick(body.tags, source.tags), pick(body.locale, source.locale), pick(body.fetchPolicy, source.fetch_policy),
      body.feedLane ?? null, pick(body.qualityGrade, source.quality_grade ?? null),body.readerPolicy??null,
    ],
  );
  if (body.state && body.state !== "active") {
    await client.query(
      "UPDATE source_collection_job SET status='cancelled',finished_at=NOW(),lease_token=NULL,lease_until=NULL WHERE collection_source_id=$1 AND status IN ('queued','retrying') AND provider_state='{}'",
      [source.id],
    );
  }
  if (body.schedule && !body.schedule.enabled) {
    await client.query(
      "UPDATE source_collection_job SET status='cancelled',finished_at=now() WHERE collection_source_id=$1 AND purpose='scheduled' AND status IN ('queued','retrying') AND provider_state='{}'",
      [source.id],
    );
  }
  if (body.schedule) await audit(client, actor, "source.schedule.updated", source.id);
  return { updated: true };
}

export async function collectionRoutes(
  app: FastifyInstance,
  pool: Pool,
  providers: ContentProvider[],
  requireWritableProject?: RequireWritableProject,
  listProjectBatchIds?: (db: Pool, actor: Actor, id: string) => Promise<string[]>,
  options?: {
    signQuote: (value: string) => string;
    onBatchDiscarded?: (client: PoolClient, batchId: string) => Promise<string[]>;
    getCredentialState?: (provider: string) => "ok" | "missing" | "network_disabled";
  },
) {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  sourcePreviewRoute(app, providers);
  subscriptionRoutes(app, pool, providers);
  await sourceImportRoute(app, pool, providers);
  await batchRoutes(app, pool, requireWritableProject && listProjectBatchIds
    ? {
        assertWritable: requireWritableProject,
        listBatchIds: listProjectBatchIds,
        onBatchDiscarded: options?.onBatchDiscarded,
      }
    : options?.onBatchDiscarded
      ? {
          assertWritable: async () => undefined,
          listBatchIds: async () => [],
          onBatchDiscarded: options.onBatchDiscarded,
        }
      : undefined);
  await planRoutes(app, pool, providers, requireWritableProject, options?.getCredentialState, options?.signQuote);
  api.get(
    "/v1/public/sources",
    {
      config: { auth: { access: "public_read", machineScope: "read" } },
      schema: { response: { 200: PublicSourceDirectory } },
    },
    async (request) => listPublicSources(pool, request.actor!),
  );
  api.get(
    "/v1/sources",
    {
      config: { auth: { access: "authenticated", machineScope: "read" } },
      schema: {
        querystring: SourceListQuery,
        response: { 200: Type.Object({ sources: Type.Array(Source), capabilities: Type.Any() }) },
      },
    },
    async (request) => ({
      sources: await listSources(pool, request.actor!, request.query),
      capabilities: providers.map((provider) => provider.capability),
    }),
  );
  api.get("/v1/sources/coverage", {
    config: { auth: { access: "authenticated", machineScope: "read" } },
    schema: { querystring: SourceCoverageQuery },
  }, async (request): Promise<SourceCoverage> => {
    const actor = request.actor!;
    const ids = request.query.ids.toLowerCase().split(",");
    for (const id of ids) assertSource(actor, id);
    const to = new Date().toISOString();
    const from = new Date(Date.parse(to.slice(0, 10)) - (Number(request.query.days) - 1) * 86400000).toISOString();
    const [daily, scheduled, progress] = await Promise.all([
      sourceDiscoveryDays(pool, actor, ids, from, to, contentVisibility(actor)),
      pool.query<SourceCoverage["scheduled"][number]>(
        `SELECT DISTINCT ON (collection_source_id) collection_source_id AS "sourceId", status,
          CASE WHEN status IN ('queued','retrying') THEN next_run_at END AS "nextAttempt",
          finished_at AS "finishedAt", records_inserted AS inserted
         FROM source_collection_job WHERE collection_source_id=ANY($1::uuid[])
           AND purpose='scheduled' AND operation='radar'
         ORDER BY collection_source_id,created_at DESC,id DESC`, [ids]),
      pool.query<SourceCoverage["progress"][number]>(
        `WITH runs AS (
          SELECT j.collection_source_id AS source_id,j.id,j.provider,j.created_at,j.finished_at,j.status,
            COALESCE((cs.schedule->>'cadenceSeconds')::int,3600) AS cadence,
            j.records_inserted,j.records_updated,j.records_processed,j.result_summary,j.coverage,
            j.provider_state->>'phase' AS phase, ${jobStopReason} AS reason,
            CASE WHEN j.purpose='refresh' THEN 'metrics' WHEN j.operation='hydrate' THEN 'comments'
              WHEN j.purpose='scheduled' THEN 'scheduled' ELSE 'discovery' END AS lane,
            CASE WHEN j.operation='radar' AND j.provider=cs.primary_provider AND j.status='succeeded'
              AND (j.purpose<>'scheduled' OR j.exhausted OR j.provider='kaix')
              AND NOT (j.request_json ?| ARRAY['queryHints','projectId']) AND j.to_at<=now()
              THEN j.to_at - make_interval(secs => COALESCE((cs.schedule->>'overlapSeconds')::int,300)) END AS resume_from
          FROM source_collection_job j JOIN collection_source cs ON cs.id=j.collection_source_id
          WHERE j.collection_source_id=ANY($1::uuid[]) AND j.purpose<>'ingest'
            AND ($2 OR j.purpose='scheduled' OR (j.requested_by_user_id=$3 AND j.requested_by_client_kind='browser'))
        ), ranked AS (
          SELECT *, row_number() OVER w AS rn,lead(id) OVER w AS previous_id,lead(provider) OVER w AS previous_provider,
            count(*) FILTER (WHERE status<>'succeeded' OR records_inserted>0)
              OVER w AS breaks
          FROM runs WINDOW w AS (PARTITION BY source_id,lane ORDER BY created_at DESC,id DESC)
        ), history AS (
          SELECT source_id,lane,max(finished_at) FILTER (WHERE status='succeeded') AS success,
            max(COALESCE((result_summary->>'lastInsertedAt')::timestamptz,finished_at)) FILTER (WHERE records_inserted>0) AS added,
            count(*) FILTER (WHERE breaks=0)::int AS zeros,max(resume_from) AS resume,
            bool_or(phase='unknown') AS unresolved
          FROM ranked GROUP BY source_id,lane
        )
        SELECT source_id AS "sourceId",lane,id AS "jobId",status,provider,created_at AS "createdAt",
          success AS "lastSuccessAt",added AS "lastInsertedAt",zeros AS "zeroNewRuns",
          result_summary->>'committedAt' AS "committedAt",coverage,
          COALESCE(unresolved,false) AS "pendingReconciliation",
          reason AS "stopReason",
          repeated AS "repeatedSample",
          CASE WHEN repeated THEN finished_at + make_interval(secs => cadence*2) END AS "nextCheckAt",
          CASE WHEN status='succeeded' AND NOT repeated AND NOT COALESCE(unresolved,false) AND resume_from IS NOT NULL THEN resume END AS "nextFrom",
          records_inserted AS inserted,records_updated AS updated,records_processed-records_inserted-records_updated AS unchanged,
          result_summary#>'{accounting,duplicatesSkipped}' AS "duplicatesSkipped"
        FROM ranked JOIN history USING(source_id,lane)
        CROSS JOIN LATERAL (SELECT CASE WHEN zeros>=2 AND provider='kaix' AND previous_provider=provider THEN EXISTS (
          SELECT 1 FROM collection_batch a JOIN collection_batch b ON b.job_id=previous_id
          WHERE a.job_id=ranked.id AND a.discarded_at IS NULL AND b.discarded_at IS NULL
            AND a.item_count>0 AND a.item_count=b.item_count AND NOT EXISTS (
              SELECT 1 FROM collection_batch_item i WHERE i.batch_id=a.id AND NOT EXISTS (
                SELECT 1 FROM collection_batch_item j WHERE j.batch_id=b.id AND j.content_id=i.content_id))
        ) ELSE false END AS repeated) overlap_check
        WHERE rn=1 ORDER BY source_id,lane`,
        [ids, actor.role !== "viewer", actor.userId]),
    ]);
    return { from, to, daily, scheduled: scheduled.rows, progress: progress.rows };
  });
  api.get(
    "/v1/sources/budgets",
    { config: { auth: { access: "admin", browserOnly: true } } },
    async (request) => {
      if (request.actor!.clientKind !== "browser" || request.actor!.role === "viewer") {
        fail(403, "Administrator browser session required");
      }
      return {
        budgets: (
          await pool.query(
            `WITH clock AS (
               SELECT (NOW() AT TIME ZONE 'UTC')::date AS today, date_trunc('month',NOW() AT TIME ZONE 'UTC')::date AS month_start
             )
             SELECT b.provider,b.enabled,b.daily_requests,b.monthly_requests,b.daily_resources,b.monthly_resources,b.minimum_interval_ms,b.revision,
               usage.requests_today,usage.requests_month,usage.resources_today,usage.resources_month
             FROM source_provider_budget b CROSS JOIN clock
             CROSS JOIN LATERAL (
               SELECT COALESCE(SUM(requests) FILTER (WHERE day=clock.today),0)::float8 AS requests_today,
                 COALESCE(SUM(requests),0)::float8 AS requests_month,
                 COALESCE(SUM(resources_reserved) FILTER (WHERE day=clock.today),0)::float8 AS resources_today,
                 COALESCE(SUM(resources_reserved),0)::float8 AS resources_month
               FROM source_provider_usage WHERE provider=b.provider AND day BETWEEN clock.month_start AND clock.today
             ) usage
             WHERE b.provider=ANY($1::text[]) ORDER BY b.provider`,
            [providers.map((provider) => provider.capability.provider)],
          )
        ).rows,
      };
    },
  );
  api.get(
    "/v1/sources/budgets/global",
    { config: { auth: { access: "admin", browserOnly: true } } },
    async (request) => {
      if (request.actor!.clientKind !== "browser" || request.actor!.role === "viewer") {
        fail(403, "Administrator browser session required");
      }
      const [config, socialResourcesToday] = await Promise.all([
        getGlobalSocialBudget(pool),
        socialResourcesReservedToday(pool),
      ]);
      return { ...config, socialResourcesToday };
    },
  );
  api.put(
    "/v1/sources/budgets/global",
    {
      config: { auth: { access: "admin_mfa", browserOnly: true } },
      schema: {
        body: Type.Object(
          {
            dailySocialItemCeiling: Type.Union([Type.Integer({ minimum: 0, maximum: 1_000_000 }), Type.Null()]),
            autoHydrationEnabled: Type.Boolean(),
            revision: Type.Integer({ minimum: 1 }),
          },
          { additionalProperties: false },
        ),
      },
    },
    async (request) => {
      if (request.actor!.clientKind !== "browser" || request.actor!.role === "viewer") {
        fail(403, "Administrator browser session required");
      }
      const out = await transaction(pool, (client) =>
        updateGlobalSocialBudget(client, request.actor!, request.body),
      );
      await notifyChannel(pool, "collection_jobs_ready");
      return out;
    },
  );
  api.put(
    "/v1/sources/budgets/:provider",
    {
      config: { auth: { access: "admin_mfa", browserOnly: true } },
      schema: {
        params: Type.Object({ provider: Type.String({ maxLength: 64 }) }),
        body: Type.Object(
          {
            enabled: Type.Boolean(),
            dailyRequests: Type.Integer(providerBudgetBounds.dailyRequests),
            monthlyRequests: Type.Integer(providerBudgetBounds.monthlyRequests),
            dailyResources: Type.Union([Type.Integer(providerBudgetBounds.dailyResources), Type.Null()]),
            monthlyResources: Type.Union([Type.Integer(providerBudgetBounds.monthlyResources), Type.Null()]),
            minimumIntervalMs: Type.Integer(providerBudgetBounds.minimumIntervalMs),
            revision: Type.Integer({ minimum: 1 }),
          },
          { additionalProperties: false },
        ),
      },
    },
    async (request) => {
      if (request.actor!.clientKind !== "browser" || request.actor!.role === "viewer") {
        fail(403, "Administrator browser session required");
      }
      if (!providers.some((provider) => provider.capability.provider === request.params.provider)) {
        fail(422, "Provider not registered");
      }
      const input = request.body;
      const out = await transaction(pool, async (client) => {
        const result = await client.query(
          `UPDATE source_provider_budget
           SET enabled=$2,daily_requests=$3,monthly_requests=$4,daily_resources=$5,
               monthly_resources=$6,minimum_interval_ms=$7,revision=revision+1
           WHERE provider=$1 AND revision=$8 RETURNING revision`,
          [
            request.params.provider, input.enabled, input.dailyRequests, input.monthlyRequests,
            input.dailyResources, input.monthlyResources, input.minimumIntervalMs, input.revision,
          ],
        );
        if (!result.rowCount) fail(409, "Budget changed; reload before saving");
        await client.query(
          "UPDATE source_collection_job SET next_run_at=now() WHERE provider=$1 AND status='queued' AND error='Waiting for provider budget'",
          [request.params.provider],
        );
        await audit(client, request.actor!, "provider.budget", request.params.provider);
        return result.rows[0];
      });
      await notifyChannel(pool, "collection_jobs_ready");
      return out;
    },
  );
  api.post(
    "/v1/sources",
    { config: { auth: { access: "admin", machineScope: "sources:write" } }, schema: { body: SourceInput } },
    async (request) => {
      if (request.actor!.clientKind !== "browser") fail(403, "Create sources from a browser administrator session");
      const { target } = validateSource(providers, request.body);
      return transaction(pool, async (client) => {
        const source = await insertSource(client, request.body, target);
        if (request.body.schedule) await audit(client, request.actor!, "source.schedule.updated", source.id);
        return { source };
      });
    },
  );
  api.patch(
    "/v1/sources/:id",
    {
      config: { auth: { access: "admin", machineScope: "sources:write" } },
      schema: { params: ParamsId, body: PatchSourceBody },
    },
    (request) => transaction(pool, (client) => applySourcePatch(client, request.actor!, request.params.id, request.body, providers)),
  );
  api.post(
    "/v1/sources/batch-update",
    {
      config: { auth: { access: "admin_mfa", browserOnly: true } },
      schema: { body: SourceBatchUpdateBody },
    },
    (request) => transaction(pool, async (client) => {
      const { ids, feedLane, qualityGrade, state, tier } = request.body;
      if (feedLane === undefined && qualityGrade === undefined && state === undefined && tier === undefined) {
        fail(422, "At least one update field (feedLane, qualityGrade, state, or tier) is required");
      }
      for (const id of ids) assertSource(request.actor!, id);
      const { rows } = await client.query(
        `${sourceSelect} WHERE cs.id=ANY($1::uuid[]) ORDER BY cs.id FOR UPDATE OF cs`,
        [ids],
      );
      if (rows.length !== ids.length) fail(404, "One or more sources were not found");
      for (const source of rows) {
        if (["arctic_shift", "twitterapi_io"].includes(source.primary_provider) && state === "active") {
          fail(409, `Retired provider source (${source.label}) cannot be reactivated`);
        }
        validateDomainLane(source.platform, feedLane ?? source.feed_lane);
      }
      await client.query(
        `UPDATE collection_source
         SET feed_lane=COALESCE($2,feed_lane),
             quality_grade=CASE WHEN $3::boolean THEN $4 ELSE quality_grade END,
             state=COALESCE($5,state),
             tier=COALESCE($6,tier),
             schedule=CASE WHEN $5 IS NOT NULL AND $5<>'active'
               THEN jsonb_set(COALESCE(schedule,'{}'::jsonb),'{enabled}','false'::jsonb,true)
               ELSE schedule END,
             next_due_at=CASE WHEN $5 IS NOT NULL AND $5<>'active' THEN NULL ELSE next_due_at END,
             revision=revision+1,
             updated_at=NOW()
         WHERE id=ANY($1::uuid[])`,
        [ids, feedLane ?? null, qualityGrade !== undefined, qualityGrade ?? null, state ?? null, tier ?? null],
      );
      if (state && state !== "active") {
        await client.query(
          "UPDATE source_collection_job SET status='cancelled',finished_at=NOW(),lease_token=NULL,lease_until=NULL WHERE collection_source_id=ANY($1::uuid[]) AND status IN ('queued','retrying') AND provider_state='{}'",
          [ids],
        );
      }
      await audit(client, request.actor!, "source.batch_update", ids.join(","));
      return { updatedCount: rows.length, ids };
    }),
  );
  api.delete(
    "/v1/sources/:id",
    {
      config: { auth: { access: "admin", machineScope: "sources:write" } },
      schema: { params: ParamsId },
    },
    (request) => {
      if (request.actor!.clientKind !== "browser") {
        fail(403, "Delete sources from a browser administrator session");
      }
      return transaction(pool, (client) => removeOrArchiveSource(client, request.actor!, request.params.id));
    },
  );
  api.post(
    "/v1/sources/:id/ingest",
    {
      config: { auth: { access: "admin", machineScope: "ingest" } },
      bodyLimit: 1024 * 1024,
      schema: { params: ParamsId, body: Ingest, headers: IdempotencyHeaders },
    },
    async (request, reply) => {
      for (const item of request.body.items) {
        if (Buffer.byteLength(item.title ?? "") > 4096 || Buffer.byteLength(item.text ?? "") > 65536) {
          fail(413, "Content title or text exceeds byte limit");
        }
      }
      const batch = prepareContentBatch(request.body.items.map((item) => ({ ...item, id: item.id ?? randomUUID() })));
      const hash = createHash("sha256").update(canonical(request.body)).digest("hex");
      return transaction(pool, async (client) => {
        const source = await lockSource(client, request.actor!, request.params.id);
        if (source.delivery_mode !== "push") fail(409, "Ingest requires a push source");
        const key = request.headers["idempotency-key"];
        const previous = (
          await client.query("SELECT * FROM source_collection_job WHERE collection_source_id=$1 AND ingest_key=$2 FOR UPDATE", [
            source.id, key,
          ])
        ).rows[0];
        if (previous) {
          if (previous.payload_hash !== hash) fail(409, "Idempotency key already used with different content");
          return previous.result_summary;
        }
        const jobId = randomUUID();
        await client.query(
          `INSERT INTO source_collection_job(id,collection_source_id,status,purpose,operation,provider,ingest_key,payload_hash,
            next_run_at,created_at,requested_by_user_id,requested_by_client_kind)
          VALUES($1,$2,'succeeded','ingest','ingest','external_ingest',$3,$4,NOW(),NOW(),$5,$6)`,
          [jobId, source.id, key, hash, request.actor!.userId, request.actor!.clientKind],
        );
        const counts = await commitContentBatch(
          client,
          { id: source.id, platformId: source.platform_id, platform: source.platform, provider: "external_ingest",
            contentKinds: ["post", "comment", "article", "image", "video"] },
          batch,
          new Date().toISOString(),
        );
        // Initial history is gap filling. Roll back the entire transaction on a
        // stale inventory, including discoveries, profiles and tombstone changes.
        if (request.body.items.some(i=>i.observation.timeBasis==="archive_initial") && counts.added!==batch.nodes.length)
          fail(409, "Historical input overlaps stored records; reconcile IDs before submitting");
        const committed = await recordCommittedBatch(client, {
          jobId,
          sourceId: source.id,
          sourceLabel: source.label,
          userId: request.actor!.userId ?? null,
          contentIds: counts.contentIds,
        });
        reply.code(201);
        const result = {
          jobId,
          batchId: committed.batchId,
          added: counts.added,
          updated: counts.updated,
          accepted: request.body.items.length,
        };
        await client.query(
          "UPDATE source_collection_job SET result_summary=$2,records_processed=$3,records_inserted=$4,records_updated=$5,finished_at=NOW() WHERE id=$1",
          [jobId, result, result.accepted, counts.added, counts.updated],
        );
        await audit(client, request.actor!, "content.ingest", source.id);
        return result;
      });
    },
  );
  api.post(
    "/v1/sources/:id/collect",
    {
      config: { auth: { access: "viewer_write", machineScope: "collect" } },
      schema: { params: ParamsId, body: Collect, headers: IdempotencyHeaders },
    },
    async (request) => {
      const outcome = await transaction(pool, async (client) => {
        let projectVisibility: "private" | "shared" | undefined;
        if (request.body.projectId) {
          if (request.actor!.clientKind !== "browser") fail(403, "Browser session required");
          if (!requireWritableProject) fail(500, "Project scope resolver is unavailable");
          const proj = await requireWritableProject(client, request.actor!, request.body.projectId) as
            | { visibility?: "private" | "shared" }
            | undefined;
          projectVisibility = proj?.visibility ?? (request.actor!.role === "viewer" ? "private" : undefined);
        }
        return enqueueCollectionForSource(client, request.actor!, providers, {
          ...request.body,
          sourceId: request.params.id,
          projectVisibility,
          requestKey: request.headers["idempotency-key"],
        });
      });
      if (outcome.created) await notifyChannel(pool, "collection_jobs_ready");
      return { jobId: outcome.jobId };
    },
  );
  api.get(
    "/v1/sources/:id/jobs",
    { config: { auth: { access: "authenticated", machineScope: "read" } }, schema: { params: ParamsId } },
    async (request) => {
      assertSource(request.actor!, request.params.id);
      const isViewer = request.actor!.role === "viewer";
      return {
        jobs: (
          await pool.query(
            `SELECT id,collection_source_id,status,purpose,operation,provider,provider_state,records_processed,
               records_inserted,records_updated,error,created_at,finished_at,requested_by_client_kind
             FROM source_collection_job
             WHERE collection_source_id=$1
               AND ($2 OR (requested_by_user_id=$3 AND requested_by_client_kind='browser'))
             ORDER BY created_at DESC LIMIT 50`,
            [request.params.id, !isViewer, request.actor!.userId],
          )
        ).rows,
      };
    },
  );
}
