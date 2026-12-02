import { createHash, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { MonitorResearchDiscoveryRequest, MonitorResearchDiscoveryResponse, ResearchDiscoveryRequest, ResearchDiscoveryResponse } from "../../../packages/contracts/src/research";
import type { CpuExecutor } from "../../platform/cpu-executor";
import { fail } from "../../shared/errors";
import { transaction } from "../../storage/db";
import { analysisRequestHash, publishAnalysisResult, readAnalysisResult, readEvidenceBuckets } from "./analysis-result";
import type { DiscoveryAnalysisJob } from "./discovery-analysis";
import { evidenceRecords } from "./evidence-index";
import { materializeDiscoveryEvidence } from "./materialize-evidence";
import { describeResearchSample, loadResearchSample, RESEARCH_SAMPLE_BUDGET_MS, type ResearchSampleSource, type ResearchTextSample } from "./sample-snapshot";
import { DISCOVERY_TOKEN_LIMIT } from "./text-sample";

const METHOD = "en-zh-keyword-discovery-v1";
type DiscoveryResult = Pick<ResearchDiscoveryResponse, "recognizedTextCount" | "unrecognizedTextCount" | "tokenLimitReachedCount" | "keywords" | "phrases"> & { evidenceIndex?: string[] };
type DiscoveryResponse = Omit<MonitorResearchDiscoveryResponse, "monitorId">;

export async function runResearchDiscovery(
  pool: Pool, actor: Actor, projectId: string, input: ResearchDiscoveryRequest, cpuExecutor: CpuExecutor, signal?: AbortSignal,
): Promise<ResearchDiscoveryResponse> {
  return { projectId, ...await discover(pool, actor, projectId, input, cpuExecutor, signal) };
}

export async function runMonitorResearchDiscovery(
  pool: Pool, actor: Actor, monitorId: string, input: MonitorResearchDiscoveryRequest, cpuExecutor: CpuExecutor, signal?: AbortSignal,
): Promise<MonitorResearchDiscoveryResponse> {
  return { monitorId, ...await discover(pool, actor, { monitorId }, input, cpuExecutor, signal) };
}

async function discover(
  pool: Pool, actor: Actor, source: string, input: ResearchDiscoveryRequest, cpuExecutor: CpuExecutor, signal?: AbortSignal,
): Promise<Omit<ResearchDiscoveryResponse, "projectId">>;
async function discover(
  pool: Pool, actor: Actor, source: { monitorId: string }, input: MonitorResearchDiscoveryRequest, cpuExecutor: CpuExecutor, signal?: AbortSignal,
): Promise<Omit<MonitorResearchDiscoveryResponse, "monitorId">>;
async function discover(
  pool: Pool, actor: Actor, source: ResearchSampleSource,
  input: ResearchDiscoveryRequest | MonitorResearchDiscoveryRequest, cpuExecutor: CpuExecutor, signal?: AbortSignal,
): Promise<Omit<MonitorResearchDiscoveryResponse, "monitorId">> {
  const scope = input.scope ?? {};
  const selection = input.analysisMode ?? "sampled";
  const requestHash = analysisRequestHash({ scope, selection });
  if (input.evidence) {
    const page = input.evidence;
    return readAnalysisResult<DiscoveryResponse, DiscoveryResponse>(pool, actor, source, "discovery", page.resultId, page.expectedFingerprint, requestHash, signal,
      async (client, saved) => {
        const rows = page.kind === "keyword" ? saved.response.keywords : saved.response.phrases;
        const index = rows.findIndex((row) => ("term" in row ? row.term : row.phrase) === page.key);
        if (index < 0) fail(422, "Evidence must select a discovered keyword or phrase");
        const bucket = page.kind === "keyword" ? index : saved.response.keywords.length + index;
        const indexes = await readEvidenceBuckets(client, saved.id, [bucket]);
        const records = evidenceRecords(indexes.get(bucket) ?? Buffer.alloc(0), 4, page.offset, page.limit);
        const selected = rows[index];
        selected.evidence = await materializeDiscoveryEvidence(client, saved.dependencies, records);
        selected.evidenceTruncated = selected.contentCount > selected.evidence.length;
        saved.response.evidencePage = { kind: page.kind, key: page.key, offset: page.offset, limit: page.limit,
          hasMore: selected.contentCount > page.offset + page.limit };
        return saved.response;
      });
  }
  const started = Date.now();
  let snapshot: ResearchTextSample | undefined;
  const analyzed = await cpuExecutor.run<DiscoveryResult>(async () => {
    if (Date.now() - started >= RESEARCH_SAMPLE_BUDGET_MS) fail(503, "Research analysis timed out");
    snapshot = await transaction(pool, (client) => loadResearchSample(client, actor, source, scope, selection), signal);
    const remaining = RESEARCH_SAMPLE_BUDGET_MS - (Date.now() - started);
    if (remaining <= 1_000) fail(503, "Research analysis timed out");
    return {
      sourceEntry: "src/modules/research/discovery-analysis.ts",
      compiledEntry: "dist/src/modules/research/discovery-analysis.js",
      workerData: { documents: snapshot.documents, collectEvidenceIndex: true } satisfies DiscoveryAnalysisJob,
      timeoutMs: Math.min(12_000, remaining), memoryMb: 192,
    };
  }, signal);
  if (!snapshot) fail(503, "Research analysis did not load its input");
  const { evidenceIndex, ...result } = analyzed;
  if (!evidenceIndex) fail(503, "Research evidence index was not produced");
  if (Date.now() - started >= RESEARCH_SAMPLE_BUDGET_MS) fail(503, "Research analysis timed out");
  const segmentationEngine = `Intl.Segmenter/ICU ${process.versions.icu ?? "unknown"}`;
  const analysisFingerprint = createHash("sha256").update(JSON.stringify({
    method: METHOD, segmentationEngine, scope: snapshot.ctx.scope, scopeFingerprint: snapshot.scopeFingerprint,
    ...(selection === "all" ? { projection: "postgres_full_title_body_v1" } : {}),
    seed: snapshot.seed, strata: snapshot.strata,
    earliestSampleAt: snapshot.earliestSampleAt, latestSampleAt: snapshot.latestSampleAt,
    undatedSampleCount: snapshot.undatedSampleCount,
    documents: snapshot.documents.map(({ id, fingerprint }) => [id, fingerprint]),
  })).digest("hex");
  const sampling = describeResearchSample(snapshot);
  const status = !snapshot.totalInScope ? "empty_scope" : !sampling.sampledWithTextCount ? "no_text"
    : !result.recognizedTextCount ? "no_recognized_tokens" : "ready";

  const resultId = randomUUID();
  const expiresAt = new Date(Date.parse(snapshot.snapshotAt) + 60 * 60 * 1000).toISOString();
  const response: DiscoveryResponse = {
    resultId, expiresAt, dataVersion: snapshot.ctx.dataVersion, analysisFingerprint, snapshotAt: snapshot.snapshotAt,
    generatedAt: new Date().toISOString(), scope: snapshot.ctx.scope, statistics: snapshot.statistics, sampling, status,
    method: {
      version: METHOD,
      offsetUnit: "utf16_code_units_half_open",
      projection: selection === "all" ? "postgres_full_title_body_v1" : "postgres_left_title_512_body_4000_codepoints_v1",
      segmentationEngine,
      tokenLimitPerContent: DISCOVERY_TOKEN_LIMIT,
      notes: [
        "Automatic exploratory keywords and normalized adjacent token pairs, not entities, needs, sentiment, causes, or verified conclusions.",
        "The tokenizer primarily supports English and Chinese; other languages, names, inflections, and one-character CJK words can be missed or split. Counts include text without recognized tokens in the denominator.",
        "Stopword removal and inflection/stem normalization can combine forms and make phrase tokens non-adjacent in the original sentence. Evidence is the original sentence, not a literal phrase match.",
        "Only the first 240 recognized tokens per content are considered, title before body; a reached limit can hide later mentions. Projection and missing-text counts are reported separately.",
        "Document counts deduplicate canonical content and use participating nonempty projected texts as the denominator; platform shares use nonempty participating texts on that platform. Shares do not represent people or market prevalence.",
        "Author handles are platform-scoped and only explicit thread_root references count as threads; missing authors and roots remain unknown.",
        selection === "all"
          ? "All currently authorized scoped records are included, but the token limit still applies to each record; this is not complete text or upstream coverage."
          : "Sampling v2 round-robins platform/time/engagement strata of nonempty projected texts, up to 5,000 records and 16 MiB. Time tiers 1–3 are relative within each platform; tier 0 is undated. Stratum scopeCount counts eligible texts. This deterministic allocation is not proportional or representative.",
        "Statistics count the complete authorized stored scope independently of the text sample. Available text means a nonblank stored title or body; eligibleTextCount additionally requires nonblank analysis projections. Time distributions show the latest 366 nonempty UTC buckets, with omittedTimeBucketCount and unknown coverage for absent buckets.",
        "Evidence identifies an original sentence and can include words beyond the token limit; excerpts longer than 512 UTF-16 units are truncated at the start of the sentence and may not contain the matched term. Sentence and excerpt offsets and hash refer to the original projected field, not a translation or an edited version.",
      ],
    },
    ...result,
    evidencePage: null,
  };
  await publishAnalysisResult(pool, actor, source, "discovery", resultId, expiresAt, analysisFingerprint, requestHash, scope, snapshot, response, evidenceIndex, signal);
  if (Date.now() - started >= RESEARCH_SAMPLE_BUDGET_MS) fail(503, "Research analysis timed out");
  return response;
}
