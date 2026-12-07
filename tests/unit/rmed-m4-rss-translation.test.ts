import test from "node:test";
import assert from "node:assert/strict";
import { acquirePreviewSlot } from "../../src/modules/collection/config";
import { normalizeRssFeedUrl, userCustomRssLimit } from "../../src/modules/collection/subscriptions";
import { createMTranServerTranslator } from "../../src/platform/text-translator";
import { detectNeedsZhTranslation, extractKeySummary } from "../../src/shared/text/summary-extract";

test("normalizeRssFeedUrl canonicalizes duplicates and blocks non-HTTPS / private SSRF URLs", () => {
  const a = normalizeRssFeedUrl("HTTPS://Example.COM:443/blog/feed.xml/?utm_source=twitter&b=2&a=1#section");
  const b = normalizeRssFeedUrl("https://example.com/blog/feed.xml?a=1&b=2&ref=hn");
  assert.equal(a.normalizedKey, b.normalizedKey);
  assert.equal(a.canonicalUrl, "https://example.com/blog/feed.xml?a=1&b=2");

  assert.throws(() => normalizeRssFeedUrl("http://example.com/rss.xml"), /HTTPS/i);
  assert.throws(() => normalizeRssFeedUrl("https://127.0.0.1/rss.xml"), /HTTPS/i);
  assert.throws(() => normalizeRssFeedUrl("https://10.0.0.5/feed"), /HTTPS/i);
  assert.equal(userCustomRssLimit(undefined), 30);
  assert.equal(userCustomRssLimit("25"), 25);
});

test("acquirePreviewSlot enforces global and per-user concurrency bounds", () => {
  const r1 = acquirePreviewSlot("user-a");
  assert.ok(r1);
  // Same user cannot hold two concurrent previews
  assert.equal(acquirePreviewSlot("user-a"), null);
  const r2 = acquirePreviewSlot("user-b");
  const r3 = acquirePreviewSlot("user-c");
  assert.ok(r2 && r3);
  // 4th concurrent preview blocked by default cap 3
  assert.equal(acquirePreviewSlot("user-d"), null);
  r1();
  const r4 = acquirePreviewSlot("user-a");
  assert.ok(r4);
  r2();
  r3();
  r4();
});

test("detectNeedsZhTranslation handles short English headlines and skips Chinese / Kana / URL-only text", () => {
  assert.deepEqual(detectNeedsZhTranslation("React 19.2 released", "", null), {
    needsTranslation: true,
    detectedSourceLang: "en",
  });
  assert.deepEqual(detectNeedsZhTranslation("PostgreSQL 18 正式发布异步 I/O 引擎", "大幅提升顺序扫描吞吐。", null), {
    needsTranslation: false,
    detectedSourceLang: "zh",
  });
  assert.deepEqual(detectNeedsZhTranslation("日本語のニュース記事タイトル", "これはテスト記事です。", null), {
    needsTranslation: false,
    detectedSourceLang: "other_cjk",
  });
  assert.deepEqual(detectNeedsZhTranslation("https://example.com/demo", "https://t.co/xyz", null), {
    needsTranslation: false,
    detectedSourceLang: null,
  });
});

test("extractKeySummary uses multi-signal MMR to skip boilerplate and select coherent key sentences", () => {
  const title = "PostgreSQL 18 introduces asynchronous I/O for sequential scans";
  const body = [
    "Subscribe to our weekly engineering newsletter for more updates.",
    "Photo by Jane Doe / Unsplash.",
    "PostgreSQL 18 introduces asynchronous I/O for sequential scans.",
    "The new io_uring backend overlaps storage reads so cloud disks stay saturated during large table scans.",
    "The new io_uring backend overlaps storage reads so cloud volumes stay saturated during big table scans.",
    "Early production benchmarks show up to 2.4x faster analytical queries and 40% lower p99 latency on NVMe arrays.",
    "Migration from PostgreSQL 17 requires zero schema changes and teams can toggle io_method dynamically per cluster.",
    "Overall, operators gain predictable throughput without raising hardware spend.",
    "Read more at https://postgresql.org/docs/18/release.html",
  ].join("\n\n");

  const card = extractKeySummary({ title, text: body, variant: "card" });
  assert.equal(card.needsTranslation, true);
  assert.equal(card.sentences.length, 3);
  assert.ok(!card.sentences.some((s) => /subscribe|photo by|read more/i.test(s)), "boilerplate must be filtered");
  assert.ok(!card.sentences.includes(`${title}.`), "exact title repeat must be penalized");
  assert.ok(card.sentences.some((s) => /2\.4x|40%/.test(s)), "factual benchmark sentence must be selected");
  // Duplicate io_uring sentence should not appear twice due to MMR diversity
  const ioUringCount = card.sentences.filter((s) => /io_uring/.test(s)).length;
  assert.ok(ioUringCount <= 1, "MMR should prevent near-duplicate sentences");

  const detail = extractKeySummary({ title, text: body, variant: "detail" });
  assert.ok(detail.sentences.length >= card.sentences.length && detail.sentences.length <= 6);
  assert.notEqual(detail.contentHash, card.contentHash);
});

test("translation markers survive model token normalization and restore literal collisions in one pass", async () => {
  const translator = createMTranServerTranslator({
    baseUrl: "http://127.0.0.1:8989",
    fetcher: async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { text: string };
      // Preserve literal code, including punctuation that the model localizes.
      assert.ok(!body.text.includes("alpha.4"));
      // Observed Bergamot output: URLTOKEN0END becomes URLTOKENNED.
      return new Response(JSON.stringify({ result: body.text.replace(/URLTOKEN\d+END/g, "URLTOKENNED") }));
    },
  });
  const texts = ["Release `0.176.0-alpha.4`", "Keep https://siftline.invalid/1 and NodeJS release 2."];
  for (const text of texts) {
    assert.deepEqual(await translator.translateTexts({ texts: [text], from: "en", to: "zh-CN" }), [text]);
  }
  const corrupt = createMTranServerTranslator({ baseUrl: "http://127.0.0.1:8989",
    fetcher: async () => new Response(JSON.stringify({ result: "missing identifier" })) });
  await assert.rejects(corrupt.translateTexts({ texts: ["Read https://example.org/release"], from: "en", to: "zh-CN" }), /protected identifier/);
});

test("MTran translates acronyms and numbers without quality-gating a completed result", async () => {
  const source="Starting Jan 1st, CA will require employers to disclose if layoffs are related to AI displacement";
  const translator=createMTranServerTranslator({baseUrl:"http://127.0.0.1:8989",fetcher:async(_url,init)=>{
    assert.equal(JSON.parse(String(init?.body)).text,source);
    return Response.json({result:"从一月起，雇主需要披露裁员是否与人工智能有关"});
  }});
  assert.deepEqual(await translator.translateTexts({texts:[source],from:"en",to:"zh-CN"}),["从一月起，雇主需要披露裁员是否与人工智能有关"]);
});

test("createMTranServerTranslator packs sentences cleanly, preserves URLs, and falls back on line drift", async () => {
  const calls: Array<{ body: { from: string; to: string; text: string } }> = [];
  const translator = createMTranServerTranslator({
    baseUrl: "http://127.0.0.1:8989",
    maxConcurrency: 2,
    fetcher: (async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { from: string; to: string; text: string };
      calls.push({ body });
      // Pack call returns matching line count
      const lines = body.text.split("\n").map((l) => `ZH:${l}`);
      return new Response(JSON.stringify({ result: lines.join("\n") }), { status: 200 });
    }) as typeof fetch,
  });

  const out = await translator.translateTexts({
    texts: ["React 19.2 released", "See https://react.dev/blog for details."],
    from: "en",
    to: "zh-CN",
  });
  assert.equal(calls.length, 1, "should pack clean short lines into 1 RTT");
  assert.equal(calls[0].body.to, "zh-Hans");
  assert.equal(out[0], "ZH:React 19.2 released");
  assert.ok(out[1].includes("https://react.dev/blog"), "raw URL must be restored verbatim");

  // Drift fallback test: packed response merges lines -> falls back to per-item calls
  let driftCalls = 0;
  const fallbackTranslator = createMTranServerTranslator({
    baseUrl: "http://127.0.0.1:8989",
    fetcher: (async (_url, init) => {
      driftCalls++;
      const body = JSON.parse(String(init?.body ?? "{}")) as { text: string };
      if (body.text.includes("\n")) {
        return new Response(JSON.stringify({ result: "MERGED SINGLE LINE" }), { status: 200 });
      }
      return new Response(JSON.stringify({ result: `OK:${body.text}` }), { status: 200 });
    }) as typeof fetch,
  });

  const out2 = await fallbackTranslator.translateTexts({
    texts: ["Sentence A", "Sentence B"],
    from: "en",
    to: "zh-CN",
  });
  assert.equal(driftCalls, 3, "1 packed attempt + 2 per-item fallback calls");
  assert.deepEqual(out2, ["OK:Sentence A", "OK:Sentence B"]);
});
