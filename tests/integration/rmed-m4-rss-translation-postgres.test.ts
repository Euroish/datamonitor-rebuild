import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { buildApp } from "../../apps/api/src/app";
import type { ContentTranslationDto } from "../../packages/contracts/src/content";
import type { FeedStreamResponse } from "../../packages/contracts/src/feed";
import { webSource } from "../../src/connectors/web/sources";
import { bootstrapOwner, refreshBrowserActor } from "../../src/modules/access/index";
import { contentVisibility } from '../../src/modules/collection/index';
import { commitContentBatch, prepareContentBatch, createContentTranslationRuntime, startContentTranslationWorker } from "../../src/modules/content/index";
import { prewarmTopFeedTranslations } from "../../src/modules/feed/index";
import type { TextTranslator } from "../../src/platform/text-translator";
import { transaction } from "../../src/storage/db";
import { batchItem } from "../helpers/content-batch-fixtures";
import { testDatabase } from "../helpers/database";

async function registerAndCookie(
  app: Awaited<ReturnType<typeof buildApp>>,
  origin: string,
  email: string,
  password: string,
): Promise<string> {
  const reg = await app.inject({
    method: "POST",
    url: "/v1/auth/register",
    headers: { origin },
    payload: { email, password },
  });
  assert.equal(reg.statusCode, 200, `register failed: ${reg.body}`);
  const raw = reg.headers["set-cookie"];
  const first = Array.isArray(raw) ? raw[0] : raw;
  assert.ok(first, "expected session cookie on register");
  return first.split(";", 1)[0];
}

test("PG16 M4 Slice 1: viewer custom RSS deduplicates shared crawl, enforces quota=30, isolates labels, and pauses orphaned user sources", async (t) => {
  const db = await testDatabase();
  const origin = "http://m4.test";
  await bootstrapOwner(db.pool, "owner-secret-123", "owner@m4.test");

  const feedProvider = webSource("feed", { SOURCE_NETWORK_ENABLED: "false" });
  const app = await buildApp({
    pool: db.pool,
    origin,
    publicRead: true,
    publicRegistration: true,
    providers: [feedProvider],
    sessionSecret: "m4-rss-fixture-secret".repeat(3),
  });
  t.after(() => app.close());
  t.after(db.close);

  const viewer1Cookie = await registerAndCookie(app, origin, "viewer1@m4.test", "viewer-pass-123");
  const viewer2Cookie = await registerAndCookie(app, origin, "viewer2@m4.test", "viewer-pass-123");

  // Viewer cannot mutate global admin sources directly
  const forbiddenAdmin = await app.inject({
    method: "POST",
    url: "/v1/sources",
    headers: { origin, cookie: viewer1Cookie },
    payload: {
      platform: "web",
      primaryProvider: "feed",
      deliveryMode: "pull",
      contentKind: "article",
      label: "Should fail",
      target: { type: "feed", url: "https://example.org/rss.xml" },
    },
  });
  assert.equal(forbiddenAdmin.statusCode, 403);

  // Viewer preview works cleanly (validated mode when SOURCE_NETWORK_ENABLED=false)
  const previewRes = await app.inject({
    method: "POST",
    url: "/v1/sources/subscriptions/preview",
    headers: { origin, cookie: viewer1Cookie },
    payload: { url: "https://Blog.Example.ORG/feed.xml/?utm_source=x#top" },
  });
  assert.equal(previewRes.statusCode, 200);
  assert.equal(previewRes.json().mode, "validated");

  // Viewer 1 subscribes to a custom RSS URL with uppercase host + tracking params + fragment
  const sub1 = await app.inject({
    method: "POST",
    url: "/v1/sources/subscriptions",
    headers: { origin, cookie: viewer1Cookie },
    payload: { url: "https://Blog.Example.ORG:443/feed.xml/?utm_source=hn#frag", label: "My Tech Blog" },
  });
  assert.equal(sub1.statusCode, 200, sub1.body);
  const sub1Body = sub1.json();
  assert.equal(sub1Body.sharedSourceReused, false);
  assert.equal(sub1Body.alreadySubscribed, false);
  assert.equal(sub1Body.quota.used, 1);
  assert.equal(sub1Body.quota.limit, 30);
  assert.equal(sub1Body.quota.remaining, 29);

  // Viewer 2 subscribes to the normalized equivalent URL -> MUST reuse the SAME collection_source
  const sub2 = await app.inject({
    method: "POST",
    url: "/v1/sources/subscriptions",
    headers: { origin, cookie: viewer2Cookie },
    payload: { url: "https://blog.example.org/feed.xml?ref=twitter", label: "Viewer2 Alias" },
  });
  assert.equal(sub2.statusCode, 200, sub2.body);
  const sub2Body = sub2.json();
  assert.equal(sub2Body.sharedSourceReused, true);
  assert.equal(sub2Body.subscription.sourceId, sub1Body.subscription.sourceId);
  assert.equal(sub2Body.subscription.label, "Viewer2 Alias");

  // Confirm only 1 shared collection_source row exists in DB
  const sharedCount = await db.pool.query<{ cnt: string }>(
    "SELECT COUNT(*)::text AS cnt FROM collection_source WHERE normalized_feed_url = 'https://blog.example.org/feed.xml'",
  );
  assert.equal(Number(sharedCount.rows[0].cnt), 1);

  // Updating Viewer 2's customLabel must not alter Viewer 1's view or shared collection_source.label
  const patched = await app.inject({
    method: "PATCH",
    url: `/v1/sources/subscriptions/${sub2Body.subscription.id}`,
    headers: { origin, cookie: viewer2Cookie },
    payload: { customLabel: "Renamed For V2" },
  });
  assert.equal(patched.statusCode, 200);
  assert.equal(patched.json().label, "Renamed For V2");
  const listV1 = await app.inject({
    method: "GET",
    url: "/v1/sources/subscriptions",
    headers: { cookie: viewer1Cookie },
  });
  assert.equal(listV1.statusCode, 200);
  assert.equal(listV1.json().items[0].label, "My Tech Blog");

  // Enforce per-user quota = 30 for Viewer 1 (already has 1, add 29 more -> 30 total)
  for (let i = 2; i <= 30; i++) {
    const r = await app.inject({
      method: "POST",
      url: "/v1/sources/subscriptions",
      headers: { origin, cookie: viewer1Cookie },
      payload: { url: `https://feed-${i}.example.org/rss.xml` },
    });
    assert.equal(r.statusCode, 200, `failed at #${i}: ${r.body}`);
  }

  // Re-subscribing to an existing URL at quota=30 stays idempotent
  const dupAtQuota = await app.inject({
    method: "POST",
    url: "/v1/sources/subscriptions",
    headers: { origin, cookie: viewer1Cookie },
    payload: { url: "https://blog.example.org/feed.xml" },
  });
  assert.equal(dupAtQuota.statusCode, 200);
  assert.equal(dupAtQuota.json().alreadySubscribed, true);
  assert.equal(dupAtQuota.json().quota.used, 30);
  assert.equal(dupAtQuota.json().quota.remaining, 0);

  // 31st distinct URL is rejected with 409
  const overQuota = await app.inject({
    method: "POST",
    url: "/v1/sources/subscriptions",
    headers: { origin, cookie: viewer1Cookie },
    payload: { url: "https://feed-31.example.org/rss.xml" },
  });
  assert.equal(overQuota.statusCode, 409);

  // Viewer 1 unsubscribes from shared source -> Viewer 2 still subscribed so source stays ACTIVE
  const del1 = await app.inject({
    method: "DELETE",
    url: `/v1/sources/subscriptions/${sub1Body.subscription.id}`,
    headers: { origin, cookie: viewer1Cookie },
  });
  assert.equal(del1.statusCode, 200);
  assert.equal(del1.json().sourcePaused, false);

  // Viewer 2 unsubscribes (last subscriber) -> orphaned user_managed source auto-pauses
  const del2 = await app.inject({
    method: "DELETE",
    url: `/v1/sources/subscriptions/${sub2Body.subscription.id}`,
    headers: { origin, cookie: viewer2Cookie },
  });
  assert.equal(del2.statusCode, 200);
  assert.equal(del2.json().sourcePaused, true);
  const pausedRow = (
    await db.pool.query<{ state: string; enabled: boolean }>(
      "SELECT state, COALESCE((schedule->>'enabled')::boolean, false) AS enabled FROM collection_source WHERE id=$1",
      [sub1Body.subscription.sourceId],
    )
  ).rows[0];
  assert.deepEqual(pausedRow, { state: "paused", enabled: false });

  // Re-subscribing reactivates the paused shared source cleanly
  const resub = await app.inject({
    method: "POST",
    url: "/v1/sources/subscriptions",
    headers: { origin, cookie: viewer2Cookie },
    payload: { url: "https://blog.example.org/feed.xml" },
  });
  assert.equal(resub.statusCode, 200);
  assert.equal(resub.json().sharedSourceReused, true);
  const reactivated = (
    await db.pool.query<{ state: string }>("SELECT state FROM collection_source WHERE id=$1", [
      sub1Body.subscription.sourceId,
    ])
  ).rows[0];
  assert.equal(reactivated.state, "active");
});

test("PG16 R Trans: reads stay cache-only; explicit submissions, body pages, version checks and prewarm share one runtime", async (t) => {
  const db = await testDatabase();
  const origin = "http://m4-tr.test";

  let translatorCalls = 0;
  const spyTranslator: TextTranslator = {
    provider: "mtranserver",
    enabled: true,
    async translateTexts(input) {
      translatorCalls++;
      return input.texts.map((text) => `中文:${text}`);
    },
  };

  const runtime = createContentTranslationRuntime(spyTranslator, refreshBrowserActor,undefined,{visibility:contentVisibility});
  const translationWorker=startContentTranslationWorker(db.pool,runtime,error=>{throw error;});
  const pending=async()=>Number((await db.pool.query("SELECT COUNT(*)::int n FROM content_translation_work WHERE status IN ('queued','running')")).rows[0].n);
  t.after(()=>translationWorker.stop());
  const app = await buildApp({
    pool: db.pool,
    origin,
    publicRead: true,
    publicRegistration: true,
    translationRuntime: runtime,
    sessionSecret: "m4-tr-fixture-secret".repeat(3),
  });
  t.after(() => app.close());
  t.after(db.close);

  const cookie = await registerAndCookie(app, origin, "reader@m4.test", "viewer-pass-123");
  const waitReady = async (id: string, variant = "card") => {
    for(let i=0;i<200&&await pending();i++)await new Promise(resolve=>setTimeout(resolve,20));
    const response=await app.inject({url:`/v1/content/${id}/translation?variant=${variant}`});
    assert.equal(response.statusCode,200,response.body);
    assert.equal(response.json().status,'ready');
    return response.json() as ContentTranslationDto;
  };
  const submit = (dto: ContentTranslationDto) => app.inject({ method: "POST", url: "/v1/content/translations",
    headers: { origin, cookie }, payload: { items: [{ contentId: dto.contentId, variant: dto.variant,
      sourceVersion: dto.sourceVersion, fragmentIds: dto.fragments.filter(f => f.status === "deferred").map(f => f.id) }] } });

  const { rows: [webPlatform] } = await db.pool.query<{ id: string }>("SELECT id FROM source WHERE code='web'");
  const sourceId = randomUUID();
  await db.pool.query(
    `INSERT INTO collection_source(
       id, platform_id, primary_provider, label, target, content_kind, delivery_mode,
       usage_domain, feed_lane, state, created_at, updated_at
     ) VALUES ($1,$2,'feed','Tech News RSS','{"type":"feed","url":"https://news.example.org/rss.xml"}'::jsonb,'article','pull','feed','discussion','active',NOW(),NOW())`,
    [sourceId, webPlatform.id],
  );

  const nowIso = new Date().toISOString();
  const enTitle = "PostgreSQL 18 introduces asynchronous I/O for sequential scans";
  const enBody = [
    "Subscribe to our newsletter for updates.",
    "The new asynchronous I/O subsystem reduces latency on cloud storage volumes by overlapping read requests.",
    "Early benchmarks show up to 2.5x faster analytical queries on large production tables.",
    "Teams can enable io_method per cluster without schema changes.",
    "Operators gain predictable latency under mixed read and analytical workloads.",
  ].join("\n\n");
  const zhTitle = "国内开源数据库发布全新异步引擎";
  const zhBody = "本次升级面向混合负载优化了磁盘读取队列，在常规云盘上带来明显吞吐提升。";

  await transaction(db.pool, async (client) => {
    const prepared = prepareContentBatch([
      batchItem(sourceId, {
        platform: "web",
        kind: "article",
        externalId: "https://news.example.org/pg18",
        title: enTitle,
        text: enBody,
        url: "https://news.example.org/pg18",
        publishedAt: nowIso,
        fetchedAt: nowIso,
        observation: {
          sourceId,
          provider: "feed",
          sourceObservedAt: nowIso,
          fetchedAt: nowIso,
          timeBasis: "provider_snapshot",
          maturity: "unknown",
          metrics: {},
          evidenceKey: randomUUID(),
        },
        platformDetails: { platform: "web", publisher: "news.example.org", canonicalUrl: "https://news.example.org/pg18", feedUrl: null },
      }),
      batchItem(sourceId, {
        platform: "web",
        kind: "article",
        externalId: "https://news.example.org/zh-post",
        title: zhTitle,
        text: zhBody,
        url: "https://news.example.org/zh-post",
        publishedAt: nowIso,
        fetchedAt: nowIso,
        observation: {
          sourceId,
          provider: "feed",
          sourceObservedAt: nowIso,
          fetchedAt: nowIso,
          timeBasis: "provider_snapshot",
          maturity: "unknown",
          metrics: {},
          evidenceKey: randomUUID(),
        },
        platformDetails: { platform: "web", publisher: "news.example.org", canonicalUrl: "https://news.example.org/zh-post", feedUrl: null },
      }),
    ]);
    await commitContentBatch(
      client,
      { id: sourceId, platform: "web", platformId: webPlatform.id, provider: "feed", contentKinds: ["article"] },
      prepared,
      nowIso,
    );
  });

  // Cold GET returns original content without invoking the translator.
  const feedRes1 = await app.inject({ method: "GET", url: "/v1/feed/stream?limit=10" });
  assert.equal(feedRes1.statusCode, 200, feedRes1.body);
  const feed1 = feedRes1.json() as typeof FeedStreamResponse.static;
  const enCard = feed1.items.find((c) => c.headline === enTitle);
  const zhCard = feed1.items.find((c) => c.headline === zhTitle);
  assert.ok(enCard, "expected EN card in homepage feed");
  assert.ok(zhCard, "expected ZH card in homepage feed");
  assert.equal(enCard.translation?.status, "deferred");
  assert.equal(zhCard.translation?.status, "not_needed");
  assert.equal(translatorCalls, 0);
  assert.equal((await submit(enCard.translation!)).statusCode, 202);
  const card = await waitReady(enCard.id);
  assert.equal(card.title, `中文:${enTitle}`);
  assert.equal(card.keyPoints.length, 3);
  const cardCalls = translatorCalls;

  // 2. Second homepage load hits PG content_translation cache with 0 new translator calls
  const feedRes2 = await app.inject({ method: "GET", url: "/v1/feed/stream?limit=10" });
  assert.equal(feedRes2.statusCode, 200);
  assert.equal(translatorCalls, cardCalls, "cached EN card must not call translator again");

  // 3. Detail-page on-demand translation produces expanded detail variant (up to 6 points)
  const detailTr = await app.inject({
    method: "GET",
    url: `/v1/content/${enCard.id}/translation?variant=detail`,
  });
  assert.equal(detailTr.statusCode, 200, detailTr.body);
  const coldDetail = detailTr.json() as ContentTranslationDto;
  assert.notEqual(coldDetail.status, "pending");
  assert.equal((await submit(coldDetail)).statusCode, 202);
  const detailDto = await waitReady(enCard.id, "detail");
  assert.equal(detailDto.status, "ready");
  assert.equal(detailDto.variant, "detail");
  assert.ok(detailDto.keyPoints.length >= 4, "detail variant should expand beyond card key points");
  const detailCalls = translatorCalls;

  const bodyRead = await app.inject({ url: `/v1/content/${enCard.id}/translation?variant=body&limit=2` });
  assert.equal(bodyRead.statusCode, 200, bodyRead.body);
  const body = bodyRead.json() as ContentTranslationDto;
  assert.equal(body.fragments.map(f => f.text).join(""), enBody.slice(0, body.fragments.at(-1)!.end));
  assert.ok(body.nextCursor);
  const nextBody = await app.inject({ url: `/v1/content/${enCard.id}/translation?variant=body&limit=2&cursor=${body.nextCursor}` });
  assert.equal(nextBody.json().fragments[0].start, body.fragments.at(-1)!.end);

  // Batch translation endpoint returns ready cached translations
  const batchRes = await app.inject({
    method: "GET",
    url: `/v1/content/translations?ids=${enCard.id},${zhCard.id}&variant=card`,
  });
  assert.equal(batchRes.statusCode, 200, batchRes.body);
  assert.equal(batchRes.json().items.length, 2);
  assert.equal(translatorCalls, detailCalls, "batch cache lookup must not re-translate");

  // 4. Canonical content.title & body_text must remain 100% unmodified
  const canonicalRow = (
    await db.pool.query<{ title: string; body_text: string }>("SELECT title, body_text FROM content WHERE id=$1", [
      enCard.id,
    ])
  ).rows[0];
  assert.equal(canonicalRow.title, enTitle);
  assert.equal(canonicalRow.body_text, enBody);

  // 5. Prewarmer translates newly inserted uncached EN items and ignores already-cached ones
  const extraTitle = "Cloudflare reports record HTTP traffic growth from automated crawlers";
  const extraBody = "AI bots now generate a substantial share of web requests. Publishers are rolling out rate limits.";
  await transaction(db.pool, async (client) => {
    const prepared = prepareContentBatch([
      batchItem(sourceId, {
        platform: "web",
        kind: "article",
        externalId: "https://news.example.org/cf",
        title: extraTitle,
        text: extraBody,
        url: "https://news.example.org/cf",
        publishedAt: nowIso,
        fetchedAt: nowIso,
        observation: {
          sourceId,
          provider: "feed",
          sourceObservedAt: nowIso,
          fetchedAt: nowIso,
          timeBasis: "provider_snapshot",
          maturity: "unknown",
          metrics: {},
          evidenceKey: randomUUID(),
        },
        platformDetails: { platform: "web", publisher: "news.example.org", canonicalUrl: "https://news.example.org/cf", feedUrl: null },
      }),
    ]);
    await commitContentBatch(
      client,
      { id: sourceId, platform: "web", platformId: webPlatform.id, provider: "feed", contentKinds: ["article"] },
      prepared,
      nowIso,
    );
  });
  const prewarmResult = await prewarmTopFeedTranslations(db.pool, runtime, { topWindow: 20, maxItems: 5 });
  assert.equal(prewarmResult.submitted, 1);
  for (let i = 0; i < 100 && (await pending()); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(translatorCalls > detailCalls);

  // Default 60-item window must allocate fragments to the first candidates,
  // then look past the cached prefix on the next round.
  await transaction(db.pool, async client => {
    const items = Array.from({ length: 60 }, (_, index) => batchItem(sourceId, {
      platform: "web", kind: "article", externalId: `https://news.example.org/warm-${index}`,
      title: `English warming candidate number ${index}`, text: "Publishers need reliable crawler controls.",
      url: `https://news.example.org/warm-${index}`, language: "en", publishedAt: nowIso, fetchedAt: nowIso,
      platformDetails: { platform: "web", publisher: "news.example.org", canonicalUrl: `https://news.example.org/warm-${index}`, feedUrl: null },
      observation: { sourceId, provider: "feed", sourceObservedAt: nowIso, fetchedAt: nowIso,
        timeBasis: "provider_snapshot", maturity: "unknown", metrics: {}, evidenceKey: randomUUID() },
    }));
    await commitContentBatch(client,
      { id: sourceId, platform: "web", platformId: webPlatform.id, provider: "feed", contentKinds: ["article"] },
      prepareContentBatch(items), nowIso);
    await client.query("UPDATE content SET engagement_score=1000 WHERE external_id LIKE 'https://news.example.org/warm-%'");
  });
  assert.deepEqual(await prewarmTopFeedTranslations(db.pool, runtime), { scanned: 60, submitted: 4 });
  for (let i = 0; i < 100 && (await pending()); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal((await pending()), 0);
  const firstRoundCalls = translatorCalls;
  assert.deepEqual(await prewarmTopFeedTranslations(db.pool, runtime), { scanned: 60, submitted: 4 });
  for (let i = 0; i < 100 && (await pending()); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(translatorCalls > firstRoundCalls, "cached first four candidates must not starve the remaining window");

  await db.pool.query("UPDATE content SET body_text='Edited English body, with the original evidence replaced.' WHERE id=$1", [enCard.id]);
  const changed = await app.inject({ url: `/v1/content/${enCard.id}/translation?variant=detail` });
  assert.notEqual(changed.json().sourceVersion, detailDto.sourceVersion);
  assert.notEqual(changed.json().status, "ready");
  const staleSubmit = await app.inject({ method: "POST", url: "/v1/content/translations", headers: { origin, cookie },
    payload: { items: [{ contentId: body.contentId, variant: body.variant, sourceVersion: body.sourceVersion,
      fragmentIds: body.fragments.map(f => f.id) }] } });
  assert.equal(staleSubmit.statusCode, 409);

  // 6. Soft-deleting / revoking content hides derivative translation (404), and hard-deleting cascades content_translation
  await db.pool.query("UPDATE content SET availability='deleted' WHERE id=$1", [enCard.id]);
  const revokedRes = await app.inject({
    method: "GET",
    url: `/v1/content/${enCard.id}/translation?variant=detail`,
  });
  assert.equal(revokedRes.statusCode, 404, "deleted content must not expose cached translations");

  await db.pool.query("DELETE FROM content_observation WHERE content_id=$1", [enCard.id]);
  await db.pool.query("DELETE FROM content_discovery WHERE content_id=$1", [enCard.id]);
  await db.pool.query("DELETE FROM public_content_search_document WHERE content_id=$1", [enCard.id]);
  await db.pool.query("DELETE FROM content WHERE id=$1", [enCard.id]);
  const remainingDerivatives = await db.pool.query<{ cnt: string }>(
    "SELECT COUNT(*)::text AS cnt FROM content_translation WHERE content_id=$1",
    [enCard.id],
  );
  assert.equal(Number(remainingDerivatives.rows[0].cnt), 0);
});
