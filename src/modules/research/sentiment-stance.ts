import type { AnalyticsSentimentOscillatorPoint } from "../../../packages/contracts/src/analytics";
import type { TextReference } from "../../../packages/contracts/src/research-findings";
import { literalPattern } from "../../shared/text/features";
import { classifyEmotionTone, scoreBilingualSentiment, type EmotionTone } from "../../shared/text/sentiment";
import { sentenceClauses, sentences, type AnalyticsDocument } from "./analytics-text";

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

type Label = "support" | "oppose" | "mixed" | "unclassified";
type Evidence = { contentId: string; label: Label; rule: string; reference: TextReference };
type Hit = { target: TargetDescriptor; start: number; end: number };
type Match = { reference: TextReference; direction: number; rule: string };

function comparisonDirection(text: string, left: Hit, right: Hit) {
  if (left.end > right.start) return undefined;
  const before = text.slice(0, left.start);
  const between = text.slice(left.end, right.start).trim();
  const after = text.slice(right.end);
  let direction: number;
  if (/\b(?:better|worse)\s+than$/iu.test(between)) direction = /\bworse\b/iu.test(between) ? -1 : 1;
  else if (/\bprefer\s*$/iu.test(before) && /^(?:over|to)$/iu.test(between)) direction = 1;
  else if (between === "比" && /^\s*更?[好差]/u.test(after)) direction = /^\s*更?差/u.test(after) ? -1 : 1;
  else return undefined;
  if (/[?？]|\b(?:not|never|no|isn't|isn’t|don't|don’t|if|whether)\b|不比|未必|并非|是否|如果/iu.test(text)) return 0;
  return direction;
}

function matchedClauses(sentence: ReturnType<typeof sentences>[number], targets: TargetDescriptor[]) {
  return sentenceClauses(sentence).map(({ text, ref }) => {
    const hits: Hit[] = [];
    for (const target of targets) {
      const match = target.regex.exec(text);
      if (match) hits.push({ target, start: match.index, end: match.index + match[0].length });
    }
    return { text, ref, hits };
  });
}

function contrastEvidence(sentence: ReturnType<typeof sentences>[number], parts: ReturnType<typeof matchedClauses>, at: number) {
  const next = parts[at + 1], current = parts[at];
  if (!next || next.hits.length) return;
  const offset = sentence.ref.start;
  const gap = sentence.text.slice(current.ref.end - offset, next.ref.start - offset);
  if (!/\b(?:but|however|whereas|although|yet)\b|但是|可是|不过|然而|但/iu.test(gap)) return;
  // A new named subject may be outside the configured watchlist.
  if (/^[A-Z][\w.+-]*\s+(?:is|was|has|does|seems|feels|works)\b/u.test(next.text) && !/^(?:It|This|That)\b/u.test(next.text)) return;
  const tail = scoreBilingualSentiment(next.text);
  if (tail.label === "unclassified") return;
  const text = sentence.text.slice(current.ref.start - offset, next.ref.end - offset);
  return { reference: { ...current.ref, end: next.ref.end, text }, score: tail.score };
}

function documentMatches(doc: AnalyticsDocument, targets: TargetDescriptor[]) {
  const matches = new Map<TargetDescriptor, Match[]>();
  if (!targets.some(t => t.regex.test(doc.body ?? "") || t.regex.test(doc.title ?? ""))) return matches;
  function record(target: TargetDescriptor, reference: TextReference, direction: number, rule: string) {
    const list = matches.get(target) ?? [];
    list.push({ reference, direction, rule });
    matches.set(target, list);
  }
  for (const sentence of sentences(doc)) {
    const parts = matchedClauses(sentence, targets);
    for (const [i, { hits, text, ref }] of parts.entries()) {
      if (!hits.length) continue;
      if (hits.length === 2) {
        const [left, right] = hits.sort((a, b) => a.start - b.start);
        const direction = comparisonDirection(text, left, right);
        if (direction !== undefined) {
          record(left.target, ref, direction, "target_comparison");
          record(right.target, ref, -direction, "target_comparison");
          continue;
        }
      }
      const base = scoreBilingualSentiment(text);
      const tail = contrastEvidence(sentence, parts, i);
      const score = tail ? 0.45 * base.score + 1.55 * tail.score : base.score;
      const direction = score >= 0.15 ? 1 : score <= -0.15 ? -1 : 0;
      for (const hit of hits) record(hit.target, tail?.reference ?? ref, direction, "target_clause_lexicon");
    }
  }
  return matches;
}

function stanceLabel(matches: Match[]): Label {
  const positive = matches.some(m => m.direction > 0);
  const negative = matches.some(m => m.direction < 0);
  if (positive && negative) return "mixed";
  return positive ? "support" : negative ? "oppose" : "unclassified";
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
  const results = new Map(descriptors.map(desc => {
    nodes["stance:" + desc.target] = [];
    return [desc, { counts: { support: 0, oppose: 0, mixed: 0, unclassified: 0 }, evidence: [] as Evidence[] }];
  }));
  for (const doc of selectedDocs) {
    for (const [desc, matches] of documentMatches(doc, descriptors)) {
      const result = results.get(desc)!;
      const label = stanceLabel(matches);
      result.counts[label]++;
      const key = "stance:" + desc.target;
      for (const { reference, rule } of matches) {
        nodes[key].push(reference);
        if (label !== "unclassified") (nodes[key + ":" + label] ??= []).push(reference);
        if (result.evidence.length < 20) result.evidence.push({ contentId: doc.id, label, rule, reference });
      }
    }
  }
  const stance = descriptors.map(desc => {
    const { counts, evidence } = results.get(desc)!;
    const polarized = counts.support + counts.oppose + counts.mixed;
    const netStancePct = polarized ? Number((((counts.support - counts.oppose) / polarized) * 100).toFixed(1)) : null;
    return { target: desc.target, discoverySource: desc.discoverySource, counts, netStancePct, evidence };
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
  const vols = [...buckets.values()].map(b => b.positive + b.neutral + b.negative).filter(n => n > 0).sort((a, b) => a - b);
  const middle = Math.floor(vols.length / 2);
  const medVol = vols.length === 0 ? 0 : (vols[middle] + vols[Math.floor((vols.length - 1) / 2)]) / 2;
  let emaFast = 0, emaSlow = 0, prevWeighted: number | undefined;
  const alphaFast = 0.5, alphaSlow = 0.25;
  const trend: Array<Record<string, number | string>> = [];
  const oscillator: AnalyticsSentimentOscillatorPoint[] = [];

  sortedKeys.forEach((bucket) => {
    const b = buckets.get(bucket)!, classified = b.positive + b.neutral + b.negative;
    const netIdx = classified > 0 ? Number(((b.positive - b.negative) / classified).toFixed(4)) : 0;
    const weightedIdx = b.weightTotal > 0 ? Number((b.weightedSum / b.weightTotal).toFixed(4)) : 0;
    if (classified > 0) {
      emaFast = prevWeighted === undefined ? weightedIdx : alphaFast * weightedIdx + (1 - alphaFast) * emaFast;
      emaSlow = prevWeighted === undefined ? weightedIdx : alphaSlow * weightedIdx + (1 - alphaSlow) * emaSlow;
    }
    let divergence: "bullish" | "bearish" | null = null;
    if (prevWeighted !== undefined && vols.length >= 3 && classified >= Math.max(3, medVol * 1.35)) {
      if (weightedIdx - prevWeighted <= -0.2 || (weightedIdx <= -0.25 && emaFast < emaSlow - 0.05)) divergence = "bearish";
      else if (weightedIdx - prevWeighted >= 0.2 || (weightedIdx >= 0.25 && emaFast > emaSlow + 0.05)) divergence = "bullish";
    }
    if (classified > 0) prevWeighted = weightedIdx;
    trend.push({ bucket, positive: b.positive, neutral: b.neutral, negative: b.negative, unclassified: b.unclassified });
    oscillator.push({ bucket, positive: b.positive, neutral: b.neutral, negative: b.negative, unclassified: b.unclassified, netSentimentIndex: netIdx, weightedSentimentIndex: weightedIdx, emaFast: Number(emaFast.toFixed(4)), emaSlow: Number(emaSlow.toFixed(4)), volumeSentimentDivergence: divergence });
  });

  const totalItems = Math.max(1, items.length);
  const emotions = (["praise", "frustration", "question", "skepticism", "informative"] as const).map((tone) => ({ tone, count: toneCounts[tone], sharePct: Number(((toneCounts[tone] / totalItems) * 100).toFixed(1)) }));
  return { trend, oscillator, emotions };
}
