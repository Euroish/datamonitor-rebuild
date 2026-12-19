import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { AdhocResearchScopeRequest, AnalysisScopeRequest, MentionMatrixResponse, MonitorResearchScopeRequest, ResearchScopeStatistics } from "../../../packages/contracts/src/research";
import { canonical } from "../../shared/canonical";
import { fail } from "../../shared/errors";
import { refreshBrowserActor, refreshMachineActor } from "../access/index";
import { buildScopedSql, resolveAdhocResearchContext, resolveMonitorResearchContext, resolveResearchContext, type ScopedResearchContext } from "./scope";
import { hasResearchText, type ResearchTextDocument } from "./text-sample";

const SAMPLE_LIMIT = 5_000;
const BYTE_BUDGET = 24 * 1024 * 1024;
const FULL_SCOPE_LIMIT = 100_000;
const FULL_BYTE_BUDGET = 192 * 1024 * 1024;
const FULL_DOCUMENT_BYTES = 512 * 1024;
export const RESEARCH_SAMPLE_BUDGET_MS = 22_000;

type Stratum = MentionMatrixResponse["sampling"]["strata"][number];
export type LinkedResearchSource = string | { monitorId: string };
export type ResearchSampleSource = LinkedResearchSource | { adhocOwnerId: string };
type ResearchSampleScope = AnalysisScopeRequest | MonitorResearchScopeRequest | AdhocResearchScopeRequest;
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
function documentProjection(selection: ResearchSelection) {
  const full = selection === "all";
  return `
    c.id, p.code AS platform,
    ${full ? `CASE WHEN ${oversizedDocument} THEN NULL ELSE c.title END` : "LEFT(c.title, 512)"} AS title,
    ${full ? `CASE WHEN ${oversizedDocument} THEN NULL ELSE c.body_text END` : "LEFT(c.body_text, 4000)"} AS body_text,
    char_length(c.title) AS title_length, char_length(c.body_text) AS body_length,
    c.author_handle, ref.value->>'kind' AS thread_kind, ref.value->>'externalId' AS thread_external_id
    ${full ? `, ${oversizedDocument} AS oversized` : ""}`;
}
const referenceJoin = `LEFT JOIN LATERAL (
  SELECT value FROM jsonb_array_elements(c.content_references) AS r(value)
  WHERE value->>'relation' = 'thread_root' LIMIT 1
) ref ON true`;

// Independent commutative accumulators detect membership and sampling-metadata changes in constant space.
const identityHash = `hashtextextended(id::text || ':' || platform || ':' || COALESCE(EXTRACT(EPOCH FROM ts)::text,'-') || ':' ||
  COALESCE(engagement_score::text,'-') || ':' || has_text::text || ':' || eligible_text::text,0)`;
const scopeIdentity = `COUNT(*)::int AS scope_count,
  COUNT(*)::text || ':' || COALESCE(BIT_XOR(${identityHash}),0)::text || ':' ||
    COALESCE(SUM(${identityHash}),0)::text AS scope_fingerprint`;
const emptyScopeFingerprint = "0:0:0";
function sampleTimeColumn(ctx: ScopedResearchContext) {
  return ctx.scope.timeBasis === "published_at_or_first_seen" ? "COALESCE(c.created_at_source,c.first_seen_at)"
    : ctx.scope.timeBasis === "collected" ? "c.first_seen_at" : "c.created_at_source";
}

function sampleProjection(ctx: ScopedResearchContext) {
  return `c.id, c.community_name, p.code COLLATE "C" AS platform, ${sampleTimeColumn(ctx)} AS ts, c.engagement_score, c.has_text, c.eligible_text`;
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

export function resolveResearchSampleContext(client: Pool | PoolClient, actor: Actor, source: ResearchSampleSource, scope: ResearchSampleScope) {
  if (typeof source !== "string") return "monitorId" in source
    ? resolveMonitorResearchContext(client, actor, source.monitorId, scope)
    : resolveAdhocResearchContext(client, actor, source.adhocOwnerId, scope);
  if (scope.timeBasis === "published_at_or_first_seen") fail(422, "Unsupported project time basis");
  return resolveResearchContext(client, actor, source, { ...scope, timeBasis: scope.timeBasis });
}

export async function loadResearchSample(
  client: PoolClient, actor: Actor, source: ResearchSampleSource, scope: ResearchSampleScope, selection: ResearchSelection = "sampled", options: { sampleLimit?: number; seed?: string } = {},
): Promise<ResearchTextSample> {
  const scopeLimit = selection === "all" ? FULL_SCOPE_LIMIT : null;
  const sampleLimit = selection === "all" ? FULL_SCOPE_LIMIT : options.sampleLimit ?? SAMPLE_LIMIT;
  const byteBudget = selection === "all" ? FULL_BYTE_BUDGET : BYTE_BUDGET;
  await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await client.query("SET LOCAL statement_timeout = '20000'");
  const { rows: [clock] } = await client.query<{ snapshot_at: Date }>("SELECT transaction_timestamp() AS snapshot_at");
  const snapshotAt = clock.snapshot_at.toISOString();
  const ctx = await resolveResearchSampleContext(client, actor, source, scope);
  const seed = options.seed ?? createHash("sha256").update(JSON.stringify([source, ctx.dataVersion, ctx.scope])).digest("hex").slice(0, 16);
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
  type Candidate = { id: string; platform: string; community: string | null; day: string | null; ts: string | null; time_tier: number; engagement_tier: number };
  const { rows: [row] } = await client.query<{
    scope_count: number; scope_fingerprint: string; available_text_count: number; eligible_text_count: number;
    undated_count: number; platform_rows: ResearchScopeStatistics["byPlatform"]; time_rows: ResearchScopeStatistics["byTime"];
    omitted_time_bucket_count: number; candidates: Candidate[]; strata: Stratum[];
  }>(
    `${selectedCte}, time_counts AS MATERIALIZED (
       SELECT (${timeBucket}) AT TIME ZONE 'UTC' AS bucket,
         COUNT(*)::int AS "totalCount", COUNT(*) FILTER (WHERE has_text)::int AS "availableTextCount"
       FROM selected WHERE ts IS NOT NULL GROUP BY 1
     ), tiers AS (
       SELECT s.id, s.platform, s.ts, s.community_name AS community,
         to_char(ts AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,
         CASE WHEN ts IS NULL THEN 0 ELSE 1 END AS time_tier,
         NTILE(3) OVER (PARTITION BY platform ORDER BY COALESCE(engagement_score, 0), id) AS engagement_tier,
         md5(id::text || ':' || ${seedParam}::text) COLLATE "C" AS sample_hash
       FROM selected s WHERE ${scopeLimit === null ? "eligible_text" : "TRUE"}
     ), stratified AS MATERIALIZED (
       SELECT t.*, ROW_NUMBER() OVER (PARTITION BY platform, community, day, engagement_tier ORDER BY sample_hash, id) AS stratum_rank
       FROM tiers t
     ), candidates AS (
       SELECT id, platform, community, day, ts, time_tier, engagement_tier, stratum_rank, sample_hash,
         ROW_NUMBER() OVER (PARTITION BY day ORDER BY stratum_rank, sample_hash, id) AS day_rank
       FROM stratified ORDER BY day_rank, stratum_rank, sample_hash, id LIMIT ${sampleLimit}
     )
     SELECT ${scopeIdentity},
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
       (SELECT GREATEST(COUNT(*) - 366, 0)::int FROM time_counts) AS omitted_time_bucket_count,
       (SELECT COALESCE(json_agg(r ORDER BY day_rank, stratum_rank, sample_hash, id), '[]'::json) FROM candidates r) AS candidates,
       (SELECT COALESCE(json_agg(g), '[]'::json) FROM (
         SELECT platform, community, day, time_tier AS "timeTier", engagement_tier AS "engagementTier",
           COUNT(*)::int AS "scopeCount", 0 AS "sampledCount"
         FROM stratified GROUP BY platform,community,day,time_tier,engagement_tier ORDER BY platform,community,day,engagement_tier
       ) g) AS strata
     FROM selected`, [...values, seed],
  );
  if (scopeLimit !== null && row.scope_count > scopeLimit) fail(422, `Text analysis is limited to ${scopeLimit} scoped records; narrow the scope`);
  const ids = row.candidates.map(candidate => candidate.id);
  if (selection === "all" && ids.length) {
    const { rows: [size] } = await client.query<{ oversized: boolean; raw_bytes: string }>(
      `SELECT BOOL_OR(${oversizedDocument}) AS oversized,
        SUM(COALESCE(octet_length(c.title),0)::bigint + COALESCE(octet_length(c.body_text),0)) AS raw_bytes
       FROM content c WHERE c.id=ANY($1::uuid[])`, [ids],
    );
    if (size.oversized) fail(422, `Full-text analysis is limited to ${FULL_DOCUMENT_BYTES} bytes per document; narrow the scope or use sampled mode`);
    if (Number(size.raw_bytes) > byteBudget) fail(422, `Full-text analysis is limited to ${byteBudget} input bytes; narrow the scope or use sampled mode`);
  }
  const projected = await readResearchSampleDocuments(client, selection, ids);
  const documents: ResearchTextDocument[] = [];
  const strata = row.strata;
  let inputBytes = 0, truncatedByByteBudget = false, undatedSampleCount = 0;
  let earliestSampleAt: string | null = null, latestSampleAt: string | null = null;
  for (const candidate of row.candidates) {
    const document = projected.get(candidate.id)!;
    const bytes = Buffer.byteLength(JSON.stringify(document)) + 128;
    if (inputBytes + bytes > byteBudget) { truncatedByByteBudget = true; continue; }
    inputBytes += bytes;
    documents.push(document);
    strata.find(s => s.platform === candidate.platform && s.community === candidate.community && s.day === candidate.day && s.engagementTier === candidate.engagement_tier)!.sampledCount++;
    if (candidate.ts === null) undatedSampleCount++;
    else {
      const ts = new Date(candidate.ts).toISOString();
      if (earliestSampleAt === null || ts < earliestSampleAt) earliestSampleAt = ts;
      if (latestSampleAt === null || ts > latestSampleAt) latestSampleAt = ts;
    }
  }
  if (selection === "all" && truncatedByByteBudget) fail(422, `Full-text analysis is limited to ${byteBudget} input bytes; narrow the scope or use sampled mode`);
  return {
    ctx, selection, scopeLimit, sampleLimit, byteBudget, totalInScope: row.scope_count,
    statistics: { ...emptyStatistics, totalCount: row.scope_count, availableTextCount: row.available_text_count,
      withoutTextCount: row.scope_count - row.available_text_count, undatedCount: row.undated_count,
      byPlatform: row.platform_rows, byTime: row.time_rows, omittedTimeBucketCount: row.omitted_time_bucket_count },
    eligibleTextCount: selection === "all" ? row.available_text_count : row.eligible_text_count,
    scopeFingerprint: row.scope_fingerprint, snapshotAt, seed,
    documents, strata, candidateCount: row.candidates.length, inputBytes, truncatedByByteBudget,
    earliestSampleAt, latestSampleAt, undatedSampleCount,
  };
}

export async function configureResearchSampleRead(client: PoolClient, readOnly = true) {
  await client.query(`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ ${readOnly ? "READ ONLY" : "READ WRITE"}`);
  await client.query("SET LOCAL statement_timeout = '20000'");
}

// Reuse only inside one repeatable-read transaction, never across requests or actors.
export type ResearchSampleValidationCache = Map<string, Promise<{
  currentActor: Actor; ctx: ScopedResearchContext; identity: Awaited<ReturnType<typeof readScopeIdentity>>;
}>>;

export async function validateResearchSample(client: PoolClient, actor: Actor, source: ResearchSampleSource, scope: ResearchSampleScope,
  snapshot: ResearchSampleDependencies, configured = false, scopes?: ResearchSampleValidationCache, machineScope: "read" | "export" = "read") {
  if (!configured) await configureResearchSampleRead(client);
  const key = canonical([source, scope, snapshot.scopeLimit, machineScope]);
  const readScope = async () => {
    const currentActor = actor.clientKind === "browser" ? await refreshBrowserActor(client, actor) : await refreshMachineActor(client, actor, machineScope);
    const ctx = await resolveResearchSampleContext(client, currentActor, source, scope);
    const identity = await readScopeIdentity(client, currentActor, ctx, snapshot.scopeLimit);
    return { currentActor, ctx, identity };
  };
  const pending = scopes?.get(key) ?? readScope();
  scopes?.set(key, pending);
  const { currentActor, ctx, identity } = await pending;
  if (ctx.revision !== snapshot.ctx.revision ||
      canonical(ctx.scope) !== canonical(snapshot.ctx.scope) ||
      identity.scope_count !== snapshot.totalInScope || identity.scope_fingerprint !== snapshot.scopeFingerprint) {
    fail(409, "Research scope changed during analysis; retry");
  }
  const documents = await readResearchSampleDocuments(client, snapshot.selection, snapshot.documents.map(document => document.id));
  if (snapshot.documents.some(document => documents.get(document.id)?.fingerprint !== document.fingerprint)) {
    fail(409, "Research input changed during analysis; retry");
  }
  return { ctx, currentActor, documents };
}

export async function readResearchSampleDocuments(client: PoolClient, selection: ResearchSelection, ids: string[]) {
  if (!ids.length) return new Map<string, ResearchTextDocument>();
  const out = new Map<string, ResearchTextDocument>();
  for (let offset = 0; offset < ids.length; offset += 2500) {
    const batch = ids.slice(offset, offset + 2500);
    const { rows } = await client.query<Omit<ResearchTextDocument, "title_truncated" | "body_truncated" | "fingerprint"> & {
      title_length: number | null; body_length: number | null; oversized?: boolean;
    }>(
      `SELECT ${documentProjection(selection)} FROM content c JOIN source p ON p.id=c.source_id
       ${referenceJoin} WHERE c.id=ANY($1::uuid[])`, [batch],
    );
    for (const { title_length, body_length, oversized, ...document } of rows) {
      out.set(document.id, {
        ...document,
        title_truncated: selection !== "all" && (title_length ?? 0) > 512,
        body_truncated: selection !== "all" && (body_length ?? 0) > 4000,
        fingerprint: oversized ? "" : createHash("sha256").update(JSON.stringify([document.title, document.body_text,
          title_length, body_length, document.author_handle, document.platform, document.thread_kind, document.thread_external_id])).digest("hex"),
      });
    }
  }
  return out;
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
    methodVersion: snapshot.selection === "all" ? "all-scoped-records-v1" : "utc-day-community-engagement-v3",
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
