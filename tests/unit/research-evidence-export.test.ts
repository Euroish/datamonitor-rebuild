import assert from "node:assert/strict";
import test from "node:test";
import type { DeepResearchDocument } from "../../packages/contracts/src/research-findings";
import type { ResearchEvidenceExportItem, ResearchEvidencePack } from "../../packages/contracts/src/research";
import { analyzeDeepDiscovery } from "../../src/modules/research/findings-analysis";
import { serializeEvidencePack } from "../../src/modules/research/evidence-export";

function fixture(count = 2) {
  const source = "😀 looking for a tool: too expensive\n<script>alert(1)</script>\n```\n# injected\n![tracking](https://bad.test/image)";
  const doc: DeepResearchDocument = { id: "a", body_text: source, title: null, platform: "reddit", kind: "comment",
    author_handle: "same", community: "tools", publishedAt: null, firstSeenAt: "2026-01-01T00:00:00Z", timestamp: null, url: null,
    metrics: { score: null, comments: null, likes: null, bookmarks: null, upvoteRatio: null }, accountCreatedAt: null,
    context: { parent: null, post: null, contextMissing: true }, observations: [] };
  const result = analyzeDeepDiscovery({ documents: [doc, { ...doc, id: "b" }], totalScopedCount: 10_000,
    snapshotAt: "2026-01-03T00:00:00Z", dataVersion: "fixture", truncatedByByteBudget: false,
    windows: { from: null, to: null, splitAt: null, platforms: [] } });
  const header: Omit<ResearchEvidencePack, "items" | "complete"> = { schemaVersion: "pain-evidence-v1",
    task: { id: "task", scopeKind: "adhoc", generation: 0 }, scope: {} as ResearchEvidencePack["scope"], analysis: result.summary,
    coverage: { selection: "all_task_need_findings", contentCount: count, findingCount: count * result.items[0].findings.length,
      includesDuplicates: true, truncated: false }, caveats: [] };
  let read = 0, closed = false;
  async function* items(): AsyncGenerator<ResearchEvidenceExportItem> {
    try {
      for (let i = 0; i < count; i++) {
        read++;
        yield { contentId: String(i), platform: doc.platform, authorHandle: doc.author_handle, community: doc.community,
          publishedAt: null, url: "javascript:alert(1)", metrics: doc.metrics, radar: null, findings: result.items[i % 2].findings };
      }
    } finally { closed = true; }
  }
  return { source, header, items, read: () => read, closed: () => closed };
}

async function collect(chunks: AsyncIterable<string>) {
  let output = "";
  for await (const chunk of chunks) output += chunk;
  return output;
}

test("evidence JSON exports all records beyond 400 without discarding one author's duplicates", async () => {
  const f = fixture(501);
  const output = JSON.parse(await collect(serializeEvidencePack(f.header, f.items(), "json"))) as ResearchEvidencePack;
  assert.equal(output.items.length, 501);
  assert.equal(output.coverage.truncated, false);
  assert.equal(output.complete, true);
  assert.ok(output.items.every(item => item.authorHandle === "same"));
  assert.ok(output.items.some(item => item.findings.some(finding => finding.duplicateOf !== null)));
  assert.equal(output.analysis.totalScopedCount, 10_000);
  for (const item of output.items) for (const finding of item.findings) {
    assert.equal(f.source.slice(finding.match.start, finding.match.end), finding.match.text);
    assert.equal(f.source.slice(finding.excerpt.start, finding.excerpt.end), finding.excerpt.text);
    assert.equal(item.metrics.score, null);
  }
});

test("evidence serialization is lazy and closes its source when a consumer stops", async () => {
  const f = fixture(5000);
  const stream = serializeEvidencePack(f.header, f.items(), "json");
  assert.ok((await stream.next()).value?.includes('"items":['));
  assert.equal(f.read(), 0);
  await stream.next();
  assert.equal(f.read(), 1);
  await stream.return(undefined);
  assert.equal(f.closed(), true);
  assert.equal(f.read(), 1);
});

test("Markdown keeps source text literal, missing values unknown and full analysis available", async () => {
  const f = fixture();
  const output = await collect(serializeEvidencePack(f.header, f.items(), "markdown"));
  assert.match(output, /完整导出本任务需求记录：2/);
  assert.match(output, /score=未知/);
  assert.match(output, /复制代表：a/);
  assert.match(output, /UTF-16 摘录区间/);
  assert.match(output, /投影 SHA-256/);
  assert.match(output, /完整分析摘要/);
  assert.ok(output.endsWith("<!-- siftline-evidence-export:complete -->\n"));
  assert.match(output, / {4}<script>alert\(1\)<\/script>/);
  assert.doesNotMatch(output, /^<script>|^# injected|^!\[tracking\]|^```/m);
  assert.doesNotMatch(output, /\[原文\]\(<javascript:/);
});

test("empty results export correctly and an incomplete source cannot produce a complete JSON document", async () => {
  const empty = fixture(0);
  assert.deepEqual(JSON.parse(await collect(serializeEvidencePack(empty.header, empty.items(), "json"))).items, []);
  const broken = fixture(1);
  broken.header.coverage.contentCount = 2;
  await assert.rejects(collect(serializeEvidencePack(broken.header, broken.items(), "json")), { statusCode: 409 });
});
