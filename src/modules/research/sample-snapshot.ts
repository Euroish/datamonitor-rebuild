import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { AnalysisScopeRequest, MentionMatrixResponse, MonitorResearchScopeRequest, ResearchScopeStatistics } from "../../../packages/contracts/src/research";
import { canonical } from "../../shared/canonical";
import { fail } from "../../shared/errors";
import { refreshBrowserActor } from "../access/index";
import { buildScopedSql, resolveMonitorResearchContext, resolveResearchContext, type ScopedResearchContext } from "./scope";
import { hasResearchText, type ResearchTextDocument } from "./text-sample";

const SAMPLE_LIMIT = 5_000;
const BYTE_BUDGET = 16 * 1024 * 1024;
const FULL_SCOPE_LIMIT = 10_000;
const FULL_BYTE_BUDGET = 16 * 1024 * 1024;
const FULL_DOCUMENT_BYTES = 256 * 1024;
export const RESEARCH_SAMPLE_BUDGET_MS = 22_000;

type Stratum = MentionMatrixResponse["sampling"]["strata"][number];
export type ResearchSampleSource = string | { monitorId: string };
type ResearchSampleScope = AnalysisScopeRequest | MonitorResearchScopeRequest;
export type ResearchSelection = "sampled" | "all";
export type ResearchTextSample = {
  ctx: ScopedResearchContext;
  selection: ResearchSelection;
  scopeLimit: number | null;
  sampleLimit: number;
  byteBudget: number;
  totalInScope: number;
  statistics: ResearchScopeStatistics;
  eligibleTextCount: number;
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

export type ResearchSampleDependencies = Pick<ResearchTextSample, "selection" | "scopeLimit" | "totalInScope" | "scopeFingerprint"> & {
  ctx: Pick<ScopedResearchContext, "revision" | "scope">;
  documents: Array<Pick<ResearchTextDocument, "id" | "fingerprint">>;
};

export function researchSampleDependencies(snapshot: ResearchTextSample): ResearchSampleDependencies {
  return {
    selection: snapshot.selection, scopeLimit: snapshot.scopeLimit, totalInScope: snapshot.totalInScope,
    scopeFingerprint: snapshot.scopeFingerprint, ctx: { revision: snapshot.ctx.revision, scope: snapshot.ctx.scope },
    documents: snapshot.documents.map(({ id, fingerprint }) => ({ id, fingerprint })),
  };
}

const oversizedDocument = `(COALESCE(octet_length(c.title), 0)::bigint + COALESCE(octet_length(c.body_text), 0) > ${FULL_DOCUMENT_BYTES})`;
function documentFingerprint(selection: ResearchSelection) {
  const title = selection === "all" ? "c.title" : "LEFT(c.title, 512)";
  const body = selection === "all" ? "c.body_text" : "LEFT(c.body_text, 4000)";
  const hash = `encode(sha256(convert_to(jsonb_build_array(${title}, ${body},
    char_length(c.title), char_length(c.body_text), c.author_handle, p.code,
    ref.value->>'kind', ref.value->>'externalId')::text, 'UTF8')), 'hex')`;
  return selection === "all" ? `CASE WHEN ${oversizedDocument} THEN NULL ELSE ${hash} END` : hash;
}
function documentProjection(selection: ResearchSelection) {
  const full = selection === "all";
  return `
    c.id, p.code AS platform,
    ${full ? `CASE WHEN ${oversizedDocument} THEN NULL ELSE c.title END` : "LEFT(c.title, 512)"} AS title,
    ${full ? `CASE WHEN ${oversizedDocument} THEN NULL ELSE c.body_text END` : "LEFT(c.body_text, 4000)"} AS body_text,
    ${full ? "false" : "COALESCE(char_length(c.title) > 512, false)"} AS title_truncated,
    ${full ? "false" : "COALESCE(char_length(c.body_text) > 4000, false)"} AS body_truncated,
    c.author_handle, ref.value->>'kind' AS thread_kind, ref.value->>'externalId' AS thread_external_id,
    ${documentFingerprint(selection)} AS fingerprint${full ? `, ${oversizedDocument} AS oversized` : ""}`;
}
const referenceJoin = `LEFT JOIN LATERAL (
  SELECT value FROM jsonb_array_elements(c.content_references) AS r(value)
  WHERE value->>'relation' = 'thread_root' LIMIT 1
) ref ON true`;

// Platform is hex-encoded; UUID, encoded platform and numeric fields cannot contain the separators.
const scopeIdentity = `COUNT(*)::int AS scope_count,
  encode(sha256(convert_to(COALESCE(string_agg(id::text || ':' || encode(convert_to(platform, 'UTF8'), 'hex') || ':' ||
    COALESCE(EXTRACT(EPOCH FROM ts)::text, '-') || ':' || COALESCE(engagement_score::text, '-') || ':' ||
    has_text::text || ':' || eligible_text::text || ';',
    '' ORDER BY id), ''), 'UTF8')), 'hex') AS scope_fingerprint`;
const emptyScopeFingerprint = createHash("sha256").update("").digest("hex");
function sampleTimeColumn(ctx: ScopedResearchContext) {
  return ctx.scope.timeBasis === "published_at_or_first_seen" ? "COALESCE(c.created_at_source,c.first_seen_at)"
    : ctx.scope.timeBasis === "collected" ? "c.first_seen_at" : "c.created_at_source";
}

// The ECMAScript trim whitespace set, independent of the database locale.
const nonWhitespace = String.raw`E'[^ \t\n\r\f\013\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]'`;
function textAvailable(title: string, body: string) {
  return `(COALESCE(${title} ~ ${nonWhitespace}, false) OR COALESCE(${body} ~ ${nonWhitespace}, false))`;
}
function sampleProjection(ctx: ScopedResearchContext) {
  // Keep full-range materialization narrow; fetch projected bodies only for bounded candidates.
  return `c.id, p.code AS platform, ${sampleTimeColumn(ctx)} AS ts, c.engagement_score,
    ${textAvailable("c.title", "c.body_text")} AS has_text,
    ${textAvailable("LEFT(c.title, 512)", "LEFT(c.body_text, 4000)")} AS eligible_text`;
}
function selectedRecords(scopeLimit: number | null) {
  return `SELECT d.* FROM dedup_content d
    ${scopeLimit === null ? "" : `ORDER BY d.id LIMIT ${scopeLimit + 1}`}`;
}
async function readScopeIdentity(client: PoolClient, actor: Actor, ctx: ScopedResearchContext, scopeLimit: number | null) {
  if (ctx.scope.emptySelection) return { scope_count: 0, scope_fingerprint: emptyScopeFingerprint };
  const { cteSql, values } = buildScopedSql(actor, ctx, {
    contentProjection: sampleProjection(ctx), ...(scopeLimit === null ? {} : { limit: scopeLimit + 1 }),
  });
  const { rows: [identity] } = await client.query<{ scope_count: number; scope_fingerprint: string }>(
    `${cteSql} SELECT ${scopeIdentity} FROM (${selectedRecords(scopeLimit)}) selected`, values,
  );
  return identity;
}

function resolveSampleContext(client: PoolClient, actor: Actor, source: ResearchSampleSource, scope: ResearchSampleScope) {
  if (typeof source !== "string") return resolveMonitorResearchContext(client, actor, source.monitorId, scope);
  if (scope.timeBasis === "published_at_or_first_seen") fail(422, "Unsupported project time basis");
  return resolveResearchContext(client, actor, source, { ...scope, timeBasis: scope.timeBasis });
}

export async function loadResearchSample(
  client: PoolClient, actor: Actor, source: ResearchSampleSource, scope: ResearchSampleScope, selection: ResearchSelection = "sampled",
): Promise<ResearchTextSample> {
  const scopeLimit = selection === "all" ? FULL_SCOPE_LIMIT : null;
  const sampleLimit = selection === "all" ? FULL_SCOPE_LIMIT : SAMPLE_LIMIT;
  const byteBudget = selection === "all" ? FULL_BYTE_BUDGET : BYTE_BUDGET;
  await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await client.query("SET LOCAL statement_timeout = '8000'");
  const { rows: [clock] } = await client.query<{ snapshot_at: Date }>("SELECT transaction_timestamp() AS snapshot_at");
  const snapshotAt = clock.snapshot_at.toISOString();
  const ctx = await resolveSampleContext(client, actor, source, scope);
  const seed = createHash("sha256").update(JSON.stringify([source, ctx.dataVersion, ctx.scope])).digest("hex").slice(0, 16);
  const emptyStatistics: ResearchScopeStatistics = {
    population: "authorized_stored_records", totalCount: 0, availableTextCount: 0, withoutTextCount: 0,
    undatedCount: 0, timeBasis: ctx.scope.timeBasis, bucket: ctx.scope.bucket, timezone: "UTC",
    missingBuckets: "unknown_coverage", byPlatform: [], byTime: [], timeBucketLimit: 366, omittedTimeBucketCount: 0,
  };
  if (ctx.scope.emptySelection) return { ctx, selection, scopeLimit, sampleLimit, byteBudget,
    totalInScope: 0, statistics: emptyStatistics, eligibleTextCount: 0, scopeFingerprint: emptyScopeFingerprint, snapshotAt, seed,
    documents: [], strata: [], candidateCount: 0, inputBytes: 0,
    truncatedByByteBudget: false, earliestSampleAt: null, latestSampleAt: null, undatedSampleCount: 0 };

  const { cteSql, values } = buildScopedSql(actor, ctx, {
    contentProjection: sampleProjection(ctx), ...(scopeLimit === null ? {} : { limit: scopeLimit + 1 }),
  });
  const seedParam = `$${values.length + 1}`;
  const timeBucket = ctx.scope.bucket === "6h"
    ? "date_trunc('day', ts AT TIME ZONE 'UTC') + floor(extract(hour from ts AT TIME ZONE 'UTC') / 6) * interval '6 hours'"
    : "date_trunc('day', ts AT TIME ZONE 'UTC')";
  const selectedCte = `${cteSql}, selected AS MATERIALIZED (${selectedRecords(scopeLimit)})`;
  // Separate bounded statements, still inside the same repeatable-read snapshot and request deadline.
  const { rows: [statistics] } = await client.query<{
    scope_count: number;
    scope_fingerprint: string;
    available_text_count: number;
    eligible_text_count: number;
    undated_count: number;
    platform_rows: ResearchScopeStatistics["byPlatform"];
    time_rows: ResearchScopeStatistics["byTime"];
    omitted_time_bucket_count: number;
  }>(
    `${selectedCte}, time_counts AS MATERIALIZED (
       SELECT (${timeBucket}) AT TIME ZONE 'UTC' AS bucket,
         COUNT(*)::int AS "totalCount", COUNT(*) FILTER (WHERE has_text)::int AS "availableTextCount"
       FROM selected WHERE ts IS NOT NULL GROUP BY 1
     ) SELECT ${scopeIdentity},
       COUNT(*) FILTER (WHERE has_text)::int AS available_text_count,
       COUNT(*) FILTER (WHERE eligible_text)::int AS eligible_text_count,
       COUNT(*) FILTER (WHERE ts IS NULL)::int AS undated_count,
       (SELECT COALESCE(json_agg(p ORDER BY p.platform), '[]'::json) FROM (
         SELECT platform, COUNT(*)::int AS "totalCount", COUNT(*) FILTER (WHERE has_text)::int AS "availableTextCount"
         FROM selected GROUP BY platform
       ) p) AS platform_rows,
       (SELECT COALESCE(json_agg(t ORDER BY t.bucket), '[]'::json) FROM (
         SELECT * FROM time_counts ORDER BY bucket DESC LIMIT 366
       ) t) AS time_rows,
       (SELECT GREATEST(COUNT(*) - 366, 0)::int FROM time_counts) AS omitted_time_bucket_count
     FROM selected`, values,
  );
  if (scopeLimit !== null && statistics.scope_count > scopeLimit) fail(422, `Text analysis is limited to ${scopeLimit} scoped records; narrow the scope`);
  const { rows: [sample] } = await client.query<{
    documents: string;
    strata: string;
    candidate_count: number;
    input_bytes: number;
    truncated_by_byte_budget: boolean;
    has_oversized_document: boolean;
    earliest_sample_at: Date | null;
    latest_sample_at: Date | null;
    undated_sample_count: number;
  }>(
    `${selectedCte}, tiers AS (
       SELECT s.id, s.platform, s.ts,
         CASE WHEN ts IS NULL THEN 0 ELSE NTILE(3) OVER (PARTITION BY platform, (ts IS NULL) ORDER BY ts, id) END AS time_tier,
         NTILE(3) OVER (PARTITION BY platform ORDER BY COALESCE(engagement_score, 0), id) AS engagement_tier,
         md5(id::text || ':' || ${seedParam}::text) AS sample_hash
       FROM selected s WHERE ${scopeLimit === null ? "eligible_text" : "TRUE"}
     ), stratified AS (
       SELECT t.*, ROW_NUMBER() OVER (PARTITION BY platform, time_tier, engagement_tier ORDER BY sample_hash, id) AS stratum_rank
       FROM tiers t
     ), ranked AS MATERIALIZED (
       SELECT s.id, s.platform, s.ts, s.time_tier, s.engagement_tier,
         ROW_NUMBER() OVER (ORDER BY stratum_rank, sample_hash, id) AS sample_ord FROM stratified s
     ), ${selection === "all" ? `full_size AS MATERIALIZED (
       SELECT COALESCE(SUM(COALESCE(octet_length(c.title), 0)::bigint + COALESCE(octet_length(c.body_text), 0) +
         COALESCE(octet_length(c.author_handle), 0) + COALESCE(octet_length(ref.value->>'kind'), 0) +
         COALESCE(octet_length(ref.value->>'externalId'), 0)), 0) AS raw_bytes,
         COALESCE(BOOL_OR(${oversizedDocument}), false) AS oversized
       FROM ranked r JOIN content c ON c.id = r.id ${referenceJoin}
     ),` : ""} candidate_documents AS MATERIALIZED (
       SELECT ${documentProjection(selection)}, r.ts AS sample_ts, r.time_tier, r.engagement_tier, r.sample_ord
       FROM ranked r JOIN content c ON c.id = r.id JOIN source p ON p.id = c.source_id
       ${referenceJoin}
       WHERE r.sample_ord <= ${sampleLimit}
       ${selection === "all" ? `AND NOT (SELECT oversized OR raw_bytes > ${byteBudget} FROM full_size)` : ""}
     ), budgeted AS MATERIALIZED (
       SELECT d.*, octet_length(row_to_json(d)::text) + 64 AS est_bytes,
         SUM(octet_length(row_to_json(d)::text) + 64) OVER (ORDER BY sample_ord) AS cumulative_bytes
       FROM candidate_documents d
     ), sampled AS MATERIALIZED (
       SELECT * FROM budgeted WHERE cumulative_bytes <= ${byteBudget}
     ), stratum_counts AS (
       SELECT r.platform, r.time_tier AS "timeTier", r.engagement_tier AS "engagementTier",
         COUNT(*)::int AS "scopeCount", COUNT(s.id)::int AS "sampledCount"
       FROM ranked r LEFT JOIN sampled s ON s.id = r.id
       GROUP BY r.platform, r.time_tier, r.engagement_tier
     )
     SELECT
       (SELECT COALESCE(json_agg(s ORDER BY s.sample_ord), '[]'::json)::text FROM sampled s
         ${selection === "all" ? `WHERE NOT EXISTS (SELECT 1 FROM candidate_documents WHERE oversized)
           AND NOT EXISTS (SELECT 1 FROM budgeted WHERE cumulative_bytes > ${byteBudget})` : ""}) AS documents,
       (SELECT COALESCE(json_agg(s ORDER BY s.platform, s."timeTier", s."engagementTier"), '[]'::json)::text FROM stratum_counts s) AS strata,
       (SELECT COUNT(*)::int FROM candidate_documents) AS candidate_count,
       (SELECT COALESCE(SUM(est_bytes), 0)::int FROM sampled) AS input_bytes,
       ${selection === "all" ? `(SELECT raw_bytes > ${byteBudget} FROM full_size) OR ` : ""}EXISTS(SELECT 1 FROM budgeted WHERE cumulative_bytes > ${byteBudget}) AS truncated_by_byte_budget,
       ${selection === "all" ? "(SELECT oversized FROM full_size)" : "false"} AS has_oversized_document,
       (SELECT MIN(sample_ts) FROM sampled) AS earliest_sample_at,
       (SELECT MAX(sample_ts) FROM sampled) AS latest_sample_at,
       (SELECT COUNT(*)::int FROM sampled WHERE sample_ts IS NULL) AS undated_sample_count`,
    [...values, seed],
  );
  const row = { ...statistics, ...sample };
  if (row.has_oversized_document) fail(422, `Full-text analysis is limited to ${FULL_DOCUMENT_BYTES} bytes per document; narrow the scope or use sampled mode`);
  if (selection === "all" && row.truncated_by_byte_budget) fail(422, `Full-text analysis is limited to ${byteBudget} input bytes; narrow the scope or use sampled mode`);
  return {
    ctx, selection, scopeLimit, sampleLimit, byteBudget, totalInScope: row.scope_count,
    statistics: { ...emptyStatistics, totalCount: row.scope_count, availableTextCount: row.available_text_count,
      withoutTextCount: row.scope_count - row.available_text_count, undatedCount: row.undated_count,
      byPlatform: row.platform_rows, byTime: row.time_rows, omittedTimeBucketCount: row.omitted_time_bucket_count },
    eligibleTextCount: selection === "all" ? row.available_text_count : row.eligible_text_count,
    scopeFingerprint: row.scope_fingerprint, snapshotAt, seed,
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

export async function configureResearchSampleRead(client: PoolClient, readOnly = true) {
  await client.query(`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ ${readOnly ? "READ ONLY" : "READ WRITE"}`);
  await client.query("SET LOCAL statement_timeout = '8000'");
}

export async function validateResearchSample(client: PoolClient, actor: Actor, source: ResearchSampleSource, scope: ResearchSampleScope,
  snapshot: ResearchSampleDependencies, configured = false) {
  if (!configured) await configureResearchSampleRead(client);
  const currentActor = await refreshBrowserActor(client, actor);
  const ctx = await resolveSampleContext(client, currentActor, source, scope);
  const identity = await readScopeIdentity(client, currentActor, ctx, snapshot.scopeLimit);
  if (ctx.revision !== snapshot.ctx.revision ||
      canonical(ctx.scope) !== canonical(snapshot.ctx.scope) ||
      identity.scope_count !== snapshot.totalInScope || identity.scope_fingerprint !== snapshot.scopeFingerprint) {
    fail(409, "Research scope changed during analysis; retry");
  }
  if (!snapshot.documents.length) return;
  const { rows } = await client.query<{ id: string; fingerprint: string | null }>(
    `SELECT c.id, ${documentFingerprint(snapshot.selection)} AS fingerprint FROM content c JOIN source p ON p.id = c.source_id
     ${referenceJoin} WHERE c.id = ANY($1::uuid[])`,
    [snapshot.documents.map((document) => document.id)],
  );
  const fingerprints = new Map(rows.map((row) => [row.id, row.fingerprint]));
  if (snapshot.documents.some((document) => fingerprints.get(document.id) !== document.fingerprint)) {
    fail(409, "Research input changed during analysis; retry");
  }
}

export async function readResearchSampleDocuments(client: PoolClient, selection: ResearchSelection, ids: string[]) {
  if (!ids.length) return new Map<string, ResearchTextDocument>();
  const { rows } = await client.query<ResearchTextDocument>(
    `SELECT ${documentProjection(selection)} FROM content c JOIN source p ON p.id=c.source_id
     ${referenceJoin} WHERE c.id=ANY($1::uuid[])`, [ids],
  );
  return new Map(rows.map((document) => [document.id, document]));
}

export function describeResearchSample(snapshot: ResearchTextSample): MentionMatrixResponse["sampling"] {
  const sampledWithTextCount = snapshot.documents.filter(hasResearchText).length;
  const shortfallReasons: MentionMatrixResponse["sampling"]["shortfallReasons"] = [];
  if (!snapshot.statistics.availableTextCount) shortfallReasons.push("no_text");
  if (snapshot.selection !== "all" && snapshot.documents.length < snapshot.sampleLimit) {
    if (snapshot.statistics.availableTextCount < snapshot.sampleLimit) shortfallReasons.push("text_population_exhausted");
    if (snapshot.eligibleTextCount < snapshot.statistics.availableTextCount) shortfallReasons.push("projection_without_text");
  }
  if (snapshot.truncatedByByteBudget) shortfallReasons.push("byte_budget");
  return {
    methodVersion: snapshot.selection === "all" ? "all-scoped-records-v1" : "platform-time-engagement-text-v2",
    eligibleTextCount: snapshot.eligibleTextCount,
    shortfallReasons,
    strategy: snapshot.selection === "all" ? "all_scoped_records" : "platform_time_engagement_stratified",
    seed: snapshot.seed,
    totalInScope: snapshot.totalInScope,
    scopeLimit: snapshot.scopeLimit,
    sampleLimit: snapshot.sampleLimit,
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
    byteBudget: snapshot.byteBudget,
    truncatedByByteBudget: snapshot.truncatedByByteBudget,
    titleTruncatedCount: snapshot.documents.filter((document) => document.title_truncated).length,
    bodyTruncatedCount: snapshot.documents.filter((document) => document.body_truncated).length,
    strata: snapshot.strata,
  };
}
