import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import test from "node:test";
import { prepareRawChunk, RAW_CHUNK_MAX_UNCOMPRESSED_BYTES } from "../../src/modules/collection/raw-archive";
import type { CollectedPageRawCapture } from "../../src/connectors/shared/content-provider.interface";

const capture = (payload: CollectedPageRawCapture["payload"]): CollectedPageRawCapture => ({
  kind: "x_page", requestKey: "fixture", rowOffset: 0, rowCount: 1,
  normalizerVersion: "fixture", fetchedAt: "2026-01-01T00:00:00Z", payload,
});

test("raw preparation preserves exact UTF-8 bytes and enforces the pre-compression limit", async () => {
  const payload = [{ text: "咖啡 😀", count: 2 }];
  const prepared = await prepareRawChunk(capture(payload));
  const raw = Buffer.from(JSON.stringify(payload));
  assert.equal(prepared.uncompressedBytes, raw.length);
  assert.equal(prepared.payloadSha256, createHash("sha256").update(raw).digest("hex"));
  assert.deepEqual(gunzipSync(prepared.compressed), raw);
  await assert.rejects(prepareRawChunk(capture("x".repeat(RAW_CHUNK_MAX_UNCOMPRESSED_BYTES))), { statusCode: 413 });
});
