import assert from "node:assert/strict";
import test from "node:test";
import { watchlistCounts } from "../../src/modules/intelligence/watchlist";

test("watchlist combines platform buckets by UTC day and counts future posts outside the sparkline", () => {
  const bucket = (day: number, postCount: number) => ({ bucketAt: new Date(Date.UTC(2026, 1, day)).toISOString(), postCount });
  const counts = watchlistCounts([
    bucket(1, 100), bucket(2, 3), bucket(8, 1), bucket(9, 2), bucket(9, 3), bucket(15, 4),
  ], new Date("2026-02-16T01:00:00+03:00"), "v1", 2, 1);
  assert.equal(counts.day, "2026-02-15");
  assert.equal(counts.previous, 4);
  assert.equal(counts.current, 12);
  assert.deepEqual(counts.sparkline, [5, 0, 0, 0, 0, 0, 6]);
});
