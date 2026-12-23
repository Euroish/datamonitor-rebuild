import { createHash } from "node:crypto";
import type { DeepDiscoverySummary, DeepResearchDocument, DeepWindowStatistics, MonroeTerm, NeedBucket, NeedFinding, TextReference, ContextProjection } from "../../../packages/contracts/src/research-findings";
import { tokenizeText } from "../../shared/text/analysis";
import { scoreBilingualSentiment } from "../../shared/text/sentiment";
import { compareWindowStatistics, computeHotTermTrends, computeOverlapMatrix, computeWindowTermShifts } from "./comparison-analysis";
import { analyzeResearchDiscovery } from "./discovery-analysis";
import { findCommercialNeeds, needExpressionContext } from "./need-expressions";

export const FINDINGS_METHOD = "unified-discovery-needs-v1";
const BUCKETS: NeedBucket[] = ["switching", "solution_seeking", "workflow_friction", "pricing_friction", "comparison"];
export interface DeepDiscoveryJob {
  documents: DeepResearchDocument[];
  windows: DeepWindowStatistics;
  totalScopedCount: number;
  snapshotAt: string;
  dataVersion: string;
  truncatedByByteBudget: boolean;
}
export type DeepDiscoveryResult = { summary: DeepDiscoverySummary; items: Array<{ contentId: string; findings: NeedFinding[] }> };
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const authorKey = (platform: string, author: string | null) => author ? `${platform}\0${author}` : null;

/** Token occurrences; foreground and background are disjoint. The empirical prior has mass N_fg + N_bg. */
export function computeMonroeTerms(foreground: ReadonlyMap<string, number>[], background: ReadonlyMap<string, number>[]): MonroeTerm[] {
  const count = (docs: ReadonlyMap<string, number>[]) => {
    const map = new Map<string, number>();
    for (const doc of docs) for (const [term, n] of doc) map.set(term, (map.get(term) ?? 0) + n);
    return map;
  };
  const fg = count(foreground), bg = count(background);
  const nf = [...fg.values()].reduce((a, b) => a + b, 0), nb = [...bg.values()].reduce((a, b) => a + b, 0);
  if (!nf || !nb) return [];
  const terms = new Set([...fg.keys(), ...bg.keys()]);
  if (terms.size < 2) return [];
  return [...terms].flatMap(term => {
    const f = fg.get(term) ?? 0, b = bg.get(term) ?? 0, prior = f + b;
    if (!prior || !f) return [];
    const restF = nf + nf + nb - f - prior, restB = nb + nf + nb - b - prior;
    if (restF <= 0 || restB <= 0) return [];
    const logOdds = Math.log((f + prior) / restF) - Math.log((b + prior) / restB);
    return [{ term, foregroundCount: f, backgroundCount: b, priorCount: prior, logOdds,
      zScore: logOdds / Math.sqrt(1 / (f + prior) + 1 / (b + prior)) }];
  }).filter(row => row.zScore > 0).sort((a, b) => b.zScore - a.zScore || a.term.localeCompare(b.term)).slice(0, 12);
}

function reference(id: string, field: TextReference["field"], text: string, start: number, end: number): TextReference {
  return { contentId: id, field, projectionSha256: sha(text), start, end, text: text.slice(start, end) };
}
function overlap(a: ReadonlySet<string>, b: ReadonlySet<string>) {
  let n = 0;
  for (const t of a) if (b.has(t)) n++;
  return n / Math.max(1, a.size + b.size - n);
}

function representatives(documents: DeepResearchDocument[], tokenSets: Set<string>[]) {
  const exact = new Map<string, number>(), bands = new Map<string, number[]>(), result: number[] = [];
  for (const [i, doc] of documents.entries()) {
    const normalized = `${doc.title ?? ""} ${doc.body_text ?? ""}`.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, "");
    const raw = `${doc.title ?? ""}\n${doc.body_text ?? ""}`;
    const polarity = scoreBilingualSentiment(raw).label;
    const intent = findCommercialNeeds(raw, 0).map(m => m.bucket).sort().join("|");
    const signature = `${polarity}:${intent}`;
    const key = sha(`${signature}:${normalized}`), same = exact.get(key);
    let found = same;
    const keys = [...tokenSets[i]].sort().slice(0, 4).map(term => `${signature}:${term}`);
    if (found === undefined && tokenSets[i].size >= 8) {
      const candidates = new Set(keys.flatMap(k => bands.get(k) ?? []));
      found = [...candidates].slice(0, 32).find(n => overlap(tokenSets[i], tokenSets[n]) >= 0.9);
    }
    const representative = found ?? i;
    result.push(representative);
    exact.set(key, representative);
    if (found === undefined) for (const k of keys) {
      const group = bands.get(k) ?? [];
      if (group.length < 32) group.push(i);
      bands.set(k, group);
    }
  }
  return result;
}

function radar(doc: DeepResearchDocument): DeepDiscoverySummary["radar"][number] {
  const { score, comments, likes, bookmarks, upvoteRatio } = doc.metrics;
  const controversy = doc.platform === "reddit" && upvoteRatio !== null && upvoteRatio >= 0 && upvoteRatio <= 1 &&
    score !== null && score > 0 && comments !== null && comments >= 0 && upvoteRatio <= 0.6 && comments / score >= 1
    ? (1 - upvoteRatio) * Math.log1p(comments) : null;
  const bookmarkRatio = doc.platform === "x" && likes !== null && likes > 0 && bookmarks !== null && bookmarks >= 0 ? bookmarks / likes : null;
  const groups = new Map<string, DeepResearchDocument["observations"]>();
  for (const observation of doc.observations) {
    const key = `${observation.provider}\0${observation.metric}`;
    const group = groups.get(key) ?? [];
    group.push(observation); groups.set(key, group);
  }
  const growth = [...groups.values()].flatMap(group => {
    const points = [...new Map(group.map(p => [p.at, p])).values()].sort((a, b) => a.at.localeCompare(b.at));
    if (points.length < 2) return [];
    const [a, b] = points.slice(-2), hours = (Date.parse(b.at) - Date.parse(a.at)) / 3_600_000;
    if (!(hours > 0)) return [];
    return [{ provider: a.provider, metric: a.metric, from: a.at, to: b.at, delta: b.value - a.value,
      perHour: (b.value - a.value) / hours, growthPct: a.value > 0 ? (b.value - a.value) / a.value * 100 : null }];
  });
  return { contentId: doc.id, platform: doc.platform, controversy, bookmarkRatio, growth };
}

// MMR over literal sentences, retaining offsets in the original projection rather than cleaned text.
function voices(docs: DeepResearchDocument[]) {
  const segmenter = new Intl.Segmenter("und", { granularity: "sentence" });
  const candidates = docs.slice(0, 40).flatMap((doc, rank) => (["title", "body_text"] as const).flatMap(field => {
    const text = doc[field];
    if (!text) return [];
    return [...segmenter.segment(text)].slice(0, 5).map(part => ({
      ref: reference(doc.id, field, text, part.index, Math.min(part.index + part.segment.length, part.index + 512)),
      terms: new Set(tokenizeText(part.segment, { maxTokensPerDoc: 120 })), score: 1 / (1 + rank),
    }));
  }));
  const selected: typeof candidates = [];
  while (selected.length < 3 && candidates.length) {
    let best = -1, score = -Infinity;
    for (const [i, candidate] of candidates.entries()) {
      if (selected.some(s => s.ref.contentId === candidate.ref.contentId)) continue;
      const redundancy = Math.max(0, ...selected.map(s => overlap(s.terms, candidate.terms)));
      const mmr = 0.7 * candidate.score - 0.3 * redundancy;
      if (mmr > score) { best = i; score = mmr; }
    }
    if (best < 0) break;
    selected.push(candidates.splice(best, 1)[0]);
  }
  return selected.map(s => s.ref);
}

export function analyzeNeedBuckets(docs: DeepResearchDocument[]) {
  const tokens = docs.map(doc => tokenizeText(`${doc.title ?? ""}\n${doc.body_text ?? ""}`, { maxTokensPerDoc: 240 }));
  const tokenSets = tokens.map(words => new Set(words));
  const counts = tokens.map(words => {
    const map = new Map<string, number>();
    for (const t of words) map.set(t, (map.get(t) ?? 0) + 1);
    return map;
  });
  const reps = representatives(docs, tokenSets);
  const items = docs.map((doc, i) => {
    const findings: NeedFinding[] = [];
    for (const field of ["title", "body_text"] as const) {
      const text = doc[field];
      if (!text) continue;
      for (const hit of findCommercialNeeds(text, 0)) {
        if (findings.some(f => f.bucket === hit.bucket)) continue;
        const excerpt = needExpressionContext(text, hit.start, hit.end);
        findings.push({ bucket: hit.bucket, contentId: doc.id, platform: doc.platform, authorHandle: doc.author_handle,
          community: doc.community, match: reference(doc.id, field, text, hit.start, hit.end),
          excerpt: reference(doc.id, field, text, excerpt.start, excerpt.end), context: doc.context,
          duplicateOf: reps[i] === i ? null : docs[reps[i]].id });
      }
    }
    return { contentId: doc.id, findings };
  });
  const matched = new Set(items.flatMap((item, i) => item.findings.length ? [i] : []));
  const distinct = docs.flatMap((_, i) => reps[i] === i ? [i] : []);
  const contrast = (foreground: Set<number>) => computeMonroeTerms(distinct.filter(i => foreground.has(i)).map(i => counts[i]),
    distinct.filter(i => !foreground.has(i)).map(i => counts[i]));
  const bucketSets = BUCKETS.map(bucket => new Set(items.flatMap((item, i) => item.findings.some(f => f.bucket === bucket) ? [i] : [])));
  const uniqueAuthor = (indices: number[]) => new Set(indices.flatMap(i => {
    const key = authorKey(docs[i].platform, docs[i].author_handle); return key ? [key] : [];
  })).size;
  const buckets = BUCKETS.map((bucket, b) => {
    const raw = [...bucketSets[b]], unique = raw.filter(i => reps[i] === i);
    return { bucket, rawContentCount: raw.length, contentCount: unique.length, uniqueAuthorCount: uniqueAuthor(raw),
      unknownAuthorCount: raw.filter(i => !docs[i].author_handle).length,
      communityCount: new Set(raw.flatMap(i => docs[i].community ? [`${docs[i].platform}\0${docs[i].community}`] : [])).size,
      distinctiveTerms: contrast(bucketSets[b]), examples: unique.slice(0, 3).map(i => items[i].findings.find(f => f.bucket === bucket)!) };
  }).sort((a, b) => b.uniqueAuthorCount - a.uniqueAuthorCount || b.communityCount - a.communityCount);
  const needs = { rawMatchedCount: matched.size, deduplicatedMatchedCount: distinct.filter(i => matched.has(i)).length,
    duplicateCount: docs.length - distinct.length, buckets };
  return { needs, items, matched, distinct, contrast, bucketSets, tokenSets };
}

export function analyzeDeepDiscovery(job: DeepDiscoveryJob): DeepDiscoveryResult {
  const { documents: docs, windows } = job;
  const { needs, items, matched, distinct, contrast, bucketSets, tokenSets } = analyzeNeedBuckets(docs);
  const authorCounts = new Map<string, number>(), communityCounts = new Map<string, number>();
  for (const d of docs) {
    const key = authorKey(d.platform, d.author_handle);
    if (key) authorCounts.set(key, (authorCounts.get(key) ?? 0) + 1);
    if (d.community) {
      const name = `${d.platform}:${d.community}`;
      communityCounts.set(name, (communityCounts.get(name) ?? 0) + 1);
    }
  }
  const domains = new Map<string, { origins: Set<string>; authors: Set<string>; unknown: Set<string>; communities: Set<string>;
    evidence: Array<TextReference & { url: string }> }>();
  const visitedLinks = new Set<string>();
  for (const [i, d] of docs.entries()) {
    const contextual = d.context.parent && findCommercialNeeds(`${d.context.parent.title ?? ""}\n${d.context.parent.body ?? ""}`, 0)
      .some(f => f.bucket === "switching" || f.bucket === "solution_seeking");
    if (!contextual && !items[i].findings.some(f => f.bucket === "switching" || f.bucket === "solution_seeking")) continue;
    const self: ContextProjection = { contentId: d.id, platform: d.platform, authorHandle: d.author_handle, community: d.community, title: d.title, body: d.body_text };
    for (const origin of [self, ...(d.context.parent ? [d.context.parent] : [])]) {
      for (const [field, text] of [["title", origin.title], ["body_text", origin.body]] as const) {
        if (!text) continue;
        for (const match of [...text.matchAll(/https?:\/\/[^\s<>"'`]+/giu)].slice(0, 8)) {
          const raw = match[0].replace(/[)\]}>.,;!?，。；！？]+$/u, "");
          if (raw.length > 2048) continue;
          let parsed: URL;
          try { parsed = new URL(raw); } catch { continue; }
          const linkKey = `${origin.contentId}\0${field}\0${match.index}`;
          if (visitedLinks.has(linkKey)) continue;
          visitedLinks.add(linkKey);
          const domain = parsed.hostname.toLowerCase();
          const group = domains.get(domain) ?? { origins: new Set(), authors: new Set(), unknown: new Set(), communities: new Set(), evidence: [] };
          group.origins.add(origin.contentId);
          const key = authorKey(origin.platform, origin.authorHandle);
          if (key) group.authors.add(key); else group.unknown.add(origin.contentId);
          if (origin.community) group.communities.add(`${origin.platform}\0${origin.community}`);
          if (group.evidence.length < 3) group.evidence.push({ ...reference(origin.contentId, field, text, match.index, match.index + raw.length), url: raw });
          domains.set(domain, group);
        }
      }
    }
  }
  const platforms = [...new Set(docs.map(d => d.platform))].sort();
  const allRadar = docs.map(radar);
  const driftDocs = docs.map((d, i) => ({ id: d.id, tsMs: d.timestamp ? Date.parse(d.timestamp) : null, tokenSet: tokenSets[i] }));
  const shifts = computeWindowTermShifts(driftDocs, windows.splitAt ? Date.parse(windows.splitAt) : Infinity);
  const lexical = analyzeResearchDiscovery({ documents: docs.map(d => ({ id: d.id, platform: d.platform, title: d.title, body_text: d.body_text,
    author_handle: d.author_handle, title_truncated: false, body_truncated: false, thread_kind: null, thread_external_id: null, fingerprint: "" })) });
  const summary: DeepDiscoverySummary = {
    taskType: "discovery", methodVersion: FINDINGS_METHOD, totalScopedCount: job.totalScopedCount, selectedCount: docs.length,
    uniqueAuthorCount: authorCounts.size, freshness: { snapshotAt: job.snapshotAt, dataVersion: job.dataVersion },
    sampling: { methodVersion: "platform-time-engagement-text-v2", limit: 5000, truncatedByByteBudget: job.truncatedByByteBudget, isPopulationEstimate: false },
    needs,
    exploration: {
      what: { earliestVisibleAt: windows.from, latestVisibleAt: windows.to, windows: [...new Set(windows.platforms.map(p => p.platform))].map(platform => {
        const before = windows.platforms.find(p => p.platform === platform && p.window === "before") ?? { count: 0, avgEngagement: null };
        const after = windows.platforms.find(p => p.platform === platform && p.window === "after") ?? { count: 0, avgEngagement: null };
        const comparison = compareWindowStatistics(before, after);
        return { platform, comparable: comparison.comparable, beforeCount: before.count, afterCount: after.count,
          deltaPct: comparison.volume.deltaPct, beforeAvgEngagement: before.avgEngagement, afterAvgEngagement: after.avgEngagement };
      }) },
      voices: platforms.map(platform => {
        const primary = (d: DeepResearchDocument) => platform === "reddit" ? d.metrics.score : d.metrics.likes;
        const candidates = distinct.filter(i => docs[i].platform === platform);
        const high = candidates.filter(i => primary(docs[i]) !== null).sort((a, b) => primary(docs[b])! - primary(docs[a])!);
        const negative = candidates.filter(i => allRadar[i].controversy !== null || scoreBilingualSentiment(`${docs[i].title ?? ""}\n${docs[i].body_text ?? ""}`).label === "negative");
        return { platform, highResonance: voices(high.map(i => docs[i])), controversyOrNegative: voices(negative.map(i => docs[i])) };
      }),
      adjacent: { terms: contrast(matched), communities: [...communityCounts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 20).map(([name, contentCount]) => ({ name, contentCount })),
        domains: [...domains].sort((a, b) => b[1].authors.size - a[1].authors.size || b[1].communities.size - a[1].communities.size || a[0].localeCompare(b[0])).slice(0, 20)
          .map(([domain, g]) => ({ domain, contentCount: g.origins.size, uniqueAuthorCount: g.authors.size, unknownAuthorCount: g.unknown.size,
            communityCount: g.communities.size, evidence: g.evidence })) },
      confidence: { unknownAuthorCount: docs.filter(d => !d.author_handle).length,
        largestAuthorSharePct: authorCounts.size ? Math.max(...authorCounts.values()) / Math.max(1, docs.length) * 100 : null,
        unknownAccountAgeCount: docs.filter(d => !d.accountCreatedAt).length,
        newAccountContentCount: docs.filter(d => d.accountCreatedAt && Date.parse(d.firstSeenAt) >= Date.parse(d.accountCreatedAt) &&
          Date.parse(d.firstSeenAt) - Date.parse(d.accountCreatedAt) < 30 * 86_400_000).length,
        contextMissingCount: docs.filter(d => d.kind === "comment" && d.context.contextMissing).length,
        platforms: platforms.map(platform => ({ platform, count: docs.filter(d => d.platform === platform).length })) },
    },
    radar: platforms.flatMap(platform => distinct.filter(i => matched.has(i) && docs[i].platform === platform)
      .sort((a, b) => (allRadar[b].controversy ?? allRadar[b].bookmarkRatio ?? -Infinity) - (allRadar[a].controversy ?? allRadar[a].bookmarkRatio ?? -Infinity) || docs[a].id.localeCompare(docs[b].id))
      .slice(0, 50).map(i => allRadar[i])),
    drift: { splitAt: windows.splitAt, ...shifts },
    termTrends: computeHotTermTrends(docs.map((d, i) => ({ bucket: d.timestamp?.slice(0, 10) ?? null, tokenSet: tokenSets[i] }))),
    overlap: computeOverlapMatrix(BUCKETS.map((key, b) => ({ key, label: key, count: bucketSets[b].size })), BUCKETS.flatMap((rowKey, a) => BUCKETS.map((colKey, b) => ({ rowKey, colKey,
      intersectionCount: [...bucketSets[a]].filter(i => bucketSets[b].has(i)).length })))),
    keywords: lexical.keywords.map(({ term, contentCount, sampleSharePct }) => ({ term, contentCount, sampleSharePct })),
    caveats: [
      "Literal bilingual candidates, not verified intentions, stances, recommendations or market demand. Negation, quotation, sarcasm and other languages can be missed.",
      "All scope counts are stored authorized canonical records; need, lexical, link, author and behavior findings use only the bounded sample. No population extrapolation.",
      "Exact NFKC/punctuation normalization and >=0.9 token-set Jaccard fold templates within the same cue-bucket and sentiment signature. At most 32 candidates from four lexical bands are compared; duplicates are not proof of spam.",
      "Monroe uses <=240 token occurrences per document, disjoint foreground/complement, and a corpus-frequency Dirichlet prior of corpus token mass. Z scores rank exploratory contrasts, not corrected significance claims.",
      "Author identity is (platform, handle), not people; missing handles and account ages remain unknown. New means <30 days at first observation, not a fraud label.",
      "Reddit controversy requires measured upvote ratio <=0.6, comments/positive score >=1. X bookmark ratios require measured bookmarks and positive likes. Missing and zero denominators are null.",
      "Growth uses the latest two distinct known observation times within one provider and metric; zero/negative baseline growth percentages remain null. Rates are not pooled across metrics or platforms.",
      "Links are literal HTTP(S) URLs from authorized bounded reply/parent projections in switching/seeking contexts: <=8 per field, <=2048 characters each, top 20 domains. Appearance is not recommendation; no external requests.",
      "MMR selects literal sentences within each platform (<=40 candidate documents, <=5 sentences per field); negative/controversial voices are not opposing stances. Earliest visible is not first on the internet.",
      "Radar is bounded to 50 sampled representatives per platform. Evidence and context offsets are UTF-16 half-open positions in hashed projections; missing/filtered parents remain contextMissing.",
    ],
  };
  if (Buffer.byteLength(JSON.stringify(summary)) > 2 * 1024 * 1024) throw new Error("Discovery summary exceeded its 2 MiB output budget");
  return { summary, items };
}
export const runCpuJob = analyzeDeepDiscovery;
