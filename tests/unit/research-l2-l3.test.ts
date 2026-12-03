import assert from "node:assert/strict";
import test from "node:test";
import { CpuExecutorBusyError, createCpuExecutor } from "../../src/platform/cpu-executor";
import {
  cleanTextForAnalysis,
  computeDistinctiveTermsForGroups,
  computeTermCooccurrence,
  detectBucketAnomalies,
  extractNgrams,
  extractTfIdfKeywords,
  tokenizeClauses,
  tokenizeText,
} from "../../src/shared/text/analysis";
import {
  runSentimentAnalysisTask,
  runTopicDiscoveryTask,
} from "../../src/modules/research/index";

test("bilingual text cleaning & tokenization handles empty, URLs, short codes, and EN+ZH mixed phrases", () => {
  assert.equal(cleanTextForAnalysis(null), "");
  assert.equal(cleanTextForAnalysis(""), "");
  const cleaned = cleanTextForAnalysis("Check [DeepSeek docs](https://example.com/a?b=1) &amp; https://foo.bar/baz!");
  assert.ok(!cleaned.includes("https://"));
  assert.match(cleaned, /DeepSeek docs/);

  const tokens = tokenizeText("对比 o3 与 DeepSeek 的中文推理算力成本 benchmark accuracy!");
  assert.ok(tokens.includes("o3"), "Preserves short model code 'o3'");
  assert.ok(tokens.includes("deepseek"));
  assert.ok(tokens.includes("算力") || tokens.includes("算力成本"));
  assert.ok(tokens.includes("推理") || tokens.includes("推理速度"));
  assert.ok(tokens.includes("benchmark"));
  assert.ok(tokens.includes("accuracy"));
});

test("n-grams, TF-IDF, co-occurrence, distinctive terms, and anomaly Z-score detection", () => {
  const docs = [
    { clauses: tokenizeClauses("cursor agent mode fast autocomplete works well") },
    { clauses: tokenizeClauses("cursor agent mode coding workflow speeds up refactoring") },
    { clauses: tokenizeClauses("windsurf cascade pricing expensive monthly quota") },
    { clauses: tokenizeClauses("windsurf cascade pricing budget credits run out quickly") },
  ];

  const uni = extractNgrams(docs, 1, 10);
  assert.ok(uni.some((u) => u.term === "cursor" && u.docCount === 2));

  const bi = extractNgrams(docs, 2, 10);
  assert.ok(bi.some((b) => b.term === "cursor agent" && b.docCount === 2));

  const tri = extractNgrams(docs, 3, 10);
  assert.ok(tri.some((tr) => tr.term === "cursor agent mode" && tr.docCount === 2));

  const tfidf = extractTfIdfKeywords(docs, 10);
  assert.ok(tfidf.length > 0 && (tfidf[0].avgScore ?? 0) > 0);

  const cooc = computeTermCooccurrence(docs, 8);
  assert.ok(cooc.topPairs.some((p) => (p.termA === "cursor" && p.termB === "agent") || (p.termA === "agent" && p.termB === "cursor")));
  const frequencyOrder = computeTermCooccurrence(["zebra apple", "zebra apple", "zebra banana"]
    .map((text) => ({ clauses: tokenizeClauses(text) })), 8);
  assert.equal(frequencyOrder.cells.find((cell) => cell.termA === "zebra" && cell.termB === "apple")?.coCount, 2);
  assert.equal(frequencyOrder.cells.find((cell) => cell.termA === "apple" && cell.termB === "zebra")?.coCount, 2);
  assert.ok(frequencyOrder.topPairs.some((pair) => pair.termA === "zebra" && pair.termB === "apple" && pair.lift === 1));

  const docSets = docs.map((d) => new Set(d.clauses.flat()));
  const distinct = computeDistinctiveTermsForGroups(
    [
      { objectKey: "k1", label: "Cursor", docIndices: [0, 1] },
      { objectKey: "k2", label: "Windsurf", docIndices: [2, 3] },
    ],
    docSets,
    5,
  );
  const k1Terms = distinct[0].distinctiveTerms.map((t) => t.term);
  const k2Terms = distinct[1].distinctiveTerms.map((t) => t.term);
  assert.ok(k1Terms.includes("cursor"));
  assert.ok(k2Terms.includes("windsurf") || k2Terms.includes("pricing"));

  const series = [
    { bucket: "2026-11-18", count: 5, topTerms: ["a"], topItemIds: ["1"] },
    { bucket: "2026-11-19", count: 6, topTerms: ["a"], topItemIds: ["2"] },
    { bucket: "2026-11-20", count: 5, topTerms: ["a"], topItemIds: ["3"] },
    { bucket: "2026-11-21", count: 4, topTerms: ["a"], topItemIds: ["4"] },
    { bucket: "2026-11-22", count: 5, topTerms: ["a"], topItemIds: ["5"] },
    { bucket: "2026-11-23", count: 42, topTerms: ["outage"], topItemIds: ["6"] },
  ];
  const anomalies = detectBucketAnomalies(series, "medium");
  const spike = anomalies.points.find((p) => p.bucket === "2026-11-23");
  assert.equal(spike?.isAnomaly, true);
  assert.equal(spike?.direction, "spike");
  assert.ok((spike?.zScore ?? 0) >= 2.0);
});

test("bilingual sentiment handles negation, intensifiers, transparent unclassified reporting, and cancellation", async () => {
  const sampleDocs = [
    { id: "d1", platform: "reddit" as const, title: "Super fast!", text: "This tool is super fast and reliable, love it.", bucket: "2026-11-20", targetKeys: [{ key: "k1", label: "K1" }], engagementScore: 50 },
    { id: "d2", platform: "x" as const, title: "坏了", text: "今天版本严重报错，体验非常糟糕，完全卡顿", bucket: "2026-11-20", targetKeys: [{ key: "k1", label: "K1" }], engagementScore: 20 },
    { id: "d3", platform: "reddit" as const, title: "Negated", text: "Not good at all, never reliable anymore.", bucket: "2026-11-21", targetKeys: [{ key: "k1", label: "K1" }], engagementScore: 15 },
    { id: "d4", platform: "web" as const, title: "Release Note v2.1", text: "v2.1 schema migration published at 12:00 UTC.", bucket: "2026-11-21", targetKeys: [{ key: "k1", label: "K1" }], engagementScore: 5 },
  ];

  const { summary, items } = await runSentimentAnalysisTask(sampleDocs, { lang: "zh" });
  const byId = new Map(items.map((it) => [it.contentId, it]));
  assert.equal(byId.get("d1")?.sentimentLabel, "positive");
  assert.equal(byId.get("d2")?.sentimentLabel, "negative");
  assert.equal(byId.get("d3")?.sentimentLabel, "negative", "Negation flips 'good'/'reliable' to negative");
  assert.equal(byId.get("d4")?.sentimentLabel, "unclassified", "Objective release note without sentiment cues stays unclassified");
  assert.equal(summary.unclassifiedCount, 1);
  assert.equal(summary.classifiedCount, 3);

  const ac = new AbortController();
  ac.abort();
  await assert.rejects(() => runSentimentAnalysisTask(sampleDocs, { signal: ac.signal }), /cancelled/i);
});

test("deterministic NMF topic discovery clusters separable themes reproducibly", async () => {
  const docs = [
    { id: "p1", platform: "reddit" as const, title: "Pricing tiers", text: "billing quota subscription price expensive cost invoice", bucket: "2026-11-20", targetKeys: [{ key: "k1", label: "K1" }], engagementScore: 20 },
    { id: "p2", platform: "reddit" as const, title: "Monthly fee", text: "monthly subscription price billing plan budget cost", bucket: "2026-11-20", targetKeys: [{ key: "k1", label: "K1" }], engagementScore: 18 },
    { id: "p3", platform: "reddit" as const, title: "Overcharge billing", text: "invoice billing charge subscription cost expensive", bucket: "2026-11-21", targetKeys: [{ key: "k1", label: "K1" }], engagementScore: 15 },
    { id: "l1", platform: "x" as const, title: "Latency issue", text: "latency timeout crash slow database query freeze", bucket: "2026-11-20", targetKeys: [{ key: "k2", label: "K2" }], engagementScore: 30 },
    { id: "l2", platform: "x" as const, title: "Slow query", text: "slow database timeout query latency outage error", bucket: "2026-11-21", targetKeys: [{ key: "k2", label: "K2" }], engagementScore: 25 },
    { id: "l3", platform: "x" as const, title: "Server freeze", text: "database query latency slow crash timeout freeze", bucket: "2026-11-22", targetKeys: [{ key: "k2", label: "K2" }], engagementScore: 22 },
  ];

  const run1 = await runTopicDiscoveryTask(docs, { numTopics: 2, lang: "en" });
  const run2 = await runTopicDiscoveryTask(docs, { numTopics: 2, lang: "en" });
  const cpuExecutor = createCpuExecutor();
  const workerRun = await cpuExecutor.run<typeof run1>({
    sourceEntry: "src/modules/research/worker.ts",
    compiledEntry: "dist/src/modules/research/worker.js",
    workerData: { taskType: "topic_modeling", docs, lang: "en", numTopics: 2, maxVocab: 400 },
    timeoutMs: 10_000,
  });
  await cpuExecutor.stop();
  assert.equal(run1.summary.topics.length, 2);
  assert.deepEqual(workerRun.summary.topics.map((topic) => topic.label), run1.summary.topics.map((topic) => topic.label));
  assert.deepEqual(run1.summary.topics.map((t) => t.label), run2.summary.topics.map((t) => t.label), "NMF must be deterministic");

  const map1 = new Map(run1.items.map((it) => [it.contentId, it.topicIndex]));
  assert.equal(map1.get("p1"), map1.get("p2"));
  assert.equal(map1.get("p2"), map1.get("p3"));
  assert.equal(map1.get("l1"), map1.get("l2"));
  assert.notEqual(map1.get("p1"), map1.get("l1"));
});

test("CPU shutdown waits for loaders and prevents workers from starting", async () => {
  const executor = createCpuExecutor();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const work = executor.run(async () => {
    await gate;
    return { sourceEntry: "missing-worker.ts", compiledEntry: "missing-worker.js", workerData: {}, timeoutMs: 1000 };
  });
  const outcome = assert.rejects(work, /CPU executor stopped/);
  let stopped = false;
  const stop = executor.stop().then(() => { stopped = true; });
  const secondStop = executor.stop();
  await Promise.resolve();
  assert.equal(stopped, false);
  release();
  await Promise.all([stop, secondStop, outcome]);
  await assert.rejects(executor.run({ sourceEntry: "", compiledEntry: "", workerData: {}, timeoutMs: 1000 }), /stopping/);
});

test("a cancelled queued CPU job releases its slot before the active loader finishes", async () => {
  const executor = createCpuExecutor({ concurrency: 1, maxQueued: 1 });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const active = executor.run(async () => { await gate; throw new Error("fixture finished"); });
  const activeDone = Promise.allSettled([active]);
  const controller = new AbortController();
  const job = { sourceEntry: "missing.ts", compiledEntry: "missing.js", workerData: {}, timeoutMs: 1000, signal: controller.signal };
  const queued = executor.run(job);
  controller.abort();
  await assert.rejects(queued, /cancelled/);
  const loaderController = new AbortController();
  let loaded = false;
  const queuedLoader = executor.run(async () => { loaded = true; throw new Error("cancelled loader ran"); }, loaderController.signal);
  loaderController.abort();
  await assert.rejects(queuedLoader, /cancelled/);
  assert.equal(loaded, false);
  const replacement = executor.run(async () => { throw new Error("replacement reached slot"); });
  const replacementDone = assert.rejects(replacement, /replacement reached slot/);
  release();
  await Promise.all([activeDone, replacementDone]);
  await executor.stop();
});

test("already-dispatched work gets bounded FIFO admission without opening the interactive queue", async () => {
  const executor = createCpuExecutor({ concurrency: 1, maxQueued: 1, maxPreAdmitted: 2 });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const active = executor.run(async () => { await gate; throw new Error("finished"); });
  const regular = executor.run(async () => { throw new Error("finished"); });
  const drained = Promise.allSettled([active, regular]);
  const first = new AbortController(), second = new AbortController(), replacement = new AbortController();
  const job = { sourceEntry: "missing.ts", compiledEntry: "missing.js", workerData: {}, timeoutMs: 1000, preAdmitted: true };
  const pending = [executor.run(job, first.signal), executor.run(job, second.signal)];
  const cancelled = Promise.allSettled(pending);
  await assert.rejects(executor.run(job), CpuExecutorBusyError);
  await assert.rejects(executor.run({ ...job, preAdmitted: false }), CpuExecutorBusyError);
  first.abort();
  const next = executor.run(job, replacement.signal);
  const nextCancelled = assert.rejects(next, /cancelled/);
  second.abort();
  replacement.abort();
  assert.ok((await cancelled).every((result) => result.status === "rejected"));
  await nextCancelled;
  release();
  await drained;
  await executor.stop();
});

test("CPU admission holds bounded waiting work until a slot frees up", async () => {
  const executor = createCpuExecutor({ concurrency: 1, maxQueued: 2 });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const finished = new Error("fixture work finished before starting a worker");
  const entered: number[] = [];
  const submit = (id: number) => executor.run(async () => {
    entered.push(id);
    await gate;
    throw finished;
  });
  const drained = Promise.allSettled([1, 2, 3].map(submit));
  try {
    await assert.rejects(submit(4), CpuExecutorBusyError);
    assert.deepEqual(entered, [1]);
  } finally {
    release();
    await drained;
    await executor.stop();
  }
  assert.deepEqual(await drained, [1, 2, 3].map(() => ({ status: "rejected", reason: finished })));
  assert.deepEqual(entered, [1, 2, 3]);
});
