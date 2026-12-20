import assert from "node:assert/strict";
import test from "node:test";
import type { PoolClient } from "pg";
import { computeDbManifestDigest } from "../../src/modules/research/analytics-input";

test("frozen manifest validation uses one task lookup and matches signed multi-batch digests", async () => {
  const values: unknown[] = ["reddit"];
  const scope = { compiled: {
    timeExpression: "c.created_at_source", values, text: "p.code=$1", needsSearchDocument: false,
  } } as Parameters<typeof computeDbManifestDigest>[1];
  const replies = [
    { cnt: 5000, bx: "-17", bs: "9223372036854775807" },
    { cnt: 1, bx: "3", bs: "2" },
    { stored: 5001, cnt: 5001, bx: "-20", bs: "9223372036854775809" },
    { stored: 0, cnt: 0, bx: "0", bs: "0" },
  ];
  const calls: unknown[][] = [];
  const db = { query: async (_sql: string, params: unknown[]) => {
    calls.push(params);
    return { rows: [replies.shift()] };
  } } as unknown as PoolClient;
  const ids = Array.from({length: 5001}, (_, i) => String(i));
  const digest = await computeDbManifestDigest(db, scope, ids, true);
  const frozen = { taskId: "task", sampleCount: ids.length };
  assert.equal(await computeDbManifestDigest(db, scope, frozen, true), digest);
  assert.deepEqual(calls, [["reddit", ids.slice(0, 5000)], ["reddit", ["5000"]], ["reddit", "task"]]);
  await assert.rejects(computeDbManifestDigest(db, scope, frozen, true), { statusCode: 409 });
});
