import { createHash } from "node:crypto";
import type { AnalyticsModule } from "../../../packages/contracts/src/analytics";
import type { NeedBucket, OpportunityDisposition, ProductSelectionRole, TextReference } from "../../../packages/contracts/src/research-findings";
import { extractTfIdfKeywords, tokenizeText } from "../../shared/text/analysis";
import { classifyProductSelectionRoles, findCommercialNeeds } from "../../shared/text/need-expressions";
import { scoreBilingualSentiment } from "../../shared/text/sentiment";
import { clauses, sentences, type AnalyticsDocument } from "./analytics-text";
import { extractCorpusSwitchingGraph } from "./switching-graph";

export const PAIN_METHOD = "statistical-pain-clusters-v3";
type Parameters = Extract<AnalyticsModule, { id: "pain_points" }>["parameters"];
type Fields = { expectation: TextReference | null; constraint: TextReference | null; alternative: TextReference | null };
type Candidate = { doc: AnalyticsDocument; bucket: NeedBucket; ref: TextReference; terms: Set<string>; vec: Map<string, number>; fields: Fields; duplicateOf: Candidate | null; unresolved: boolean };

const patterns = {
  expectation: /\b(?:i|we)\s+(?:need|want|wish|hope|would\s+like)\b|\b(?:must|should)\s+(?:support|allow|provide|work|have)\b|(?:我|我们)?(?:需要|希望|想要)|最好|期望/iu,
  constraint: /\b(?:must|cannot|can['’]t|without|no\s+straw|strawless|only|under|less\s+than|budget|limited\s+to|at\s+most|dishwasher[\s-]safe|leak[\s-]proof)\b|必须|只能|不能|不要吸管|无吸管|预算|不得|不超过|离线|隐私|洗碗机/iu,
  alternative: /\b(?:alternatives?\s+to|switch(?:ed|ing)?\s+(?:from|to)|instead\s+of|replac(?:e[ds]?|ing)|migrat(?:e[ds]?|ing)\s+(?:to|from)|ditched)\b|替代|平替|改用|换成|切换到/iu,
};
const UNRESOLVED_RE = /\b(?:still\s+(?:broken|leaks?|crashing|failing)|no\s+(?:fix|solution|workaround)|workaround\s+(?:fails?|failed|doesn['’]t\s+work)|nothing\s+works|returned\s+it|gave\s+up)\b|还是(?:不行|漏水|报错|有异味)|依然(?:漏水|有异味|崩溃)|没解决|无法解决|没有办法|只能退货/iu;
const normalized = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, "");

function isoWeekBucket(isoTs: string | null | undefined): string | null {
  const ms = isoTs ? Date.parse(isoTs) : NaN;
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms), utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  utc.setUTCDate(utc.getUTCDate() + 4 - (utc.getUTCDay() || 7));
  const y0 = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  return `${utc.getUTCFullYear()}-W${String(Math.ceil(((utc.getTime() - y0.getTime()) / 86_400_000 + 1) / 7)).padStart(2, "0")}`;
}

function threadRootKey(doc: AnalyticsDocument): string {
  const rootRef = doc.references?.find((r) => r.relation === "thread_root")?.externalId;
  if (rootRef) return `${doc.platform}:root:${rootRef}`;
  const convId = typeof doc.platformDetails?.conversationId === "string" ? doc.platformDetails.conversationId : null;
  return convId ? `${doc.platform}:conv:${convId}` : `${doc.platform}:doc:${doc.externalId ?? doc.id}`;
}

function explicitFields(context: ReturnType<typeof sentences>): Fields {
  const fields: Fields = { expectation: null, constraint: null, alternative: null };
  for (const key of Object.keys(patterns) as Array<keyof Fields>) {
    for (const part of context) {
      const match = patterns[key].exec(part.text);
      if (match && !/\b(?:not|never|no)\s*$|(?:不|无需|不用)$/iu.test(part.text.slice(0, match.index))) { fields[key] = part.ref; break; }
    }
  }
  return fields;
}

function cosineSparse(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>) {
  let dot = 0, shared = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const [term, w] of small) { const bw = large.get(term); if (bw !== undefined) { dot += w * bw; shared += 1; } }
  return { cosine: dot, shared };
}

function addToCentroid(centroid: Map<string, number>, vec: ReadonlyMap<string, number>, countBefore: number) {
  const next = new Map<string, number>();
  let normSq = 0;
  for (const k of new Set([...centroid.keys(), ...vec.keys()])) {
    const val = (centroid.get(k) ?? 0) * countBefore + (vec.get(k) ?? 0);
    next.set(k, val); normSq += val * val;
  }
  const inv = normSq > 0 ? 1 / Math.sqrt(normSq) : 1;
  centroid.clear();
  for (const [k, val] of next) centroid.set(k, val * inv);
}

export function analyzePainPoints(documents: AnalyticsDocument[], parameters: Parameters) {
  const candidates: Candidate[] = [], sortedDocs = [...documents].sort((a, b) => a.id.localeCompare(b.id));
  const roleBuckets = new Map<ProductSelectionRole, { docIds: Set<string>; authors: Set<string>; examples: TextReference[] }>();
  const posSentences: Array<{ doc: AnalyticsDocument; terms: Set<string>; ref: TextReference }> = [];

  for (const doc of sortedDocs) {
    const sourceSentences = sentences(doc);
    for (const s of sourceSentences) {
      for (const hit of classifyProductSelectionRoles(s.text, 0)) {
        const entry = roleBuckets.get(hit.role) ?? { docIds: new Set(), authors: new Set(), examples: [] };
        entry.docIds.add(doc.id);
        if (doc.author) entry.authors.add(`${doc.platform}:${doc.author.toLowerCase()}`);
        if (entry.examples.length < 5 && !entry.examples.some((r) => r.contentId === doc.id)) entry.examples.push(s.ref);
        roleBuckets.set(hit.role, entry);
      }
      const sp = scoreBilingualSentiment(s.text);
      if (sp.label === "positive" && sp.score >= 0.25) posSentences.push({ doc, terms: new Set(tokenizeText(s.text, { maxTokensPerDoc: 60 })), ref: s.ref });
    }
    const titleTokens = doc.title ? tokenizeText(doc.title, { maxTokensPerDoc: 32 }) : [];
    for (const part of clauses(doc)) {
      for (const hit of findCommercialNeeds(part.text, 0)) {
        if (parameters.intents && !parameters.intents.includes(hit.bucket)) continue;
        const cueTerms = new Set(tokenizeText(hit.text));
        const clToks = tokenizeText(part.text, { maxTokensPerDoc: 120 }).filter((t) => !cueTerms.has(t));
        const terms = new Set(clToks.length >= 2 ? clToks : [...clToks, ...titleTokens.filter((t) => !cueTerms.has(t))]);
        const at = sourceSentences.findIndex((s) => s.ref.field === part.ref.field && s.ref.start <= part.ref.start && s.ref.end >= part.ref.end);
        const ctx = sourceSentences.slice(Math.max(0, at), Math.max(0, at) + 4).filter((s, i) => s.ref.field === part.ref.field && (i === 0 || findCommercialNeeds(s.text, 0).length === 0 || patterns.alternative.test(s.text)));
        candidates.push({ doc, bucket: hit.bucket, ref: part.ref, terms, vec: new Map(), fields: explicitFields(ctx), duplicateOf: null, unresolved: UNRESOLVED_RE.test(ctx.map((c) => c.text).join(" ")) });
      }
    }
  }

  const frequencies = new Map<string, number>();
  for (const c of candidates) for (const t of c.terms) frequencies.set(t, (frequencies.get(t) ?? 0) + 1);
  const weight = (term: string) => 1 + Math.log((candidates.length + 1) / ((frequencies.get(term) ?? 0) + 1));
  for (const c of candidates) {
    let normSq = 0;
    for (const t of c.terms) { const w = weight(t); c.vec.set(t, w); normSq += w * w; }
    if (normSq > 0) { const inv = 1 / Math.sqrt(normSq); for (const [t, w] of c.vec) c.vec.set(t, w * inv); }
  }
  function similarity(a: Set<string>, b: Set<string>) {
    let intersection = 0, union = 0, shared = 0;
    for (const t of new Set([...a, ...b])) { union += weight(t); if (a.has(t) && b.has(t)) { intersection += weight(t); shared++; } }
    return { score: union ? intersection / union : 0, shared };
  }
  const groups: Array<{ key: string; seed: Candidate; centroid: Map<string, number>; members: Candidate[]; mergedInto?: number }> = [];
  const index = new Map<string, number[]>(), exact = new Map<string, Candidate>(), membership = new Map<Candidate, number>();
  for (const c of candidates) {
    const key = c.bucket + (parameters.groupByCommunity ? `:${c.doc.platform}:${c.doc.community ?? "unknown"}` : "");
    const duplicateKey = key + ":" + normalized(c.ref.text);
    c.duplicateOf = exact.get(duplicateKey) ?? null;
    const rare = [...c.terms].sort((a, b) => (frequencies.get(a) ?? 0) - (frequencies.get(b) ?? 0) || a.localeCompare(b)).slice(0, 12);
    const scores = new Map<number, number>();
    for (const term of rare) for (const id of (index.get(key + ":" + term) ?? []).slice(-128)) scores.set(id, (scores.get(id) ?? 0) + weight(term));
    let best: number | undefined, bestSim = 0;
    for (const [id] of [...scores].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 64)) {
      const grp = groups[id], cos = cosineSparse(c.vec, grp.centroid), jac = similarity(c.terms, grp.seed.terms);
      const minShared = c.terms.size === 1 && grp.seed.terms.size === 1 ? 1 : 2;
      const comb = Math.max(jac.score, cos.cosine * 0.85);
      if (Math.max(cos.shared, jac.shared) >= minShared && (jac.score >= 0.22 || cos.cosine >= 0.34) && comb > bestSim) { best = id; bestSim = comb; }
      if (!c.duplicateOf && jac.score >= 0.9 && normalized(c.ref.text).length >= 0.9 * normalized(grp.seed.ref.text).length && normalized(grp.seed.ref.text).length >= 0.9 * normalized(c.ref.text).length) c.duplicateOf = grp.seed;
    }
    if (c.duplicateOf) best = membership.get(c.duplicateOf);
    if (best === undefined) {
      best = groups.length; groups.push({ key, seed: c, centroid: new Map(c.vec), members: [] });
      for (const term of rare) { const ids = index.get(key + ":" + term) ?? []; ids.push(best); index.set(key + ":" + term, ids); }
    } else if (!c.duplicateOf) addToCentroid(groups[best].centroid, c.vec, groups[best].members.length);
    groups[best].members.push(c); membership.set(c, best); exact.set(duplicateKey, c.duplicateOf ?? c);
  }

  for (let i = 0; i < groups.length; i++) {
    if (groups[i].mergedInto !== undefined) continue;
    for (let j = i + 1; j < groups.length; j++) {
      if (groups[j].mergedInto !== undefined || groups[i].key !== groups[j].key) continue;
      const cos = cosineSparse(groups[i].centroid, groups[j].centroid);
      if (cos.shared >= 2 && cos.cosine >= 0.52) {
        addToCentroid(groups[i].centroid, groups[j].centroid, groups[i].members.length);
        groups[i].members.push(...groups[j].members); groups[j].mergedInto = i;
      }
    }
  }

  const switching = parameters.extractSwitchingGraph !== false ? extractCorpusSwitchingGraph(sortedDocs) : undefined;
  const outboundSwitched = new Set((switching?.graph.edges ?? []).filter((e) => e.count >= 1).map((e) => e.from.toLowerCase()));
  const nodes: Record<string, TextReference[]> = { ...(switching?.edgeNodes ?? {}) };
  for (const [role, entry] of roleBuckets.entries()) nodes[`role:${role}`] = entry.examples;

  const clusters = groups.filter((g) => g.mergedInto === undefined).flatMap((group) => {
    const unique = group.members.filter((c) => !c.duplicateOf), contentCount = new Set(unique.map((c) => c.doc.id)).size;
    if (contentCount < (parameters.minClusterSize ?? 1)) return [];
    const terms = extractTfIdfKeywords(unique.map((c) => ({ clauses: [tokenizeText(c.ref.text)] })), 6);
    const id = createHash("sha256").update(group.key + ":" + normalized(group.seed.ref.text)).digest("hex").slice(0, 16);
    const chosen: Candidate[] = [];
    while (chosen.length < 3) {
      let best: Candidate | undefined, bestScore = -Infinity;
      for (const c of unique) {
        if (chosen.some((p) => p.doc.id === c.doc.id)) continue;
        const mmr = 0.7 * cosineSparse(c.vec, group.centroid).cosine - 0.3 * Math.max(0, ...chosen.map((p) => cosineSparse(c.vec, p.vec).cosine));
        if (mmr > bestScore) { best = c; bestScore = mmr; }
      }
      if (!best) break;
      chosen.push(best);
    }
    const fields: Fields = { expectation: null, constraint: null, alternative: null };
    for (const key of Object.keys(fields) as Array<keyof Fields>) fields[key] = unique.find((c) => c.fields[key])?.fields[key] ?? null;
    const uniqueAuthorCount = new Set(unique.flatMap((c) => (c.doc.author ? [`${c.doc.platform}:${c.doc.author.toLowerCase()}`] : []))).size;
    const uniqueRootCount = new Set(unique.map((c) => threadRootKey(c.doc))).size;
    const crossWeekBuckets = new Set(unique.map((c) => isoWeekBucket(c.doc.publishedAt ?? c.doc.ts)).filter((w): w is string => Boolean(w))).size;
    const workaroundFailureCount = new Set(unique.filter((c) => c.unresolved).map((c) => c.doc.id)).size;
    const altCount = new Set(unique.filter((c) => c.fields.alternative !== null).map((c) => c.doc.id)).size;
    const unmetRatio = Number((Math.max(workaroundFailureCount, contentCount - altCount) / Math.max(1, contentCount)).toFixed(3));
    const topTermSet = new Set(terms.slice(0, 4).map((t) => t.term)), clusterDocIds = new Set(unique.map((c) => c.doc.id)), counterExamples: TextReference[] = [];
    for (const pos of posSentences) {
      if (counterExamples.length >= 3) break;
      if (clusterDocIds.has(pos.doc.id) || counterExamples.some((r) => r.contentId === pos.doc.id)) continue;
      let sharedTop = 0; for (const t of topTermSet) if (pos.terms.has(t)) sharedTop++;
      if (sharedTop >= Math.min(2, Math.max(1, topTermSet.size))) counterExamples.push(pos.ref);
    }
    const disposition: OpportunityDisposition = uniqueAuthorCount <= 1 && contentCount <= 1 ? "isolated_defect"
      : counterExamples.length >= 2 ? "conflicting_experiences"
      : altCount >= Math.ceil(contentCount * 0.4) || [...topTermSet].some((t) => outboundSwitched.has(t.toLowerCase())) ? "has_viable_alternative" : "unverified_need";
    nodes[`pain:${id}`] = [...unique.map((c) => c.ref), ...Object.values(fields).filter((ref): ref is TextReference => ref !== null)];
    if (counterExamples.length) nodes[`pain:${id}:counter`] = counterExamples;
    return [{ id, bucket: group.seed.bucket, label: terms.slice(0, 3).map((t) => t.term).join(" / ") || group.seed.ref.text.slice(0, 80),
      summary: `${contentCount} distinct stored contents mention ${group.seed.bucket}.`, contentCount, rawContentCount: new Set(group.members.map((c) => c.doc.id)).size,
      duplicateCount: new Set(group.members.map((c) => c.doc.id)).size - contentCount, uniqueAuthorCount, uniqueRootCount, crossWeekBuckets,
      workaroundFailureCount, unmetRatio, disposition, communities: [...new Set(unique.map((c) => `${c.doc.platform}:${c.doc.community ?? "unknown"}`))],
      terms, ...fields, examples: chosen.map((c) => c.ref), counterExamples }];
  }).sort((a, b) => b.contentCount - a.contentCount || b.uniqueAuthorCount - a.uniqueAuthorCount || a.id.localeCompare(b.id));

  const selectionRoles = (["purchase_intent", "usage_feedback", "failure_defect", "hard_constraint", "incidental_mention"] as const).map((role) => {
    const b = roleBuckets.get(role);
    return { role, contentCount: b?.docIds.size ?? 0, uniqueAuthorCount: b?.authors.size ?? 0, examples: b?.examples.slice(0, 3) ?? [] };
  });
  return { clusters, nodes, switchingGraph: switching?.graph ?? { nodes: [], edges: [] }, selectionRoles,
    incidentalQuarantinedCount: roleBuckets.get("incidental_mention")?.docIds.size ?? 0,
    rawMatchedCount: new Set(candidates.map((c) => c.doc.id)).size,
    deduplicatedMatchedCount: new Set(candidates.filter((c) => !c.duplicateOf).map((c) => c.doc.id)).size };
}
