import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { Pool } from "pg";
import type { Actor } from "../../packages/contracts/src/access";
import { analyzeMentionMatrix, normalizeMentionDefinitions, summarizeMentionComparisons, type MentionAnalysisJob } from "../../src/modules/research/mention-analysis";
import { evidenceRecords } from "../../src/modules/research/evidence-index";
import { runMonitorMentionMatrix } from "../../src/modules/research/mention-matrix";
import { findMentionReviewRecord, summarizeMentionReview, type MentionReviewEntry } from "../../src/modules/research/mention-review";
import type { ResearchTextDocument } from "../../src/modules/research/text-sample";
import { CpuExecutorBusyError, createCpuExecutor } from "../../src/platform/cpu-executor";

const object = { label: "Model A", aliases: ["Model A"] };
const attribute = { label: "sealing", aliases: ["leak", "leaks"] };
const document = (n: number, body: string, overrides: Partial<ResearchTextDocument> = {}): ResearchTextDocument => ({
  id: `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`,
  platform: "reddit", title: null, body_text: body, title_truncated: false, body_truncated: false,
  author_handle: null, thread_kind: null, thread_external_id: null, fingerprint: "fixture", ...overrides,
});

test("monitor matrix waits for CPU admission before loading any research scope", async () => {
  const executor = createCpuExecutor({ concurrency: 1, maxQueued: 1 });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const finished = new Error("fixture stopped");
  const occupied = executor.run(async () => { await gate; throw finished; });
  let dbCalls = 0;
  const pool = { connect: () => { dbCalls++; throw new Error("unexpected database access"); } } as unknown as Pool;
  const actor: Actor = { sessionId: "session", userId: "viewer", email: "", role: "viewer", clientKind: "browser", scopes: [], allowedSourceIds: null };
  const input = { objects: [object], attributes: [attribute] };
  const queued = runMonitorMentionMatrix(pool, actor, "monitor", input, executor);
  const drained = Promise.allSettled([occupied, queued]);
  try {
    await assert.rejects(runMonitorMentionMatrix(pool, actor, "monitor", { ...input, review: {
      claim: "Need", resultId: "00000000-0000-0000-0000-000000000001", expectedFingerprint: "0".repeat(64),
      population: "need_expressions", entries: [],
    } }, executor), { statusCode: 422 });
    await assert.rejects(runMonitorMentionMatrix(pool, actor, "monitor", input, executor), CpuExecutorBusyError);
    assert.equal(dbCalls, 0, "queued and rejected analyses must not load scope or samples");
  } finally {
    const stopped = executor.stop();
    release();
    await stopped;
    await drained;
  }
  assert.equal(dbCalls, 0);
});

test("literal co-mentions retain negation and opposing evidence without assigning sentiment", () => {
  const docs = [
    document(1, "😀 I found Model A does not leak on my desk. It is fine."),
    document(2, "Model A leaks when carried. The replacement seal fixed it.", { author_handle: "alice", thread_kind: "post", thread_external_id: "root" }),
    document(3, "Model A does not leak either.", { author_handle: "alice", thread_kind: "post", thread_external_id: "root" }),
    document(4, "Model A is here. It can leak."),
    document(5, "Model A is leaking.", { title: "leak" }),
  ];
  const [cell] = analyzeMentionMatrix({ objects: [object], attributes: [attribute], documents: docs });
  assert.equal(cell.contentCount, 3);
  assert.equal(cell.sampleSharePct, 60);
  assert.equal(cell.distinctPlatformHandles, 1);
  assert.equal(cell.unknownAuthorCount, 1);
  assert.equal(cell.largestAuthorContentCount, 2);
  assert.equal(cell.distinctExplicitThreads, 1);
  assert.equal(cell.unknownThreadCount, 1);
  assert.equal(cell.largestThreadContentCount, 2);
  assert.match(cell.evidence[0].excerpt, /does not leak/);
  assert.match(cell.evidence[1].excerpt, /leaks when carried/);
  assert.ok(!("sentiment" in cell));
  for (const evidence of cell.evidence) {
    const text = docs.find((doc) => doc.id === evidence.contentId)!.body_text!;
    assert.equal(evidence.excerpt, text.slice(evidence.excerptStart, evidence.excerptEnd));
    for (const match of [evidence.objectMatch, evidence.attributeMatch]) {
      assert.equal(text.slice(match.start, match.end), match.text);
    }
    assert.equal(evidence.projectionSha256, createHash("sha256").update(text).digest("hex"));
  }
});

test("need-expression candidates retain later sentences, negation and exact evidence without changing co-mentions", () => {
  const documents = [
    document(1, "Model A leak is discussed. 😀 I want Model A leak fixed.", { author_handle: "alice" }),
    document(2, "I don't want Model A leak again.", { author_handle: "alice" }),
    document(3, "我希望 Model A 不再 leak。", { platform: "x" }),
    document(4, "Model A leak. I want a replacement."),
    document(5, `I need ${"x".repeat(401)} Model A leak.`),
  ];
  const base = { objects: [object], attributes: [attribute], documents, collectEvidenceIndex: true };
  const [plain] = analyzeMentionMatrix(base);
  const analyzed = analyzeMentionMatrix({ ...base, identifyNeedExpressions: true });
  const [cell] = analyzed;
  const candidate = cell.needExpressionCandidates!;
  assert.equal(plain.needExpressionCandidates, undefined);
  assert.equal(cell.contentCount, plain.contentCount);
  assert.equal(cell.contentCount, 5);
  assert.equal(candidate.contentCount, 3);
  assert.equal(candidate.sampleSharePct, 60);
  assert.equal(candidate.distinctPlatformHandles, 1);
  assert.equal(candidate.unknownAuthorCount, 1);
  assert.equal(candidate.largestAuthorContentCount, 2);
  assert.deepEqual(candidate.evidence.map((item) => item.needExpressionMatch?.text), ["I want", "I don't want", "我希望"]);
  const firstBase = evidenceRecords(Buffer.from(analyzed.evidenceIndex![0], "base64"), 9, 0, 1)[0];
  const firstNeed = evidenceRecords(Buffer.from(analyzed.evidenceIndex![1], "base64"), 9, 0, 1)[0];
  assert.equal(firstBase[0], firstNeed[0]);
  assert.notEqual(firstBase[2], firstNeed[2], "the first co-mention must not hide a later need expression");
  for (const evidence of candidate.evidence) {
    const text = documents.find((doc) => doc.id === evidence.contentId)!.body_text!;
    const cue = evidence.needExpressionMatch!;
    assert.equal(text.slice(cue.start, cue.end), cue.text);
    assert.equal(text.slice(evidence.excerptStart, evidence.excerptEnd), evidence.excerpt);
    assert.ok(evidence.excerptStart <= cue.start && evidence.excerptEnd >= cue.end);
    const context = evidence.needExpressionContext!;
    assert.equal(context.text, text.slice(context.start, context.end));
    assert.ok(context.start <= evidence.excerptStart && context.end >= evidence.excerptEnd);
  }
});

test("review uses the chosen candidate population and only accepts its indexed evidence", () => {
  const documents = [
    document(1, "Model A leak was discussed. I need Model A leak fixed."),
    document(2, "Model A leak was mentioned."),
    document(3, "I don't want Model A leak again."),
  ];
  const cells = analyzeMentionMatrix({ objects: [object], attributes: [attribute], documents,
    identifyNeedExpressions: true, collectEvidenceIndex: true });
  const buckets = new Map(cells.evidenceIndex!.map((value, index) => [index, Buffer.from(value, "base64")]));
  const needs = cells[0].needExpressionCandidates!.evidence;
  const makeEntry = (evidence: typeof needs[number], verdict: MentionReviewEntry["verdict"]): MentionReviewEntry => ({
    objectIndex: 0, attributeIndex: 0, verdict,
    reference: { contentId: evidence.contentId, field: evidence.field, projectionSha256: evidence.projectionSha256,
      objectStart: evidence.objectMatch.start, objectEnd: evidence.objectMatch.end,
      attributeStart: evidence.attributeMatch.start, attributeEnd: evidence.attributeMatch.end },
  });
  const entries = [makeEntry(needs[0], "supports"), makeEntry(needs[1], "contradicts")];
  for (const entry of entries) {
    const docIndex = documents.findIndex((doc) => doc.id === entry.reference.contentId);
    assert.equal(findMentionReviewRecord(buckets, 0, 1, docIndex, entry.reference, "need_expressions", true).needExpression, true);
  }
  assert.deepEqual(summarizeMentionReview(cells, entries, needs, 1, "need_expressions").map(
    ({ candidateCount, supports, contradicts, unreviewed }) => ({ candidateCount, supports, contradicts, unreviewed })),
  [{ candidateCount: 2, supports: 1, contradicts: 1, unreviewed: 0 }]);
  assert.equal(summarizeMentionReview(cells, entries, needs, 1, "co_mentions")[0].unreviewed, 1);
  assert.equal(summarizeMentionReview(cells, [], [], 1, "need_expressions")[0].unreviewed, 2);
  const coMention = makeEntry(cells[0].evidence.find((item) => item.contentId === documents[1].id)!, "uncertain");
  assert.throws(() => findMentionReviewRecord(buckets, 0, 1, 1, coMention.reference, "need_expressions", true), /does not match/);
  assert.equal(findMentionReviewRecord(buckets, 0, 1, 1, coMention.reference, "co_mentions", true).needExpression, false);
  assert.throws(() => summarizeMentionReview(cells, [{ ...entries[0], reference: { ...entries[0].reference,
    projectionSha256: "0".repeat(64) } }], [needs[0]], 1, "need_expressions"), /does not match/);
});

test("CJK, overlapping aliases, ambiguous entities, long sentences and UTF-16 excerpt boundaries", () => {
  const job: MentionAnalysisJob = {
    objects: [{ label: "first", aliases: ["超级杯", "杯"] }, { label: "second", aliases: ["杯"] }],
    attributes: [{ label: "leak", aliases: ["漏水"] }],
    documents: [
      document(1, `😀${"x".repeat(60)}超级杯漏水，后来更换垫圈。`),
      document(2, `杯${"很".repeat(401)}漏水。`),
      document(3, "杯漏水。", { body_truncated: true }),
    ],
  };
  const [first, second] = analyzeMentionMatrix(job);
  assert.equal(first.contentCount, 2);
  assert.equal(second.contentCount, 2);
  assert.equal(first.objectMentionCount, 3);
  assert.equal(first.objectAmbiguousAliasCount, 3);
  assert.equal(first.ambiguousEvidenceCount, 2);
  const [comparison] = summarizeMentionComparisons(job.attributes, [first, second]);
  assert.equal(comparison.status, "ambiguous_aliases");
  assert.deepEqual(comparison.ambiguousObjectLabels, ["first", "second"]);
  assert.deepEqual(comparison.leadingObjectLabels, []);
  assert.equal(first.evidence[0].objectMatch.text, "杯", "a nested shorter alias may be the nearest valid match");
  assert.equal(first.evidence[0].objectMatch.ambiguous, true);
  assert.equal(second.evidence[0].objectMatch.ambiguous, true);
  assert.equal(first.evidence[1].fieldTruncated, true);
  assert.ok(!first.evidence[0].excerpt.includes("\ufffd"));
  for (const evidence of first.evidence) {
    const source = job.documents.find((doc) => doc.id === evidence.contentId)!.body_text!;
    assert.equal(source.slice(evidence.excerptStart, evidence.excerptEnd), evidence.excerpt);
    assert.equal(source.slice(evidence.objectMatch.start, evidence.objectMatch.end), evidence.objectMatch.text);
  }
});

test("multiple occurrences count once per document and evidence limits are explicit", () => {
  const documents = Array.from({ length: 6 }, (_, i) => document(i + 1, "Model A leak and Model A leak."));
  const job = { objects: [object], attributes: [attribute], documents, collectEvidenceIndex: true };
  const result = analyzeMentionMatrix(job);
  const [cell] = result;
  assert.equal(cell.contentCount, 6);
  assert.equal(cell.evidence.length, 4);
  assert.equal(cell.evidenceTruncated, true);
  assert.deepEqual(result, analyzeMentionMatrix(job));
  const page = evidenceRecords(Buffer.from(result.evidenceIndex![0], "base64"), 9, 4, 2);
  assert.deepEqual(page.map(([docIndex]) => documents[docIndex].id), documents.slice(4).map((item) => item.id));
});

test("shares exclude missing text and an empty text denominator is unknown", () => {
  const missing = document(1, "", { title: null, body_text: null });
  const whitespace = document(2, "   ");
  const base = { objects: [object], attributes: [attribute] };
  const [empty] = analyzeMentionMatrix({ ...base, documents: [missing, whitespace] });
  assert.equal(empty.contentCount, 0);
  assert.equal(empty.sampleSharePct, null);
  const [withText] = analyzeMentionMatrix({ ...base, documents: [missing, whitespace, document(3, "Model A leak.")] });
  assert.equal(withText.contentCount, 1);
  assert.equal(withText.sampleSharePct, 100);
});

test("object-normalized comparisons and concentration checks use the same sampled records", () => {
  const definitions = [object, { label: "Model B", aliases: ["Model B"] }];
  const docs = [
    document(1, "Model A leak.", { author_handle: "alice", thread_kind: "post", thread_external_id: "one" }),
    document(2, "Model A is portable.", { author_handle: "alice", thread_kind: "post", thread_external_id: "one" }),
    document(3, "Model B leak.", { author_handle: "bob", thread_kind: "post", thread_external_id: "two" }),
    document(4, "Model A and Model B leak.", { author_handle: "carol" }),
    document(5, "Model A is small."),
  ];
  const cells = analyzeMentionMatrix({ objects: definitions, attributes: [attribute], documents: docs });
  const a = cells[0];
  const b = cells[1];
  assert.equal(a.objectMentionCount, 4);
  assert.equal(a.contentCount, 2);
  assert.equal(a.shareOfObjectMentionsPct, 50);
  assert.equal(a.objectUnknownAuthorCount, 1);
  assert.equal(a.objectUnknownThreadCount, 2);
  assert.equal(a.objectMultiMentionCount, 1);
  assert.deepEqual(a.sensitivity.withoutLargestKnownAuthor, {
    excludedObjectCount: 2, excludedCoMentionCountMin: 1, excludedCoMentionCountMax: 1,
    remainingObjectCount: 2, remainingCoMentionCountMin: 1, remainingCoMentionCountMax: 1,
    remainingSharePctMin: 50, remainingSharePctMax: 50, tiedLargestGroups: 1,
  });
  assert.deepEqual(a.sensitivity.withoutLargestExplicitThread, a.sensitivity.withoutLargestKnownAuthor);
  assert.equal(b.objectMentionCount, 2);
  assert.equal(b.objectMultiMentionCount, 1);
  assert.equal(b.shareOfObjectMentionsPct, 100);
  assert.deepEqual(summarizeMentionComparisons([attribute], cells)[0].overlappingObjectLabels, ["Model A", "Model B"]);
  assert.equal(b.sensitivity.withoutLargestKnownAuthor?.tiedLargestGroups, 2);
});

test("author and thread identities stay platform-scoped across overlapping matrix cells", () => {
  const job: MentionAnalysisJob = {
    objects: [object, { label: "Alternate", aliases: ["Model A"] }],
    attributes: [attribute, { label: "watertight", aliases: ["leak"] }],
    documents: [
      document(1, "Model A leak.", { author_handle: "alice", thread_kind: "post", thread_external_id: "same" }),
      document(2, "Model A leak.", { author_handle: "alice", thread_kind: "post", thread_external_id: "same" }),
      document(3, "Model A leak.", { platform: "x", author_handle: "alice", thread_kind: "post", thread_external_id: "same" }),
      document(4, "Model A leak.", { author_handle: " ", thread_kind: "post", thread_external_id: null }),
    ],
  };
  const cells = analyzeMentionMatrix(job);
  assert.equal(cells.length, 4);
  for (const cell of cells) {
    assert.equal(cell.contentCount, 4);
    assert.equal(cell.distinctPlatformHandles, 2);
    assert.equal(cell.distinctExplicitThreads, 2);
    assert.equal(cell.unknownAuthorCount, 1);
    assert.equal(cell.unknownThreadCount, 1);
    assert.equal(cell.largestAuthorContentCount, 2);
    assert.equal(cell.largestThreadContentCount, 2);
    assert.equal(cell.sensitivity.withoutLargestKnownAuthor?.remainingCoMentionCountMin, 2);
  }
});

test("tied largest groups return the full sensitivity range and unknown groups stay unknown", () => {
  const docs = [
    document(1, "Model A leak.", { author_handle: "alice" }),
    document(2, "Model A is portable.", { author_handle: "alice" }),
    document(3, "Model A leak.", { author_handle: "bob" }),
    document(4, "Model A leak.", { author_handle: "bob" }),
    document(5, "Model A is small."),
  ];
  const [cell] = analyzeMentionMatrix({ objects: [object], attributes: [attribute], documents: docs });
  assert.equal(cell.objectMentionCount, 5);
  assert.equal(cell.contentCount, 3);
  assert.equal(cell.objectUnknownAuthorCount, 1);
  assert.deepEqual(cell.sensitivity.withoutLargestKnownAuthor, {
    excludedObjectCount: 2, excludedCoMentionCountMin: 1, excludedCoMentionCountMax: 2,
    remainingObjectCount: 3, remainingCoMentionCountMin: 1, remainingCoMentionCountMax: 2,
    remainingSharePctMin: 33.33, remainingSharePctMax: 66.67, tiedLargestGroups: 2,
  });
  assert.equal(cell.sensitivity.withoutLargestExplicitThread, null);
  const [onlyUnknown] = analyzeMentionMatrix({ objects: [object], attributes: [attribute], documents: [docs[4]] });
  assert.equal(onlyUnknown.sensitivity.withoutLargestKnownAuthor, null);
  const [oneAuthor] = analyzeMentionMatrix({ objects: [object], attributes: [attribute], documents: docs.slice(0, 2) });
  assert.equal(oneAuthor.sensitivity.withoutLargestKnownAuthor?.remainingObjectCount, 0);
  assert.equal(oneAuthor.sensitivity.withoutLargestKnownAuthor?.remainingSharePctMin, null);
  assert.equal(oneAuthor.sensitivity.withoutLargestKnownAuthor?.remainingSharePctMax, null);
});

test("comparison leaders use exact fractions, expose ties, and do not infer a winner without co-mentions", () => {
  const objects = [object, { label: "Model B", aliases: ["Model B"] }];
  const docs = [
    ...Array.from({ length: 201 }, (_, i) => document(i + 1, i < 100 ? "Model A leak." : "Model A is portable.")),
    ...Array.from({ length: 199 }, (_, i) => document(i + 202, i < 99 ? "Model B leak." : "Model B is portable.")),
  ];
  const cells = analyzeMentionMatrix({ objects, attributes: [attribute], documents: docs });
  assert.equal(cells[0].shareOfObjectMentionsPct, 49.75);
  assert.equal(cells[1].shareOfObjectMentionsPct, 49.75);
  const [comparison] = summarizeMentionComparisons([attribute], cells);
  assert.deepEqual(comparison, { attributeLabel: "sealing", status: "compared", eligibleObjectCount: 2,
    minimumObjectMentionCount: 199, ambiguousObjectLabels: [], overlappingObjectLabels: [],
    leadingObjectLabels: ["Model A"], highestSharePct: 49.75 });

  const tied = analyzeMentionMatrix({ objects, attributes: [attribute], documents: [
    document(1, "Model A leak."), document(2, "Model B leak."),
  ] });
  assert.deepEqual(summarizeMentionComparisons([attribute], tied)[0].leadingObjectLabels, ["Model A", "Model B"]);
  const noHits = analyzeMentionMatrix({ objects, attributes: [attribute], documents: [
    document(1, "Model A is portable."), document(2, "Model B is portable."),
  ] });
  assert.equal(summarizeMentionComparisons([attribute], noHits)[0].status, "no_co_mentions");
  assert.equal(summarizeMentionComparisons([attribute], noHits)[0].highestSharePct, null);
  const oneObject = analyzeMentionMatrix({ objects, attributes: [attribute], documents: [document(1, "Model A leak.")] });
  assert.equal(summarizeMentionComparisons([attribute], oneObject)[0].status, "insufficient_objects");
  assert.deepEqual(summarizeMentionComparisons([attribute], oneObject)[0].leadingObjectLabels, []);
});

test("definitions reject empty or duplicate labels and deduplicate aliases", () => {
  assert.deepEqual(normalizeMentionDefinitions([{ label: " A ", aliases: ["Cup", "cup", " 杯 "] }]), [
    { label: "A", aliases: ["Cup", "杯"] },
  ]);
  assert.throws(() => normalizeMentionDefinitions([{ label: "  ", aliases: ["cup"] }]), /Invalid mention label/);
  assert.throws(() => normalizeMentionDefinitions([{ label: "A", aliases: [" "] }]), /Invalid mention alias/);
  assert.throws(() => normalizeMentionDefinitions([{ label: "A", aliases: ["x"] }, { label: "a", aliases: ["y"] }]), /unique/);
});

test("mention analysis also runs through the shared CPU worker", async (t) => {
  const cpu = createCpuExecutor();
  t.after(() => cpu.stop());
  const job: MentionAnalysisJob = { objects: [object], attributes: [attribute], identifyNeedExpressions: true, collectEvidenceIndex: true,
    documents: [document(1, "I want Model A leak fixed.")] };
  const result = await cpu.run({
    sourceEntry: "src/modules/research/mention-analysis.ts",
    compiledEntry: "dist/src/modules/research/mention-analysis.js",
    workerData: job, timeoutMs: 10_000,
  });
  assert.deepEqual(result, analyzeMentionMatrix(job));
});
