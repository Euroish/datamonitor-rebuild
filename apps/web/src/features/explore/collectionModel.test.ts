import { expect, it } from "vitest";
import type { PersonalQuotaSummary } from "@contracts/collection";
import { batchAnalysis, canStartFree, fitSample, needsReconciliation, parseBackfillTarget, planFromForm, planLimits, resizePlan, windowYield, type Batch } from "./collectionModel";

it("shows reconciliation actions independently of human-readable messages", () => {
  const other = { blockers: ["unresolved paid request"], restrictions: [] };
  expect(needsReconciliation(other)).toBe(false);
  expect(needsReconciliation({ restrictions: ["charge_unresolved"] })).toBe(true);
  expect(needsReconciliation({ ...other, blockersByStage: [
    { stage: "account", code: "account_capacity", nextAction: "reconcile", retryAt: null },
  ] })).toBe(true);
});

it("parses projectless backfill targets cleanly", () => {
  expect(parseBackfillTarget("r/LocalLLaMA")).toEqual({
    platform: "reddit",
    targetType: "community",
    targetValue: "LocalLLaMA",
  });
  expect(parseBackfillTarget("@karpathy")).toEqual({
    platform: "x",
    targetType: "account",
    targetValue: "karpathy",
  });
  expect(parseBackfillTarget("KV cache latency", "reddit")).toEqual({
    platform: "reddit",
    targetType: "search",
    targetValue: "KV cache latency",
  });
});

it("keeps explicit zero scores, drops inactive comment options and preserves community filter replacement", () => {
  const form = new FormData();
  form.set("minLikes", "0");
  form.set("minCommentScore", "8");
  form.set("minCommentReplies", "2");
  form.set("threads", "5");
  form.set("comments", "20");
  const options = {
    site: "reddit", term: "books", customRange: false, posts: 60, canSample: true,
    fixed: { from: "2026-01-01T00:00:00Z", to: "2026-01-08T00:00:00Z", comments: true, target: "community" },
    source: { id: "existing", platform: "reddit", target: { type: "community", community: "books" } },
  } as const;
  const post = planFromForm(form, { ...options, comments: false }).body;
  expect(post).toEqual({ sourceId: "existing", limit: 60, from: "2026-01-01T00:00:00.000Z",
    to: "2026-01-08T00:00:00.000Z", queryHints: { minLikes: 0, replaceEngagementFilters: true } });
  expect(planFromForm(form, { ...options, comments: true }).body).toEqual({
    ...post, includeComments: true, maxCommentPosts: 5, maxCommentsPerPost: 20,
    queryHints: { ...post.queryHints, minCommentScore: 8, minCommentReplies: 2 },
  });
});

it("applies plan limits without overriding provider-specific bounds", () => {
  const quota: PersonalQuotaSummary = {
    scope: "personal", bypassPlanLimits: false, resetsAtUtc: "",
    myUsage: { resourcesReserved: 45, requestsReserved: 3, requestsExecuted: 1 },
    effectivePolicy: {
      dailyResources: 40, dailyRequests: null, maxBatchLimit: 150, maxCommentsPerPost: 0, maxLookbackDays: 7,
      planTier: "free", manualCollectEnabled: true, allowedProviders: ["kaix"], allowedSourceIds: null,
      maxProjects: 1, allowProviderChoice: false, exportEnabled: false, allowAutoSchedule: false,
      maxScheduledTasks: 0, minScheduleIntervalHours: 24, hasOverride: false,
    },
  };
  expect(planLimits(quota, undefined, "reddit", "community")).toMatchObject({
    remaining: 0, cap: 150, maxComments: 0, canSample: true, quick: false,
  });
  expect(planLimits({ ...quota, bypassPlanLimits: true }, undefined, "web", "feed")).toMatchObject({
    remaining: null, cap: 100, canSample: false, addingFeed: true, quick: true,
  });
});

it("fits the post pool and sampled roots into remaining resources, including search fanout", () => {
  expect(fitSample("community", 1800, 10000, 1000, 500)).toEqual({ posts: 297, threads: 3, resources: 1800 });
  expect(fitSample("search", 500, 500, 0, 15)).toEqual({ posts: 250, threads: 0, resources: 250 });
});

it("re-quotes the server alternative without stale comment filters or monetary fields", () => {
  const scope = {sourceId:"fixture", from:"2026-01-01T00:00:00Z", to:"2026-01-02T00:00:00Z"};
  const request = resizePlan({...scope, limit: 10000, includeComments:true, maxCommentPosts:500, maxCommentsPerPost:50,
    queryHints:{minLikes:3,minCommentScore:1,minCommentReplies:2}}, {
    limit:80, includeComments:false, personalResources:80, requests:1, maximum:"0.300000", unit:"USD",
  });
  expect(JSON.parse(JSON.stringify(request))).toEqual({...scope,limit:80,includeComments:false,queryHints:{minLikes:3}});
});

it("compares the two bounded samples using scanned rows rather than accepted IDs", () => {
  expect(windowYield({rawScanned:2546, filteredOutOfWindow:913})).toBe("64.14%");
  expect(windowYield({rawScanned:2548, filteredOutOfWindow:2546})).toBe("0.08%");
  expect(windowYield({rawScanned:2548, filteredOutOfWindow:null})).toBeNull();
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
