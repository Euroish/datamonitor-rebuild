import { createHash } from "node:crypto";
import type { Pool } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { MonitorResearchDiscoveryRequest, MonitorResearchDiscoveryResponse, ResearchDiscoveryRequest, ResearchDiscoveryResponse } from "../../../packages/contracts/src/research";
import type { CpuExecutor } from "../../platform/cpu-executor";
import { fail } from "../../shared/errors";
import { transaction } from "../../storage/db";
import type { DiscoveryAnalysisJob } from "./discovery-analysis";
import { describeResearchSample, loadResearchSample, RESEARCH_SAMPLE_BUDGET_MS, validateResearchSample, type ResearchSampleSource, type ResearchTextSample } from "./sample-snapshot";
import { DISCOVERY_TOKEN_LIMIT } from "./text-sample";

const METHOD = "en-zh-keyword-discovery-v1";
type DiscoveryResult = Pick<ResearchDiscoveryResponse, "recognizedTextCount" | "unrecognizedTextCount" | "tokenLimitReachedCount" | "keywords" | "phrases">;

export async function runResearchDiscovery(
  pool: Pool, actor: Actor, projectId: string, input: ResearchDiscoveryRequest, cpuExecutor: CpuExecutor,
): Promise<ResearchDiscoveryResponse> {
  return { projectId, ...await discover(pool, actor, projectId, input, cpuExecutor) };
}

export async function runMonitorResearchDiscovery(
  pool: Pool, actor: Actor, monitorId: string, input: MonitorResearchDiscoveryRequest, cpuExecutor: CpuExecutor,
): Promise<MonitorResearchDiscoveryResponse> {
  return { monitorId, ...await discover(pool, actor, { monitorId }, input, cpuExecutor) };
}

async function discover(
  pool: Pool, actor: Actor, source: string, input: ResearchDiscoveryRequest, cpuExecutor: CpuExecutor,
): Promise<Omit<ResearchDiscoveryResponse, "projectId">>;
async function discover(
  pool: Pool, actor: Actor, source: { monitorId: string }, input: MonitorResearchDiscoveryRequest, cpuExecutor: CpuExecutor,
): Promise<Omit<MonitorResearchDiscoveryResponse, "monitorId">>;
async function discover(
  pool: Pool, actor: Actor, source: ResearchSampleSource,
  input: ResearchDiscoveryRequest | MonitorResearchDiscoveryRequest, cpuExecutor: CpuExecutor,
): Promise<Omit<MonitorResearchDiscoveryResponse, "monitorId">> {
  const scope = input.scope ?? {};
  const selection = input.analysisMode ?? "sampled";
  const started = Date.now();
  let snapshot: ResearchTextSample | undefined;
  const result = await cpuExecutor.run<DiscoveryResult>(async () => {
    if (Date.now() - started >= RESEARCH_SAMPLE_BUDGET_MS) fail(503, "Research analysis timed out");
    snapshot = await transaction(pool, (client) => loadResearchSample(client, actor, source, scope, selection));
    const remaining = RESEARCH_SAMPLE_BUDGET_MS - (Date.now() - started);
    if (remaining <= 1_000) fail(503, "Research analysis timed out");
    return {
      sourceEntry: "src/modules/research/discovery-analysis.ts",
      compiledEntry: "dist/src/modules/research/discovery-analysis.js",
      workerData: { documents: snapshot.documents, evidence: input.evidence } satisfies DiscoveryAnalysisJob,
      timeoutMs: Math.min(12_000, remaining), memoryMb: 192,
    };
  });
  if (!snapshot) fail(503, "Research analysis did not load its input");
  const finished = snapshot;
  await transaction(pool, (client) => validateResearchSample(client, actor, source, scope, finished));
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
  if (input.evidence && input.evidence.expectedFingerprint !== analysisFingerprint) {
    fail(409, "Research input changed since the evidence request; rerun discovery");
  }
  const selected = input.evidence && (input.evidence.kind === "keyword"
    ? result.keywords.find((row) => row.term === input.evidence!.key)
    : result.phrases.find((row) => row.phrase === input.evidence!.key));
  if (input.evidence && !selected) fail(422, "Evidence must select a discovered keyword or phrase");
  const sampling = describeResearchSample(snapshot);
  const status = !sampling.sampledCount ? "empty_scope" : !sampling.sampledWithTextCount ? "no_text"
    : !result.recognizedTextCount ? "no_recognized_tokens" : "ready";

  return {
    dataVersion: snapshot.ctx.dataVersion, analysisFingerprint, snapshotAt: snapshot.snapshotAt,
    generatedAt: new Date().toISOString(), scope: snapshot.ctx.scope, sampling, status,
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
          : "Sampling is deterministic and stratified, not random or representative.",
        "Evidence is an original sentence and can include words beyond the token limit; its offsets and hash refer to the original projected field, not a translation or an edited version.",
      ],
    },
    ...result,
    evidencePage: input.evidence && selected ? {
      kind: input.evidence.kind, key: input.evidence.key, offset: input.evidence.offset, limit: input.evidence.limit,
      hasMore: selected.contentCount > input.evidence.offset + input.evidence.limit,
    } : null,
  };
}
