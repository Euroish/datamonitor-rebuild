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
import { providerMaxConcurrentRuns } from "../../src/modules/collection/dispatch";
import { formatFeedCard } from "../../src/modules/feed/ranking";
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
  assert.match(compiledQueryRestriction("twitterapis", { type: "account", account: "bad handle" },
    "post", fromIso, toIso) ?? "", /X account/);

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
        <description>${'A long summary stays a summary. '.repeat(40)}</description>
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
  const p1=byUrl.get('https://blog.example/p1');assert.ok(p1?.platformDetails.platform==='web');
  assert.equal(p1.platformDetails.textCompleteness,'summary');

  assert.equal(byUrl.get("https://blog.example/p2")?.media[0]?.url, "https://cdn.example/thumb-p2.webp");
  assert.equal(byUrl.get("https://blog.example/p2")?.media[0]?.height, 360);

  const p3 = byUrl.get("https://blog.example/p3");
  assert.equal(p3?.media[0]?.url, "https://cdn.example/article-fig.png");
  assert.equal(p3?.media[0]?.altText, "Architecture diagram");
  assert.ok(p3?.platformDetails.platform==='web');assert.equal(p3.platformDetails.textCompleteness,'full');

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
