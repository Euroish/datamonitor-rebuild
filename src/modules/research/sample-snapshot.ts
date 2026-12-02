import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { AnalysisScopeRequest, MentionMatrixResponse, MonitorResearchScopeRequest } from "../../../packages/contracts/src/research";
import { fail } from "../../shared/errors";
import { refreshBrowserActor } from "../access/index";
import { buildScopedSql, resolveMonitorResearchContext, resolveResearchContext, type ScopedResearchContext } from "./scope";
import { hasResearchText, type ResearchTextDocument } from "./text-sample";

const MAX_SCOPE = 100_000;
const SAMPLE_LIMIT = 600;
const BYTE_BUDGET = 2 * 1024 * 1024;
export const RESEARCH_SAMPLE_BUDGET_MS = 22_000;

type Stratum = MentionMatrixResponse["sampling"]["strata"][number];
export type ResearchSampleSource = string | { monitorId: string };
type ResearchSampleScope = AnalysisScopeRequest | MonitorResearchScopeRequest;
export type ResearchTextSample = {
  ctx: ScopedResearchContext;
  totalInScope: number;
  scopeFingerprint: string;
  snapshotAt: string;
  seed: string;
  documents: ResearchTextDocument[];
  strata: Stratum[];
  candidateCount: number;
  inputBytes: number;
  truncatedByByteBudget: boolean;
  earliestSampleAt: string | null;
  latestSampleAt: string | null;
  undatedSampleCount: number;
};

const fingerprint = `encode(sha256(convert_to(jsonb_build_array(LEFT(c.title, 512), LEFT(c.body_text, 4000),
  char_length(c.title), char_length(c.body_text), c.author_handle, p.code,
  ref.value->>'kind', ref.value->>'externalId')::text, 'UTF8')), 'hex')`;
const projection = `
  c.id, p.code AS platform,
  LEFT(c.title, 512) AS title, LEFT(c.body_text, 4000) AS body_text,
  COALESCE(char_length(c.title) > 512, false) AS title_truncated,
  COALESCE(char_length(c.body_text) > 4000, false) AS body_truncated,
  c.author_handle, ref.value->>'kind' AS thread_kind, ref.value->>'externalId' AS thread_external_id,
  ${fingerprint} AS fingerprint`;
const referenceJoin = `LEFT JOIN LATERAL (
  SELECT value FROM jsonb_array_elements(c.content_references) AS r(value)
  WHERE value->>'relation' = 'thread_root' LIMIT 1
) ref ON true`;

const scopeIdentity = `COUNT(*)::int AS scope_count,
  encode(sha256(convert_to(COALESCE(string_agg(id::text, '' ORDER BY id), ''), 'UTF8')), 'hex') AS scope_fingerprint`;
const emptyScopeFingerprint = createHash("sha256").update("").digest("hex");

async function readScopeIdentity(client: PoolClient, actor: Actor, ctx: ScopedResearchContext) {
  if (ctx.scope.emptySelection) return { scope_count: 0, scope_fingerprint: emptyScopeFingerprint };
  const { cteSql, values } = buildScopedSql(actor, ctx);
  const { rows: [identity] } = await client.query<{ scope_count: number; scope_fingerprint: string }>(
    `${cteSql} SELECT ${scopeIdentity} FROM (SELECT id FROM dedup_content ORDER BY id LIMIT ${MAX_SCOPE + 1}) selected`,
    values,
  );
  return identity;
}

function resolveSampleContext(client: PoolClient, actor: Actor, source: ResearchSampleSource, scope: ResearchSampleScope) {
  if (typeof source !== "string") return resolveMonitorResearchContext(client, actor, source.monitorId, scope);
  if (scope.timeBasis === "published_at_or_first_seen") fail(422, "Unsupported project time basis");
  return resolveResearchContext(client, actor, source, { ...scope, timeBasis: scope.timeBasis });
}

export async function loadResearchSample(client: PoolClient, actor: Actor, source: ResearchSampleSource, scope: ResearchSampleScope): Promise<ResearchTextSample> {
  await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await client.query("SET LOCAL statement_timeout = '8000'");
  const { rows: [clock] } = await client.query<{ snapshot_at: Date }>("SELECT transaction_timestamp() AS snapshot_at");
  const snapshotAt = clock.snapshot_at.toISOString();
  const ctx = await resolveSampleContext(client, actor, source, scope);
  const seed = createHash("sha256").update(JSON.stringify([source, ctx.dataVersion, ctx.scope])).digest("hex").slice(0, 16);
  if (ctx.scope.emptySelection) return { ctx, totalInScope: 0, scopeFingerprint: emptyScopeFingerprint, snapshotAt, seed,
    documents: [], strata: [], candidateCount: 0, inputBytes: 0,
    truncatedByByteBudget: false, earliestSampleAt: null, latestSampleAt: null, undatedSampleCount: 0 };

  const { cteSql, values } = buildScopedSql(actor, ctx);
  const seedParam = `$${values.length + 1}`;
  const timeColumn = ctx.scope.timeBasis === "published_at_or_first_seen" ? "COALESCE(d.created_at_source,d.first_seen_at)"
    : ctx.scope.timeBasis === "collected" ? "d.first_seen_at" : "d.created_at_source";
  const { rows: [row] } = await client.query<{
    scope_count: number;
    scope_fingerprint: string;
    documents: string;
    strata: string;
    candidate_count: number;
    input_bytes: number;
    truncated_by_byte_budget: boolean;
    earliest_sample_at: Date | null;
    latest_sample_at: Date | null;
    undated_sample_count: number;
  }>(
    `${cteSql}, selected AS MATERIALIZED (
       SELECT d.id, d.platform, ${timeColumn} AS ts, d.engagement_score
       FROM dedup_content d ORDER BY d.id LIMIT ${MAX_SCOPE + 1}
     ), identity AS MATERIALIZED (
       SELECT ${scopeIdentity} FROM selected
     ), tiers AS (
       SELECT s.*,
         CASE WHEN ts IS NULL THEN 0 ELSE NTILE(3) OVER (PARTITION BY platform, (ts IS NULL) ORDER BY ts, id) END AS time_tier,
         NTILE(3) OVER (PARTITION BY platform ORDER BY COALESCE(engagement_score, 0), id) AS engagement_tier,
         md5(id::text || ':' || ${seedParam}::text) AS sample_hash
       FROM selected s WHERE (SELECT scope_count FROM identity) <= ${MAX_SCOPE}
     ), stratified AS (
       SELECT t.*, ROW_NUMBER() OVER (PARTITION BY platform, time_tier, engagement_tier ORDER BY sample_hash, id) AS stratum_rank
       FROM tiers t
     ), ranked AS MATERIALIZED (
       SELECT s.*, ROW_NUMBER() OVER (ORDER BY stratum_rank, sample_hash, id) AS sample_ord FROM stratified s
     ), candidate_documents AS MATERIALIZED (
       SELECT ${projection}, r.ts AS sample_ts, r.time_tier, r.engagement_tier, r.sample_ord
       FROM ranked r JOIN content c ON c.id = r.id JOIN source p ON p.id = c.source_id
       ${referenceJoin}
       WHERE r.sample_ord <= ${SAMPLE_LIMIT}
     ), budgeted AS MATERIALIZED (
       SELECT d.*, octet_length(row_to_json(d)::text) + 64 AS est_bytes,
         SUM(octet_length(row_to_json(d)::text) + 64) OVER (ORDER BY sample_ord) AS cumulative_bytes
       FROM candidate_documents d
     ), sampled AS MATERIALIZED (
       SELECT * FROM budgeted WHERE cumulative_bytes <= ${BYTE_BUDGET}
     ), stratum_counts AS (
       SELECT r.platform, r.time_tier AS "timeTier", r.engagement_tier AS "engagementTier",
         COUNT(*)::int AS "scopeCount", COUNT(s.id)::int AS "sampledCount"
       FROM ranked r LEFT JOIN sampled s ON s.id = r.id
       GROUP BY r.platform, r.time_tier, r.engagement_tier
     )
     SELECT
       (SELECT scope_count FROM identity) AS scope_count,
       (SELECT scope_fingerprint FROM identity) AS scope_fingerprint,
       (SELECT COALESCE(json_agg(s ORDER BY s.sample_ord), '[]'::json)::text FROM sampled s) AS documents,
       (SELECT COALESCE(json_agg(s ORDER BY s.platform, s."timeTier", s."engagementTier"), '[]'::json)::text FROM stratum_counts s) AS strata,
       (SELECT COUNT(*)::int FROM candidate_documents) AS candidate_count,
       (SELECT COALESCE(SUM(est_bytes), 0)::int FROM sampled) AS input_bytes,
       EXISTS(SELECT 1 FROM budgeted WHERE cumulative_bytes > ${BYTE_BUDGET}) AS truncated_by_byte_budget,
       (SELECT MIN(sample_ts) FROM sampled) AS earliest_sample_at,
       (SELECT MAX(sample_ts) FROM sampled) AS latest_sample_at,
       (SELECT COUNT(*)::int FROM sampled WHERE sample_ts IS NULL) AS undated_sample_count`,
    [...values, seed],
  );
  if (row.scope_count > MAX_SCOPE) fail(422, `Text analysis is limited to ${MAX_SCOPE} scoped records; narrow the scope`);
  return {
    ctx, totalInScope: row.scope_count, scopeFingerprint: row.scope_fingerprint, snapshotAt, seed,
    documents: JSON.parse(row.documents) as ResearchTextDocument[],
    strata: JSON.parse(row.strata) as Stratum[],
    candidateCount: row.candidate_count,
    inputBytes: row.input_bytes,
    truncatedByByteBudget: row.truncated_by_byte_budget,
    earliestSampleAt: row.earliest_sample_at?.toISOString() ?? null,
    latestSampleAt: row.latest_sample_at?.toISOString() ?? null,
    undatedSampleCount: row.undated_sample_count,
  };
}

export async function validateResearchSample(client: PoolClient, actor: Actor, source: ResearchSampleSource, scope: ResearchSampleScope, snapshot: ResearchTextSample) {
  await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await client.query("SET LOCAL statement_timeout = '8000'");
  const currentActor = await refreshBrowserActor(client, actor);
  const ctx = await resolveSampleContext(client, currentActor, source, scope);
  const identity = await readScopeIdentity(client, currentActor, ctx);
  if (ctx.revision !== snapshot.ctx.revision ||
      JSON.stringify(ctx.scope) !== JSON.stringify(snapshot.ctx.scope) ||
      identity.scope_count !== snapshot.totalInScope || identity.scope_fingerprint !== snapshot.scopeFingerprint) {
    fail(409, "Research scope changed during analysis; retry");
  }
  if (!snapshot.documents.length) return;
  const { rows } = await client.query<Pick<ResearchTextDocument, "id" | "fingerprint">>(
    `SELECT c.id, ${fingerprint} AS fingerprint FROM content c JOIN source p ON p.id = c.source_id
     ${referenceJoin} WHERE c.id = ANY($1::uuid[])`,
    [snapshot.documents.map((document) => document.id)],
  );
  const fingerprints = new Map(rows.map((row) => [row.id, row.fingerprint]));
  if (snapshot.documents.some((document) => fingerprints.get(document.id) !== document.fingerprint)) {
    fail(409, "Research input changed during analysis; retry");
  }
}

export function describeResearchSample(snapshot: ResearchTextSample): MentionMatrixResponse["sampling"] {
  const sampledWithTextCount = snapshot.documents.filter(hasResearchText).length;
  return {
    strategy: "platform_time_engagement_stratified",
    seed: snapshot.seed,
    totalInScope: snapshot.totalInScope,
    scopeLimit: MAX_SCOPE,
    sampleLimit: SAMPLE_LIMIT,
    candidateCount: snapshot.candidateCount,
    sampledCount: snapshot.documents.length,
    sampledWithTextCount,
    sampledWithoutTextCount: snapshot.documents.length - sampledWithTextCount,
    includesAllScopeRecords: snapshot.documents.length === snapshot.totalInScope,
    sampledContentIds: snapshot.documents.map((document) => document.id),
    earliestSampleAt: snapshot.earliestSampleAt,
    latestSampleAt: snapshot.latestSampleAt,
    undatedSampleCount: snapshot.undatedSampleCount,
    estimatedInputBytes: snapshot.inputBytes,
    byteBudget: BYTE_BUDGET,
    truncatedByByteBudget: snapshot.truncatedByByteBudget,
    titleTruncatedCount: snapshot.documents.filter((document) => document.title_truncated).length,
    bodyTruncatedCount: snapshot.documents.filter((document) => document.body_truncated).length,
    strata: snapshot.strata,
  };
}
