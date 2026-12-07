import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createMTranServerTranslator, createTranslatorFromEnv } from "../../src/platform/text-translator";
import { translationSegments } from "../../src/shared/text/translation-segments";
import { researchTranslationCatalog } from "../../src/modules/research/translation-catalog";

const tick = () => new Promise<void>(resolve => setImmediate(resolve));

test("translation HTTP slots cover response consumption and cancellation", async () => {
  let calls = 0;
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  const translator = createMTranServerTranslator({ baseUrl: "http://localhost", timeoutMs: 2000, maxConcurrency:2, fetcher: async () => {
    calls++;
    return new Response(new ReadableStream({ start(controller) { streams.push(controller); } }));
  } });
  const controller = new AbortController();
  const first = translator.translateTexts({ texts: ["first sentence"], from: "en", to: "zh", signal: controller.signal });
  const cancelled = assert.rejects(first);
  const second = translator.translateTexts({ texts: ["second sentence"], from: "en", to: "zh" });
  const third = translator.translateTexts({ texts: ["third sentence"], from: "en", to: "zh" });
  await tick();
  assert.equal(calls, 2, "headers must not release a slot");
  controller.abort();
  await cancelled;
  await tick();
  assert.equal(calls, 3);
  for (const stream of streams.slice(1)) { stream.enqueue(new TextEncoder().encode('{"result":"译文"}')); stream.close(); }
  await Promise.all([second, third]);
});

test('MTran defaults to eight slots and rejects concurrency outside 1..8',()=>{
  assert.equal(createMTranServerTranslator({baseUrl:'http://localhost'}).maxConcurrency,8);
  assert.equal(createMTranServerTranslator({baseUrl:'http://localhost',maxConcurrency:8}).maxConcurrency,8);
  assert.throws(()=>createMTranServerTranslator({baseUrl:'http://localhost',maxConcurrency:9}),/1 to 8/);
});

test('translator configuration rejects unsupported providers',()=>{
  assert.throws(()=>createTranslatorFromEnv({TRANSLATOR_PROVIDER:'unsupported'}),/Unsupported TRANSLATOR_PROVIDER/);
});

test("body segmentation is lossless, bounded, versioned, and research glosses retain query tokens and evidence offsets", () => {
  const id = randomUUID();
  const text = `Not a good price: $29.99. https://example.org\n\n\`\`\`js\nconst price = 29;\n\`\`\`\n${"English paragraph 😀 ".repeat(700)}`;
  const fragments = translationSegments({ contentId: id, field: "body_text", text, sourceVersion: "v1", language: "en" });
  assert.equal(fragments.map(f => f.text).join(""), text);
  for (const f of fragments) {
    assert.ok(Buffer.byteLength(f.text) <= 4096);
    assert.equal(text.slice(f.start, f.end), f.text);
  }
  assert.ok(fragments.find(f => f.text.includes("const price"))?.status === "not_needed");
  assert.equal(translationSegments({ contentId: id, field: "body_text", text: "Bonjour tout le monde", sourceVersion: "v", language: "fr" })[0].status, "unavailable");
  const catalog = researchTranslationCatalog({ keywords: [{ term: "price" }, { term: "React" }],
    examples: [{ contentId: id, field: "body_text", projectionSha256: "a".repeat(64), start: 20, end: 43, text: "pricing is not reliable" }] }, "v1", id);
  const gloss = catalog.find(f => f.queryTerm === "price")!;
  assert.equal(gloss.text, "pricing");
  assert.equal(gloss.queryTerm, "price");
  assert.equal(catalog.find(f => f.queryTerm === "React")?.status, "not_needed");
  const quote = catalog.find(f => f.field === "body_text")!;
  assert.equal(quote.start, 20);
  assert.equal(quote.projectionSha256, "a".repeat(64));
});
