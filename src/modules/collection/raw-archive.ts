import { createHash, randomUUID } from "node:crypto";
import { gunzipSync, gzip } from "node:zlib";
import { promisify } from "node:util";
import type { Pool, PoolClient } from "pg";
import type { JsonValue } from "../../../packages/contracts/src/common";
import type { CollectedPageRawCapture, ContentProvider } from "../../connectors/shared/content-provider.interface";
import { fail } from "../../shared/errors";
import { transaction } from "../../storage/db";
import { commitContentBatch, prepareContentBatch } from "../content/index";

export const RAW_CHUNK_MAX_UNCOMPRESSED_BYTES = 16 * 1024 * 1024;
export const RAW_CHUNK_MAX_COMPRESSED_BYTES = 4 * 1024 * 1024;
export const DEFAULT_RAW_RETENTION_DAYS = 30;
const gzipAsync = promisify(gzip);

export interface StoredRawChunkMeta {
  id: string;
  jobId: string;
  sourceId: string;
  provider: string;
  captureKind: "apify_chunk" | "x_page";
  requestKey: string;
  runId: string | null;
  actorBuild: string | null;
  executionSpecHash: string | null;
  rowOffset: number;
  rowCount: number;
  uncompressedBytes: number;
  compressedBytes: number;
  payloadSha256: string;
  normalizerVersion: string;
  fetchedAt: string;
  retentionUntil: string;
  purgedAt: string | null;
  availability: "stored" | "purged";
}

export interface PersistedRawChunkResult {
  id: string;
  uncompressedBytes: number;
  compressedBytes: number;
  payloadSha256: string;
}

type PreparedRawChunk = { uncompressedBytes: number; payloadSha256: string; compressed: Buffer };

export async function prepareRawChunk(capture: CollectedPageRawCapture): Promise<PreparedRawChunk> {
  const raw = Buffer.from(JSON.stringify(capture.payload), "utf8");
  if (raw.byteLength > RAW_CHUNK_MAX_UNCOMPRESSED_BYTES) {
    fail(413, `Raw capture exceeds maximum uncompressed limit (${RAW_CHUNK_MAX_UNCOMPRESSED_BYTES} bytes)`);
  }
  const payloadSha256 = createHash("sha256").update(raw).digest("hex");
  const compressed = await gzipAsync(raw, { level: 6 });
  if (compressed.byteLength > RAW_CHUNK_MAX_COMPRESSED_BYTES) {
    fail(413, `Raw capture exceeds maximum compressed limit (${RAW_CHUNK_MAX_COMPRESSED_BYTES} bytes)`);
  }
  return { uncompressedBytes: raw.byteLength, payloadSha256, compressed };
}

/**
 * Persists a sanitized upstream raw chunk idempotently inside the caller's transaction.
 * Fails loudly if the payload exceeds bounded storage caps so checkpoint advancement is blocked.
 */
export async function persistRawChunk(
  client: PoolClient,
  input: {
    jobId: string;
    sourceId: string;
    provider: string;
    capture: CollectedPageRawCapture;
    prepared: PreparedRawChunk;
    retentionDays?: number;
  },
): Promise<PersistedRawChunkResult> {
  const { uncompressedBytes, payloadSha256, compressed } = input.prepared;
  const retentionDays = Math.max(1, Math.min(365, input.retentionDays ?? DEFAULT_RAW_RETENTION_DAYS));
  const { rows: [row] } = await client.query<{
    id: string;
    uncompressed_bytes: number;
    compressed_bytes: number;
    payload_sha256: string;
  }>(
    `INSERT INTO source_collection_raw_chunk(
       id, job_id, collection_source_id, provider, capture_kind, request_key,
       run_id, actor_build, execution_spec_hash, row_offset, row_count,
       uncompressed_bytes, compressed_bytes, payload_sha256, normalizer_version,
       fetched_at, retention_until, payload_gzip
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9, $10, $11,
       $12, $13, $14, $15,
       $16::timestamptz, NOW() + make_interval(days => $17), $18
     )
     ON CONFLICT (job_id, request_key) DO UPDATE SET
       payload_sha256 = source_collection_raw_chunk.payload_sha256
     RETURNING id, uncompressed_bytes, compressed_bytes, payload_sha256`,
    [
      randomUUID(),
      input.jobId,
      input.sourceId,
      input.provider,
      input.capture.kind,
      input.capture.requestKey,
      input.capture.runId ?? null,
      input.capture.actorBuild ?? null,
      input.capture.executionSpecHash ?? null,
      input.capture.rowOffset,
      input.capture.rowCount,
      uncompressedBytes,
      compressed.byteLength,
      payloadSha256,
      input.capture.normalizerVersion,
      input.capture.fetchedAt,
      retentionDays,
      compressed,
    ],
  );
  if (row.payload_sha256 !== payloadSha256) {
    fail(409, `Raw chunk integrity conflict for request_key ${input.capture.requestKey}`);
  }
  return {
    id: row.id,
    uncompressedBytes: Number(row.uncompressed_bytes),
    compressedBytes: Number(row.compressed_bytes),
    payloadSha256: row.payload_sha256,
  };
}

/**
 * Loads an archived raw chunk, verifies it has not been purged, and validates
 * its SHA-256 digest before returning the parsed JSON payload.
 */
export async function readAndVerifyRawChunk(
  db: Pool | PoolClient,
  chunkId: string,
): Promise<{ meta: StoredRawChunkMeta; payload: JsonValue }> {
  const { rows: [row] } = await db.query<{
    id: string;
    job_id: string;
    collection_source_id: string;
    provider: string;
    capture_kind: "apify_chunk" | "x_page";
    request_key: string;
    run_id: string | null;
    actor_build: string | null;
    execution_spec_hash: string | null;
    row_offset: number;
    row_count: number;
    uncompressed_bytes: number;
    compressed_bytes: number;
    payload_sha256: string;
    normalizer_version: string;
    fetched_at: Date;
    retention_until: Date;
    purged_at: Date | null;
    expired: boolean;
    payload_gzip: Buffer | null;
  }>(
    `SELECT id, job_id, collection_source_id, provider, capture_kind, request_key,
            run_id, actor_build, execution_spec_hash, row_offset, row_count,
            uncompressed_bytes, compressed_bytes, payload_sha256, normalizer_version,
            fetched_at, retention_until, purged_at, retention_until <= statement_timestamp() AS expired,
            CASE WHEN retention_until > statement_timestamp() THEN payload_gzip END AS payload_gzip
     FROM source_collection_raw_chunk
     WHERE id = $1`,
    [chunkId],
  );
  if (!row) fail(404, "Raw chunk not found");
  if (row.expired || row.purged_at || !row.payload_gzip) {
    fail(410, "Raw chunk payload has expired or been purged and cannot be remapped");
  }
  let rawBuf: Buffer;
  try {
    rawBuf = gunzipSync(row.payload_gzip);
  } catch {
    fail(500, `Raw chunk ${chunkId} is corrupted (gzip decompression failed)`);
  }
  const actualSha = createHash("sha256").update(rawBuf).digest("hex");
  if (actualSha !== row.payload_sha256) {
    fail(500, `Raw chunk ${chunkId} failed SHA-256 integrity verification`);
  }
  const payload = JSON.parse(rawBuf.toString("utf8")) as JsonValue;
  return {
    meta: {
      id: row.id,
      jobId: row.job_id,
      sourceId: row.collection_source_id,
      provider: row.provider,
      captureKind: row.capture_kind,
      requestKey: row.request_key,
      runId: row.run_id,
      actorBuild: row.actor_build,
      executionSpecHash: row.execution_spec_hash,
      rowOffset: Number(row.row_offset),
      rowCount: Number(row.row_count),
      uncompressedBytes: Number(row.uncompressed_bytes),
      compressedBytes: Number(row.compressed_bytes),
      payloadSha256: row.payload_sha256,
      normalizerVersion: row.normalizer_version,
      fetchedAt: row.fetched_at.toISOString(),
      retentionUntil: row.retention_until.toISOString(),
      purgedAt: null,
      availability: "stored",
    },
    payload,
  };
}

/**
 * Re-normalizes an archived raw chunk through the provider's pure normalizer and
 * commits through the unique content write boundary (`commitContentBatch`).
 * Never contacts upstream, never charges collection resources, and never resurrects
 * deleted content (enforced by INV-002 in `commitContentBatch`).
 */
export async function remapRawChunk(
  pool: Pool,
  chunkId: string,
  providers: readonly ContentProvider[],
): Promise<{
  chunkId: string;
  provider: string;
  normalizedCount: number;
  added: number;
  updated: number;
  unchanged: number;
}> {
  const { meta, payload } = await readAndVerifyRawChunk(pool, chunkId);
  const provider = providers.find((item) => item.capability.provider === meta.provider);
  if (!provider?.remapRawPayload) {
    fail(422, `Provider ${meta.provider} does not support local raw chunk remapping`);
  }
  const items = provider.remapRawPayload({
    sourceId: meta.sourceId,
    fetchedAt: meta.fetchedAt,
    runId: meta.runId,
    payload,
  });
  if (items.length === 0) {
    return { chunkId: meta.id, provider: meta.provider, normalizedCount: 0, added: 0, updated: 0, unchanged: 0 };
  }
  const prepared = prepareContentBatch(items);
  const counts = await transaction(pool, async (client) => {
    const { rows: [available] } = await client.query<{ valid: boolean }>(
      `SELECT retention_until > clock_timestamp() AND purged_at IS NULL AND payload_gzip IS NOT NULL AS valid
       FROM source_collection_raw_chunk WHERE id=$1 FOR SHARE`,
      [chunkId],
    );
    if (!available?.valid) fail(410, "Raw chunk payload has expired or been purged and cannot be remapped");
    const { rows: [source] } = await client.query<{
      id: string;
      platform_id: string;
      platform: "reddit" | "x" | "bluesky" | "web";
    }>(
      `SELECT cs.id, cs.platform_id, s.code AS platform
       FROM collection_source cs
       JOIN source s ON s.id = cs.platform_id
       WHERE cs.id = $1`,
      [meta.sourceId],
    );
    if (!source) fail(404, "Collection source for raw chunk no longer exists");
    const result = await commitContentBatch(
      client,
      {
        id: source.id,
        platformId: source.platform_id,
        platform: source.platform,
        provider: meta.provider,
        contentKinds: provider.capability.contentKinds,
      },
      prepared,
      meta.fetchedAt,
    );
    const { rows: [stillAvailable] } = await client.query<{ valid: boolean }>(
      "SELECT retention_until > clock_timestamp() AS valid FROM source_collection_raw_chunk WHERE id=$1",
      [chunkId],
    );
    if (!stillAvailable?.valid) fail(410, "Raw chunk payload has expired and cannot be remapped");
    return result;
  });
  return {
    chunkId: meta.id,
    provider: meta.provider,
    normalizedCount: items.length,
    added: counts.added,
    updated: counts.updated,
    unchanged: Math.max(0, items.length - counts.added - counts.updated),
  };
}

/**
 * Purges expired raw chunk payloads (keeping lightweight audit metadata) or purges
 * a specific chunk immediately on operator/deletion request.
 */
export async function purgeRawChunk(db: Pool | PoolClient, chunkId: string): Promise<boolean> {
  const res = await db.query(
    `UPDATE source_collection_raw_chunk
     SET purged_at = NOW(), payload_gzip = NULL, compressed_bytes = 0
     WHERE id = $1 AND purged_at IS NULL`,
    [chunkId],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function purgeExpiredRawChunks(db: Pool | PoolClient): Promise<number> {
  const res = await db.query(
    `WITH expired AS (
       SELECT id FROM source_collection_raw_chunk
       WHERE purged_at IS NULL AND retention_until <= NOW()
       ORDER BY retention_until, id
       LIMIT 100 FOR UPDATE SKIP LOCKED
     )
     UPDATE source_collection_raw_chunk chunk
     SET purged_at = NOW(), payload_gzip = NULL, compressed_bytes = 0
     FROM expired WHERE chunk.id = expired.id`,
  );
  return res.rowCount ?? 0;
}
