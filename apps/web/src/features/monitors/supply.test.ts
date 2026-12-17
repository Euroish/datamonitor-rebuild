import { expect, it } from "vitest";
import type { SourceCoverage } from "@contracts/collection";
import { coverageGroups, sourceHistory } from "./supply";

it("keeps the entire 30-community roster across the coverage API's 20-ID boundary", () => {
  const ids = Array.from({ length: 30 }, (_, i) => String(i));
  const groups = coverageGroups([...ids, "21"]);
  expect(groups.map(group => group.length)).toEqual([20, 10]);
  expect(groups.flat()).toEqual(ids.sort());
});

it("keeps manual discoveries separate from scheduled inserts and neighboring sources", () => {
  const job: SourceCoverage["progress"][number] = {
    sourceId: "books", lane: "scheduled", jobId: "j", status: "succeeded", stopReason: null,
    provider: "kaix", createdAt: "2026-12-07T00:10:00Z", lastSuccessAt: "2026-12-07T00:11:00Z",
    lastInsertedAt: null, committedAt: null, zeroNewRuns: 1, nextFrom: null,
    inserted: 0, updated: 1, unchanged: 0, duplicatesSkipped: 0, coverage: "partial",
    pendingReconciliation: false, repeatedSample: false, nextCheckAt: null,
  };
  const coverage: SourceCoverage = {
    from: "2026-12-11T00:00:00Z", to: "2026-12-17T08:00:00Z", scheduled: [],
    daily: [{ sourceId: "books", day: "2026-12-17", posts: 4, comments: 0, articles: 0 },
      { sourceId: "other", day: "2026-12-17", posts: 77, comments: 5, articles: 0 }],
    progress: [{ ...job, lane: "discovery", inserted: 4 }, job],
  };
  expect(sourceHistory(coverage, "books")).toEqual({ scheduled: job, totals: { posts: 4, comments: 0, articles: 0 } });
  expect(sourceHistory(coverage, "other").scheduled).toBeUndefined();
});
