import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Value } from "@sinclair/typebox/value";
import {
  kaixCollectionBudget,
  kaixTargetMeta,
  providerResourceReservation,
  viewerCollectionDemand,
  xReplyHydrationBudget,
} from "../../packages/contracts/src/collection-budget";
import { SourceUpdate } from "../../packages/contracts/src/source-content";

describe("source configuration and collection budget contracts", () => {
  it("accepts source metadata and optimistic revision while keeping target identity immutable", () => {
    const patch = {
      revision: 2, label: "Feed", schedule: { enabled: true, cadenceSeconds: 3600, maxPages: 10 },
      sourceGroup: "ai-firsthand", tier: "T1", locale: "en-US", ownerEntityId: "vendor",
      tags: ["official"], fetchPolicy: { maxItems: 20, stripTrackingParams: false }, fallbackProvider: null,
    };
    assert.ok(Value.Check(SourceUpdate, patch));
    assert.equal(Value.Check(SourceUpdate, { label: "Feed" }), false);
    assert.equal(Value.Check(SourceUpdate, { revision: 1, label: "" }), false);
    assert.equal(Value.Check(SourceUpdate, { ...patch, target: { type: "feed", url: "https://fixture.example" } }), false);
    assert.equal(Value.Check(SourceUpdate, { ...patch, revision: 0 }), false);
  });

  it("keeps provider reservation units distinct from viewer requests and item counts", () => {
    assert.equal(providerResourceReservation({ provider: "feed", targetType: "feed", pageSize: 10 }), 11);
    assert.equal(providerResourceReservation({ provider: "twitterapis", targetType: "account", pageSize: 3, requestResourceUpperBound: 20 }), 20);
    assert.equal(viewerCollectionDemand("twitterapis", "account", 3, {}).resources, 3);
    assert.deepEqual(xReplyHydrationBudget(100, { includeComments: true, maxCommentPosts: 24, maxCommentsPerPost: 20 }), {
      threads: 24, batches: 2, pagesPerBatch: 1, replyPages: 2,
    });
    assert.equal(viewerCollectionDemand("twitterapis", "search", 100, { includeComments: true, maxCommentPosts: 24, maxCommentsPerPost: 20 }).resources, 140);
    assert.equal(providerResourceReservation({ provider: "scrapebadger", targetType: "account", pageSize: 3, requestResourceUpperBound: 100, refresh: true }), 3);
    assert.equal(providerResourceReservation({ provider: "kaix", targetType: "post", pageSize: 10 }), 11);
    assert.equal(viewerCollectionDemand("kaix", "search", 10, { includeComments: true, maxCommentsPerPost: 2 }, true).resources, 30);
    assert.equal(viewerCollectionDemand("kaix", "search", 10, { includeComments: true, maxCommentsPerPost: 2 }).resources, 40);
    assert.equal(providerResourceReservation({ provider: "kaix", targetType: "search", pageSize: 10, includeComments: true, maxCommentsPerPost: 2 }), 31);
    assert.equal(providerResourceReservation({ provider: "kaix", targetType: "community", pageSize: 10000, includeComments: true, maxCommentsPerPost: 100 }), 1010001);
    assert.deepEqual(kaixCollectionBudget("search", 10000, { includeComments: true }), {
      sweepPasses: 4, fanoutPages: 40, hydratePosts: 50, requests: 46, systemResources: 23846, personalResources: 23800,
    });
    assert.deepEqual(kaixCollectionBudget("community", 10000, { includeComments: true, maxCommentsPerPost: 100 }), {
      sweepPasses: 5, fanoutPages: 0, hydratePosts: 50, requests: 7, systemResources: 11557, personalResources: 11550,
    });
    assert.deepEqual(kaixCollectionBudget("community", 10000, {
      from: "2025-12-18T00:00:00Z", to: "2026-12-18T00:00:00Z", includeComments: true, maxCommentPosts: 200, maxCommentsPerPost: 100,
    }), {
      sweepPasses: 12, fanoutPages: 0, hydratePosts: 200, requests: 17, systemResources: 33717, personalResources: 33700,
    });
    assert.equal(kaixCollectionBudget("community", 10000, { pinnedSort: true }).sweepPasses, 1);
    assert.equal(kaixCollectionBudget("search", 250, {}).requests, 1);
    assert.equal(kaixCollectionBudget("search", 251, {}).requests, 3);
    const defaults = kaixTargetMeta({ type: "search", sort: "new" });
    assert.equal(kaixCollectionBudget("search", 1000, defaults).sweepPasses, 1);
    assert.deepEqual(kaixCollectionBudget("search", 50_000, defaults), {
      sweepPasses: 4, fanoutPages: 100, hydratePosts: 0, requests: 104, systemResources: 78104, personalResources: 78000,
    });
    assert.equal(kaixCollectionBudget("search", 50_000, { ...defaults, queryHints: { sort: "new" } }).sweepPasses, 1);
    assert.equal(kaixCollectionBudget("community", 5000, defaults).sweepPasses, 5);
    assert.equal(kaixCollectionBudget("community", 5000, kaixTargetMeta({ type: "community", sort: "top" })).sweepPasses, 1);
    assert.equal(kaixCollectionBudget("account", 10000, { includeComments: true }).requests, 1);
  });
});
