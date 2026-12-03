import { createHash, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { MentionMatrixRequest, MentionMatrixResponse, MonitorMentionMatrixRequest, MonitorMentionMatrixResponse } from "../../../packages/contracts/src/research";
import type { CpuExecutor } from "../../platform/cpu-executor";
import { fail } from "../../shared/errors";
import { transaction } from "../../storage/db";
import { analysisRequestHash, publishAnalysisResult, readAnalysisResult, readEvidenceBuckets } from "./analysis-result";
import { evidenceForDocument, evidenceRecords } from "./evidence-index";
import { materializeMentionEvidence } from "./materialize-evidence";
import { normalizeMentionDefinitions, summarizeMentionComparisons, type MentionAnalysisJob } from "./mention-analysis";
import { NEED_EXPRESSION_METHOD } from "./need-expressions";
import { describeResearchSample, loadResearchSample, RESEARCH_SAMPLE_BUDGET_MS, type ResearchSampleSource, type ResearchTextSample } from "./sample-snapshot";

type MatrixResponse = Omit<MonitorMentionMatrixResponse, "monitorId">;

export async function runMentionMatrix(
  pool: Pool, actor: Actor, projectId: string, input: MentionMatrixRequest, cpuExecutor: CpuExecutor, signal?: AbortSignal,
): Promise<MentionMatrixResponse> {
  return { projectId, ...await mentionMatrix(pool, actor, projectId, input, cpuExecutor, signal) };
}

export async function runMonitorMentionMatrix(
  pool: Pool, actor: Actor, monitorId: string, input: MonitorMentionMatrixRequest, cpuExecutor: CpuExecutor, signal?: AbortSignal,
): Promise<MonitorMentionMatrixResponse> {
  return { monitorId, ...await mentionMatrix(pool, actor, { monitorId }, input, cpuExecutor, signal) };
}

async function mentionMatrix(
  pool: Pool, actor: Actor, source: string, input: MentionMatrixRequest, cpuExecutor: CpuExecutor, signal?: AbortSignal,
): Promise<Omit<MentionMatrixResponse, "projectId">>;
async function mentionMatrix(
  pool: Pool, actor: Actor, source: { monitorId: string }, input: MonitorMentionMatrixRequest, cpuExecutor: CpuExecutor, signal?: AbortSignal,
): Promise<Omit<MonitorMentionMatrixResponse, "monitorId">>;
async function mentionMatrix(
  pool: Pool, actor: Actor, source: ResearchSampleSource,
  input: MentionMatrixRequest | MonitorMentionMatrixRequest, cpuExecutor: CpuExecutor, signal?: AbortSignal,
): Promise<Omit<MonitorMentionMatrixResponse, "monitorId">> {
  const scope = input.scope ?? {};
  const selection = input.analysisMode ?? "sampled";
  const identifyNeedExpressions = input.identifyNeedExpressions === true;
  if (input.evidence?.needExpressionsOnly && !identifyNeedExpressions) fail(422, "Need expression evidence requires need expression analysis");
  const objects = normalizeMentionDefinitions(input.objects);
  const attributes = normalizeMentionDefinitions(input.attributes);
  const evidencePage = input.evidence ? {
    objectIndex: objects.findIndex((object) => object.label === input.evidence!.objectLabel.trim()),
    attributeIndex: attributes.findIndex((attribute) => attribute.label === input.evidence!.attributeLabel.trim()),
    offset: input.evidence.offset,
    limit: input.evidence.limit,
    needExpressionsOnly: input.evidence.needExpressionsOnly === true,
  } : undefined;
  if (evidencePage && (evidencePage.objectIndex < 0 || evidencePage.attributeIndex < 0)) {
    fail(422, "Evidence labels must select an object and attribute in the request");
  }
  const claim = input.review?.claim.trim();
  if (input.review && (!claim || /[\u0000-\u001f\u007f]/u.test(claim))) fail(422, "Invalid review claim");
  const reviewKeys = new Set<string>();
  const reviewEntries = input.review?.entries.map(({ objectLabel, attributeLabel, verdict, reference }) => {
    const objectIndex = objects.findIndex((object) => object.label === objectLabel.trim());
    const attributeIndex = attributes.findIndex((attribute) => attribute.label === attributeLabel.trim());
    if (objectIndex < 0 || attributeIndex < 0) fail(422, "Review labels must select an object and attribute in the request");
    const normalizedReference = { ...reference, contentId: reference.contentId.toLowerCase() };
    const key = `${normalizedReference.contentId}:${objectIndex}:${attributeIndex}`;
    if (reviewKeys.has(key)) fail(422, "Review entries must be unique per content and candidate");
    reviewKeys.add(key);
    return { objectIndex, attributeIndex, verdict, reference: normalizedReference };
  });
  const requestHash = analysisRequestHash({ scope, selection, objects, attributes,
    ...(identifyNeedExpressions ? { needExpressionMethod: NEED_EXPRESSION_METHOD } : {}) });
  const expectedFingerprint = input.evidence?.expectedFingerprint ?? input.review?.expectedFingerprint;
  const expectedResultId = input.evidence?.resultId ?? input.review?.resultId;
  if (input.evidence && input.review && (input.evidence.expectedFingerprint !== input.review.expectedFingerprint ||
      input.evidence.resultId !== input.review.resultId)) {
    fail(409, "Evidence and review must refer to the same research result");
  }
  if (expectedFingerprint && expectedResultId) {
    return readAnalysisResult<MatrixResponse, MatrixResponse>(pool, actor, source, "mention_matrix", expectedResultId, expectedFingerprint, requestHash, signal,
      async (client, saved) => {
        const cellCount = objects.length * attributes.length;
        const pageCell = evidencePage && evidencePage.objectIndex * attributes.length + evidencePage.attributeIndex;
        const pageBucket = pageCell === undefined ? undefined : pageCell + (evidencePage?.needExpressionsOnly ? cellCount : 0);
        const reviewBuckets = reviewEntries?.map((entry) => entry.objectIndex * attributes.length + entry.attributeIndex) ?? [];
        const buckets = await readEvidenceBuckets(client, saved.id, [
          ...reviewBuckets, ...(identifyNeedExpressions ? reviewBuckets.map((bucket) => cellCount + bucket) : []),
          ...(pageBucket === undefined ? [] : [pageBucket]),
        ]);
        const pageRecords = evidencePage && pageBucket !== undefined
          ? evidenceRecords(buckets.get(pageBucket) ?? Buffer.alloc(0), 9, evidencePage.offset, evidencePage.limit) : [];
        const documentIndexes = new Map(saved.dependencies.documents.map((document, index) => [document.id, index]));
        const reviewRecords = reviewEntries?.map((entry, index) => {
          const bucket = reviewBuckets[index];
          const documentIndex = documentIndexes.get(entry.reference.contentId);
          const candidates = identifyNeedExpressions ? [cellCount + bucket, bucket] : [bucket];
          for (const candidate of candidates) {
            const record = evidenceForDocument(buckets.get(candidate) ?? Buffer.alloc(0), 9, documentIndex);
            if (record && record[1] === (entry.reference.field === "title" ? 0 : 1) &&
                record[4] === entry.reference.objectStart && record[5] === entry.reference.objectEnd &&
                record[6] === entry.reference.attributeStart && record[7] === entry.reference.attributeEnd) {
              return { record, needExpression: candidate !== bucket };
            }
          }
          fail(422, "Review evidence does not match this analysis");
        }) ?? [];
        const materialized = await materializeMentionEvidence(client, saved.dependencies,
          [...pageRecords, ...reviewRecords.map(({ record }) => record)],
          [...pageRecords.map(() => evidencePage?.needExpressionsOnly === true), ...reviewRecords.map(({ needExpression }) => needExpression)]);
        if (evidencePage && pageCell !== undefined) {
          const cell = saved.response.cells[pageCell];
          const target = evidencePage.needExpressionsOnly ? cell.needExpressionCandidates : cell;
          if (!target) fail(409, "Research need expression result is unavailable; run the analysis again");
          target.evidence = materialized.slice(0, pageRecords.length);
          target.evidenceTruncated = target.contentCount > target.evidence.length;
          saved.response.evidencePage = { objectLabel: objects[evidencePage.objectIndex].label,
            attributeLabel: attributes[evidencePage.attributeIndex].label, offset: evidencePage.offset, limit: evidencePage.limit,
            ...(evidencePage.needExpressionsOnly ? { needExpressionsOnly: true } : {}),
            hasMore: target.contentCount > evidencePage.offset + evidencePage.limit };
        }
        if (reviewEntries && claim) {
          for (const cell of saved.response.cells) {
            cell.review = { supports: 0, contradicts: 0, uncertain: 0, irrelevant: 0, unreviewed: cell.contentCount, evidence: [] };
          }
          for (const [index, entry] of reviewEntries.entries()) {
            const evidence = materialized[pageRecords.length + index];
            if (evidence.projectionSha256 !== entry.reference.projectionSha256) fail(422, "Review evidence does not match this analysis");
            const review = saved.response.cells[reviewBuckets[index]].review!;
            review[entry.verdict]++;
            review.unreviewed--;
            review.evidence.push({ verdict: entry.verdict, evidence });
          }
          const reviewFingerprint = createHash("sha256").update(JSON.stringify({
            resultId: expectedResultId, analysisFingerprint: expectedFingerprint, reviewer: actor.userId, claim,
            entries: reviewEntries.map(({ objectIndex, attributeIndex, verdict, reference }) => JSON.stringify([
              objectIndex, attributeIndex, verdict, reference.contentId, reference.field, reference.projectionSha256,
              reference.objectStart, reference.objectEnd, reference.attributeStart, reference.attributeEnd,
            ])).sort(),
          })).digest("hex");
          saved.response.review = { claim, method: "user_provided_assessments", reviewFingerprint,
            reviewedCount: reviewEntries.length,
            unreviewedCandidateCount: saved.response.cells.reduce((total, cell) => total + (cell.review?.unreviewed ?? 0), 0) };
        }
        return saved.response;
      });
  }
  const started = Date.now();
  let snapshot: ResearchTextSample | undefined;
  const cells = await cpuExecutor.run<MentionMatrixResponse["cells"] & { evidenceIndex?: string[] }>(async () => {
    if (Date.now() - started >= RESEARCH_SAMPLE_BUDGET_MS) fail(503, "Research analysis timed out");
    snapshot = await transaction(pool, (client) => loadResearchSample(client, actor, source, scope, selection), signal);
    const remaining = RESEARCH_SAMPLE_BUDGET_MS - (Date.now() - started);
    if (remaining <= 1_000) fail(503, "Research analysis timed out");
    return {
      sourceEntry: "src/modules/research/mention-analysis.ts",
      compiledEntry: "dist/src/modules/research/mention-analysis.js",
      workerData: { objects, attributes, documents: snapshot.documents, collectEvidenceIndex: true, identifyNeedExpressions } satisfies MentionAnalysisJob,
      timeoutMs: Math.min(12_000, remaining),
      memoryMb: 192,
    };
  }, signal);
  if (!snapshot) fail(503, "Research analysis did not load its input");
  if (typeof source === "string" && snapshot.ctx.scope.timeBasis === "published_at_or_first_seen") fail(422, "Unsupported project time basis");
  const evidenceIndex = cells.evidenceIndex;
  if (!evidenceIndex) fail(503, "Research evidence index was not produced");
  delete cells.evidenceIndex;
  if (Date.now() - started >= RESEARCH_SAMPLE_BUDGET_MS) fail(503, "Research analysis timed out");
  const segmentationEngine = `Intl.Segmenter/ICU ${process.versions.icu ?? "unknown"}`;
  const analysisFingerprint = createHash("sha256").update(JSON.stringify({
    method: "literal-sentence-cooccurrence-v2", segmentationEngine, scope: snapshot.ctx.scope, scopeFingerprint: snapshot.scopeFingerprint,
    ...(selection === "all" ? { projection: "postgres_full_title_body_v1" } : {}),
    objects, attributes, ...(identifyNeedExpressions ? { needExpressionMethod: NEED_EXPRESSION_METHOD } : {}),
    seed: snapshot.seed, strata: snapshot.strata,
    earliestSampleAt: snapshot.earliestSampleAt, latestSampleAt: snapshot.latestSampleAt,
    undatedSampleCount: snapshot.undatedSampleCount,
    documents: snapshot.documents.map(({ id, fingerprint: hash }) => [id, hash]),
  })).digest("hex");
  const resultId = randomUUID();
  const expiresAt = new Date(Date.parse(snapshot.snapshotAt) + 60 * 60 * 1000).toISOString();
  const response: MatrixResponse = {
    resultId, expiresAt, dataVersion: snapshot.ctx.dataVersion,
    analysisFingerprint,
    snapshotAt: snapshot.snapshotAt,
    generatedAt: new Date().toISOString(),
    scope: snapshot.ctx.scope,
    statistics: snapshot.statistics,
    method: {
      version: "literal-sentence-cooccurrence-v2",
      offsetUnit: "utf16_code_units_half_open",
      projection: selection === "all" ? "postgres_full_title_body_v1" : "postgres_left_title_512_body_4000_codepoints_v1",
      segmentationEngine,
      notes: [
        "Candidate co-mentions only: non-overlapping literal aliases in one sentence within 400 UTF-16 units; not verified sentiment, claims, product performance, or needs.",
        "ASCII word boundaries are enforced; aliases in other scripts can match within words. Ambiguous aliases are marked, not resolved.",
        "Sample shares use sampled canonical contents with nonempty title or body projections. Object shares use contents mentioning that object anywhere in those projections; only same-sentence nearby co-mentions are numerators.",
        "Comparisons rank exact literal co-mention fractions, although displayed percentages are rounded to two decimals. They do not establish product quality, statistical significance, people, or market prevalence. Objects can overlap; detected shared aliases suppress leaders but other ambiguity can remain.",
        "Sensitivity removes one largest known author or explicit thread from both object denominator and co-mention numerator; ties give the full range. Unknown identities stay in the remaining sample.",
        "Handles are platform-scoped; only explicit thread_root references count as threads. Missing identities and roots remain unknown.",
        selection === "all"
          ? "All currently authorized scoped records and their stored title/body participate; this does not establish complete upstream or platform coverage."
          : "Sampling v2 round-robins platform/time/engagement strata of nonempty projected texts, up to 5,000 records and 16 MiB. Time tier 0 means undated; other tiers are relative within each platform. Stratum scopeCount counts eligible texts. This allocation is not proportional or representative.",
        "Statistics cover the complete authorized stored scope, not the sample. Available text means nonblank stored title/body; eligibleTextCount requires nonblank projections. Time distributions show the latest 366 nonempty UTC buckets and report omittedTimeBucketCount; absent buckets have unknown coverage.",
        "Evidence offsets and hashes address the original projected field, not a translation or the current edited version. The default is four excerpts per cell; a selected cell can be paged.",
        "Review verdicts and the claim are supplied by the requesting user, not verified conclusions. Unreviewed counts cover candidate content-cell pairs, not all relevant evidence; reviews are not persisted.",
        "The read is a snapshot, not a frozen corpus; changed inputs may prevent exact reproduction even when the sampling seed is unchanged.",
      ],
    },
    objects, attributes,
    ...(identifyNeedExpressions ? { needExpressionMethod: {
      version: NEED_EXPRESSION_METHOD,
      notes: [
        "English and Chinese literal first-person desire or difficulty cues in the same sentence as an object and attribute, with all three spans within 400 UTF-16 units. Each content is counted once per cell.",
        "Candidates are not verified needs, sentiment, product judgments, or independent people. Negation, quotation, hypothetical language, and other speakers remain for human review; many expressions and languages are not recognized.",
        "Candidate shares use nonempty sampled text projections, not all stored records or a representative population. Field truncation, sampling, ambiguous aliases, and missing author or thread identities remain visible.",
        "Candidate evidence is independently paged from this result and can be manually reviewed alongside other co-mentions; an absence of cues is not evidence of no need.",
      ],
    } } : {}),
    review: null,
    evidencePage: null,
    sampling: describeResearchSample(snapshot),
    comparisons: summarizeMentionComparisons(attributes, cells),
    cells,
  };
  await publishAnalysisResult(pool, actor, source, "mention_matrix", resultId, expiresAt, analysisFingerprint, requestHash, scope, snapshot, response, evidenceIndex, signal);
  if (Date.now() - started >= RESEARCH_SAMPLE_BUDGET_MS) fail(503, "Research analysis timed out");
  return response;
}
