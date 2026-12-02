import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { Pool } from "pg";
import type { Actor } from "../../packages/contracts/src/access";
import { analyzeResearchDiscovery, type DiscoveryAnalysisJob } from "../../src/modules/research/discovery-analysis";
import { evidenceRecords } from "../../src/modules/research/evidence-index";
import { runMonitorResearchDiscovery, runResearchDiscovery } from "../../src/modules/research/discovery";
import type { ResearchTextDocument } from "../../src/modules/research/text-sample";
import { CpuExecutorBusyError, createCpuExecutor } from "../../src/platform/cpu-executor";

const document = (n: number, text: string | null, overrides: Partial<ResearchTextDocument> = {}): ResearchTextDocument => ({
  id: `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`,
  platform: "reddit", title: null, body_text: text, title_truncated: false, body_truncated: false,
  author_handle: null, thread_kind: null, thread_external_id: null, fingerprint: "fixture", ...overrides,
});

test("full discovery waits for CPU admission before reading project or monitor scopes", async () => {
  const executor = createCpuExecutor({ concurrency: 1, maxQueued: 1 });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const occupied = executor.run(async () => { await gate; throw new Error("fixture stopped"); });
  let dbCalls = 0;
  const pool = { connect: () => { dbCalls++; throw new Error("unexpected database access"); } } as unknown as Pool;
  const actor: Actor = { sessionId: "session", userId: "viewer", email: "", role: "viewer", clientKind: "browser", scopes: [], allowedSourceIds: null };
  const queued = runResearchDiscovery(pool, actor, "project", { analysisMode: "all" }, executor);
  const drained = Promise.allSettled([occupied, queued]);
  try {
    await assert.rejects(runMonitorResearchDiscovery(pool, actor, "monitor", { analysisMode: "all" }, executor), CpuExecutorBusyError);
    assert.equal(dbCalls, 0);
  } finally {
    const stopped = executor.stop();
    release();
    await stopped;
    await drained;
  }
  assert.equal(dbCalls, 0);
});

test("discovers recurring words and phrases without a predefined category and anchors evidence to the sample", () => {
  const documents = [
    document(1, "Coffee grinder leaks after travel. Coffee grinder leaks again.",
      { author_handle: "alice", thread_kind: "post", thread_external_id: "root" }),
    document(2, "Coffee grinder does not leak.",
      { author_handle: "alice", thread_kind: "post", thread_external_id: "root" }),
    document(3, "Portable coffee grinder packs small.", { platform: "x", author_handle: "alice" }),
    document(4, null),
  ];
  const result = analyzeResearchDiscovery({ documents });
  const coffee = result.keywords.find((row) => row.term === "coffee")!;
  const leak = result.keywords.find((row) => row.term === "leak")!;
  const phrase = result.phrases.find((row) => row.phrase === "coffee grinder")!;
  assert.deepEqual([coffee.contentCount, coffee.occurrences, coffee.sampleSharePct], [3, 4, 100]);
  assert.deepEqual([leak.contentCount, leak.sampleSharePct], [2, 66.7]);
  assert.equal(phrase.contentCount, 3);
  assert.deepEqual(coffee.byPlatform, [
    { platform: "reddit", sampleTextCount: 2, contentCount: 2, sharePct: 100 },
    { platform: "x", sampleTextCount: 1, contentCount: 1, sharePct: 100 },
  ]);
  assert.equal(coffee.distinctPlatformHandles, 2);
  assert.equal(coffee.largestAuthorContentCount, 2);
  assert.equal(coffee.distinctExplicitThreads, 1);
  assert.equal(coffee.unknownThreadCount, 1);
  assert.equal(coffee.evidence.length, 2);
  assert.equal(coffee.evidenceTruncated, true);
  assert.match(leak.evidence[1].excerpt, /does not leak/);
  for (const row of [...result.keywords, ...result.phrases]) {
    for (const evidence of row.evidence) {
      const source = documents.find((doc) => doc.id === evidence.contentId)!.body_text!;
      assert.equal(evidence.excerpt, source.slice(evidence.excerptStart, evidence.excerptEnd));
      assert.equal(evidence.projectionSha256, createHash("sha256").update(source).digest("hex"));
    }
  }
  assert.deepEqual(result, analyzeResearchDiscovery({ documents }));
});

test("discovery reports text/token coverage and bounds initial evidence", () => {
  const documents = [document(1, "Solar panels overheat on boats."), document(2, "Solar panels overheat."),
    document(3, "Solar panels need cleaning."), document(4, "الطاقة الشمسية ممتازة"), document(5, "  ")];
  const result = analyzeResearchDiscovery({ documents });
  const solar = result.keywords.find((row) => row.term === "solar")!;
  assert.deepEqual(solar.evidence.map((item) => item.contentId), documents.slice(0, 2).map((doc) => doc.id));
  assert.equal(solar.contentCount, 3);
  assert.equal(solar.sampleSharePct, 75);
  assert.deepEqual(solar.byPlatform, [{ platform: "reddit", sampleTextCount: 4, contentCount: 3, sharePct: 75 }]);
  assert.equal(result.recognizedTextCount, 3);
  assert.equal(result.unrecognizedTextCount, 1);
  assert.equal(analyzeResearchDiscovery({ documents: [document(6, null)] }).keywords.length, 0);
  const limited = analyzeResearchDiscovery({ documents: [document(7, "grinder ".repeat(241))] });
  assert.equal(limited.tokenLimitReachedCount, 1);
  assert.equal(limited.keywords.find((row) => row.term === "grinder")!.occurrences, 240);
});

test("works with Chinese and arbitrary non-technology topics without inferring sentiment or needs", () => {
  const result = analyzeResearchDiscovery({ documents: [
    document(1, "背包的肩带断裂，徒步背包不耐用。"),
    document(2, "徒步背包用于露营。"),
  ] });
  assert.equal(result.keywords.find((row) => row.term === "背包")?.contentCount, 2);
  assert.ok(result.keywords.some((row) => row.term === "徒步"));
  assert.ok(!("sentiment" in result));
  assert.ok(!("needs" in result));
});

test("all advertised counts have the same unique source documents as their evidence", () => {
  const documents = [
    document(1, "Running runner runs quickly. 背包背包耐用。"),
    document(2, "A runner is running quickly; 背包耐用。"),
    document(3, "Run faster, runner. 不同款背包！"),
    document(4, "The boats, boat, boating and coffee grinders."),
  ];
  const result = analyzeResearchDiscovery({ documents, collectEvidenceIndex: true });
  for (const [index, row] of [...result.keywords, ...result.phrases].entries()) {
    const key = "term" in row ? row.term : row.phrase;
    const evidence = evidenceRecords(Buffer.from(result.evidenceIndex![index], "base64"), 4, 0, 20);
    assert.equal(evidence.length, row.contentCount, key);
    assert.equal(new Set(evidence.map(([docIndex]) => documents[docIndex].id)).size, row.contentCount, key);
  }
});

test("discovery bounds long repeated sentence evidence without losing UTF-16 locations", () => {
  const source = `Coffee grinder ${"😀 ".repeat(3000)}leaks`;
  const documents = [document(1, source), document(2, source)];
  const result = analyzeResearchDiscovery({ documents });
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 128 * 1024);
  for (const row of [...result.keywords, ...result.phrases]) {
    for (const evidence of row.evidence) {
      assert.ok(evidence.excerpt.length <= 512);
      assert.equal(evidence.excerpt, source.slice(evidence.excerptStart, evidence.excerptEnd));
      assert.equal(evidence.projectionSha256, createHash("sha256").update(source).digest("hex"));
      assert.equal(evidence.excerptTruncated, true);
      assert.equal(source.slice(evidence.sentenceStart, evidence.sentenceEnd), source);
      assert.doesNotMatch(evidence.excerpt, /[\uD800-\uDBFF]$/u);
    }
  }
});

test("automatic discovery runs in the shared CPU worker", async (t) => {
  const cpu = createCpuExecutor();
  t.after(() => cpu.stop());
  const job: DiscoveryAnalysisJob = { documents: [document(1, "Solar panels overheat on boats.")] };
  const result = await cpu.run({ sourceEntry: "src/modules/research/discovery-analysis.ts",
    compiledEntry: "dist/src/modules/research/discovery-analysis.js", workerData: job, timeoutMs: 10_000 });
  assert.deepEqual(result, analyzeResearchDiscovery(job));
});
