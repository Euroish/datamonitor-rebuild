import assert from "node:assert/strict";
import test from "node:test";
import { providerFilterCapabilities, queryHintsRestriction } from "../../src/modules/collection/config";
import type { Pool } from "pg";
import { KaixContentConnector } from "../../src/connectors/reddit/kaix-content.connector";
import { redCrawler } from "../../src/connectors/reddit/red-crawler";
import { twitterApis } from "../../src/connectors/x/twitterapis";
import { scrapeBadger } from "../../src/connectors/x/scrapebadger";
import { compileMonitorPlan } from "../../src/modules/intelligence/provisioning";
import { fetchProviderPage } from "../../src/modules/collection/runner";
import { deriveTargetIdentity } from "../../src/modules/research/scope";

test("capabilities distinguish supported account filters from discarded hints", () => {
  assert.equal(providerFilterCapabilities("kaix", "account").supportsMinLikes, false);
  assert.match(queryHintsRestriction("kaix", "account", { minLikes: 5 }) ?? "", /does not support minLikes/);
  assert.equal(providerFilterCapabilities("twitterapis", "account").supportsLanguage, false);
  assert.match(queryHintsRestriction("twitterapis", "account", { language: "en" }) ?? "", /does not support language/);
  assert.equal(providerFilterCapabilities("scrapebadger", "search").engagementFilterMode, "native");
});

test("comment filters reach monitor sources and automatic hydration without a database read", async () => {
  const kaix = new KaixContentConnector({ networkEnabled: true, apiToken: "fixture" });
  const providers = [kaix, redCrawler({ SOURCE_NETWORK_ENABLED: "true", APIFY_API_TOKEN: "fixture" })];
  const plan = compileMonitorPlan(providers, "community_bundle", {
    platforms: ["reddit"], subreddits: ["science"], minLikes: 100, minCommentScore: 10, minCommentReplies: 2,
  });
  const target = plan.specs[0].sourceInput.target;
  assert.equal("minCommentScore" in target && target.minCommentScore, 10);
  assert.equal("minCommentReplies" in target && target.minCommentReplies, 2);
  assert.throws(() => compileMonitorPlan(providers, "keyword", {
    platforms: ["x"], keywords: ["science"], minCommentScore: 10,
  }), /requires Reddit/);
  assert.match(queryHintsRestriction("twitterapis", "search", { minCommentScore: 10 }) ?? "", /does not support minCommentScore/);
  assert.equal(queryHintsRestriction("kaix", "post", { minCommentScore: 10 }), undefined);
  const mixed = compileMonitorPlan([...providers, twitterApis({}), scrapeBadger({})], "keyword", {
    platforms: ["reddit", "x"], keywords: ["science"], minCommentScore: 10,
  });
  assert.equal("minCommentScore" in mixed.specs.find(s => s.sourceInput.platform === "x")!.sourceInput.target, false);
  const date = new Date("2026-11-15T00:00:00Z");
  for (const queryHints of [undefined, { minCommentScore: 20 }]) {
    await fetchProviderPage({} as Pool, {
      provider: "kaix", purpose: "manual", operation: "hydrate", request_json: { postId: "root1", queryHints },
      from_at: date, to_at: date, page_size: 50, max_pages: 1, provider_state: {},
    }, { id: "fixture", target, content_kind: "post", created_at: date, updated_at: date }, {
      ...kaix, capability: kaix.capability, normalizeTarget: kaix.normalizeTarget.bind(kaix),
      collectPage: async request => {
        assert.deepEqual(request.source.target, { type: "post", postId: "root1", minCommentScore: queryHints?.minCommentScore ?? 10, minCommentReplies: 2 });
        assert.equal(request.commentSort, "top");
        return { items: [], nextCheckpoint: null, exhausted: false, coverage: "partial", warning: null };
      },
    }, async () => {}, providers);
  }
});

test("manual Reddit discovery replaces monitor thresholds without changing the source", async () => {
  const kaix = new KaixContentConnector({ networkEnabled: true, apiToken: "fixture" });
  const target = { type: "community", community: "books", sort: "new", timeRange: "week",
    minLikes: 100, minComments: 5, minCommentScore: 10, minCommentReplies: 3 };
  const date = new Date("2026-12-17T00:00:00Z");
  await fetchProviderPage({} as Pool, {
    provider: "kaix", purpose: "collect", operation: "radar",
    request_json: { queryHints: { timeRange: "all", replaceEngagementFilters: true, minComments: 1 } },
    from_at: date, to_at: date, page_size: 50, max_pages: 1, provider_state: {},
  }, { id: "fixture", target, content_kind: "post", created_at: date, updated_at: date }, {
    ...kaix, capability: kaix.capability, normalizeTarget: kaix.normalizeTarget.bind(kaix),
    collectPage: async request => {
      assert.deepEqual(request.source.target, { type: "community", community: "books", sort: "new", timeRange: "all", minComments: 1 });
      return { items: [], nextCheckpoint: null, exhausted: false, coverage: "partial", warning: null };
    },
  }, async () => {}, [kaix]);
  assert.equal(target.minLikes, 100);
  assert.equal(target.minCommentScore, 10);
});

test("community search target identities retain both community and query", () => {
  const id = (query: string) => deriveTargetIdentity({ id: "1", label: "fixture", target: { type: "community", community: "LocalLLaMA", query } });
  assert.notEqual(id("llama").key, id("ollama").key);
  assert.notEqual(id("llama").key, deriveTargetIdentity({ id: "2", label: "fixture", target: { type: "community", community: "LocalLLaMA" } }).key);
});
