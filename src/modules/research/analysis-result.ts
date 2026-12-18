import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { AnalysisScopeRequest, MonitorResearchScopeRequest } from "../../../packages/contracts/src/research";
import { canonical } from "../../shared/canonical";
import { fail } from "../../shared/errors";
import { transaction } from "../../storage/db";
import { withResearchRead } from "./read-gate";
import { refreshBrowserActor } from "../access/index";
import {
  configureResearchSampleRead, researchSampleDependencies, validateResearchSample,
  type ResearchSampleDependencies, type LinkedResearchSource, type ResearchTextSample,
} from "./sample-snapshot";

type Scope = AnalysisScopeRequest | MonitorResearchScopeRequest;
type Kind = "discovery" | "mention_matrix";
type SavedResult<T> = { id: string; dependencies: ResearchSampleDependencies; response: T };

export function analysisRequestHash(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

function sourceIds(source: LinkedResearchSource): [string | null, string | null] {
  return typeof source === "string" ? [source, null] : [null, source.monitorId];
}

export async function publishAnalysisResult<T>(
  pool: Pool, actor: Actor, source: LinkedResearchSource, kind: Kind, resultId: string, expiresAt: string,
  fingerprint: string, requestHash: string, scope: Scope, snapshot: ResearchTextSample, response: T, index: string[], signal?: AbortSignal,
): Promise<void> {
  await withResearchRead((readSignal) => transaction(pool, async (client) => {
    await configureResearchSampleRead(client, false);
    const { currentActor } = await validateResearchSample(client, actor, source, scope, snapshot, true);
    const [projectId, monitorId] = sourceIds(source);
    let slot: number | null = null;
    if (currentActor.clientKind !== "browser" || currentActor.role === "viewer") {
      await client.query(
        "UPDATE intel_research_analysis_result SET slot=NULL WHERE owner_user_id=$1 AND expires_at<=clock_timestamp() AND slot IS NOT NULL",
        [actor.userId],
      );
      const { rows: [available] } = await client.query<{ slot: number }>(
        `SELECT n::smallint AS slot FROM generate_series(0,31) n WHERE NOT EXISTS (
           SELECT 1 FROM intel_research_analysis_result result WHERE result.owner_user_id=$1 AND result.slot=n
         ) ORDER BY n LIMIT 1`, [actor.userId],
      );
      if (!available) fail(429, "Too many active research results; wait for an earlier result to expire");
      slot = available.slot;
    }
    const dependencies = JSON.stringify(researchSampleDependencies(snapshot));
    const responseJson = JSON.stringify(response);
    const storedBytes = Buffer.byteLength(dependencies) + Buffer.byteLength(responseJson) +
      index.reduce((total, bucket) => total + Buffer.byteLength(bucket, "base64"), 0);
    await client.query(
      `INSERT INTO intel_research_analysis_result(id,owner_user_id,project_id,monitor_id,kind,slot,fingerprint,request_hash,
         scope_json,dependencies_json,response_json,stored_bytes,expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::timestamptz)`,
      [resultId, actor.userId, projectId, monitorId, kind, slot, fingerprint, requestHash, JSON.stringify(scope),
        dependencies, responseJson, storedBytes, expiresAt],
    );
    if (index.length) await client.query(
      `INSERT INTO intel_research_analysis_evidence(result_id,bucket,index_bytes)
       SELECT $1,(item.ordinality-1)::smallint,decode(item.value,'base64')
       FROM jsonb_array_elements_text($2::jsonb) WITH ORDINALITY AS item(value,ordinality)`,
      [resultId, JSON.stringify(index)],
    );
  }, readSignal), signal).catch((error: unknown) => {
    if (typeof error === "object" && error !== null && "code" in error && (error.code === "23505" || error.code === "40001")) {
      fail(503, "Research result admission is busy; retry");
    }
    throw error;
  });
}

export async function readAnalysisResult<T, R>(
  pool: Pool, actor: Actor, source: LinkedResearchSource, kind: Kind, resultId: string, fingerprint: string, requestHash: string,
  signal: AbortSignal | undefined, read: (client: PoolClient, saved: SavedResult<T>) => Promise<R>,
): Promise<R> {
  const loaded = await transaction(pool, async (client) => {
    await configureResearchSampleRead(client);
    await refreshBrowserActor(client, actor);
    const [projectId, monitorId] = sourceIds(source);
    const { rows: [row] } = await client.query<{
      id: string; request_hash: string; scope_json: Scope; dependencies_json: ResearchSampleDependencies | null;
      response_json: T | null; expired: boolean;
    }>(
      `SELECT id,request_hash,scope_json,dependencies_json,response_json,expires_at<=clock_timestamp() AS expired
       FROM intel_research_analysis_result WHERE owner_user_id=$1 AND project_id IS NOT DISTINCT FROM $2::uuid
         AND monitor_id IS NOT DISTINCT FROM $3::uuid AND kind=$4 AND fingerprint=$5 AND id=$6`,
      [actor.userId, projectId, monitorId, kind, fingerprint, resultId],
    );
    if (!row) fail(409, "Research result not found; run the analysis again");
    if (row.expired || !row.dependencies_json || !row.response_json) fail(410, "Research result expired; run the analysis again");
    if (row.request_hash !== requestHash) fail(409, "Research parameters changed; run the analysis again");
    const outcome = await read(client, { id: row.id, dependencies: row.dependencies_json, response: row.response_json })
      .then((value) => ({ value }), (error: unknown) => ({ error }));
    return { outcome, scope: row.scope_json, dependencies: row.dependencies_json };
  }, signal);
  await withResearchRead((readSignal) => transaction(pool, async (client) => {
    await validateResearchSample(client, actor, source, loaded.scope, loaded.dependencies);
    const { rows: [row] } = await client.query<{ valid: boolean }>(
      "SELECT expires_at>clock_timestamp() AND response_json IS NOT NULL AS valid FROM intel_research_analysis_result WHERE id=$1", [resultId],
    );
    if (!row?.valid) fail(410, "Research result expired; run the analysis again");
  }, readSignal), signal);
  if ("error" in loaded.outcome) throw loaded.outcome.error;
  return loaded.outcome.value;
}

export async function withAnalysisTranslationResult<T>(
  pool: Pool, actor: Actor, source: LinkedResearchSource, kind: Kind, resultId: string, fingerprint: string,
  signal: AbortSignal | undefined, read: (db: PoolClient, response: unknown, dependencies: ResearchSampleDependencies) => Promise<T>, readOnly = true,
): Promise<T> {
  return withResearchRead(readSignal => transaction(pool, async db => {
    await configureResearchSampleRead(db, readOnly);
    const [projectId, monitorId] = sourceIds(source);
    const { rows: [row] } = await db.query<{
      scope_json: Scope; dependencies_json: ResearchSampleDependencies; response_json: unknown; expired: boolean;
    }>(`SELECT scope_json,dependencies_json,response_json,expires_at<=clock_timestamp() AS expired
       FROM intel_research_analysis_result WHERE id=$1 AND owner_user_id=$2
         AND project_id IS NOT DISTINCT FROM $3::uuid AND monitor_id IS NOT DISTINCT FROM $4::uuid AND kind=$5 AND fingerprint=$6`,
      [resultId, actor.userId, projectId, monitorId, kind, fingerprint]);
    if (!row) fail(409, "Research result not found");
    if (row.expired || !row.response_json || !row.dependencies_json) fail(410, "Research result expired");
    await validateResearchSample(db, actor, source, row.scope_json, row.dependencies_json, true);
    return read(db, row.response_json, row.dependencies_json);
  }, readSignal), signal);
}

export async function readEvidenceBuckets(client: PoolClient, resultId: string, buckets: number[]): Promise<Map<number, Buffer>> {
  if (!buckets.length) return new Map();
  const { rows } = await client.query<{ bucket: number; index_bytes: Buffer }>(
    "SELECT bucket,index_bytes FROM intel_research_analysis_evidence WHERE result_id=$1 AND bucket=ANY($2::smallint[])",
    [resultId, [...new Set(buckets)]],
  );
  return new Map(rows.map(({ bucket, index_bytes }) => [bucket, index_bytes]));
}
