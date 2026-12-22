import type { AnalyticsModule, ModuleId } from "../../../packages/contracts/src/analytics";
import type { DeepResearchDocument, TextReference } from "../../../packages/contracts/src/research-findings";
import { scoreBilingualSentiment } from "../../shared/text/sentiment";
import { inferCorpusLang, runSentimentAnalysisTask, runTopicDiscoveryTask, SENTIMENT_ALGO_VERSION, TOPIC_ALGO_VERSION } from "./algorithms";
import { runComparisonMatrixModule } from "./comparison-matrix";
import { analyzeDeepDiscovery } from "./findings-analysis";
import { analyzePainPoints, PAIN_METHOD } from "./pain-analysis";
import { bucketStepMs, buildSentimentOscillatorAndEmotions, evaluateTargetStances } from "./sentiment-stance";
import { analyzeXPropagation } from "./x-propagation";
import { documentReference, type AnalyticsDocument } from "./analytics-text";
export { documentReference, type AnalyticsDocument } from "./analytics-text";

export const MODULE_ORDER: ModuleId[] = ["trends", "facets", "topics", "sentiment", "pain_points", "comparison", "evidence"];
export const MODULE_METHODS: Record<ModuleId, string> = {
  trends: "sql-count-mad-v2",
  facets: "sql-facets-v1",
  topics: `${TOPIC_ALGO_VERSION}-fulltext-v4`,
  sentiment: `${SENTIMENT_ALGO_VERSION}-clause-stance-v3`,
  pain_points: PAIN_METHOD,
  comparison: "polarity-matrix-v3",
  evidence: "utf16-projection-v2",
};

export type CompactEvidenceEntry = number | [number, 0 | 1, number, number];
export type ModuleOutput = {
  data: Record<string, unknown>;
  nodes: Record<string, TextReference[]>;
  compactNodes?: Record<string, CompactEvidenceEntry[]>;
  assignments?: Array<{ contentId: string; sentimentLabel?: string; sentimentScore?: number; topicIndex?: number | null; topicScore?: number | null }>;
};

const MEASURED_CUE_RE = /\b(?:tested|measured|benchmark(?:ed|s)?|reproduc(?:ed|ible)|experiment|after\s+\d+\s+(?:days?|weeks?|months?|years?)|\d+\s*(?:ms|fps|gb|mb|oz|ml|hours?))\b|实测|复现|测试|跑分|用了.{0,6}(?:天|周|个月|年)|数据对比/iu;

export async function runCpuJob(job: {
  module: AnalyticsModule;
  documents: AnalyticsDocument[];
  exact?: Record<string, unknown>;
  propagationMode?: "all" | "original_and_quotes" | "independent_only";
  seedTerms?: string[];
  compactNodes?: boolean;
}): Promise<ModuleOutput> {
  const { module, documents, compactNodes } = job;
  const documentById = new Map(documents.map((d) => [d.id, d]));
  const ordinalById = new Map(documents.map((d, idx) => [d.id, idx]));
  const nodes: Record<string, TextReference[]> = compactNodes ? {} : { scope: documents.map((d) => documentReference(d)) };
  const cNodes: Record<string, CompactEvidenceEntry[]> | undefined = compactNodes ? { scope: documents.map((_, idx) => idx) } : undefined;

  const pushDocRef = (key: string, doc: AnalyticsDocument) => {
    if (cNodes) { const ord = ordinalById.get(doc.id); if (ord !== undefined) (cNodes[key] ??= []).push(ord); }
    else (nodes[key] ??= []).push(documentReference(doc));
  };
  const setSpanRefs = (key: string, refs: TextReference[]) => {
    if (cNodes) cNodes[key] = refs.map((r): CompactEvidenceEntry | null => { const ord = ordinalById.get(r.contentId); return ord === undefined ? null : [ord, r.field === "title" ? 0 : 1, r.start, r.end]; }).filter((x): x is CompactEvidenceEntry => x !== null);
    else nodes[key] = refs;
  };
  const finalize = (data: Record<string, unknown>, assignments?: ModuleOutput["assignments"]): ModuleOutput => {
    if (cNodes) {
      const emptyNodes: Record<string, TextReference[]> = {};
      for (const k of Object.keys(cNodes)) emptyNodes[k] = [];
      return { data, nodes: emptyNodes, compactNodes: cNodes, ...(assignments ? { assignments } : {}) };
    }
    return { data, nodes, ...(assignments ? { assignments } : {}) };
  };

  const xProp = analyzeXPropagation(documents, job.propagationMode ?? "original_and_quotes");
  const propExtra = xProp.summary ? { xPropagation: xProp.summary } : {};
  const l3Docs = module.id === "topics" || module.id === "sentiment" ? xProp.units.map((u) => ({
    id: u.anchor.id, platform: u.anchor.platform, title: u.anchor.title, text: u.combinedText,
    bucket: u.anchor.ts?.slice(0, 10) ?? null, targetKeys: u.anchor.community ? [{ key: u.anchor.community, label: u.anchor.community }] : [],
    engagementScore: u.anchor.engagement, nativeScore: u.anchor.score ?? u.anchor.likes ?? null, author: u.anchor.author,
  })) : [];
  const preferZh = inferCorpusLang(l3Docs) === "zh";

  if (module.id === "topics") {
    const result = await runTopicDiscoveryTask(l3Docs, { ...module.parameters, seedTerms: job.seedTerms, lang: preferZh ? "zh" : "en", maxTokensPerDoc: 800 });
    for (const topic of result.summary.topics) {
      const key = `topic:${topic.topicIndex}`;
      if (cNodes) cNodes[key] = []; else nodes[key] = [];
      for (const item of result.items) if (item.topicIndex === topic.topicIndex) pushDocRef(key, documentById.get(item.contentId)!);
    }
    const trend = new Map<string, number>();
    for (const item of result.items) {
      const doc = documentById.get(item.contentId)!;
      if (doc.ts && item.topicIndex !== null) { const key = `${doc.ts.slice(0, 10)}:${item.topicIndex}`; trend.set(key, (trend.get(key) ?? 0) + 1); }
    }
    return finalize({ ...result.summary, autoSelectedK: result.summary.solver?.autoSelectedK ? result.summary.numTopics : null, npmiCoherence: result.summary.solver?.coherenceNpmi ?? null, lowConfidenceUnassignedCount: result.summary.solver?.lowConfidenceUnassignedCount ?? 0, fitPopulation: l3Docs.length, assignedPopulation: l3Docs.length - result.summary.unassignedCount, timeSeries: [...trend].map(([key, count]) => ({ bucket: key.slice(0, 10), topicIndex: Number(key.slice(11)), count })), ...propExtra }, result.items);
  }

  if (module.id === "sentiment") {
    const selectedUnits = xProp.units.filter((u) => !module.parameters.languages || module.parameters.languages.includes(u.anchor.language ?? "unknown"));
    const selectedIds = new Set(selectedUnits.map((u) => u.anchor.id));
    const result = await runSentimentAnalysisTask(l3Docs.filter((d) => selectedIds.has(d.id)), { lang: preferZh ? "zh" : "en" });
    for (const label of ["positive", "negative", "neutral", "unclassified"] as const) {
      const key = `sentiment:${label}`;
      if (cNodes) cNodes[key] = []; else nodes[key] = [];
      for (const i of result.items) if (i.sentimentLabel === label) pushDocRef(key, documentById.get(i.contentId)!);
    }
    const stanceOut = evaluateTargetStances(selectedUnits.flatMap((u) => u.members), {
      stanceTargets: module.parameters.stanceTargets, autoDiscoverTargets: module.parameters.autoDiscoverTargets, maxAutoTargets: module.parameters.maxAutoTargets, preferZh,
    });
    for (const [k, refs] of Object.entries(stanceOut.nodes)) setSpanRefs(k, refs);
    const osc = buildSentimentOscillatorAndEmotions(result.items, documentById, bucketStepMs(module.parameters.bucket));
    return finalize({ ...result.summary, ...job.exact, trend: osc.trend, oscillator: osc.oscillator, emotions: osc.emotions, stance: stanceOut.stance, filteredPopulation: documents.length, eligibleLanguageCount: selectedUnits.length, ...propExtra }, result.items);
  }
  if (module.id === "pain_points") {
    const activeDocs = xProp.units.flatMap((u) => u.members);
    const deep: DeepResearchDocument[] = activeDocs.map((d) => ({
      id: d.id, platform: d.platform, title: d.title, body_text: d.body, author_handle: d.author,
      community: d.community, kind: d.kind, publishedAt: d.publishedAt, firstSeenAt: d.firstSeenAt, timestamp: d.ts, url: d.url,
      metrics: { score: d.score, comments: d.comments, likes: d.likes, bookmarks: null, upvoteRatio: null },
      accountCreatedAt: null, context: { post: null, parent: null, contextMissing: d.kind === "comment" }, observations: [],
    }));
    const result = analyzeDeepDiscovery({ documents: deep, windows: { from: null, to: null, splitAt: null, platforms: [] }, totalScopedCount: activeDocs.length, snapshotAt: "frozen", dataVersion: "frozen", truncatedByByteBudget: false });
    const p = module.parameters, pain = analyzePainPoints(activeDocs, p);
    const buckets = result.summary.needs.buckets.filter((b) => !p.intents || p.intents.includes(b.bucket));
    for (const [k, refs] of Object.entries(pain.nodes)) setSpanRefs(k, refs);
    for (const bucket of buckets) {
      setSpanRefs(`need:${bucket.bucket}`, result.items.flatMap((i) => i.findings.filter((f) => f.bucket === bucket.bucket && !f.duplicateOf).map((f) => f.excerpt)));
    }
    const communities = p.groupByCommunity
      ? buckets.flatMap((b) => {
          const counts = new Map<string, number>();
          for (const item of result.items) for (const f of item.findings) if (f.bucket === b.bucket && !f.duplicateOf) counts.set(f.community ?? "unknown", (counts.get(f.community ?? "unknown") ?? 0) + 1);
          return [...counts].map(([community, count]) => ({ bucket: b.bucket, community, count }));
        })
      : undefined;
    return finalize({
      ...result.summary.needs, buckets, communities, clusters: pain.clusters, switchingGraph: pain.switchingGraph,
      selectionRoles: pain.selectionRoles, incidentalQuarantinedCount: pain.incidentalQuarantinedCount,
      rawMatchedCount: pain.rawMatchedCount, deduplicatedMatchedCount: pain.deduplicatedMatchedCount,
      duplicateCount: pain.rawMatchedCount - pain.deduplicatedMatchedCount, ...propExtra,
    });
  }

  if (module.id === "comparison") {
    const activeDocs = xProp.units.flatMap((u) => u.members);
    const cmp = runComparisonMatrixModule(activeDocs, module.parameters, job.exact);
    for (const [k, refs] of Object.entries(cmp.spanNodes)) setSpanRefs(k, refs);
    for (const g of cmp.groups) {
      const gk = `group:${g.id}`;
      if (cNodes) cNodes[gk] = []; else nodes[gk] = [];
      for (const d of g.members) pushDocRef(gk, d);
    }
    return finalize({ ...cmp.data, ...propExtra });
  }

  if (module.id === "evidence") {
    let selected = documents.filter((d) => !module.parameters.kinds || module.parameters.kinds.includes(d.kind as "post"));
    if (module.parameters.polarity) {
      selected = selected.filter((d) => {
        const s = scoreBilingualSentiment(`${d.title ?? ""} ${d.body ?? ""}`);
        if (module.parameters.polarity === "pro") return s.label === "positive";
        if (module.parameters.polarity === "con" || module.parameters.polarity === "counter") return s.label === "negative";
        return s.label === "neutral";
      });
    }
    if (module.parameters.role) {
      if (module.parameters.role === "measured") selected = selected.filter((d) => MEASURED_CUE_RE.test(`${d.title ?? ""} ${d.body ?? ""}`));
      else if (module.parameters.role === "counter") selected = selected.filter((d) => scoreBilingualSentiment(`${d.title ?? ""} ${d.body ?? ""}`).label === "negative");
      else if (module.parameters.role === "first") selected = selected.filter((d) => xProp.roleByDocId.get(d.id) !== "repost_amplification");
    }
    const sort = module.parameters.role === "first" ? "first" : (module.parameters.sort ?? "relevance");
    selected = [...selected].sort((a, b) =>
      sort === "first" ? (a.ts ?? "9999").localeCompare(b.ts ?? "9999") || a.id.localeCompare(b.id)
        : sort === "time" ? (b.ts ?? "").localeCompare(a.ts ?? "") || a.id.localeCompare(b.id)
        : b.engagement - a.engagement || a.id.localeCompare(b.id),
    );
    const after = module.parameters.after;
    const start = after ? selected.findIndex((d) => d.id === after) + 1 : 0;
    const page = selected.slice(start, start + (module.parameters.limit ?? 20));
    return finalize({
      total: selected.length, items: page.map((d) => ({ ...d, reference: documentReference(d) })),
      next: page.length && start + page.length < selected.length ? page.at(-1)!.id : null, ...propExtra,
    });
  }

  if (module.id === "trends") {
    const step = bucketStepMs(module.parameters.granularity ?? module.parameters.bucket);
    for (const d of documents) {
      if (!d.ts) continue;
      const ms = Date.parse(d.ts);
      if (Number.isFinite(ms)) pushDocRef("bucket:" + new Date(Math.floor(ms / step) * step).toISOString(), d);
    }
  }
  if (module.id === "facets") {
    for (const dimension of module.parameters.dimensions) {
      for (const d of documents) {
        const value = dimension === "intent" ? [] : [dimension === "community" ? d.community : dimension === "author" ? `${d.platform}:${d.author ?? "unknown"}` : d[dimension]];
        for (const v of value) pushDocRef(`facet:${dimension}:${v ?? "unknown"}`, d);
      }
    }
  }
  return finalize({ ...(job.exact ?? {}), ...propExtra });
}
