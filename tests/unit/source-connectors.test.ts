import assert from "node:assert/strict";
import test from "node:test";
import type { CollectionSource } from "../../packages/contracts/src/source-content";
import { redCrawler } from "../../src/connectors/reddit/red-crawler";
import { canonicalizeUrl, isPublicIp } from "../../src/connectors/web/http";
import { webSource } from "../../src/connectors/web/sources";
import { detectLanguage, detectWebChannel } from "../../src/shared/text/language";
import { twitterApis } from "../../src/connectors/x/twitterapis";
import { scrapeBadger } from "../../src/connectors/x/scrapebadger";

const from = "2026-11-15T00:00:00.000Z";
const to = "2026-11-16T00:00:00.000Z";
const later = "2026-11-17T00:00:00.000Z";
const request = { from, to, limit: 2, checkpoint: null };
const env = { SOURCE_NETWORK_ENABLED: "true" };
const source = (target: CollectionSource["target"], contentKind: CollectionSource["contentKind"]) =>
  ({ id: "00000000-0000-4000-8000-000000000001", target, contentKind }) as CollectionSource;

test("RSS enriches a canonical article once, preserves fallback and isolates third-party links",async()=>{
  const url="https://blog.example/rss";
  const calls:string[]=[];
  const rss='<rss><channel><item><title>Long read</title><link>/a?utm_source=first</link><description>Lead…</description></item>'+
    '<item><title>Duplicate</title><link>/a</link></item><item><title>Failure</title><guid>https://blog.example/b</guid><description>Fallback</description></item>'+
    '<item><title>External</title><link>https://third.example/c</link></item></channel></rss>';
  const feed=webSource("feed",env,async u=>{
    calls.push(u.href);
    if(u.pathname==="/b")throw new Error("Timeout");
    return {status:200,body:u.href===url?rss:'<html><meta property="og:image" content="/hero.jpg"><article><aside><p>Ad</p></aside>'+
      '<div class="post-content"><p>'+ "Opening. ".repeat(24)+'</p></div><div class="post-content"><p>Conclusion.</p></div></article></html>'};
  });
  const page=await feed.collectPage({...request,source:source({type:"feed",url},"article"),limit:4});
  assert.deepEqual(calls,[url,"https://blog.example/b","https://blog.example/a"]);
  assert.equal(page.items.length,3);
  const full=page.items.find(i=>i.title==="Long read")!;
  assert.match(full.text!,/^Opening.*\n\nConclusion\.$/);
  assert.equal(full.media[0].url,"https://blog.example/hero.jpg");
  assert.equal(page.items.find(i=>i.title==="Failure")?.text,"Fallback");
});

test("Atom XHTML separates blocks, keeps author name and resolves relative images against the article",async()=>{
  const feed=webSource("feed",env,async()=>({status:200,body:
    '<feed><entry><title>Article</title><link href="/posts/1"/><author><name>Ada</name><uri>https://other.example</uri></author>'+
    '<content type="xhtml"><div><p>First</p><p>Second</p><img data-src="hero.jpg"/></div></content></entry></feed>'}));
  const page=await feed.collectPage({...request,preview:true,source:source({type:"feed",url:"https://blog.example/rss"},"article")});
  assert.equal(page.items[0].text,"First Second");
  assert.equal(page.items[0].author?.displayName,"Ada");
  assert.equal(page.items[0].media[0].url,"https://blog.example/posts/hero.jpg");
});

test("large feed descriptions preserve a bounded lead, the next entry and image version changes", async () => {
  const url = "https://fixture.example/feed";
  let size = 320;
  const feed = webSource("feed", env, async () => ({status:200,body:
    `<rss xmlns:media="http://search.yahoo.com/mrss/"><channel>
       <item><title>Advisory</title><description>Lead ${"x".repeat(1100000)}</description>
       <link>https://fixture.example/first</link><pubDate>Sun, 15 Nov 2026 13:00:00 GMT</pubDate></item>
       <item><title>Video</title><link>https://fixture.example/video</link>
       <media:thumbnail url="https://fixture.example/p.jpg" width="${size}"/></item>
     </channel></rss>` }));
  const input = { ...request, source:source({type:"feed", url},"article") };
  const first = await feed.collectPage(input);
  assert.equal(first.items.length,2);
  assert.match(first.items[0].text!, /^Lead /);
  assert.ok(first.items[0].text!.length < 65536);
  const details = first.items[0].platformDetails;
  assert.equal(details.platform, "web");
  assert.equal(details.textCompleteness, "summary");
  size = 640;
  const second = await feed.collectPage(input);
  assert.notEqual(first.items[1].observation.evidenceKey,second.items[1].observation.evidenceKey);
});

test("feed revalidates a moving window and reloads a truncated snapshot", async () => {
  const url = "https://fixture.example/feed";
  const xml = `<rss version="2.0"><channel><title>Fixture</title><link>${url}</link><description>Test</description>
    <item><title>First</title><link>https://fixture.example/first</link><pubDate>Sun, 15 Nov 2026 12:00:00 GMT</pubDate></item>
    <item><title>Second</title><link>https://fixture.example/second</link><pubDate>Sun, 15 Nov 2026 13:00:00 GMT</pubDate></item>
    <item><title>Future</title><link>https://fixture.example/future</link><pubDate>Mon, 16 Nov 2026 12:00:00 GMT</pubDate></item>
    </channel></rss>`;
  const calls: (string | undefined)[] = [];
  const feed = webSource("feed", { ...env, FEED_ALLOWED_URLS: url }, async (_, __, headers) => {
    const tag = headers?.["If-None-Match"];
    calls.push(tag);
    return tag ? { status: 304, body: "", etag: '"fixture"' } : { status: 200, body: xml, etag: '"fixture"' };
  });
  const input = { ...request, source: source({ type: "feed", url }, "article") };
  const partial = await feed.collectPage({ ...input, limit: 1 });
  assert.equal(partial.items.length, 1);
  const full = await feed.collectPage({ ...input, checkpoint: partial.nextCheckpoint });
  assert.equal(full.items.length, 2);
  const unchanged = await feed.collectPage({
    ...input, from: "2026-11-15T01:00:00.000Z", to: "2026-11-16T01:00:00.000Z", checkpoint: full.nextCheckpoint,
  });
  assert.equal(unchanged.notModified, true);
  const advanced = await feed.collectPage({ ...input, from: to, to: later, checkpoint: unchanged.nextCheckpoint });
  assert.deepEqual(advanced.items.map((item) => item.title), ["Future"]);
  assert.deepEqual(calls, [undefined, undefined, '"fixture"', undefined]);
});

test("red_crawler accepts bare IDs for comments, parents and roots", async () => {
  const reddit = redCrawler({ ...env, APIFY_API_TOKEN: "fixture" }, async (url, init) => {
    if (String(url).includes("datasets/")) return Response.json([
      { id: "comment1", parent_id: "root1", depth: 0, createdAt: from, subreddit: { prefixedName: "r/fixture" } },
      { id: "comment2", post_id: "root1", parent_id: "comment1", depth: 1, createdAt: from, subreddit: { prefixedName: "r/fixture" } },
    ]);
    assert.equal(JSON.parse(String(init?.body)).post_comments_post, "root1");
    return Response.json({ data: { id: "run1", defaultDatasetId: "data1", status: "SUCCEEDED" } });
  });
  const page = await reddit.collectPage({
    ...request, source: source({ type: "post", postId: "t3_root1" }, "comment"),
    execution: { state: { phase: "starting" }, saveState: async () => {} },
  });
  assert.deepEqual(page.items.map((item) => [item.externalId, ...item.references.map((ref) => ref.externalId)]), [
    ["t1_comment1", "t3_root1", "t3_root1"],
    ["t1_comment2", "t3_root1", "t1_comment1"],
  ]);
});

test("red_crawler community_feed maps text and uses the explicitly requested community", async () => {
  const row={endpoint:"community_feed",id:"1yeykx9",authorName:"u/fixture",createdAt:from,title:"Live feed",text:"Full provider text",score:11};
  const reddit=redCrawler({...env,APIFY_API_TOKEN:"fixture"},async url=>String(url).includes("datasets/")
    ?Response.json([row,{endpoint:"community_feed",id:""}]):Response.json({data:{id:"run1",defaultDatasetId:"data1",status:"SUCCEEDED"}}));
  const execution={state:{phase:"starting"},saveState:async()=>{}};
  const page=await reddit.collectPage({...request,source:source({type:"community",community:"Technology"},"post"),execution});
  assert.equal(page.items.length,1);
  assert.match(page.warning??"",/1 empty community_feed placeholder/);
  assert.equal(page.items[0].text,row.text);
  assert.equal((page.items[0].platformDetails as {community:string}).community,"technology");
  await assert.rejects(reddit.collectPage({...request,source:source({type:"search",query:"fixture"},"post"),execution}),/no subreddit/);
});

test("red_crawler applies the independent comment score threshold", async () => {
  const reddit = redCrawler({ ...env, APIFY_API_TOKEN: "fixture" }, async (url) => {
    if (String(url).includes("datasets/")) return Response.json([
      { id: "low", score: 9, createdAt: from, subreddit: { prefixedName: "r/fixture" } },
      { id: "equal", score: 10, createdAt: from, subreddit: { prefixedName: "r/fixture" } },
      { id: "unknown", createdAt: from, subreddit: { prefixedName: "r/fixture" } },
    ]);
    return Response.json({ data: { id: "run1", defaultDatasetId: "data1", status: "SUCCEEDED" } });
  });
  const page = await reddit.collectPage({ ...request, limit: 50,
    source: source({ type: "post", postId: "root1", minCommentScore: 10 }, "comment"),
    execution: { state: { phase: "starting" }, saveState: async () => {} },
  });
  assert.deepEqual(page.items.map(i => i.externalId), ["t1_equal"]);
});

test("red_crawler never starts from unresolved paid state and bounds dataset responses", async () => {
  let calls = 0;
  const reddit = redCrawler({ ...env, APIFY_API_TOKEN: "fixture" }, async (url) => {
    calls++;
    if (String(url).includes("datasets/")) return new Response(`[{"padding":"${"x".repeat(17 * 1024 * 1024)}"}]`);
    return Response.json({ data: { id: "run1", defaultDatasetId: "data1", status: "SUCCEEDED" } });
  });
  const input = { ...request, source: source({ type: "post", postId: "root1" }, "comment") };
  await assert.rejects(reddit.collectPage({ ...input, execution: { state: { phase: "unknown" }, saveState: async () => {} } }), /Unresolved|durable/i);
  await assert.rejects(reddit.collectPage({ ...input, execution: { state: { phase: "starting", runId: 42 }, saveState: async () => {} } }), /receipt/i);
  assert.equal(calls, 0);
  await assert.rejects(reddit.collectPage({ ...input, execution: { state: { phase: "starting" }, saveState: async () => {} } }), /16 MiB/);
  assert.equal(calls, 2);
});

test("red_crawler reads every raw dataset row without clean projection or silent truncation", async () => {
  const rows = Array.from({ length: 110 }, (_, i) => ({ id: `id${i}`, createdAt: from,
    subreddit: { prefixedName: "r/fixture" }, title: `Post ${i}` }));
  const urls: URL[] = [];
  const reddit = redCrawler({ ...env, APIFY_API_TOKEN: "fixture" }, async (input, init) => {
    const url = new URL(String(input));
    urls.push(url);
    if (init?.method === "POST") return Response.json({ data: { id: "run1", defaultDatasetId: "data1", status: "SUCCEEDED" } });
    return Response.json(rows.slice(Number(url.searchParams.get("offset") ?? 0),
      Number(url.searchParams.get("offset") ?? 0) + Number(url.searchParams.get("limit"))));
  });
  const page = await reddit.collectPage({ ...request, limit: 100, source: source({ type: "search", query: "fixture" }, "post"),
    execution: { state: { phase: "starting" }, saveState: async () => {} } });
  assert.equal(page.items.length, 110);
  assert.equal(page.exhausted, false);
  assert.equal(page.runChunk?.hasMore, false);
  assert.equal(urls[1].searchParams.has("clean"), false);
});

test("red_crawler resumes raw offsets after filtering without starting another run", async () => {
  const rows = Array.from({ length: 510 }, (_, i) => ({ id: `id${i}`, createdAt: from,
    subreddit: { prefixedName: "r/fixture" }, score: i < 500 ? 1 : 10 }));
  const requests: URL[] = [];
  let starts = 0;
  const reddit = redCrawler({ ...env, APIFY_API_TOKEN: "fixture" }, async (input, init) => {
    const url = new URL(String(input));
    requests.push(url);
    if (init?.method === "POST") { starts++; return Response.json({ data: { id: "run1", defaultDatasetId: "data1", status: "SUCCEEDED" } }); }
    const offset = Number(url.searchParams.get("offset") ?? 0);
    return Response.json(rows.slice(offset, offset + Number(url.searchParams.get("limit"))));
  });
  let state: import("../../packages/contracts/src/common").JsonValue = { phase: "starting" };
  const run = () => reddit.collectPage({ ...request, limit: 100,
    source: source({ type: "search", query: "fixture", minLikes: 5 }, "post"),
    execution: { state, saveState: async value => { state = value; } } });
  const first = await run();
  assert.equal(first.items.length, 0);
  assert.equal(first.runChunk?.hasMore, true);
  state = first.runChunk!.state;
  const last = await run();
  assert.equal(last.items.length, 10);
  assert.equal(last.runChunk?.hasMore, false);
  assert.equal((last.runChunk?.state as { datasetOffset: number }).datasetOffset, 510);
  assert.equal(starts, 1);
  assert.deepEqual(requests.filter(url => url.pathname.includes("/datasets/")).map(url => Number(url.searchParams.get("offset"))), [0, 500]);
});

test("ScrapeBadger scopes account searches upstream and records refresh credits", async () => {
  const connector = scrapeBadger({ ...env, SCRAPEBADGER_API_KEY: "fixture" }, async (raw) => {
    const url = new URL(String(raw));
    if (url.pathname.endsWith("/advanced_search")) {
      assert.match(url.searchParams.get("query")!, /^from:fixture since_time:\d+ until_time:\d+$/);
      assert.equal(url.searchParams.get("count"), "2");
    } else {
      assert.equal(url.searchParams.get("tweets"), "123456");
    }
    return Response.json({
      data: [{ id: "123456", created_at: from, text: "Example", username: "fixture" }],
    }, { headers: { "X-Credits-Used": "2" } });
  });
  const account = source({ type: "account", account: "@Fixture" }, "post");
  const collected = await connector.collectPage({ ...request, source: account });
  assert.equal(collected.items[0].externalId, "123456");
  const refreshed = await connector.refreshIds!({ source: account, externalIds: ["123456"] });
  assert.equal(refreshed.creditsUsed, 2);
  assert.equal(refreshed.items.length, 1);
});

test("TwitterAPIs queries an account window and preserves attached media and links", async () => {
  const connector = twitterApis({ ...env, TWITTERAPIS_API_KEY: "fixture" }, async (raw) => {
    const url = new URL(String(raw));
    assert.equal(url.pathname, "/twitter/tweet/advanced_search");
    assert.match(url.searchParams.get("query")!, /^from:fixture since_time:\d+ until_time:\d+$/);
    return Response.json({ tweets: [{
      id: "123456", created_at: from, text: "Example", author: { username: "Fixture" },
      media: [{
        type: "video", media_url_https: "https://example.com/preview.jpg",
        video_info: { duration_millis: 1500, variants: [{ content_type: "video/mp4", url: "https://example.com/video.mp4" }] },
      }],
      entities: { urls: [{ expanded_url: "https://example.com/release" }] },
    }] });
  });
  const account = source({ type: "account", account: "@Fixture" }, "post");
  const page = await connector.collectPage({ ...request, source: account, limit: 25 });
  assert.deepEqual(page.items[0]?.media.map(({ type, durationSeconds }) => [type, durationSeconds]), [["video", 1.5], ["link", null]]);
});

test("web helper canonicalizes tracking params, validates public IPs, detects language/channel and supports dynamic feeds up to 100", async () => {
  assert.equal(
    canonicalizeUrl("https://example.com/post?b=2&utm_source=hn&fbclid=xyz&a=1#frag")?.href,
    "https://example.com/post?a=1&b=2",
  );
  assert.equal(isPublicIp("93.184.216.34"), true);
  assert.equal(isPublicIp("127.0.0.1"), false);
  assert.equal(isPublicIp("10.0.0.1"), false);
  assert.equal(isPublicIp("::1"), false);
  assert.equal(detectLanguage("开源算力工具", null), "zh");
  assert.equal(detectLanguage("東京アート展示", null), "ja");
  assert.equal(detectLanguage("OpenAI Codex", null), "en");
  assert.equal(detectWebChannel(new URL("https://www.youtube.com/feeds/videos.xml?channel_id=1")), "youtube");

  const dynUrl = "https://open.example/rss.xml";
  const itemsXml = Array.from({ length: 45 }, (_, i) =>
    `<item><title>Story ${i}</title><link>https://open.example/p/${i}?utm_medium=rss</link><pubDate>Sun, 15 Nov 2026 12:${String(i % 60).padStart(2, "0")}:00 GMT</pubDate></item>`,
  ).join("");
  const rss = `<rss version="2.0"><channel><title>Open</title>${itemsXml}</channel></rss>`;
  const calls: (string | undefined)[] = [];
  const dynamicFeed = webSource(
    "feed",
    { SOURCE_NETWORK_ENABLED: "true" },
    async (_u, _s, headers) => {
      if (_u.href !== dynUrl) return { status: 200, body: "<html></html>" };
      const tag = headers?.["If-None-Match"];
      calls.push(tag);
      return tag ? { status: 304, body: "", etag: '"v1"' } : { status: 200, body: rss, etag: '"v1"' };
    },
  );
  const src = {
    ...source({ type: "feed", url: dynUrl }, "article"),
    fetchPolicy: { maxItems: 40 },
  };
  const first = await dynamicFeed.collectPage({ from, to, limit: 100, checkpoint: null, source: src });
  assert.equal(first.items.length, 40);
  assert.equal(first.truncated, true);
  assert.equal(first.items[0]?.url, "https://open.example/p/44");
  assert.equal(first.items[0]?.language, "en");
  assert.equal((first.items[0]?.platformDetails as { channel?: string }).channel, "rss");

  // Forward-moving window with same limit <= prior.limit revalidates via 304 even after truncation
  const second = await dynamicFeed.collectPage({
    from: "2026-11-15T01:00:00.000Z", to, limit: 40, checkpoint: first.nextCheckpoint,
    httpEtag: first.httpEtag, source: src,
  });
  assert.equal(second.notModified, true);
  // Expanding limit > prior.limit bypasses 304 so truncated items can be recovered
  const expanded = await dynamicFeed.collectPage({
    from: "2026-11-15T01:00:00.000Z", to, limit: 50, checkpoint: first.nextCheckpoint,
    httpEtag: first.httpEtag, source: { ...src, fetchPolicy: { maxItems: 50 } },
  });
  assert.equal(expanded.items.length, 45);
  assert.deepEqual(calls, [undefined, '"v1"', undefined]);
});

test("google-trends-us prefers ht:news_item source URL and preserves thumbnail, Trends link, and fallback", async () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0" xmlns:ht="https://trends.google.com/trending/rss">
      <channel><title>Daily Search Trends</title>
        <item>
          <title>Nvidia earnings</title>
          <ht:approx_traffic>200,000+</ht:approx_traffic>
          <pubDate>Sun, 15 Nov 2026 12:00:00 GMT</pubDate>
          <ht:picture>https://encrypted-tbn0.gstatic.com/images?q=trend</ht:picture>
          <ht:news_item>
            <ht:news_item_title>Nvidia beats Q3 expectations</ht:news_item_title>
            <ht:news_item_snippet>Chipmaker reports strong AI demand.</ht:news_item_snippet>
            <ht:news_item_url>https://reuters.com/tech/nvidia-q3?utm_source=google</ht:news_item_url>
            <ht:news_item_picture>https://reuters.com/img/nvidia.jpg</ht:news_item_picture>
            <ht:news_item_source>Reuters</ht:news_item_source>
          </ht:news_item>
        </item>
        <item>
          <title>Solar eclipse</title>
          <ht:approx_traffic>50,000+</ht:approx_traffic>
          <pubDate>Sun, 15 Nov 2026 13:00:00 GMT</pubDate>
        </item>
      </channel>
    </rss>`;
  const trends = webSource("newsnow", env, async () => ({ status: 200, body: xml }));
  const page = await trends.collectPage({
    from, to, limit: 10, checkpoint: null,
    source: source({ type: "search", query: "google-trends-us" }, "article"),
  });
  assert.equal(page.items.length, 2);
  const [withNews, fallback] = page.items;
  assert.equal(withNews.url, "https://reuters.com/tech/nvidia-q3");
  assert.equal(withNews.title, "Nvidia beats Q3 expectations");
  assert.equal(withNews.author?.displayName, "Reuters");
  assert.match(withNews.text ?? "", /Chipmaker reports strong AI demand\. — 热搜词：Nvidia earnings · 200,000\+/);
  assert.deepEqual(
    withNews.media.map((m) => [m.type, m.url]),
    [
      ["image", "https://reuters.com/img/nvidia.jpg"],
      ["link", "https://trends.google.com/trends/explore?geo=US&q=Nvidia+earnings&date=2026-11-15+2026-11-15"],
    ],
  );
  assert.equal(
    fallback.url,
    "https://trends.google.com/trends/explore?geo=US&q=Solar+eclipse&date=2026-11-15+2026-11-15",
  );
  assert.equal(fallback.title, "Solar eclipse");
  assert.equal(fallback.text, "热搜词：Solar eclipse · 50,000+");
});

test("fetchPolicy.excludeTitlePatterns drops matching titles case-insensitively on feed and newsnow", async () => {
  const rss = `<rss version="2.0"><channel><title>Deals</title>
    <item><title>SPONSORED: Buy Widget Now</title><link>https://deals.example/1</link><pubDate>Sun, 15 Nov 2026 12:00:00 GMT</pubDate></item>
    <item><title>Daily Promo Roundup</title><link>https://deals.example/2</link><pubDate>Sun, 15 Nov 2026 12:10:00 GMT</pubDate></item>
    <item><title>Kernel 7.0 Released</title><link>https://deals.example/3</link><pubDate>Sun, 15 Nov 2026 12:20:00 GMT</pubDate></item>
  </channel></rss>`;
  const feed = webSource("feed", env, async () => ({ status: 200, body: rss }));
  const feedPage = await feed.collectPage({
    from, to, limit: 10, checkpoint: null,
    source: {
      ...source({ type: "feed", url: "https://deals.example/rss.xml" }, "article"),
      fetchPolicy: { excludeTitlePatterns: ["sponsored:", "promo"] },
    },
  });
  assert.deepEqual(feedPage.items.map((item) => item.title), ["Kernel 7.0 Released"]);

  const hnHtml = `<table>
    <tr class="athing" id="101"><td class="title"><span class="titleline"><a href="https://a.example">Sponsor: Try Cloud</a></span></td></tr>
    <tr class="athing" id="102"><td class="title"><span class="titleline"><a href="https://b.example">Postgres 18 Indexing Notes</a></span></td></tr>
  </table>`;
  const board = webSource("newsnow", env, async () => ({ status: 200, body: hnHtml }));
  const boardPage = await board.collectPage({
    from, to, limit: 10, checkpoint: null,
    source: {
      ...source({ type: "search", query: "hackernews" }, "article"),
      fetchPolicy: { excludeTitlePatterns: ["sponsor:"] },
    },
  });
  assert.deepEqual(boardPage.items.map((item) => item.title), ["Postgres 18 Indexing Notes"]);
});
