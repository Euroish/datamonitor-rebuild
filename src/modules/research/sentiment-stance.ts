import type { AnalyticsSentimentOscillatorPoint } from "../../../packages/contracts/src/analytics";
import type { TextReference } from "../../../packages/contracts/src/research-findings";
import { literalPattern } from "../../shared/text/features";
import { classifyEmotionTone, scoreBilingualSentiment, type EmotionTone } from "../../shared/text/sentiment";
import { documentReference, sentences, type AnalyticsDocument } from "./analytics-text";

type TargetDescriptor = {
  target: string;
  aliases: string[];
  discoverySource: "explicit" | "auto_entity" | "auto_aspect";
  regex: RegExp;
};

const SENTENCE_OPENERS = new Set([
  "the", "this", "that", "these", "those", "what", "when", "where", "which", "who", "why", "how",
  "if", "for", "with", "without", "after", "before", "does", "did", "can", "could", "should", "would",
  "anyone", "somebody", "everyone", "looking", "switched", "just", "have", "has", "had", "here", "there",
  "many", "most", "some", "every", "another", "other", "still", "also", "even", "only", "please", "thanks",
]);

const ASPECT_CATALOG: ReadonlyArray<{ labelEn: string; labelZh: string; aliases: string[] }> = [
  { labelEn: "pricing", labelZh: "价格与收费", aliases: ["price", "pricing", "cost", "subscription", "expensive", "affordable", "价格", "收费", "太贵", "性价比"] },
  { labelEn: "performance", labelZh: "性能与速度", aliases: ["fast", "faster", "slow", "slower", "latency", "speed", "performance", "速度", "性能", "流畅", "卡顿"] },
  { labelEn: "reliability", labelZh: "稳定性与故障", aliases: ["crash", "crashes", "crashing", "bug", "buggy", "stable", "reliable", "outage", "稳定", "崩溃", "报错", "故障"] },
  { labelEn: "cleaning", labelZh: "清洗与异味", aliases: ["clean", "cleaning", "wash", "dishwasher", "mold", "odor", "smell", "清洗", "好洗", "难洗", "异味", "发霉"] },
  { labelEn: "seal_lid", labelZh: "密封与瓶盖吸管", aliases: ["leak", "leaks", "leaking", "seal", "lid", "straw", "漏水", "防漏", "密封", "吸管"] },
];

export function bucketStepMs(bucket?: "1h" | "6h" | "1d" | "1w"): number {
  if (bucket === "1h") return 3_600_000;
  if (bucket === "6h") return 21_600_000;
  if (bucket === "1w") return 7 * 86_400_000;
  return 86_400_000;
}

function discoverTargets(docs: readonly AnalyticsDocument[], maxTargets: number, preferZh: boolean): TargetDescriptor[] {
  const D = docs.length;
  if (D === 0) return [];
  const minDf = D >= 25 ? Math.max(2, Math.floor(D * 0.02)) : 2;
  const entityDf = new Map<string, { display: string; docs: Set<string> }>();
  for (const doc of docs) {
    const text = `${doc.title ?? ""}\n${doc.body ?? ""}`;
    for (const m of text.matchAll(/(?:^|[\s([{"'“‘])([A-Z][A-Za-z0-9.+_-]{2,22})\b/gm)) {
      const token = m[1], low = token.toLowerCase();
      if (SENTENCE_OPENERS.has(low)) continue;
      const prev = entityDf.get(low) ?? { display: token, docs: new Set() };
      prev.docs.add(doc.id);
      entityDf.set(low, prev);
    }
  }
  const out: Array<TargetDescriptor & { df: number }> = [];
  for (const [, entry] of entityDf.entries()) {
    if (entry.docs.size >= minDf && entry.docs.size <= Math.max(minDf + 1, Math.floor(D * 0.85))) {
      out.push({ target: entry.display, aliases: [entry.display], discoverySource: "auto_entity", regex: new RegExp(literalPattern([entry.display]), "iu"), df: entry.docs.size });
    }
  }
  for (const asp of ASPECT_CATALOG) {
    const regex = new RegExp(literalPattern(asp.aliases), "iu");
    let count = 0;
    for (const doc of docs) if (regex.test(`${doc.title ?? ""}\n${doc.body ?? ""}`)) count++;
    if (count >= minDf) out.push({ target: preferZh ? asp.labelZh : asp.labelEn, aliases: asp.aliases, discoverySource: "auto_aspect", regex, df: count });
  }
  return out.sort((a, b) => (a.discoverySource !== b.discoverySource ? (a.discoverySource === "auto_entity" ? -1 : 1) : 0) || b.df - a.df || a.target.localeCompare(b.target)).slice(0, maxTargets);
}

type SplitSubclause = { text: string; ref: TextReference; contrastiveFromPrev: boolean };

function splitSentenceSubclauses(doc: AnalyticsDocument): SplitSubclause[][] {
  const splitRe = /([,，;；\r\n]+|\b(?:but|however|whereas|although|yet|and)\b|但是|可是|不过|然而|而且|但)/giu;
  const contrastRe = /\b(?:but|however|whereas|although|yet)\b|但是|可是|不过|然而|但/iu;
  return sentences(doc).map((sentence) => {
    const parts: SplitSubclause[] = [];
    let start = 0, nextContrastive = false;
    const append = (end: number, isContrast: boolean) => {
      const raw = sentence.text.slice(start, end), trimmed = raw.trim();
      if (trimmed) {
        const offset = start + raw.indexOf(trimmed);
        parts.push({ text: trimmed, ref: documentReference(doc, sentence.ref.field, sentence.ref.start + offset, sentence.ref.start + offset + trimmed.length), contrastiveFromPrev: isContrast });
      }
    };
    for (const match of sentence.text.matchAll(splitRe)) {
      append(match.index!, nextContrastive);
      nextContrastive = contrastRe.test(match[0]);
      start = match.index! + match[0].length;
    }
    append(sentence.text.length, nextContrastive);
    return parts;
  });
}

export function evaluateTargetStances(
  selectedDocs: readonly AnalyticsDocument[],
  options: { stanceTargets?: readonly string[]; autoDiscoverTargets?: boolean; maxAutoTargets?: number; preferZh?: boolean },
) {
  const descriptors: TargetDescriptor[] = options.stanceTargets?.length
    ? options.stanceTargets.map((t) => ({ target: t, aliases: [t], discoverySource: "explicit" as const, regex: new RegExp(literalPattern([t]), "iu") }))
    : options.autoDiscoverTargets !== false ? discoverTargets(selectedDocs, options.maxAutoTargets ?? 8, Boolean(options.preferZh)) : [];

  const nodes: Record<string, TextReference[]> = {};
  if (!descriptors.length) return { stance: [], nodes };
  const docSubclauses = new Map(selectedDocs.map((d) => [d.id, splitSentenceSubclauses(d)]));

  const stance = descriptors.map((desc) => {
    const counts = { support: 0, oppose: 0, mixed: 0, unclassified: 0 };
    const allEvidence: Array<{ contentId: string; label: "support" | "oppose" | "mixed" | "unclassified"; rule: string; reference: TextReference }> = [];
    for (const doc of selectedDocs) {
      const matched: Array<{ ref: TextReference; polarity: "positive" | "neutral" | "negative" | "unclassified" }> = [];
      for (const subs of docSubclauses.get(doc.id) ?? []) {
        for (let k = 0; k < subs.length; k++) {
          const cur = subs[k];
          if (!desc.regex.test(cur.text)) continue;
          const baseSent = scoreBilingualSentiment(cur.text);
          let effectivePol = baseSent.label;
          const next = subs[k + 1];
          if (next && next.contrastiveFromPrev && !descriptors.some((o) => o.regex.test(next.text))) {
            const nextSent = scoreBilingualSentiment(next.text);
            if (nextSent.label !== "unclassified") {
              const blended = 0.45 * baseSent.score + 1.55 * nextSent.score;
              effectivePol = blended >= 0.15 ? "positive" : blended <= -0.15 ? "negative" : "neutral";
            }
          }
          matched.push({ ref: cur.ref, polarity: effectivePol });
        }
      }
      if (!matched.length) continue;
      const pols = matched.map((m) => m.polarity);
      const label = pols.includes("positive") && pols.includes("negative") ? "mixed" : pols.includes("positive") ? "support" : pols.includes("negative") ? "oppose" : "unclassified";
      counts[label]++;
      for (const m of matched) allEvidence.push({ contentId: doc.id, label, rule: "target_clause_lexicon", reference: m.ref });
    }
    nodes[`stance:${desc.target}`] = allEvidence.map((e) => e.reference);
    for (const pol of ["support", "oppose", "mixed"] as const) {
      const subset = allEvidence.filter((e) => e.label === pol).map((e) => e.reference);
      if (subset.length) nodes[`stance:${desc.target}:${pol}`] = subset;
    }
    const polarized = counts.support + counts.oppose + counts.mixed;
    return { target: desc.target, discoverySource: desc.discoverySource, counts, netStancePct: polarized > 0 ? Number((((counts.support - counts.oppose) / polarized) * 100).toFixed(1)) : null, evidence: allEvidence.slice(0, 20) };
  });
  return { stance, nodes };
}

export function buildSentimentOscillatorAndEmotions(
  items: ReadonlyArray<{ contentId: string; sentimentLabel?: string; sentimentScore?: number }>,
  docById: ReadonlyMap<string, AnalyticsDocument>,
  stepMs: number,
) {
  const buckets = new Map<string, { positive: number; neutral: number; negative: number; unclassified: number; weightedSum: number; weightTotal: number }>();
  const toneCounts: Record<EmotionTone, number> = { praise: 0, frustration: 0, question: 0, skepticism: 0, informative: 0 };

  for (const item of items) {
    const doc = docById.get(item.contentId);
    if (!doc) continue;
    const lbl = (item.sentimentLabel ?? "unclassified") as "positive" | "neutral" | "negative" | "unclassified";
    const sc = item.sentimentScore ?? 0;
    toneCounts[classifyEmotionTone(`${doc.title ?? ""} ${doc.body ?? ""}`, { label: lbl, score: sc })] += 1;
    if (!doc.ts) continue;
    const ms = Date.parse(doc.ts);
    if (!Number.isFinite(ms)) continue;
    const key = new Date(Math.floor(ms / stepMs) * stepMs).toISOString();
    const b = buckets.get(key) ?? { positive: 0, neutral: 0, negative: 0, unclassified: 0, weightedSum: 0, weightTotal: 0 };
    b[lbl] += 1;
    if (lbl !== "unclassified") { const w = 1 + Math.log1p(Math.max(0, doc.engagement)); b.weightedSum += sc * w; b.weightTotal += w; }
    buckets.set(key, b);
  }

  const sortedKeys = [...buckets.keys()].sort();
  const vols = sortedKeys.map((k) => { const b = buckets.get(k)!; return b.positive + b.neutral + b.negative + b.unclassified; }).sort((a, b) => a - b);
  const medVol = vols.length ? vols[Math.floor(vols.length / 2)] : 0;
  let emaFast = 0, emaSlow = 0, prevWeighted = 0;
  const alphaFast = 0.5, alphaSlow = 0.25;
  const trend: Array<Record<string, number | string>> = [];
  const oscillator: AnalyticsSentimentOscillatorPoint[] = [];

  sortedKeys.forEach((bucket, idx) => {
    const b = buckets.get(bucket)!, classified = b.positive + b.neutral + b.negative, totalVol = classified + b.unclassified;
    const netIdx = classified > 0 ? Number(((b.positive - b.negative) / classified).toFixed(4)) : 0;
    const weightedIdx = b.weightTotal > 0 ? Number((b.weightedSum / b.weightTotal).toFixed(4)) : 0;
    if (idx === 0) { emaFast = weightedIdx; emaSlow = weightedIdx; }
    else { emaFast = alphaFast * weightedIdx + (1 - alphaFast) * emaFast; emaSlow = alphaSlow * weightedIdx + (1 - alphaSlow) * emaSlow; }
    let divergence: "bullish" | "bearish" | null = null;
    if (sortedKeys.length >= 3 && totalVol >= Math.max(3, medVol * 1.35)) {
      if (weightedIdx - prevWeighted <= -0.2 || (weightedIdx <= -0.25 && emaFast < emaSlow - 0.05)) divergence = "bearish";
      else if (weightedIdx - prevWeighted >= 0.2 || (weightedIdx >= 0.25 && emaFast > emaSlow + 0.05)) divergence = "bullish";
    }
    prevWeighted = weightedIdx;
    trend.push({ bucket, positive: b.positive, neutral: b.neutral, negative: b.negative, unclassified: b.unclassified });
    oscillator.push({ bucket, positive: b.positive, neutral: b.neutral, negative: b.negative, unclassified: b.unclassified, netSentimentIndex: netIdx, weightedSentimentIndex: weightedIdx, emaFast: Number(emaFast.toFixed(4)), emaSlow: Number(emaSlow.toFixed(4)), volumeSentimentDivergence: divergence });
  });

  const totalItems = Math.max(1, items.length);
  const emotions = (["praise", "frustration", "question", "skepticism", "informative"] as const).map((tone) => ({ tone, count: toneCounts[tone], sharePct: Number(((toneCounts[tone] / totalItems) * 100).toFixed(1)) }));
  return { trend, oscillator, emotions };
}
