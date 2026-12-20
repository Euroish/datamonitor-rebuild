import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { Actor } from "../../packages/contracts/src/access";
import type { ContentProvider } from "../../src/connectors/shared/content-provider.interface";
import { twitterApis } from "../../src/connectors/x/twitterapis";
import { bootstrapOwner } from "../../src/modules/access/sql";
import {
  enqueueCollectionForSource,
  purgeExpiredRawChunks,
  purgeRawChunk,
  readAndVerifyRawChunk,
  remapRawChunk,
} from "../../src/modules/collection/index";
import { workOnce, type WorkerHooks } from "../../src/modules/collection/dispatch";
import { createCpuExecutor, type CpuExecutor } from "../../src/platform/cpu-executor";
import { transaction } from "../../src/storage/db";
import { testDatabase } from "../helpers/database";

async function drainXJob(pool: Pool, jobId: string, provider: ContentProvider, pages: number, hooks: WorkerHooks = {}) {
  // Each page may need one extra claim for the vendor pacing window. Advance only
  // that exact wait in this isolated fixture, never quota resets or provider retries.
  for (let i = 0; i < 2 * pages; i++) {
    if (!await workOnce(pool, [provider], undefined, undefined, hooks)) break;
    await pool.query(`WITH paced AS (
      UPDATE source_provider_budget b SET last_request_at=b.last_request_at-b.minimum_interval_ms*interval '1 millisecond'
      FROM source_collection_job j WHERE j.id=$1 AND j.provider=b.provider AND b.provider='twitterapis'
        AND j.status='queued' AND j.error='Waiting for provider budget'
        AND j.next_run_at=b.last_request_at+b.minimum_interval_ms*interval '1 millisecond'
      RETURNING j.id
    ) UPDATE source_collection_job SET next_run_at=now() WHERE id IN (SELECT id FROM paced)`, [jobId]);
  }
  assert.equal((await pool.query("SELECT 1 FROM source_purchase_receipt WHERE job_id=$1", [jobId])).rowCount, pages);
}

test("PG16 M1+M2: X limit=30 caps deduplicated primary members, preserves full paid raw pages, remaps without resurrecting deleted rows, and purges cleanly", async (t) => {
  const db = await testDatabase();
  t.after(db.close);
  await bootstrapOwner(db.pool, "fixture-password-123", "rmed@example.test");
  const { rows: [owner] } = await db.pool.query<{ id: string }>(
    "SELECT id FROM app_user WHERE email='rmed@example.test'",
  );
  await db.pool.query(
    `UPDATE source_provider_budget
     SET enabled=true, daily_requests=50, monthly_requests=50, daily_resources=5000, monthly_resources=5000
     WHERE provider='twitterapis'`,
  );
  const { rows: [xPlatform] } = await db.pool.query<{ id: string }>("SELECT id FROM source WHERE code='x'");
  const sourceId = randomUUID();
  await db.pool.query(
    `INSERT INTO collection_source(
       id, platform_id, primary_provider, label, target, content_kind, delivery_mode, usage_domain, state, created_at, updated_at
     ) VALUES ($1, $2, 'twitterapis', 'X: rmed test', '{"type":"search","query":"rmed"}'::jsonb, 'post', 'pull', 'research', 'active', NOW(), NOW())`,
    [sourceId, xPlatform.id],
  );

  let fetchCalls = 0;
  const fromIso = "2026-11-20T00:00:00.000Z";
  const toIso = "2026-11-25T00:00:00.000Z";
  const mkTweet = (idx: number) => ({
    id: String(2000000000000000000n + BigInt(idx)),
    created_at: new Date(Date.parse(fromIso) + (idx + 1) * 3600_000).toISOString(),
    text: `rmed synthetic tweet #${idx}`,
    author: { username: `user_${idx % 5}` },
    favorite_count: idx * 3,
    retweet_count: idx,
    reply_count: 1,
  });

  const xProvider = twitterApis(
    { SOURCE_NETWORK_ENABLED: "true", TWITTERAPIS_API_KEY: "synthetic-x-key" },
    async () => {
      fetchCalls++;
      if (fetchCalls === 1) {
        // Page 1: 20 unique items (1..20)
        return Response.json({
          tweets: Array.from({ length: 20 }, (_, i) => mkTweet(i + 1)),
          has_more: true,
          next_cursor: "cursor_page_2",
        });
      }
      // Page 2: 5 cross-page duplicates (16..20) + 15 new items (21..35)
      // With limit=30, 10 new items (21..30) are accepted, 5 are duplicates, 5 (31..35) are overflow.
      return Response.json({
        tweets: Array.from({ length: 20 }, (_, i) => mkTweet(i + 16)),
        has_more: true,
        next_cursor: "cursor_page_3",
      });
    },
  );

  const actor: Actor = {
    sessionId: randomUUID(),
    userId: owner.id,
    email: "rmed@example.test",
    role: "owner",
    clientKind: "browser",
    scopes: [],
    allowedSourceIds: null,
  };

  const client = await db.pool.connect();
  let jobId = "";
  try {
    await client.query("BEGIN");
    const enq = await enqueueCollectionForSource(client, actor, [xProvider], {
      sourceId,
      from: fromIso,
      to: toIso,
      limit: 30,
      requestKey: "rmed-x-limit-30",
    });
    await client.query("COMMIT");
    jobId = enq.jobId;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  await drainXJob(db.pool, jobId, xProvider, 2);

  assert.equal(fetchCalls, 2, "Must stop after 2 pages once deduplicated primary target limit (30) is met");

  const { rows: [job] } = await db.pool.query(
    "SELECT status, pages_committed, records_processed, result_summary FROM source_collection_job WHERE id=$1",
    [jobId],
  );
  assert.equal(job.status, "succeeded");
  assert.equal(job.pages_committed, 2);
  assert.equal(job.records_processed, 30, "Accepted primary records must equal exact limit=30, not 40");
  assert.equal(job.result_summary.stopReason, "limit_reached");
  assert.deepEqual(
    {
      acceptedPrimary: job.result_summary.accounting.acceptedPrimary,
      duplicatesSkipped: job.result_summary.accounting.duplicatesSkipped,
      overflowCount: job.result_summary.accounting.overflowCount,
      rawScanned: job.result_summary.accounting.rawScanned,
    },
    { acceptedPrimary: 30, duplicatesSkipped: 5, overflowCount: 5, rawScanned: 40 },
  );
  assert.equal(job.result_summary.accounting.rawChunkIds.length, 2);
  assert.deepEqual(job.result_summary.accounting.timeSlices, {
    total: 1, earlierPagesUnknown: false,
    queried: [{ index: 0, from: fromIso, to: toIso, pages: 2, rawScanned: 40,
      inWindowMatched: 40, acceptedPrimary: 30, duplicatesSkipped: 5 }],
  });

  // Batch visibility must contain ONLY the 30 accepted primary members (overflow 31..35 excluded)
  const { rows: [batch] } = await db.pool.query(
    "SELECT id, item_count FROM collection_batch WHERE job_id=$1",
    [jobId],
  );
  assert.equal(batch.item_count, 30);

  // M2: Both full 20-item raw pages were retained and verify against SHA-256
  const chunkIds: string[] = job.result_summary.accounting.rawChunkIds;
  const page2Archive = await readAndVerifyRawChunk(db.pool, chunkIds[1]!);
  assert.equal(page2Archive.meta.captureKind, "x_page");
  assert.equal(page2Archive.meta.rowCount, 20);
  assert.equal((page2Archive.payload as unknown[]).length, 20);

  // M2: Remap chunk 1 after deleting one content item -> INV-002 deleted content MUST NOT resurrect
  const { rows: [victim] } = await db.pool.query<{ id: string }>(
    `SELECT id FROM content WHERE external_id = $1`,
    [String(2000000000000000001n)],
  );
  await db.pool.query(
    `UPDATE content
     SET availability='deleted', body_text=NULL, title=NULL,
         content_version_fetched_at = NOW() + interval '1 hour',
         content_evidence_key = 'tombstone-deleted'
     WHERE id=$1`,
    [victim.id],
  );

  const callsBeforeRemap = fetchCalls;
  const remapped = await remapRawChunk(db.pool, chunkIds[0]!, [xProvider]);
  assert.equal(fetchCalls, callsBeforeRemap, "Local remap must never call upstream");
  assert.equal(remapped.normalizedCount, 20);

  const { rows: [afterVictim] } = await db.pool.query<{ availability: string; body_text: string | null }>(
    "SELECT availability, body_text FROM content WHERE id=$1",
    [victim.id],
  );
  assert.equal(afterVictim.availability, "deleted");
  assert.equal(afterVictim.body_text, null);

  // Expiration is enforced before the cleanup job runs, including local remapping.
  await db.pool.query("UPDATE source_collection_raw_chunk SET retention_until=NOW() - interval '1 second' WHERE id=$1", [chunkIds[0]]);
  for (const read of [() => readAndVerifyRawChunk(db.pool, chunkIds[0]!), () => remapRawChunk(db.pool, chunkIds[0]!, [xProvider])]) {
    await assert.rejects(read, (err: unknown) => (err as { statusCode?: number }).statusCode === 410);
  }

  await db.pool.query(`INSERT INTO source_collection_raw_chunk(
      id,job_id,collection_source_id,provider,capture_kind,request_key,row_offset,row_count,
      uncompressed_bytes,compressed_bytes,payload_sha256,normalizer_version,fetched_at,retention_until,payload_gzip)
    SELECT gen_random_uuid(),job_id,collection_source_id,provider,capture_kind,'expired-' || n,row_offset,row_count,
      uncompressed_bytes,compressed_bytes,payload_sha256,normalizer_version,fetched_at,retention_until,payload_gzip
    FROM source_collection_raw_chunk CROSS JOIN generate_series(1,100) n WHERE id=$1`, [chunkIds[0]]);
  assert.equal(await purgeExpiredRawChunks(db.pool), 100);
  assert.equal(await purgeExpiredRawChunks(db.pool), 1);
  assert.equal(await purgeExpiredRawChunks(db.pool), 0);
  assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM source_collection_raw_chunk WHERE purged_at IS NOT NULL AND payload_gzip IS NULL")).rows[0].n, 101);

  // M2: Purge removes payload cleanly and subsequent verification fails with 410
  assert.equal(await purgeRawChunk(db.pool, chunkIds[1]!), true);
  await assert.rejects(
    () => readAndVerifyRawChunk(db.pool, chunkIds[1]!),
    (err: unknown) => (err as { statusCode?: number }).statusCode === 410,
  );

  // A membership change between preparation and the locked commit must reprepare locally, not refetch a paid page.
  fetchCalls = 0;
  const raceJob = await transaction(db.pool, (connection) => enqueueCollectionForSource(connection, actor, [xProvider], {
    sourceId, from: fromIso, to: toIso, limit: 30, requestKey: "rmed-x-membership-race",
  }));
  const cpu = createCpuExecutor({ concurrency: 1, maxQueued: 2 });
  t.after(() => cpu.stop());
  let preparations = 0;
  const interleaving: CpuExecutor = {
    async run<T>(job: Parameters<CpuExecutor["run"]>[0], signal?: AbortSignal): Promise<T> {
      const result = await cpu.run<T>(job, signal);
      if (++preparations === 2) await transaction(db.pool, async (connection) => {
        const { rows: [raceBatch] } = await connection.query<{ id: string }>("SELECT id FROM collection_batch WHERE job_id=$1 FOR UPDATE", [raceJob.jobId]);
        const removed = await connection.query(
          `DELETE FROM collection_batch_item WHERE batch_id=$1 AND content_id=(SELECT id FROM content WHERE external_id=$2)`,
          [raceBatch.id, String(2000000000000000016n)],
        );
        assert.equal(removed.rowCount, 1);
        await connection.query("UPDATE collection_batch SET item_count=item_count-1 WHERE id=$1", [raceBatch.id]);
      });
      return result;
    },
    async stop() {},
  };
  await drainXJob(db.pool, raceJob.jobId, xProvider, 2, { cpuExecutor: interleaving });
  const { rows: [raced] } = await db.pool.query<{ status: string; pages_committed: number; item_count: number; raw_count: string }>(
    `SELECT j.status,j.pages_committed,b.item_count,(SELECT count(*) FROM source_collection_raw_chunk r WHERE r.job_id=j.id) AS raw_count
     FROM source_collection_job j JOIN collection_batch b ON b.job_id=j.id WHERE j.id=$1`, [raceJob.jobId],
  );
  assert.deepEqual([raced.status, raced.pages_committed, raced.item_count, Number(raced.raw_count)], ["succeeded", 2, 30, 2]);
  assert.equal(preparations, 3);
  assert.equal(fetchCalls, 2);
});

test("PG16 X records an incomplete slice while continuing other historical slices", async (t) => {
  const db = await testDatabase();
  t.after(db.close);
  await bootstrapOwner(db.pool, "fixture-password-123", "rmed-slices@example.test");
  const { rows: [owner] } = await db.pool.query<{ id: string }>("SELECT id FROM app_user WHERE email='rmed-slices@example.test'");
  const { rows: [platform] } = await db.pool.query<{ id: string }>("SELECT id FROM source WHERE code='x'");
  await db.pool.query(`UPDATE source_provider_budget SET enabled=true, daily_requests=50, monthly_requests=50,
    daily_resources=5000, monthly_resources=5000 WHERE provider='twitterapis'`);
  const sourceId = randomUUID();
  await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,usage_domain,state,created_at,updated_at)
    VALUES($1,$2,'twitterapis','X slices','{"type":"search","query":"slice"}','post','pull','research','active',NOW(),NOW())`, [sourceId, platform.id]);
  const actor: Actor = { sessionId: randomUUID(), userId: owner.id, email: "rmed-slices@example.test", role: "owner",
    clientKind: "browser", scopes: [], allowedSourceIds: null };
  let calls = 0;
  const provider = twitterApis({ SOURCE_NETWORK_ENABLED: "true", TWITTERAPIS_API_KEY: "synthetic-x-key" }, async () =>
    Response.json(++calls === 1 ? { tweets: [], partial: true, has_more: true } : { tweets: [], has_more: false }));
  const client = await db.pool.connect();
  let jobId: string;
  try {
    await client.query("BEGIN");
    ({ jobId } = await enqueueCollectionForSource(client, actor, [provider], { sourceId,
      from: "2026-11-01T00:00:00.000Z", to: "2026-11-22T00:00:00.000Z", limit: 80, requestKey: "rmed-incomplete-slice" }));
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  await drainXJob(db.pool, jobId, provider, 3);
  const { rows: [job] } = await db.pool.query("SELECT status,exhausted,pages_committed,result_summary FROM source_collection_job WHERE id=$1", [jobId]);
  assert.equal(calls, 3);
  assert.equal(job.status, "succeeded");
  assert.equal(job.exhausted, false);
  assert.equal(job.pages_committed, 3);
  assert.equal(job.result_summary.stopReason, "partial_or_unknown");
  assert.match(job.result_summary.accounting.timeSlices.queried[0].warning, /partial page/);
  assert.equal(job.result_summary.accounting.timeSlices.queried.length, 3);
});
