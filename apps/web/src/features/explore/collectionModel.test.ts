import { expect, it } from "vitest";
import { batchAnalysis, canStartFree, fitSample, type Batch } from "./collectionModel";
it("fits the post pool and sampled roots into remaining resources, including search fanout", () => {
  expect(fitSample("community", 1800, 10000, 1000, 500)).toEqual({ posts: 297, threads: 3, resources: 1800 });
  expect(fitSample("search", 500, 500, 0, 15)).toEqual({ posts: 250, threads: 0, resources: 250 });
});

const batch: Batch = {
  id: "one",
  sourceId: "feed",
  sourceLabel: "News",
  label: "News",
  canManage: true,
  platform: "web",
  from: "2026-02-01T00:00:00.000Z",
  to: "2026-02-08T00:00:00.000Z",
  createdAt: "2026-02-09T01:00:00.000Z",
  visibility: "private",
  jobStatus: "succeeded",
  itemCount: 11,
};
it("starts only a free, executable target on the direct path", () => {
  const request = {
    sourceId: "feed",
    from: batch.from!,
    to: batch.to!,
    limit: 30,
  };
  const preview = {
    resolutionStatus: "matched_source" as const,
    executable: true,
    matchedSource: { id: "feed", label: "News", platform: "web", provider: "feed",
      target: { type: "feed" as const, url: "https://example.org/feed" }, lastSuccessAt: null },
    purchase: null,
  };
  expect(canStartFree(preview, request)).toBe(true);
  expect(
    canStartFree(
      { ...preview, purchase: { maximum: "1", unit: "USD" } },
      request,
    ),
  ).toBe(false);
  expect(canStartFree({ ...preview, executable: false }, request)).toBe(false);
});
it("separates batch membership from a source with supplementary evidence", () => {
  const only = batchAnalysis([batch], false);
  expect(only.scope.batchIds).toEqual(["one"]);
  expect(only.supplementBatchId).toBeUndefined();
  const combined = batchAnalysis([batch], true);
  expect(combined.scope.sourceIds).toEqual(["feed"]);
  expect(combined.scope.batchIds).toBeUndefined();
  expect(combined.supplementBatchId).toBe("one");
});
it("splits a combined historical interval at the 90 day API boundary without losing dates", () => {
  const older = { ...batch, id: "two", from: "2025-11-01T00:00:00.000Z" };
  const { scope, windows } = batchAnalysis([older, batch], false);
  expect(scope.batchIds).toEqual(["two", "one"]);
  expect(windows).toEqual([
    { from: "2025-11-10T00:00:00.000Z", to: batch.to },
    { from: older.from, to: "2025-11-10T00:00:00.000Z" },
  ]);
});
