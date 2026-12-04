import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { DeepResearchDocument } from "../../packages/contracts/src/research-findings";
import { findCommercialNeeds } from "../../src/modules/research/need-expressions";
import { computeMonroeTerms, analyzeDeepDiscovery } from "../../src/modules/research/findings-analysis";

function doc(id: string, body: string, extra: Partial<DeepResearchDocument> = {}): DeepResearchDocument {
  return { id, body_text: body, title: null, platform: "reddit", kind: "comment", author_handle: id, community: "tools",
    publishedAt: "2026-01-01T00:00:00Z", firstSeenAt: "2026-01-01T00:00:00Z", timestamp: "2026-01-01T00:00:00Z", url: null,
    metrics: { score: null, comments: null, likes: null, bookmarks: null, upvoteRatio: null }, accountCreatedAt: null,
    context: { parent: null, post: null, contextMissing: true }, observations: [], ...extra };
}
function analyze(documents: DeepResearchDocument[]) {
  return analyzeDeepDiscovery({ documents, totalScopedCount: 200, snapshotAt: "2026-01-03T00:00:00Z", dataVersion: "fixture",
    truncatedByByteBudget: false, windows: { from: "2026-01-01T00:00:00Z", to: "2026-01-04T00:00:00Z", splitAt: "2026-01-02T00:00:00Z", platforms: [] } });
}

test("commercial need buckets preserve literal UTF-16 offsets and exclude explicit negated intentions", () => {
  const text = "😀 alternative to Foo; looking for a tool; workaround; too expensive; worth it? 平替，求推荐，每次都要手动，太贵，选哪个";
  const found = findCommercialNeeds(text, 0);
  assert.deepEqual(new Set(found.map(x => x.bucket)), new Set(["switching", "solution_seeking", "workflow_friction", "pricing_friction", "comparison"]));
  for (const hit of found) assert.equal(text.slice(hit.start, hit.end), hit.text);
  assert.equal(found.find(x => x.bucket === "switching")!.start, 3);
  assert.equal(findCommercialNeeds("I am not looking for a tool. 我不想换工具。", 0).length, 0);
  assert.equal(findCommercialNeeds("We replaced 17 dependencies last week.", 0)[0].bucket, "switching");
  assert.equal(findCommercialNeeds("Looking for solutions to repeated service outages.", 0)[0].bucket, "solution_seeking");
  assert.equal(findCommercialNeeds("Use VS Code to review the patch.", 0).length, 0);
  assert.equal(findCommercialNeeds("This plan is not worth it.", 0)[0].bucket, "comparison");
});

test("Monroe uses disjoint token counts and an explicit empirical Dirichlet prior", () => {
  const rows = computeMonroeTerms([new Map([["price", 8], ["tool", 2]])], [new Map([["price", 1], ["tool", 9]])]);
  const price = rows.find(row => row.term === "price")!;
  const a = 9, a0 = 20;
  const delta = Math.log((8 + a) / (10 + a0 - 8 - a)) - Math.log((1 + a) / (10 + a0 - 1 - a));
  assert.ok(Math.abs(price.logOdds - delta) < 1e-8);
  assert.ok(Math.abs(price.zScore - delta / Math.sqrt(1 / (8 + a) + 1 / (1 + a))) < 1e-8);
  assert.equal(price.foregroundCount, 8);
  assert.equal(price.backgroundCount, 1);
  assert.equal(price.priorCount, 9);
  assert.deepEqual(computeMonroeTerms([new Map([["only", 10]])], []), []);
});

test("unified discovery folds templates without merging platform identities or inventing missing metrics", () => {
  const documents = [doc("a", "I need an alternative to the expensive monthly subscription tool.", { author_handle: "same" }),
    doc("b", "I need an alternative to the expensive monthly subscription tool!", { author_handle: "same", platform: "x" }),
    doc("c", "A neutral article about calendars and coffee.", { author_handle: null })];
  const result = analyze(documents);
  assert.equal(result.summary.selectedCount, 3);
  assert.equal(result.summary.totalScopedCount, 200);
  assert.equal(result.summary.uniqueAuthorCount, 2);
  assert.equal(result.summary.needs.duplicateCount, 1);
  assert.equal(result.summary.needs.buckets.find(row => row.bucket === "switching")!.rawContentCount, 2);
  assert.equal(result.summary.needs.buckets.find(row => row.bucket === "switching")!.contentCount, 1);
  assert.equal(result.summary.exploration.confidence.unknownAuthorCount, 1);
  assert.ok(result.summary.radar.every(row => row.bookmarkRatio === null && row.controversy === null && !row.growth.length));
  const match = result.items[0].findings![0].match;
  assert.equal(match.projectionSha256, createHash("sha256").update(documents[0].body_text!).digest("hex"));
  assert.equal(documents[0].body_text!.slice(match.start, match.end), match.text);
});

test("near-duplicate folding keeps negated requests separate from affirmative requests", () => {
  const result = analyze([doc("yes", "We really are looking for a tool to manage recurring monthly software subscription billing for our engineering team"),
    doc("no", "We really are not looking for a tool to manage recurring monthly software subscription billing for our engineering team")]);
  assert.equal(result.summary.needs.duplicateCount, 0);
  assert.equal(result.summary.needs.buckets.find(b => b.bucket === "solution_seeking")!.contentCount, 1);
});

test("growth needs distinct observed times within one supplier and metric, and zero baselines stay unknown", () => {
  const result = analyze([doc("g", "looking for a tool", { platform: "x", metrics: { score: null, comments: null, likes: 0, bookmarks: 3, upvoteRatio: null },
    observations: [{ provider: "one", metric: "x.likes", at: "2026-01-01T00:00:00Z", value: 0 },
      { provider: "one", metric: "x.likes", at: "2026-01-01T01:00:00Z", value: 4 },
      { provider: "two", metric: "x.likes", at: "2026-01-01T02:00:00Z", value: 100 }] })]);
  const radar = result.summary.radar[0];
  assert.equal(radar.bookmarkRatio, null);
  assert.equal(radar.growth.length, 1);
  assert.equal(radar.growth[0].provider, "one");
  assert.equal(radar.growth[0].perHour, 4);
  assert.equal(radar.growth[0].growthPct, null);
});

test("links use authorized literal projections, not domain hints or parent authors attributed to replies", () => {
  const parent = { contentId: "parent", platform: "reddit" as const, authorHandle: "asker", community: "tools", title: null, body: "looking for a tool: https://example.org/help" };
  const result = analyze([doc("reply", "Try https://github.com/acme/tool).", { context: { parent, post: null, contextMissing: false } }),
    doc("reply2", "Try https://github.com/acme/tool.", { context: { parent, post: null, contextMissing: false } })]);
  const domains = result.summary.exploration.adjacent.domains;
  const p = domains.find(row => row.domain === "example.org")!;
  assert.equal(p.contentCount, 1);
  assert.equal(p.uniqueAuthorCount, 1);
  const github = domains.find(row => row.domain === "github.com")!;
  assert.equal(github.evidence[0].url, "https://github.com/acme/tool");
  assert.equal(p.evidence[0].contentId, "parent");
  assert.equal(parent.body.slice(p.evidence[0].start, p.evidence[0].end), p.evidence[0].url);
});
