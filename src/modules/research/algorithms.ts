import type {
  L3SentimentSummary,
  L3TopicItem,
  L3TopicSummary,
} from "../../../packages/contracts/src/research";
import { analysisExcerpt, buildStemCanonicalMap, tokenizeClauses } from "../../shared/text/analysis";
import { runSparseNmf, NMF_METHOD_VERSION } from "../../platform/nmf";
import { scoreBilingualSentiment, SENTIMENT_ALGO_VERSION } from "../../shared/text/sentiment";

export interface L3SourceDocument {
  id: string;
  platform: "reddit" | "x" | "bluesky" | "web";
  title: string | null;
  text: string;
  bucket: string | null;
  targetKeys: Array<{ key: string; label: string }>;
  engagementScore: number;
  nativeScore?: number | null;
  author?: string | null;
}

export interface L3ItemAssignment {
  contentId: string;
  sentimentLabel?: "positive" | "neutral" | "negative" | "unclassified";
  sentimentScore?: number;
  topicIndex?: number | null;
  topicScore?: number | null;
}

export { SENTIMENT_ALGO_VERSION };
export const TOPIC_ALGO_VERSION = NMF_METHOD_VERSION;

function yieldTick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export function inferCorpusLang(docs: readonly { title: string | null; text: string }[]): "zh" | "en" {
  if (docs.length === 0) return "zh";
  let zhDocs = 0;
  const sampleLen = Math.min(docs.length, 400);
  for (let i = 0; i < sampleLen; i++) {
    if (/[\u4e00-\u9fff]{2,}/u.test(`${docs[i].title ?? ""} ${docs[i].text}`)) zhDocs++;
  }
  return zhDocs >= sampleLen * 0.3 ? "zh" : "en";
}

function quantile(sortedVals: readonly number[], q: number): number | null {
  if (!sortedVals.length) return null;
  const pos = (sortedVals.length - 1) * q, base = Math.floor(pos), rest = pos - base;
  const next = sortedVals[Math.min(sortedVals.length - 1, base + 1)];
  return Number((sortedVals[base] + rest * (next - sortedVals[base])).toFixed(2));
}

function pruneSubsumedTerms(topTerms: ReadonlyArray<{ term: string; weight: number }>, limit = 3): string[] {
  if (!topTerms.length) return [];
  const topW = topTerms[0].weight;
  const phrases = topTerms.slice(0, 6).filter((t) => t.term.includes(" ") && t.weight >= topW * 0.4).map((t) => new Set(t.term.split(" ")));
  const chosen: string[] = [];
  for (const item of topTerms) {
    if (chosen.length >= limit) break;
    if (!item.term.includes(" ") && phrases.some((p) => p.has(item.term)) && topTerms.length - 1 >= limit) continue;
    chosen.push(item.term);
  }
  for (const item of topTerms) {
    if (chosen.length >= limit) break;
    if (!chosen.includes(item.term)) chosen.push(item.term);
  }
  return chosen;
}

export async function runSentimentAnalysisTask(
  docs: readonly L3SourceDocument[],
  options: {
    lang?: "zh" | "en";
    signal?: AbortSignal;
    onProgress?: (pct: number, stage: string) => void | Promise<void>;
  } = {},
): Promise<{ summary: L3SentimentSummary; items: L3ItemAssignment[] }> {
  const lang = options.lang ?? inferCorpusLang(docs);
  const total = docs.length;
  const countsMap = { positive: 0, neutral: 0, negative: 0, unclassified: 0 };
  const trendMap = new Map<string, { bucket: string; positive: number; neutral: number; negative: number; unclassified: number }>();
  const platMap = new Map<L3SourceDocument["platform"], { positive: number; neutral: number; negative: number; unclassified: number; total: number }>();
  const targetMap = new Map<string, { targetKey: string; targetLabel: string; positive: number; neutral: number; negative: number; unclassified: number; total: number }>();
  const posCandidates: Array<{ doc: L3SourceDocument; score: number }> = [];
  const negCandidates: Array<{ doc: L3SourceDocument; score: number }> = [];
  const assignments: L3ItemAssignment[] = [];

  for (let i = 0; i < total; i++) {
    if (options.signal?.aborted) {
      throw new Error("Task cancelled");
    }
    const doc = docs[i];
    const combined = [doc.title, doc.text].filter(Boolean).join(" ");
    const res = scoreBilingualSentiment(combined);
    countsMap[res.label] += 1;
    assignments.push({
      contentId: doc.id,
      sentimentLabel: res.label,
      sentimentScore: res.score,
    });

    if (doc.bucket) {
      const tb = trendMap.get(doc.bucket) ?? { bucket: doc.bucket, positive: 0, neutral: 0, negative: 0, unclassified: 0 };
      tb[res.label] += 1;
      trendMap.set(doc.bucket, tb);
    }

    const pb = platMap.get(doc.platform) ?? { positive: 0, neutral: 0, negative: 0, unclassified: 0, total: 0 };
    pb[res.label] += 1;
    pb.total += 1;
    platMap.set(doc.platform, pb);

    for (const tk of doc.targetKeys) {
      const tEntry = targetMap.get(tk.key) ?? {
        targetKey: tk.key,
        targetLabel: tk.label,
        positive: 0,
        neutral: 0,
        negative: 0,
        unclassified: 0,
        total: 0,
      };
      tEntry[res.label] += 1;
      tEntry.total += 1;
      targetMap.set(tk.key, tEntry);
    }

    if (res.label === "positive") posCandidates.push({ doc, score: res.score });
    if (res.label === "negative") negCandidates.push({ doc, score: res.score });

    if (i > 0 && i % 250 === 0) {
      const pct = Math.min(90, 15 + Math.round((i / Math.max(1, total)) * 75));
      await options.onProgress?.(pct, lang === "zh" ? `情感打分中 (${i}/${total})` : `Scoring sentiment (${i}/${total})`);
      await yieldTick();
    }
  }

  const pct = (n: number) => (total > 0 ? Number(((n / total) * 100).toFixed(1)) : 0);
  const classifiedCount = total - countsMap.unclassified;
  posCandidates.sort((a, b) => b.score - a.score || b.doc.engagementScore - a.doc.engagementScore);
  negCandidates.sort((a, b) => a.score - b.score || b.doc.engagementScore - a.doc.engagementScore);

  const exemplars: L3SentimentSummary["exemplars"] = [
    ...posCandidates.slice(0, 4).map((x) => ({
      contentId: x.doc.id,
      label: "positive" as const,
      score: x.score,
      title: x.doc.title,
      excerpt: analysisExcerpt(x.doc.text, 180),
      platform: x.doc.platform,
    })),
    ...negCandidates.slice(0, 4).map((x) => ({
      contentId: x.doc.id,
      label: "negative" as const,
      score: x.score,
      title: x.doc.title,
      excerpt: analysisExcerpt(x.doc.text, 180),
      platform: x.doc.platform,
    })),
  ];

  const counts: L3SentimentSummary["counts"] = [
    { label: "positive", count: countsMap.positive, sharePct: pct(countsMap.positive) },
    { label: "neutral", count: countsMap.neutral, sharePct: pct(countsMap.neutral) },
    { label: "negative", count: countsMap.negative, sharePct: pct(countsMap.negative) },
    { label: "unclassified", count: countsMap.unclassified, sharePct: pct(countsMap.unclassified) },
  ];

  const bullets: string[] = [];
  if (total === 0) {
    bullets.push(lang === "zh" ? "所选范围内暂无可分析文本。" : "No text records in selected scope.");
  } else if (lang === "zh") {
    bullets.push(
      `共分析 ${total.toLocaleString("en-US")} 条文本：可识别情感倾向 ${classifiedCount} 条（占比 ${pct(classifiedCount)}%），其中正面 ${countsMap.positive} 条（${pct(countsMap.positive)}%）、负面 ${countsMap.negative} 条（${pct(countsMap.negative)}%）、中性/混合 ${countsMap.neutral} 条（${pct(countsMap.neutral)}%）。`,
    );
    if (countsMap.unclassified > 0) {
      bullets.push(
        `另有 ${countsMap.unclassified} 条（${pct(countsMap.unclassified)}%）未命中明显情感词典（例如纯客观资讯/短链接），已如实单列“未判”而非强行归为中性。`,
      );
    }
  } else {
    bullets.push(
      `Analyzed ${total.toLocaleString("en-US")} items: ${classifiedCount} classified (${pct(classifiedCount)}%) — positive ${countsMap.positive} (${pct(countsMap.positive)}%), negative ${countsMap.negative} (${pct(countsMap.negative)}%), neutral/mixed ${countsMap.neutral} (${pct(countsMap.neutral)}%).`,
    );
    if (countsMap.unclassified > 0) {
      bullets.push(`${countsMap.unclassified} items (${pct(countsMap.unclassified)}%) contained no explicit sentiment cues and are reported transparently as unclassified.`);
    }
  }

  return {
    summary: {
      taskType: "sentiment",
      algorithmVersion: SENTIMENT_ALGO_VERSION,
      sampleCount: total,
      classifiedCount,
      unclassifiedCount: countsMap.unclassified,
      counts,
      trend: [...trendMap.values()].sort((a, b) => a.bucket.localeCompare(b.bucket)),
      byPlatform: [...platMap.entries()].map(([platform, v]) => ({ platform, ...v })),
      byTarget: [...targetMap.values()].sort((a, b) => b.total - a.total),
      exemplars,
      summaryText: bullets[0] ?? "",
      summaryBullets: bullets,
    },
    items: assignments,
  };
}

type TopicOptions = {
  numTopics?: number;
  autoKRange?: readonly [number, number];
  excludeSeedTerms?: boolean;
  seedTerms?: readonly string[];
  minTopicConfidence?: number;
  maxVocab?: number;
  phraseLength?: number;
  maxTokensPerDoc?: number;
  lang?: "zh" | "en";
  signal?: AbortSignal;
  onProgress?: (pct: number, stage: string) => void | Promise<void>;
};

function topicCounts(docs: readonly L3SourceDocument[], options: TopicOptions) {
  const D = docs.length;
  const maxTokPerDoc = Math.min(options.maxTokensPerDoc ?? 600, 1200);
  const phraseLen = Math.max(1, Math.min(3, options.phraseLength ?? 2));
  const rawClauses: string[][][] = [];
  const rawUniDf = new Map<string, number>();

  for (let i = 0; i < D; i++) {
    if (options.signal?.aborted) throw new Error("Task cancelled");
    const cl = tokenizeClauses([docs[i].title, docs[i].text].filter(Boolean).join("。"), { maxTokensPerDoc: maxTokPerDoc, preserveTechPhrases: true });
    rawClauses.push(cl);
    for (const tok of new Set(cl.flat())) rawUniDf.set(tok, (rawUniDf.get(tok) ?? 0) + 1);
  }

  const stemCanon = buildStemCanonicalMap(rawUniDf);
  const excludedSeeds = new Set<string>();
  if (options.excludeSeedTerms !== false && options.seedTerms?.length) {
    for (const s of options.seedTerms) for (const tok of tokenizeClauses(s).flat()) excludedSeeds.add(stemCanon.get(tok) ?? tok);
  }

  let totalUnigrams = 0;
  const occurrences = new Map<string, number>(), df = new Map<string, number>();
  const docTermCounts = rawClauses.map(clauses => {
    const counts = new Map<string, number>();
    for (const clause of clauses) {
      let previous = "", previousPair = "";
      for (const token of clause) {
        const term = stemCanon.get(token) ?? token;
        if (excludedSeeds.has(term)) {
          previous = previousPair = "";
          continue;
        }
        totalUnigrams++;
        counts.set(term, (counts.get(term) ?? 0) + 1);
        if (phraseLen >= 3 && previousPair) {
          const triple = previousPair + " " + term;
          counts.set(triple, (counts.get(triple) ?? 0) + 1);
        }
        if (phraseLen >= 2 && previous) {
          previousPair = previous + " " + term;
          counts.set(previousPair, (counts.get(previousPair) ?? 0) + 1);
        }
        previous = term;
      }
    }
    for (const [term, count] of counts) {
      df.set(term, (df.get(term) ?? 0) + 1);
      occurrences.set(term, (occurrences.get(term) ?? 0) + count);
    }
    return counts;
  });
  return { totalUnigrams, occurrences, df, docTermCounts };
}

function topicVocabulary(D: number, maxVocab: number, { totalUnigrams, occurrences, df }: ReturnType<typeof topicCounts>) {
  const minDf = D >= 20 ? 2 : 1;
  const maxDf = D >= 30 ? Math.max(minDf + 1, Math.floor(D * 0.55)) : D >= 10 ? Math.max(minDf + 1, Math.floor(D * 0.8)) : D;
  const minPhraseDf = D >= 20 ? Math.max(2, Math.floor(D * 0.003)) : 2;
  const safeTokTotal = Math.max(1, totalUnigrams);
  const termDispersion = new Map<string, number>();

  for (const [term, docFreq] of df.entries()) {
    if (docFreq < minDf || docFreq > maxDf) continue;
    const isPhrase = term.includes(" ");
    if (isPhrase) {
      if (docFreq < minPhraseDf) continue;
      let denom = 1;
      for (const p of term.split(" ")) denom *= (occurrences.get(p) ?? 1) / safeTokTotal;
      const pmi = Math.log2(Math.max(1e-12, ((occurrences.get(term) ?? docFreq) / safeTokTotal) / Math.max(1e-12, denom)));
      if (pmi < 1.8) continue;
    }
    const idf = Math.log((D + 1) / (docFreq + 1)) + 1;
    termDispersion.set(term, docFreq * idf * idf * (isPhrase ? 1.15 : 1.0));
  }

  return [...termDispersion.entries()]
    .sort((a, b) => b[1] - a[1] || (df.get(b[0]) ?? 0) - (df.get(a[0]) ?? 0) || a[0].localeCompare(b[0]))
    .slice(0, maxVocab).map(([term]) => term);
}

/** Deterministic NMF topic discovery over sparse TF-IDF document matrix */
export async function runTopicDiscoveryTask(
  docs: readonly L3SourceDocument[],
  options: TopicOptions = {},
): Promise<{ summary: L3TopicSummary; items: L3ItemAssignment[] }> {
  const lang = options.lang ?? inferCorpusLang(docs);
  const D = docs.length;
  const maxVocab = Math.max(50, Math.min(1500, options.maxVocab ?? 500));

  if (D === 0) {
    const emptyMsg = lang === "zh" ? "所选范围内暂无可用于主题建模的文本样本。" : "No documents in scope for topic discovery.";
    return {
      summary: { taskType: "topic_modeling", algorithmVersion: TOPIC_ALGO_VERSION, sampleCount: 0, vocabularySize: 0, numTopics: 0, unassignedCount: 0, topics: [], byTarget: [], summaryText: emptyMsg, summaryBullets: [] },
      items: [],
    };
  }

  const corpus = topicCounts(docs, options);
  await options.onProgress?.(25, lang === "zh" ? "构建 TF-IDF 词表..." : "Building TF-IDF vocabulary...");
  await yieldTick();
  const { df, docTermCounts } = corpus;
  const vocab = topicVocabulary(D, maxVocab, corpus);

  const V = vocab.length;
  if (V < 2) {
    const sparseMsg = lang === "zh" ? "有效特征词不足，无法提取稳定的潜在主题，建议扩大时间或批次范围。" : "Insufficient distinct terms to extract topics. Try widening the scope.";
    return {
      summary: { taskType: "topic_modeling", algorithmVersion: TOPIC_ALGO_VERSION, sampleCount: D, vocabularySize: V, numTopics: 0, unassignedCount: D, topics: [], byTarget: [], summaryText: sparseMsg, summaryBullets: [] },
      items: docs.map((d) => ({ contentId: d.id, topicIndex: null, topicScore: null })),
    };
  }

  const vocabIdx = new Map(vocab.map((t, idx) => [t, idx]));
  const rows: Array<Array<[number, number]>> = [];
  const idf = vocab.map(term => Math.log((D + 1) / (df.get(term)! + 1)) + 1);
  let activeCount = 0;

  for (let i = 0; i < D; i++) {
    const entries: Array<[number, number]> = [];
    let normSq = 0;
    for (const [term, tf] of docTermCounts[i].entries()) {
      const col = vocabIdx.get(term);
      if (col === undefined) continue;
      const val = (1 + Math.log(tf)) * idf[col];
      entries.push([col, val]); normSq += val * val;
    }
    if (normSq > 0) {
      const inv = 1 / Math.sqrt(normSq);
      for (const e of entries) e[1] *= inv;
      activeCount++;
    }
    rows.push(entries);
  }

  const autoSelect = options.numTopics === undefined;
  let requestedK: number;
  let candidateKs: number[] | undefined;

  if (!autoSelect) {
    requestedK = Math.max(2, Math.min(16, options.numTopics!));
  } else if (activeCount < 10) {
    requestedK = Math.min(3, Math.max(2, Math.floor(activeCount / 2)));
  } else {
    const defaultLow = activeCount >= 80 ? 5 : activeCount >= 25 ? 3 : 2;
    const kLow = Math.max(2, options.autoKRange?.[0] ?? defaultLow);
    const kHigh = Math.min(options.autoKRange?.[1] ?? Math.min(10, Math.max(4, Math.round(Math.sqrt(activeCount / 2)))), V - 1, Math.max(kLow, Math.floor(activeCount / 3)));
    requestedK = Math.max(kLow, Math.min(kHigh, 5));
    if (kHigh > kLow) candidateKs = Array.from({ length: kHigh - kLow + 1 }, (_, idx) => kLow + idx);
  }

  const effectiveK = Math.min(requestedK, V, Math.max(1, Math.floor(activeCount / 2) || 1));
  await options.onProgress?.(35, "NMF factorization");
  const nmfRes = await runSparseNmf({ rows, vocabSize: V, effectiveK, candidateKs, seed: 20261124, signal: options.signal });

  const K = nmfRes.selectedK, H = nmfRes.H;
  const minConf = options.minTopicConfidence ?? (D >= 20 && K >= 3 ? Math.max(0.18, 1.12 / K) : 0.0);
  const topicAssignments: Array<{ docIdx: number; topicIdx: number | null; score: number }> = [];
  const docsPerTopic: Array<Array<{ docIdx: number; score: number }>> = Array.from({ length: K }, () => []);
  let unassignedCount = 0, lowConfidenceUnassignedCount = 0;

  for (let d = 0; d < D; d++) {
    if (rows[d].length === 0 || nmfRes.normW[d] <= 1e-6) {
      unassignedCount++; topicAssignments.push({ docIdx: d, topicIdx: null, score: 0 }); continue;
    }
    const bestK = nmfRes.bestK[d], shareScore = Number(nmfRes.shareScore[d].toFixed(4));
    if ((options.minTopicConfidence !== undefined && shareScore < options.minTopicConfidence) ||
        (D >= 20 && K >= 3 && shareScore < minConf && nmfRes.margin[d] < 0.045)) {
      unassignedCount++; lowConfidenceUnassignedCount++;
      topicAssignments.push({ docIdx: d, topicIdx: null, score: 0 }); continue;
    }
    topicAssignments.push({ docIdx: d, topicIdx: bestK, score: shareScore });
    docsPerTopic[bestK].push({ docIdx: d, score: shareScore });
  }

  const allBuckets = [...new Set(docs.map((d) => d.bucket).filter((b): b is string => Boolean(b)))].sort();
  const splitBucket = allBuckets.length >= 2 ? allBuckets[Math.floor(allBuckets.length / 2)] : null;
  let corpusBefore = 0, corpusAfter = 0;
  if (splitBucket) for (const d of docs) if (d.bucket) { if (d.bucket < splitBucket) corpusBefore++; else corpusAfter++; }

  const rawTopics = Array.from({ length: K }, (_, k) => {
    const termWeights: Array<{ term: string; weight: number }> = [];
    let weightSum = 0;
    for (let v = 0; v < V; v++) weightSum += H[k * V + v];
    for (let v = 0; v < V; v++) {
      const w = H[k * V + v];
      if (w > 0) termWeights.push({ term: vocab[v], weight: weightSum > 0 ? Number((w / weightSum).toFixed(4)) : 0 });
    }
    termWeights.sort((a, b) => b.weight - a.weight || a.term.localeCompare(b.term));
    const members = [...docsPerTopic[k]].sort((a, b) => b.score - a.score || docs[b.docIdx].engagementScore - docs[a.docIdx].engagementScore || docs[a.docIdx].id.localeCompare(docs[b.docIdx].id));
    return { origK: k, topTerms: termWeights.slice(0, 8), members };
  }).filter((t) => t.members.length > 0);

  rawTopics.sort((a, b) => b.members.length - a.members.length || a.origK - b.origK);
  const origToFinal = new Map<number, number>();
  rawTopics.forEach((rt, finalIdx) => origToFinal.set(rt.origK, finalIdx));

  const assignedTotal = Math.max(1, D - unassignedCount);
  const maxEng = Math.max(1, ...docs.map((d) => Math.max(0, d.engagementScore)));

  const topics: L3TopicItem[] = rawTopics.map((rt, idx) => {
    const cleanTitle = pruneSubsumedTerms(rt.topTerms, 3).join(" / ");
    const label = `${lang === "zh" ? "主题" : "Topic"} ${idx + 1}: ${cleanTitle}`;
    const avgScore = rt.members.length ? Number((rt.members.reduce((acc, m) => acc + m.score, 0) / rt.members.length).toFixed(3)) : 0;
    const nativeScores: number[] = [], authorSet = new Set<string>(), bucketCounts = new Map<string, number>();
    let sumScore = 0, sentSum = 0, beforeCount = 0, afterCount = 0;
    const sentCounts = { positive: 0, neutral: 0, negative: 0, unclassified: 0 };

    for (const m of rt.members) {
      const d = docs[m.docIdx], sc = d.nativeScore !== undefined ? d.nativeScore : d.engagementScore;
      if (sc !== null && Number.isFinite(sc)) { nativeScores.push(sc); sumScore += sc; }
      if (d.author) authorSet.add(`${d.platform}:${d.author.toLowerCase()}`);
      const sRes = scoreBilingualSentiment([d.title, d.text].filter(Boolean).join(" "));
      sentCounts[sRes.label] += 1; sentSum += sRes.score;
      if (d.bucket) {
        bucketCounts.set(d.bucket, (bucketCounts.get(d.bucket) ?? 0) + 1);
        if (splitBucket) { if (d.bucket < splitBucket) beforeCount++; else afterCount++; }
      }
    }
    nativeScores.sort((a, b) => a - b);
    const sharePct = Number(((rt.members.length / D) * 100).toFixed(1));
    const deltaSharePctPoints = splitBucket ? Number((((corpusAfter ? afterCount / corpusAfter : 0) - (corpusBefore ? beforeCount / corpusBefore : 0)) * 100).toFixed(1)) : 0;
    const growthPct = splitBucket && beforeCount > 0 ? Number((((afterCount - beforeCount) / beforeCount) * 100).toFixed(1)) : null;
    const status: NonNullable<L3TopicItem["momentum"]>["status"] = splitBucket && beforeCount === 0 && afterCount >= 2 ? "emerging"
      : deltaSharePctPoints >= 3.0 || (growthPct !== null && growthPct >= 35 && afterCount >= 3) ? "rising"
      : deltaSharePctPoints <= -3.0 || (growthPct !== null && growthPct <= -35 && beforeCount >= 3) ? "fading"
      : sharePct >= 25 ? "hot" : "steady";

    const pool = rt.members.slice(0, 24), chosen: typeof pool = [], seenAuthors = new Set<string>();
    const words = new Map(pool.map(({ docIdx }) => [docIdx,
      new Set([...docTermCounts[docIdx].keys()].filter(term => !term.includes(" ")))]));
    while (chosen.length < 4 && chosen.length < pool.length) {
      let best: (typeof pool)[number] | undefined, bestMmr = -Infinity;
      for (const cand of pool) {
        if (chosen.some((c) => c.docIdx === cand.docIdx)) continue;
        const candDoc = docs[cand.docIdx], candSet = words.get(cand.docIdx)!;
        let maxOv = 0;
        for (const prev of chosen) {
          const prevSet = words.get(prev.docIdx)!;
          let inter = 0; for (const t of candSet) if (prevSet.has(t)) inter++;
          maxOv = Math.max(maxOv, inter / Math.max(1, candSet.size + prevSet.size - inter));
        }
        const mmr = 0.65 * cand.score + 0.15 * (Math.log1p(Math.max(0, candDoc.engagementScore)) / Math.log1p(maxEng)) - 0.35 * maxOv - (candDoc.author && seenAuthors.has(candDoc.author.toLowerCase()) ? 0.15 : 0);
        if (mmr > bestMmr) { bestMmr = mmr; best = cand; }
      }
      if (!best) break;
      chosen.push(best);
      if (docs[best.docIdx].author) seenAuthors.add(docs[best.docIdx].author!.toLowerCase());
    }

    return {
      topicIndex: idx, label, cleanTitle, topTerms: rt.topTerms, docCount: rt.members.length, sharePct, avgScore,
      engagement: { sumScore: Number(sumScore.toFixed(2)), medianScore: quantile(nativeScores, 0.5), p90Score: quantile(nativeScores, 0.9), uniqueAuthors: authorSet.size },
      momentum: { beforeCount, afterCount, growthPct, deltaSharePctPoints, status, sparkline: allBuckets.map((b) => ({ bucket: b, count: bucketCounts.get(b) ?? 0 })) },
      sentiment: { ...sentCounts, netPolarity: rt.members.length ? Number((sentSum / rt.members.length).toFixed(4)) : 0 },
      representativeIds: rt.members.slice(0, 12).map((m) => docs[m.docIdx].id),
      representativeExcerpts: chosen.map((m) => ({ contentId: docs[m.docIdx].id, title: docs[m.docIdx].title, excerpt: analysisExcerpt(docs[m.docIdx].text, 160), platform: docs[m.docIdx].platform })),
    };
  });

  const targetTopicCounts = new Map<string, { targetKey: string; targetLabel: string; total: number; counts: Map<number, number> }>();
  const finalAssignments: L3ItemAssignment[] = topicAssignments.map((a) => {
    const finalIdx = a.topicIdx === null ? null : (origToFinal.get(a.topicIdx) ?? null);
    const doc = docs[a.docIdx];
    for (const tk of doc.targetKeys) {
      let entry = targetTopicCounts.get(tk.key);
      if (!entry) { entry = { targetKey: tk.key, targetLabel: tk.label, total: 0, counts: new Map() }; targetTopicCounts.set(tk.key, entry); }
      entry.total += 1;
      if (finalIdx !== null) entry.counts.set(finalIdx, (entry.counts.get(finalIdx) ?? 0) + 1);
    }
    return { contentId: doc.id, topicIndex: finalIdx, topicScore: finalIdx !== null ? a.score : null };
  });

  const byTarget: L3TopicSummary["byTarget"] = [...targetTopicCounts.values()].map((t) => ({
    targetKey: t.targetKey, targetLabel: t.targetLabel,
    topicCounts: topics.map((tp) => {
      const cnt = t.counts.get(tp.topicIndex) ?? 0;
      return { topicIndex: tp.topicIndex, count: cnt, sharePct: t.total > 0 ? Number(((cnt / t.total) * 100).toFixed(1)) : 0 };
    }),
  }));

  const topTopic = topics[0], bullets: string[] = [];
  if (topics.length > 0 && lang === "zh") {
    bullets.push(`基于 NMF 对 ${D.toLocaleString("en-US")} 条文本提取出 ${topics.length} 个主要话题主题（词表 ${V} 词，凝聚度 NPMI=${nmfRes.coherenceNpmi.toFixed(3)}）；最大主题「${topTopic.label}」覆盖 ${topTopic.docCount} 条内容（占总量 ${topTopic.sharePct}%）。`);
    if (unassignedCount > 0) bullets.push(`有 ${unassignedCount} 条过短或低置信度文本未归类（有效分配率 ${((assignedTotal / D) * 100).toFixed(1)}%）。`);
  } else if (topics.length > 0) {
    bullets.push(`Extracted ${topics.length} topics via deterministic NMF across ${D.toLocaleString("en-US")} items (${V} vocab terms, NPMI=${nmfRes.coherenceNpmi.toFixed(3)}). Top topic "${topTopic.label}" covers ${topTopic.docCount} items (${topTopic.sharePct}%).`);
  }

  return {
    summary: {
      taskType: "topic_modeling", algorithmVersion: TOPIC_ALGO_VERSION, sampleCount: D, vocabularySize: V,
      solver: { nIter: nmfRes.nIter, converged: nmfRes.converged, requestedTopics: requestedK, requestedMaxVocab: maxVocab, autoSelectedK: autoSelect, coherenceNpmi: nmfRes.coherenceNpmi, ...(nmfRes.candidateScores ? { candidateScores: nmfRes.candidateScores } : {}), lowConfidenceUnassignedCount },
      numTopics: topics.length, unassignedCount, topics, byTarget, summaryText: bullets[0] ?? "", summaryBullets: bullets,
    },
    items: finalAssignments,
  };
}
