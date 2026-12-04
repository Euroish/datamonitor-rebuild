import assert from "node:assert/strict";
import test from "node:test";
import {
  compareWindowStatistics,
  computeHotTermTrends,
  computeOverlapMatrix,
  computeWindowTermShifts,
} from "../../src/modules/research/comparison-analysis";

test("overlap uses canonical intersections, union counts and empty-set semantics", () => {
  const cells = computeOverlapMatrix([
    { key: "a", label: "A", count: 3 },
    { key: "b", label: "B", count: 2 },
    { key: "empty", label: "Empty", count: 0 },
  ], [
    { rowKey: "a", colKey: "b", intersectionCount: 1 },
    { rowKey: "b", colKey: "a", intersectionCount: 1 },
  ]);
  const ab = cells.find((cell) => cell.rowKey === "a" && cell.colKey === "b")!;
  const ba = cells.find((cell) => cell.rowKey === "b" && cell.colKey === "a")!;
  assert.deepEqual([ab.intersectionCount, ab.unionCount, ab.jaccardPct], [1, 4, 25]);
  assert.equal(ba.jaccardPct, ab.jaccardPct);
  assert.equal(cells.find((cell) => cell.rowKey === "a" && cell.colKey === "a")!.jaccardPct, 100);
  assert.equal(cells.find((cell) => cell.rowKey === "empty" && cell.colKey === "empty")!.jaccardPct, 0);
});

test("window comparisons use full-scope counts and do not manufacture missing measurements", () => {
  const result = compareWindowStatistics({ count: 100, avgEngagement: 10 }, { count: 200, avgEngagement: 15 });
  assert.equal(result.comparable, true);
  assert.deepEqual([result.volume.previous, result.volume.current, result.volume.deltaPct], [100, 200, 1]);
  assert.equal(result.avgEngagement!.deltaPct, 0.5);
  const missingMetric = compareWindowStatistics({ count: 100, avgEngagement: null }, { count: 200, avgEngagement: 15 });
  assert.equal(missingMetric.avgEngagement, null);
  const emptyWindow = compareWindowStatistics({ count: 0, avgEngagement: null }, { count: 200, avgEngagement: 15 });
  assert.equal(emptyWindow.comparable, false);
  assert.equal(emptyWindow.volume.status, "unknown");
  assert.equal(emptyWindow.volume.deltaPct, null);
});

test("window term drift preserves the split boundary, dated denominators and bounded evidence", () => {
  const split = Date.parse("2026-11-04T00:00:00Z");
  const docs = [
    ...[1, 2, 3].map((day) => ({ id: `b${day}`, tsMs: split - day * 86400000, tokenSet: new Set(["legacy", "shared"]) })),
    ...[1, 2, 3, 4].map((day) => ({ id: `a${day}`, tsMs: split + (day - 1) * 86400000, tokenSet: new Set(["modern", "shared"]) })),
    { id: "undated", tsMs: null, tokenSet: new Set(["undated-only"]) },
  ];
  const result = computeWindowTermShifts(docs, split);
  assert.deepEqual([result.beforeSampleCount, result.afterSampleCount], [3, 4]);
  assert.equal(result.rising.length, 1);
  assert.equal(result.falling.length, 1);
  assert.equal(result.rising[0].term, "modern");
  assert.equal(result.rising[0].deltaPctPoints, 100);
  assert.deepEqual(result.rising[0].afterEvidenceIds, ["a1", "a2", "a3"]);
  assert.deepEqual(result.rising[0].beforeEvidenceIds, []);
  assert.equal(result.falling[0].term, "legacy");
  assert.equal(result.falling[0].deltaPctPoints, -100);
  const emptyBefore = computeWindowTermShifts(docs, split - 10 * 86400000);
  assert.deepEqual([emptyBefore.rising, emptyBefore.falling], [[], []]);
});

test("hot term trends preserve calendar gaps and leave zero-baseline growth unknown", () => {
  const result = computeHotTermTrends([
    { bucket: "2026-11-01", tokenSet: new Set(["alpha"]) },
    { bucket: "2026-11-03", tokenSet: new Set(["alpha", "emerging"]) },
    { bucket: "2026-11-03", tokenSet: new Set(["alpha", "emerging"]) },
    { bucket: null, tokenSet: new Set(["undated-only"]) },
  ]);
  assert.deepEqual(result.buckets, ["2026-11-01", "2026-11-03"]);
  assert.equal(result.missingBucketCount, 1);
  assert.deepEqual(result.series.find((row) => row.term === "alpha")!.points.map((point) => point.count), [1, 2]);
  assert.equal(result.series.find((row) => row.term === "alpha")!.growthPct, 100);
  assert.equal(result.series.find((row) => row.term === "emerging")!.growthPct, null);
  assert.ok(result.series.every((row) => row.term !== "undated-only"));
});
