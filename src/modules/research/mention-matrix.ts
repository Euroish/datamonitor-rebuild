import { createHash } from "node:crypto";
import type { Pool } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { MentionMatrixRequest, MentionMatrixResponse, MonitorMentionMatrixRequest, MonitorMentionMatrixResponse } from "../../../packages/contracts/src/research";
import type { CpuExecutor } from "../../platform/cpu-executor";
import { fail } from "../../shared/errors";
import { transaction } from "../../storage/db";
import { normalizeMentionDefinitions, summarizeMentionComparisons, type MentionAnalysisJob } from "./mention-analysis";
import { describeResearchSample, loadResearchSample, RESEARCH_SAMPLE_BUDGET_MS, validateResearchSample, type ResearchSampleSource, type ResearchTextSample } from "./sample-snapshot";

export async function runMentionMatrix(
  pool: Pool, actor: Actor, projectId: string, input: MentionMatrixRequest, cpuExecutor: CpuExecutor,
): Promise<MentionMatrixResponse> {
  return { projectId, ...await mentionMatrix(pool, actor, projectId, input, cpuExecutor) };
}

export async function runMonitorMentionMatrix(
  pool: Pool, actor: Actor, monitorId: string, input: MonitorMentionMatrixRequest, cpuExecutor: CpuExecutor,
): Promise<MonitorMentionMatrixResponse> {
  return { monitorId, ...await mentionMatrix(pool, actor, { monitorId }, input, cpuExecutor) };
}

async function mentionMatrix(
  pool: Pool, actor: Actor, source: string, input: MentionMatrixRequest, cpuExecutor: CpuExecutor,
): Promise<Omit<MentionMatrixResponse, "projectId">>;
async function mentionMatrix(
  pool: Pool, actor: Actor, source: { monitorId: string }, input: MonitorMentionMatrixRequest, cpuExecutor: CpuExecutor,
): Promise<Omit<MonitorMentionMatrixResponse, "monitorId">>;
async function mentionMatrix(
  pool: Pool, actor: Actor, source: ResearchSampleSource,
  input: MentionMatrixRequest | MonitorMentionMatrixRequest, cpuExecutor: CpuExecutor,
): Promise<Omit<MonitorMentionMatrixResponse, "monitorId">> {
  const scope = input.scope ?? {};
  const selection = input.analysisMode ?? "sampled";
  const objects = normalizeMentionDefinitions(input.objects);
  const attributes = normalizeMentionDefinitions(input.attributes);
  const evidencePage = input.evidence ? {
    objectIndex: objects.findIndex((object) => object.label === input.evidence!.objectLabel.trim()),
    attributeIndex: attributes.findIndex((attribute) => attribute.label === input.evidence!.attributeLabel.trim()),
    offset: input.evidence.offset,
    limit: input.evidence.limit,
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
  const started = Date.now();
  let snapshot: ResearchTextSample | undefined;
  const cells = await cpuExecutor.run<MentionMatrixResponse["cells"]>(async () => {
    if (Date.now() - started >= RESEARCH_SAMPLE_BUDGET_MS) fail(503, "Research analysis timed out");
    snapshot = await transaction(pool, (client) => loadResearchSample(client, actor, source, scope, selection));
    const remaining = RESEARCH_SAMPLE_BUDGET_MS - (Date.now() - started);
    if (remaining <= 1_000) fail(503, "Research analysis timed out");
    return {
      sourceEntry: "src/modules/research/mention-analysis.ts",
      compiledEntry: "dist/src/modules/research/mention-analysis.js",
      workerData: { objects, attributes, documents: snapshot.documents, evidencePage, reviewEntries } satisfies MentionAnalysisJob,
      timeoutMs: Math.min(12_000, remaining),
      memoryMb: 192,
    };
  });
  if (!snapshot) fail(503, "Research analysis did not load its input");
  if (typeof source === "string" && snapshot.ctx.scope.timeBasis === "published_at_or_first_seen") fail(422, "Unsupported project time basis");
  const finished = snapshot;
  await transaction(pool, (client) => validateResearchSample(client, actor, source, scope, finished));
  if (Date.now() - started >= RESEARCH_SAMPLE_BUDGET_MS) fail(503, "Research analysis timed out");
  const segmentationEngine = `Intl.Segmenter/ICU ${process.versions.icu ?? "unknown"}`;
  const analysisFingerprint = createHash("sha256").update(JSON.stringify({
    method: "literal-sentence-cooccurrence-v2", segmentationEngine, scope: snapshot.ctx.scope, scopeFingerprint: snapshot.scopeFingerprint,
    ...(selection === "all" ? { projection: "postgres_full_title_body_v1" } : {}),
    objects, attributes, seed: snapshot.seed, strata: snapshot.strata,
    earliestSampleAt: snapshot.earliestSampleAt, latestSampleAt: snapshot.latestSampleAt,
    undatedSampleCount: snapshot.undatedSampleCount,
    documents: snapshot.documents.map(({ id, fingerprint: hash }) => [id, hash]),
  })).digest("hex");
  if ((input.evidence && input.evidence.expectedFingerprint !== analysisFingerprint) ||
      (input.review && input.review.expectedFingerprint !== analysisFingerprint)) {
    fail(409, "Research input changed since the evidence request; rerun the matrix");
  }
  const reviewedCount = cells.reduce((total, cell) => total + (cell.review?.evidence.length ?? 0), 0);
  if (reviewEntries && reviewedCount !== reviewEntries.length) fail(422, "Review evidence does not match this analysis");
  const reviewFingerprint = reviewEntries && createHash("sha256").update(JSON.stringify({
    analysisFingerprint, reviewer: actor.userId, claim,
    entries: reviewEntries.map(({ objectIndex, attributeIndex, verdict, reference }) => JSON.stringify([
      objectIndex, attributeIndex, verdict, reference.contentId, reference.field, reference.projectionSha256,
      reference.objectStart, reference.objectEnd, reference.attributeStart, reference.attributeEnd,
    ])).sort(),
  })).digest("hex");

  return {
    dataVersion: snapshot.ctx.dataVersion,
    analysisFingerprint,
    snapshotAt: snapshot.snapshotAt,
    generatedAt: new Date().toISOString(),
    scope: snapshot.ctx.scope,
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
          : "Time tier 0 means undated; other time and engagement tiers are relative within each platform. Sampling is deterministic, not random or representative.",
        "Evidence offsets and hashes address the original projected field, not a translation or the current edited version. The default is four excerpts per cell; a selected cell can be paged.",
        "Review verdicts and the claim are supplied by the requesting user, not verified conclusions. Unreviewed counts cover candidate content-cell pairs, not all relevant evidence; reviews are not persisted.",
        "The read is a snapshot, not a frozen corpus; changed inputs may prevent exact reproduction even when the sampling seed is unchanged.",
      ],
    },
    objects, attributes,
    review: reviewEntries && claim && reviewFingerprint ? {
      claim, method: "user_provided_assessments", reviewFingerprint, reviewedCount,
      unreviewedCandidateCount: cells.reduce((total, cell) => total + (cell.review?.unreviewed ?? 0), 0),
    } : null,
    evidencePage: evidencePage ? {
      objectLabel: objects[evidencePage.objectIndex].label,
      attributeLabel: attributes[evidencePage.attributeIndex].label,
      offset: evidencePage.offset,
      limit: evidencePage.limit,
      hasMore: cells[evidencePage.objectIndex * attributes.length + evidencePage.attributeIndex].contentCount > evidencePage.offset + evidencePage.limit,
    } : null,
    sampling: describeResearchSample(snapshot),
    comparisons: summarizeMentionComparisons(attributes, cells),
    cells,
  };
}
