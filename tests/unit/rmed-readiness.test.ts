import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import type { ContentProvider } from "../../src/connectors/shared/content-provider.interface";
import { normalizeTweet } from "../../src/connectors/x/twitterapis";
import { buildRedditDetails } from "../../src/connectors/reddit/reddit-fields";
import { webSource } from "../../src/connectors/web/sources";
import {
  compiledQueryRestriction,
  computePlanCoverageGuidance,
  isApifyProvider,
  listApifyProviderNames,
  listBudgetedSocialProviders,
  providerCredentialVendor,
  providerSupportsRunReconcile,
  providerUsesDeferredDataset,
} from "../../src/modules/collection/index";
import { providerMaxConcurrentRuns } from "../../src/modules/collection/worker";
import { formatFeedCard } from "../../src/modules/feed/ranking";
import { analyzeL2 } from "../../src/modules/research/comparison-analysis";
import type { CollectionSource } from "../../packages/contracts/src/collection";

const NOW = "2026-11-25T12:00:00.000Z";

function feedSource(url: string): CollectionSource {
  return {
    id: randomUUID(),
    platform: "web",
    primaryProvider: "feed",
    fallbackProvider: null,
    tier: "T1",
    ownerEntityId: null,
    sourceGroup: "tech",
    tags: [],
    locale: "en",
    fetchPolicy: {},
    health: {},
    deliveryMode: "pull",
    label: "Test RSS",
    target: { type: "feed", url },
    contentKind: "article",
    state: "active",
    createdAt: NOW,
    updatedAt: NOW,
    revision: 1,
    coverage: "partial",
  };
}

test("M0: third injected Apify provider joins shared transport/slots/reconcile/credentials without name lists", () => {
  const thirdApify: ContentProvider = {
    capability: {
      platform: "web",
      provider: "custom_apify_fixture",
      enabled: true,
      contentKinds: ["article"],
      targetTypes: ["search"],
      keywordSearch: "global",
      observationModel: "snapshot",
      metrics: [],
      requestResourceUpperBound: 100,
      automaticRequestReplay: false,
      limitations: [],
    },
    executionMeta: {
      executionFamily: "apify",
      credentialVendor: "apify",
      capacityGroup: "apify",
      supportsRunReconcile: true,
      deferDatasetRead: true,
      budgetedSocial: false,
      timeWindowFilterMode: "post_filter",
    },
    normalizeTarget: (target) => target,
    async collectPage() {
      return { items: [], nextCheckpoint: null, exhausted: true, coverage: "partial", warning: null };
    },
  };

  const providers = [thirdApify];
  assert.ok(listApifyProviderNames(providers).includes("custom_apify_fixture"));
  assert.equal(isApifyProvider("custom_apify_fixture", providers), true);
  assert.equal(providerSupportsRunReconcile("custom_apify_fixture", providers), true);
  assert.equal(providerUsesDeferredDataset("custom_apify_fixture", providers), true);
  assert.equal(providerCredentialVendor("custom_apify_fixture", providers), "apify");
  assert.notEqual(providerMaxConcurrentRuns("custom_apify_fixture", providers), null);
  // Joining Apify must NOT automatically enroll into budgetedSocialProviders.
  assert.equal(listBudgetedSocialProviders(providers).includes("custom_apify_fixture"), false);
  // Non-Apify provider stays excluded.
  assert.equal(isApifyProvider("twitterapis", providers), false);
  assert.equal(providerSupportsRunReconcile("twitterapis", providers), false);
});

test("M1: preview/submit rules enforce X 511-byte limit, slice-budget warnings, and Kaix post_filter honesty", () => {
  const fromIso = "2026-11-01T00:00:00.000Z";
  const toIso = "2026-11-22T00:00:00.000Z"; // 21 days => 3 slices
  const longExpr = Array.from({ length: 45 }, (_, i) => `competitor_term_${i}`).join(" OR ");
  const err = compiledQueryRestriction("twitterapis", { type: "search", query: longExpr }, "post", fromIso, toIso);
  assert.match(err ?? "", /511-byte upstream limit/);

  const xGuidance = computePlanCoverageGuidance({
    provider: "twitterapis",
    fromIso,
    toIso,
    maxPages: 1,
    nowMs: Date.parse("2026-11-25T00:00:00.000Z"),
  });
  assert.equal(xGuidance.timeWindowFilterMode, "native");
  assert.equal(xGuidance.sliceCount, 3);
  assert.equal(xGuidance.coveredSliceCount, 1);
  assert.equal(xGuidance.warnings.length, 1);
  assert.match(xGuidance.warnings[0]!, /only 1\/3 slices/i);
  const fallbackGuidance = computePlanCoverageGuidance({ provider: "scrapebadger", fromIso, toIso, maxPages: 1 });
  assert.equal(fallbackGuidance.sliceCount, 1, "ScrapeBadger queries the whole window rather than seven-day slices");
  assert.deepEqual(fallbackGuidance.warnings, []);

  const kaixGuidance = computePlanCoverageGuidance({
    provider: "kaix",
    fromIso: "2026-11-01T00:00:00.000Z",
    toIso: "2026-11-10T00:00:00.000Z",
    maxPages: 1,
    nowMs: Date.parse("2026-11-25T00:00:00.000Z"),
  });
  assert.equal(kaixGuidance.timeWindowFilterMode, "post_filter");
  assert.equal(kaixGuidance.warnings.length, 1);
  assert.match(kaixGuidance.warnings[0]!, /post_filter/i);
});

test("M2: X nested quote/repost context and Reddit state flags preserve in platformDetails.extensions", () => {
  const tweet = normalizeTweet(
    {
      id: "1990001",
      created_at: "2026-11-20T10:00:00.000Z",
      text: "Great launch!",
      author: { username: "alice" },
      is_quote: true,
      quoted_tweet: { id: "1990000", text: "Announcing v2", author: { username: "founder" } },
    },
    randomUUID(),
    NOW,
  );
  assert.equal(tweet.platformDetails.platform, "x");
  assert.deepEqual(tweet.platformDetails.extensions?.quotedContext, {
    id: "1990000",
    authorHandle: "founder",
    text: "Announcing v2",
  });

  const redditDetails = buildRedditDetails(
    { locked: true, archived: false, contestMode: true, edited: 1763632800, depth: 2, over18: false },
    "typescript",
    null,
  );
  assert.equal(redditDetails.extensions?.locked, true);
  assert.equal(redditDetails.extensions?.archived, false);
  assert.equal(redditDetails.extensions?.contestMode, true);
  assert.equal(redditDetails.extensions?.depth, 2);
  assert.equal(typeof redditDetails.extensions?.editedAt, "string");
});

test("M2: RSS media priority, tracking-pixel filter, multi-format dates, future-date guard, Bilibili pic, and FeedCard.fetchedAt", async () => {
  const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
    <channel>
      <title>Mixed Media Feed</title>
      <item>
        <title>Priority 1 media:content wins</title>
        <link>https://blog.example/p1</link>
        <dc:date>2026-11-24T10:00:00Z</dc:date>
        <media:content url="https://cdn.example/hero-p1.jpg" medium="image" width="1200" height="630" />
        <media:thumbnail url="https://cdn.example/thumb-p1.jpg" />
        <enclosure url="https://cdn.example/enc-p1.jpg" type="image/jpeg" />
      </item>
      <item>
        <title>Priority 2 media:thumbnail wins over enclosure</title>
        <link>https://blog.example/p2</link>
        <pubDate>Tue, 24 Nov 2026 09:00:00 GMT</pubDate>
        <media:thumbnail url="https://cdn.example/thumb-p2.webp" width="640" height="360" />
        <enclosure url="https://cdn.example/enc-p2.jpg" type="image/jpeg" />
      </item>
      <item>
        <title>Priority 4 content:encoded skips tracking pixel and http img</title>
        <link>https://blog.example/p3</link>
        <dc:date>2026-11-24T08:00:00Z</dc:date>
        <content:encoded><![CDATA[
          <img src="https://tracker.example/pixel.gif" width="1" height="1" />
          <img src="http://insecure.example/plain.jpg" width="800" height="400" />
          <img src="https://cdn.example/article-fig.png" width="800" height="450" alt="Architecture diagram" />
          <p>Body text here.</p>
        ]]></content:encoded>
      </item>
      <item>
        <title>Future date rejected without substituting fetchedAt</title>
        <link>https://blog.example/p4</link>
        <dc:date>2099-01-01T00:00:00Z</dc:date>
      </item>
    </channel>
  </rss>`;

  const feedProvider = webSource("feed", { SOURCE_NETWORK_ENABLED: "true" }, async () => ({
    status: 200,
    body: rssXml,
  }));
  const page = await feedProvider.collectPage({
    source: feedSource("https://blog.example/rss.xml"),
    from: "2026-11-20T00:00:00.000Z",
    to: "2026-11-26T00:00:00.000Z",
    limit: 20,
    checkpoint: null,
  });

  const byUrl = new Map(page.items.map((it) => [it.url, it]));
  assert.equal(byUrl.get("https://blog.example/p1")?.media[0]?.url, "https://cdn.example/hero-p1.jpg");
  assert.equal(byUrl.get("https://blog.example/p1")?.media[0]?.width, 1200);
  assert.equal(byUrl.get("https://blog.example/p1")?.publishedAt, "2026-11-24T10:00:00.000Z");

  assert.equal(byUrl.get("https://blog.example/p2")?.media[0]?.url, "https://cdn.example/thumb-p2.webp");
  assert.equal(byUrl.get("https://blog.example/p2")?.media[0]?.height, 360);

  const p3 = byUrl.get("https://blog.example/p3");
  assert.equal(p3?.media[0]?.url, "https://cdn.example/article-fig.png");
  assert.equal(p3?.media[0]?.altText, "Architecture diagram");

  // Absurd future date must become null (not fetchedAt!).
  const p4 = byUrl.get("https://blog.example/p4");
  assert.ok(p4);
  assert.equal(p4.publishedAt, null);

  // Bilibili hot video maps http://i0.hdslb.com pic to https://
  const biliProvider = webSource("newsnow", { SOURCE_NETWORK_ENABLED: "true" }, async () => ({
    status: 200,
    body: JSON.stringify({
      code: 0,
      data: {
        list: [
          {
            bvid: "BV1xx411c7mD",
            title: "Bilibili Test Video",
            pubdate: Math.floor(Date.parse("2026-11-24T12:00:00Z") / 1000),
            pic: "http://i0.hdslb.com/bfs/archive/sample.jpg",
            owner: { name: "up_author" },
            stat: { view: 12000, like: 800 },
          },
        ],
      },
    }),
  }));
  const biliPage = await biliProvider.collectPage({
    source: { ...feedSource("https://example.com"), primaryProvider: "newsnow", target: { type: "search", query: "bilibili-hot-video" } },
    from: "2026-11-20T00:00:00.000Z",
    to: "2026-11-26T00:00:00.000Z",
    limit: 10,
    checkpoint: null,
  });
  assert.equal(biliPage.items[0]?.media[0]?.url, "https://i0.hdslb.com/bfs/archive/sample.jpg");

  // FeedCard includes fetchedAt and media width/height/altText
  const card = formatFeedCard(
    {
      channel: "hot",
      unifiedHeat: 75,
      heatVelocity: "rising",
      row: {
        id: randomUUID(),
        platformId: randomUUID(),
        platform: "web",
        kind: "article",
        externalId: "https://blog.example/p3",
        title: "Article",
        cleanExcerpt: "Body text",
        url: "https://blog.example/p3",
        language: "en",
        publishedAt: null,
        firstFetchedAt: NOW,
        sourceId: randomUUID(),
        sourceLabel: "Blog",
        sourceTier: "T1",
        sourceGroup: "tech",
        sourceLane: "news",
        communityName: null,
        flair: null,
        cardLayout: "hero_media",
        intentTag: "news",
        hashtags: [],
        hasMedia: true,
        primaryMediaUrl: "https://cdn.example/article-fig.png",
        externalDomain: "blog.example",
        media: [{ type: "image", url: "https://cdn.example/article-fig.png", previewUrl: null, width: 800, height: 450, altText: "Architecture diagram" }],
        author: null,
        metricScore: null,
        metricComments: null,
        metricViews: null,
        metricLikes: null,
        metricReposts: null,
        upvoteRatio: null,
        engagementScore: 10,
        discussionRatio: 0,
        velocityScore: 0,
        corroborationCount: 1,
      },
    },
    [],
    { bookmarked: false, useful: false },
  );
  assert.equal(card.publishedAt, null);
  assert.equal(card.fetchedAt, NOW);
  assert.equal(card.media[0]?.width, 800);
  assert.equal(card.media[0]?.height, 450);
  assert.equal(card.media[0]?.altText, "Architecture diagram");
});

test("M3: analyzeL2 separates full-scope SQL metrics from text sample, flags unknown gap buckets, and refuses growth on empty half", () => {
  const projectId = randomUUID();
  const baseScope = {
    emptySelection: false,
    selectedTargetKeys: [],
    selectedSourceIds: [],
    selectedBatchIds: [],
    from: "2026-11-28T00:00:00.000Z",
    to: "2026-11-30T23:59:59.000Z",
    timeBasis: "published" as const,
    platforms: [],
    kinds: [],
    communities: [],
    languages: [],
    signal: null,
    threadAware: true,
    bucket: "day" as const,
    includeUndated: false,
  };

  const res = analyzeL2({
    ctx: { project: { id: projectId, name: "R med L2 Test" }, scope: baseScope, dataVersion: "v1" },
    request: { lang: "zh", samplingStrategy: "stratified" },
    inputs: {
      total: [{ total_count: 100, undated_count: 0 }],
      window_stats: [{
        split_at: "2026-11-29T12:00:00.000Z",
        split_basis: "scope_midpoint",
        before_count: 40,
        after_count: 60,
        before_avg_eng: 12.5,
        after_avg_eng: 18.0,
      }],
      daily_stats: [
        { bucket_day: "2026-11-28", cnt: 40, top_item_ids: ["id-a"] },
        // 2026-11-29 intentionally missing -> must be counted as unknown gap, not zero!
        { bucket_day: "2026-11-30", cnt: 60, top_item_ids: ["id-b"] },
      ],
      sampling_meta: [{
        strategy: "stratified",
        candidate_count: 100,
        sampled_count: 2,
        input_bytes: 2048,
        byte_budget: 6 * 1024 * 1024,
        truncated_by_byte_budget: false,
        seed: "deadbeef12345678",
      }],
      object_stats: [],
      object_trends: [],
      object_platforms: [],
      object_communities: [],
      overlaps: [],
      text_docs: JSON.stringify([
        { id: "id-a", title: "Cursor speed", body_text: "fast workflow", clean_excerpt: "fast", ts_utc: "2026-11-28T10:00:00.000Z", engagement_score: 50, obj_keys: [] },
        { id: "id-b", title: "Windsurf speed", body_text: "great workflow", clean_excerpt: "great", ts_utc: "2026-11-30T10:00:00.000Z", engagement_score: 60, obj_keys: [] },
      ]),
    },
  });

  // Full-scope SQL block L2-12 must report 40/60 (total 100), NOT 1/1 from the 2-item text sample!
  assert.equal(res.analyses.windowComparison.data.beforeCount, 40);
  assert.equal(res.analyses.windowComparison.data.afterCount, 60);
  assert.equal(res.analyses.windowComparison.data.splitBasis, "scope_midpoint");
  assert.equal(res.analyses.windowComparison.coverage.model, "stored_sample");
  assert.equal(res.analyses.windowComparison.coverage.isCompleteScope, true);
  assert.equal(res.analyses.windowComparison.sampleCount, 100);

  // Text-sampled block L2-01 must clearly report partial_sample & isCompleteScope=false
  assert.equal(res.analyses.unigrams.coverage.model, "partial_sample");
  assert.equal(res.analyses.unigrams.coverage.isCompleteScope, false);
  assert.equal(res.analyses.unigrams.sampleCount, 2);
  assert.deepEqual([res.analyses.unigrams.coverage.datedCount, res.analyses.unigrams.coverage.undatedCount], [2, 0]);
  assert.deepEqual([res.analyses.windowComparison.coverage.datedCount, res.analyses.windowComparison.coverage.undatedCount], [100, 0]);
  assert.ok(res.analyses.unigrams.methodology.notes.some((note) => note.includes("220")));
  assert.equal(res.sampling?.strategy, "stratified");

  // Anomaly detection uses full-scope daily counts, tracks 1 unknown missing day (2026-11-29), and refuses "normal" claim on <4 days
  assert.equal(res.analyses.anomalyDetection.data.missingBuckets, "unknown_coverage");
  assert.equal(res.analyses.anomalyDetection.data.missingBucketCount, 1);
  assert.equal(res.analyses.anomalyDetection.data.baselineSufficient, false);
  assert.equal(res.analyses.anomalyDetection.sampleCount, 100);
  assert.match(res.analyses.anomalyDetection.summaryText, /无法建立统计异常基线/);
  assert.ok(res.analyses.anomalyDetection.methodology.notes.some((note) => note.includes("热词来自该日文本样本")));

  // Empty earlier half must return status='unknown' and deltaPct=null instead of claiming growth
  const oneSided = analyzeL2({
    ctx: { project: { id: projectId, name: "One-sided" }, scope: baseScope, dataVersion: "v1" },
    request: { lang: "en" },
    inputs: {
      total: [{ total_count: 20, undated_count: 0 }],
      window_stats: [{
        split_at: "2026-11-29T12:00:00.000Z",
        split_basis: "scope_midpoint",
        before_count: 0,
        after_count: 20,
        before_avg_eng: 0,
        after_avg_eng: 15,
      }],
      daily_stats: [{ bucket_day: "2026-11-30", cnt: 20, top_item_ids: [] }],
      object_stats: [],
      object_trends: [],
      object_platforms: [],
      object_communities: [],
      overlaps: [],
      text_docs: JSON.stringify([{ id: "late", title: "Release notes", body_text: "release details",
        clean_excerpt: null, ts_utc: "2026-11-30T10:00:00.000Z", engagement_score: 0, obj_keys: [] }]),
    },
  });
  assert.equal(oneSided.analyses.windowComparison.data.metrics[0]?.status, "unknown");
  assert.equal(oneSided.analyses.windowComparison.data.metrics[0]?.deltaPct, null);
  assert.match(oneSided.analyses.windowComparison.summaryText, /no growth claim/i);
  assert.ok(oneSided.analyses.hotTermTrends.data.series.length > 0);
  assert.ok(oneSided.analyses.hotTermTrends.data.series.every((series) => series.growthPct === null));
});

test("L2 keeps sampled coverage, normalized term trends and shift evidence on the same population", () => {
  const scope = { emptySelection: false, selectedTargetKeys: [], selectedSourceIds: [], selectedBatchIds: [],
    from: null, to: null, timeBasis: "published" as const, platforms: [], kinds: [], communities: [], languages: [],
    signal: null, threadAware: false, bucket: "day" as const, includeUndated: true };
  const doc = (id: string, body: string, timestamp: string | null) => ({ id, title: null, body_text: body,
    clean_excerpt: null, ts_utc: timestamp, engagement_score: 0, obj_keys: [] });
  const res = analyzeL2({ ctx: { project: { id: "project", name: "L2" }, scope, dataVersion: "v1" },
    request: { lang: "en", windowSplitAt: "2026-01-02T00:00:00Z" }, inputs: {
      total: [{ total_count: 100, undated_count: 40 }],
      window_stats: [{ split_at: "2026-01-02T00:00:00Z", split_basis: "explicit", before_count: 30,
        after_count: 30, before_avg_eng: 0, after_avg_eng: 0 }],
      daily_stats: [{ bucket_day: "2026-01-01", cnt: 30, top_item_ids: [] },
        { bucket_day: "2026-01-02", cnt: 30, top_item_ids: [] }],
      object_stats: [], object_trends: [], object_platforms: [], object_communities: [], overlaps: [],
      text_docs: JSON.stringify([doc("1", "connect durable legacy", "2026-01-01T00:00:00Z"),
        doc("2", "connection durable novel", "2026-01-02T00:00:00Z"), doc("3", "undatedonly", null),
        doc("4", "undatedonly", null), doc("5", "undatedonly", null)]),
    } });
  assert.deepEqual([res.analyses.unigrams.coverage.datedCount, res.analyses.unigrams.coverage.undatedCount], [2, 3]);
  assert.deepEqual([res.analyses.objectCounts.coverage.datedCount, res.analyses.objectCounts.coverage.undatedCount], [60, 40]);
  assert.equal(res.analyses.unigrams.data.items.find((item) => item.term === "undatedonly")?.docCount, 3);
  const trends = res.analyses.hotTermTrends.data.series;
  assert.ok(!trends.some((item) => item.term === "undatedonly"));
  const connect = trends.find((item) => item.term === "connect")!;
  assert.deepEqual(connect.points.map((point) => point.count), [1, 1]);
  assert.equal(connect.totalDocCount, 2);
  assert.equal(connect.growthPct, 0);
  const shifts = res.analyses.windowTermShifts.data;
  assert.ok(![...shifts.rising, ...shifts.falling].some((item) => item.term === "connect" || item.term === "connection"));
  assert.deepEqual(shifts.rising.find((item) => item.term === "novel")?.afterEvidenceIds, ["2"]);
  assert.deepEqual(shifts.falling.find((item) => item.term === "legacy")?.beforeEvidenceIds, ["1"]);
  assert.equal(res.analyses.cooccurrence.data.cells.find((cell) => cell.termA === "connect" && cell.termB === "durable")?.coCount, 2);
});
