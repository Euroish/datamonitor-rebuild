import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { L2ComparisonRequest, L2ComparisonResponse } from "../../../packages/contracts/src/research";
import { fail } from "../../shared/errors";
import type { CpuExecutor } from "../../platform/cpu-executor";
import { transaction } from "../../storage/db";
import { loadResearchAggregationScope, resolveResearchContext, type ResolvedResearchContext } from "./scope";
import { analyzeL2, type L2AnalysisJob, type L2Inputs } from "./comparison-analysis";

const L2_TEXT_SAMPLE_LIMIT = 5000;
const L2_BODY_CHAR_LIMIT = 4000;
export const L2_MAX_INPUT_BYTES = 6 * 1024 * 1024;
const L2_CACHE_TTL_MS = 180_000;
const L2_TOTAL_BUDGET_MS = 22_000;
const L2_WORKER_MAX_MS = 12_000;
const L2_WORKER_MEMORY_MB = 256;
const L2_CACHE_VERSION = "l2:v3";
const l2MemCache = new Map<string, { expiresAt: number; value: L2ComparisonResponse }>();

function cacheKeyForL2(
  actor: Actor,
  projectId: string,
  dataVersion: string,
  input: Record<string, unknown>,
): { cacheKey: string; actorScopeHash: string; scopeHash: string } {
  const actorScopeHash = createHash("sha256")
    .update(JSON.stringify([actor.role, actor.userId ?? "", actor.allowedSourceIds ?? null]))
    .digest("hex")
    .slice(0, 24);
  const scopeHash = createHash("sha256").update(JSON.stringify(input)).digest("hex").slice(0, 32);
  const cacheKey = `${L2_CACHE_VERSION}:${projectId}:${dataVersion}:${actorScopeHash}:${scopeHash}`;
  return { cacheKey, actorScopeHash, scopeHash };
}

function resolveWindowSplitPlan(
  ctx: ResolvedResearchContext,
  request: L2ComparisonRequest,
): { splitAtIso: string | null; splitBasis: "explicit" | "scope_midpoint" | "observed_midpoint" } {
  if (request.windowSplitAt && Number.isFinite(Date.parse(request.windowSplitAt))) {
    return { splitAtIso: new Date(Date.parse(request.windowSplitAt)).toISOString(), splitBasis: "explicit" };
  }
  const fromMs = ctx.scope.from ? Date.parse(ctx.scope.from) : NaN;
  const toMs = ctx.scope.to ? Date.parse(ctx.scope.to) : NaN;
  if (Number.isFinite(fromMs) && Number.isFinite(toMs) && fromMs < toMs) {
    return {
      splitAtIso: new Date(Math.floor((fromMs + toMs) / 2)).toISOString(),
      splitBasis: "scope_midpoint",
    };
  }
  return { splitAtIso: null, splitBasis: "observed_midpoint" };
}

function isRecoverableCacheError(error: unknown): boolean {
  const code = typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : "";
  // Only allow non-fatal cache degradation for transient PG availability/lock errors,
  // never silently masking application bugs or contract violations.
  return ["57014", "55P03", "53300", "08000", "08003", "08006"].includes(code);
}

async function loadL2Inputs(
  client: PoolClient,
  actor: Actor,
  ctx: ResolvedResearchContext,
  request: L2ComparisonRequest,
): Promise<L2Inputs> {
  await client.query("SET LOCAL statement_timeout = '8000'");
  const { cteSql, values } = await loadResearchAggregationScope(client, actor, ctx);
  const tsExpr = ctx.scope.timeBasis === "collected" ? "dc.first_seen_at" : "dc.created_at_source";
  const compareMode = request.compareMode ?? "target";
  const samplingStrategy = request.samplingStrategy ?? "stratified";
  const sampleSeed = createHash("sha256")
    .update(JSON.stringify([ctx.project.id, ctx.dataVersion, samplingStrategy]))
    .digest("hex")
    .slice(0, 16);
  const { splitAtIso, splitBasis } = resolveWindowSplitPlan(ctx, request);

  const queryParams: unknown[] = [...values];
  const addParam = (val: unknown) => {
    queryParams.push(val);
    return `$${queryParams.length}`;
  };

  const splitParam = addParam(splitAtIso);
  const seedParam = addParam(sampleSeed);
  const byBatch = compareMode === "batch" && ctx.useBatchMappings && ctx.effectiveBatchMappings.length > 0;
  const batchParam = byBatch ? addParam(ctx.scope.selectedBatchIds) : null;

  // Switch comparison object CTE between collection target (keywords/communities/accounts) and batches
  const objCte =
    byBatch
      ? `object_memberships AS MATERIALIZED (
           SELECT DISTINCT dc.id AS content_id, cbi.batch_id::text AS obj_key, cb.label AS obj_label, 'batch'::text AS obj_type
           FROM dedup_content dc
           JOIN collection_batch_item cbi ON cbi.content_id = dc.id
             AND cbi.batch_id = ANY(${batchParam}::uuid[])
           JOIN collection_batch cb ON cb.id = cbi.batch_id AND cb.discarded_at IS NULL
         )`
      : `object_memberships AS MATERIALIZED (
           SELECT DISTINCT content_id, target_key AS obj_key, target_label AS obj_label, target_type AS obj_type
           FROM scoped_memberships
         )`;

  // Deterministic stratified sampling across (platform, engagement tier) ensures low-engagement
  // items and smaller platforms enter the bounded text sample without ORDER BY random().
  const sampleOrderCte =
    samplingStrategy === "top_engagement"
      ? `ranked_candidates AS (
           SELECT
             dc.*,
             ROW_NUMBER() OVER (
               ORDER BY dc.engagement_score DESC, COALESCE(dc.created_at_source, dc.first_seen_at) DESC, dc.id ASC
             ) AS sample_ord
           FROM dedup_content dc
         )`
      : `tiered_candidates AS (
           SELECT
             dc.*,
             NTILE(3) OVER (PARTITION BY dc.platform ORDER BY dc.engagement_score DESC, dc.id ASC) AS eng_tier,
             md5(dc.id::text || ':' || ${seedParam}::text) AS sample_hash
           FROM dedup_content dc
         ),
         stratified_candidates AS (
           SELECT
             tc.*,
             ROW_NUMBER() OVER (PARTITION BY tc.platform, tc.eng_tier ORDER BY tc.sample_hash ASC) AS stratum_rank
           FROM tiered_candidates tc
         ),
         ranked_candidates AS (
           SELECT
             sc.*,
             ROW_NUMBER() OVER (ORDER BY sc.stratum_rank ASC, sc.sample_hash ASC, sc.id ASC) AS sample_ord
           FROM stratified_candidates sc
         )`;

  const { rows: [inputs] } = await client.query<L2Inputs>(
    `${cteSql}, ${objCte},
     deg AS (
       SELECT content_id, COUNT(DISTINCT obj_key)::int AS cnt FROM object_memberships GROUP BY content_id
     ),
     ${sampleOrderCte},
     bounded_candidates AS MATERIALIZED (
       SELECT
         rc.id,
         rc.engagement_score,
         ${tsExpr.replace(/\bdc\./g, "rc.")} AS ts_utc,
         rc.sample_ord,
         c.title,
         LEFT(c.body_text, ${L2_BODY_CHAR_LIMIT}) AS body_text,
         c.clean_excerpt,
         (
           COALESCE(octet_length(c.title), 0)
           + COALESCE(octet_length(LEFT(c.body_text, ${L2_BODY_CHAR_LIMIT})), 0)
           + COALESCE(octet_length(c.clean_excerpt), 0)
           + 256
         )::int AS est_bytes
       FROM ranked_candidates rc
       JOIN content c ON c.id = rc.id
       WHERE rc.sample_ord <= ${L2_TEXT_SAMPLE_LIMIT}
     ),
     budgeted_candidates AS MATERIALIZED (
       SELECT
         bc.*,
         SUM(bc.est_bytes) OVER (ORDER BY bc.sample_ord ASC) AS cum_bytes
       FROM bounded_candidates bc
     ),
     sampled_content AS MATERIALIZED (
       SELECT *
       FROM budgeted_candidates
       WHERE cum_bytes <= ${L2_MAX_INPUT_BYTES} OR sample_ord = 1
     ),
     sampling_meta AS (
       SELECT
         '${samplingStrategy}'::text AS strategy,
         (SELECT COUNT(*)::int FROM bounded_candidates) AS candidate_count,
         (SELECT COUNT(*)::int FROM sampled_content) AS sampled_count,
         COALESCE((SELECT SUM(est_bytes)::int FROM sampled_content), 0) AS input_bytes,
         ${L2_MAX_INPUT_BYTES}::int AS byte_budget,
         EXISTS(SELECT 1 FROM budgeted_candidates WHERE cum_bytes > ${L2_MAX_INPUT_BYTES} AND sample_ord > 1) AS truncated_by_byte_budget,
         ${seedParam}::text AS seed
     ),
     doc_objs AS (
       SELECT om.content_id, ARRAY_AGG(DISTINCT om.obj_key) AS obj_keys
       FROM object_memberships om JOIN sampled_content sc ON sc.id = om.content_id
       GROUP BY om.content_id
     ),
     total AS (
       SELECT
         COUNT(*)::int AS total_count,
         COUNT(*) FILTER (WHERE ${tsExpr} IS NULL)::int AS undated_count
       FROM dedup_content dc
     ),
     window_bounds AS (
       SELECT
         COALESCE(
           ${splitParam}::timestamptz,
           CASE
             WHEN MIN(${tsExpr}) IS NOT NULL AND MAX(${tsExpr}) IS NOT NULL
             THEN MIN(${tsExpr}) + (MAX(${tsExpr}) - MIN(${tsExpr})) / 2
             ELSE NULL
           END
         ) AS split_at
       FROM dedup_content dc
     ),
     window_stats AS (
       SELECT
         wb.split_at,
         '${splitBasis}'::text AS split_basis,
         COUNT(*) FILTER (WHERE ${tsExpr} IS NOT NULL AND wb.split_at IS NOT NULL AND ${tsExpr} < wb.split_at)::int AS before_count,
         COUNT(*) FILTER (WHERE ${tsExpr} IS NOT NULL AND wb.split_at IS NOT NULL AND ${tsExpr} >= wb.split_at)::int AS after_count,
         COALESCE(ROUND(AVG(dc.engagement_score) FILTER (WHERE ${tsExpr} IS NOT NULL AND wb.split_at IS NOT NULL AND ${tsExpr} < wb.split_at)::numeric, 2), 0)::float8 AS before_avg_eng,
         COALESCE(ROUND(AVG(dc.engagement_score) FILTER (WHERE ${tsExpr} IS NOT NULL AND wb.split_at IS NOT NULL AND ${tsExpr} >= wb.split_at)::numeric, 2), 0)::float8 AS after_avg_eng
       FROM dedup_content dc
       CROSS JOIN window_bounds wb
       GROUP BY wb.split_at
     ),
     daily_stats AS (
       SELECT
         to_char((${tsExpr} AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS bucket_day,
         COUNT(*)::int AS cnt,
         (ARRAY_AGG(dc.id ORDER BY dc.engagement_score DESC, dc.id ASC))[1:3] AS top_item_ids
       FROM dedup_content dc
       WHERE ${tsExpr} IS NOT NULL
       GROUP BY 1
       ORDER BY 1 ASC
     ),
     object_stats AS (
       SELECT
         om.obj_key,
         MIN(om.obj_label) AS obj_label,
         MIN(om.obj_type) AS obj_type,
         COUNT(DISTINCT dc.id)::int AS content_count,
         COUNT(DISTINCT dc.id) FILTER (WHERE dc.kind = 'post')::int AS posts_count,
         COUNT(DISTINCT dc.id) FILTER (WHERE dc.kind = 'comment')::int AS comments_count,
         COUNT(DISTINCT dc.id) FILTER (WHERE COALESCE(deg.cnt, 1) = 1)::int AS exclusive_count,
         ROUND(AVG(dc.engagement_score)::numeric, 2)::float8 AS avg_eng,
         COALESCE(SUM(COALESCE(dc.metric_comments, 0)) FILTER (WHERE dc.kind = 'post'), 0)::bigint::text AS reported_comments_sum
       FROM object_memberships om
       JOIN dedup_content dc ON dc.id = om.content_id
       LEFT JOIN deg ON deg.content_id = dc.id
       GROUP BY om.obj_key
       ORDER BY content_count DESC, om.obj_key ASC
       LIMIT 24
     ),
     object_trends AS (
       SELECT
         date_trunc('day', ${tsExpr} AT TIME ZONE 'UTC') AS bucket_utc,
         om.obj_key,
         MIN(om.obj_label) AS obj_label,
         COUNT(DISTINCT dc.id)::int AS cnt
       FROM object_memberships om
       JOIN dedup_content dc ON dc.id = om.content_id
       WHERE ${tsExpr} IS NOT NULL
       GROUP BY 1, om.obj_key
       ORDER BY 1 ASC
     ),
     object_platforms AS (
       SELECT om.obj_key, MIN(om.obj_label) AS obj_label, dc.platform, COUNT(DISTINCT dc.id)::int AS cnt
       FROM object_memberships om
       JOIN dedup_content dc ON dc.id = om.content_id
       GROUP BY om.obj_key, dc.platform
       ORDER BY om.obj_key ASC, cnt DESC
     ),
     object_communities AS (
       SELECT om.obj_key, MIN(om.obj_label) AS obj_label, dc.community_name, MIN(dc.platform) AS platform, COUNT(DISTINCT dc.id)::int AS cnt
       FROM object_memberships om
       JOIN dedup_content dc ON dc.id = om.content_id
       WHERE dc.community_name IS NOT NULL
       GROUP BY om.obj_key, dc.community_name
       ORDER BY cnt DESC
       LIMIT 160
     ),
     object_overlap AS (
       SELECT a.obj_key AS row_key, b.obj_key AS col_key, COUNT(DISTINCT a.content_id)::int AS inter_cnt
       FROM object_memberships a
       JOIN object_stats selected_a ON selected_a.obj_key = a.obj_key
       JOIN object_memberships b ON a.content_id = b.content_id
       JOIN object_stats selected_b ON selected_b.obj_key = b.obj_key
       GROUP BY a.obj_key, b.obj_key
     ),
     text_docs AS (
       SELECT
         sc.id, sc.title, sc.body_text, sc.clean_excerpt,
         sc.ts_utc,
         sc.engagement_score,
         COALESCE(do2.obj_keys, ARRAY[]::text[]) AS obj_keys
       FROM sampled_content sc
       LEFT JOIN doc_objs do2 ON do2.content_id = sc.id
       ORDER BY sc.sample_ord ASC
     )
     SELECT
       ARRAY(SELECT row_to_json(total) FROM total) AS total,
       ARRAY(SELECT row_to_json(window_stats) FROM window_stats) AS window_stats,
       ARRAY(SELECT row_to_json(daily_stats) FROM daily_stats) AS daily_stats,
       ARRAY(SELECT row_to_json(sampling_meta) FROM sampling_meta) AS sampling_meta,
       ARRAY(SELECT row_to_json(object_stats) FROM object_stats) AS object_stats,
       ARRAY(SELECT row_to_json(object_trends) FROM object_trends) AS object_trends,
       ARRAY(SELECT row_to_json(object_platforms) FROM object_platforms) AS object_platforms,
       ARRAY(SELECT row_to_json(object_communities) FROM object_communities) AS object_communities,
       ARRAY(SELECT row_to_json(object_overlap) FROM object_overlap) AS overlaps,
       COALESCE((SELECT json_agg(text_docs) FROM text_docs), '[]'::json)::text AS text_docs`,
    queryParams,
  );
  return inputs;
}

// Identical requests share the same promise before entering the bounded CPU executor.
const inFlight = new Map<string, Promise<L2ComparisonResponse>>();

export async function runL2ResearchComparison(
  pool: Pool,
  actor: Actor,
  projectId: string,
  input: L2ComparisonRequest,
  cpuExecutor: CpuExecutor,
): Promise<L2ComparisonResponse> {
  const ctx = await resolveResearchContext(pool, actor, projectId, input);
  const lang = input.lang ?? "zh";
  const compareMode = input.compareMode ?? "target";
  const samplingStrategy = input.samplingStrategy ?? "stratified";
  const topN = Math.max(8, Math.min(40, input.topN ?? 20));
  const sensitivity = input.anomalySensitivity ?? "medium";

  if (ctx.scope.emptySelection) {
    return analyzeL2({
      ctx: { project: { id: ctx.project.id, name: ctx.project.name }, scope: ctx.scope, dataVersion: ctx.dataVersion },
      request: input,
      inputs: {
        total: [],
        window_stats: [],
        daily_stats: [],
        sampling_meta: [],
        object_stats: [],
        object_trends: [],
        object_platforms: [],
        object_communities: [],
        overlaps: [],
        text_docs: "[]",
      },
    });
  }

  const { cacheKey, actorScopeHash, scopeHash } = cacheKeyForL2(actor, projectId, ctx.dataVersion, {
    scope: ctx.scope,
    compareMode,
    samplingStrategy,
    topN,
    windowSplitAt: input.windowSplitAt ?? null,
    sensitivity,
    lang,
  });

  // 1. Hot in-memory cache check
  const mem = l2MemCache.get(cacheKey);
  if (mem && mem.expiresAt > Date.now()) {
    return { ...mem.value, cacheStatus: "hit" };
  }

  const existing = inFlight.get(cacheKey);
  if (existing) return existing;

  const pending = calculate().finally(() => {
    if (inFlight.get(cacheKey) === pending) inFlight.delete(cacheKey);
  });
  inFlight.set(cacheKey, pending);
  return pending;

  async function calculate(): Promise<L2ComparisonResponse> {
    // 2. Durable PostgreSQL cache check
    try {
      const { rows } = await pool.query<{ payload_json: L2ComparisonResponse }>(
        `SELECT payload_json FROM intel_research_cache
         WHERE cache_key = $1 AND expires_at > NOW()`,
        [cacheKey],
      );
      if (rows[0]?.payload_json) {
        const hitPayload: L2ComparisonResponse = { ...rows[0].payload_json, cacheStatus: "hit" };
        return hitPayload;
      }
    } catch (error) {
      if (!isRecoverableCacheError(error)) throw error;
    }

    // Allow durable-cache hits even while a cold computation is running.
    const startedAt = Date.now();
    // 3. Enter bounded admission before fetching the text sample, then run CPU work in a Worker.
    const computed = await cpuExecutor.run<L2ComparisonResponse>(async () => {
      const jobCtx = { project: { id: ctx.project.id, name: ctx.project.name }, scope: ctx.scope, dataVersion: ctx.dataVersion };
      const inputs = await transaction(pool, async (client) => {
        await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
        return loadL2Inputs(client, actor, ctx, input);
      });
      const remainingMs = L2_TOTAL_BUDGET_MS - (Date.now() - startedAt);
      if (remainingMs <= 1_000) fail(503, "Research analysis timed out");
      return {
        sourceEntry: "src/modules/research/comparison-analysis.ts",
        compiledEntry: "dist/src/modules/research/comparison-analysis.js",
        workerData: { ctx: jobCtx, request: input, inputs } satisfies L2AnalysisJob,
        timeoutMs: Math.min(L2_WORKER_MAX_MS, remainingMs),
        memoryMb: L2_WORKER_MEMORY_MB,
      };
    });

    if (l2MemCache.size >= 32) {
      const oldest = l2MemCache.keys().next().value;
      if (oldest !== undefined) l2MemCache.delete(oldest);
    }
    l2MemCache.set(cacheKey, { expiresAt: Date.now() + L2_CACHE_TTL_MS, value: computed });

    // Best-effort durable cache persistence; degrade only on transient DB errors.
    try {
      await pool.query(
        `INSERT INTO intel_research_cache(
           cache_key, project_id, layer, actor_scope_hash, data_version, scope_hash, lang, payload_json, expires_at
         ) VALUES ($1, $2, 'l2', $3, $4, $5, $6, $7::jsonb, NOW() + INTERVAL '15 minutes')
         ON CONFLICT (cache_key) DO UPDATE SET payload_json = EXCLUDED.payload_json, expires_at = EXCLUDED.expires_at`,
        [cacheKey, projectId, actorScopeHash, ctx.dataVersion, scopeHash, lang, JSON.stringify(computed)],
      );
    } catch (error) {
      if (!isRecoverableCacheError(error)) throw error;
    }

    return computed;
  }
}

export function clearL2ResearchCacheForTests(): void {
  l2MemCache.clear();
}
