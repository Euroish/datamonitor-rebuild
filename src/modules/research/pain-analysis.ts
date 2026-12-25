import { createHash } from "node:crypto";
import type { AnalyticsModule } from "../../../packages/contracts/src/analytics";
import type { NeedBucket, OpportunityDisposition, ProductSelectionRole, TextReference } from "../../../packages/contracts/src/research-findings";
import { extractTfIdfKeywords, tokenizeText } from "../../shared/text/analysis";
import { classifyProductSelectionRoles, findCommercialNeeds } from "../../shared/text/need-expressions";
import { scoreBilingualSentiment } from "../../shared/text/sentiment";
import { sentenceClauses, sentences, type AnalyticsDocument } from "./analytics-text";
import { extractCorpusSwitchingGraph } from "./switching-graph";
import { issueBoundary, semanticLinks, SEMANTIC_MODEL } from "./semantic-issues";

export const PAIN_METHOD = "pain-clusters-v5-" + (process.env.ANALYTICS_SEMANTIC_DIR ? SEMANTIC_MODEL : "lexical");
type Parameters = Extract<AnalyticsModule, { id: "pain_points" }>["parameters"];
type Fields = { expectation: TextReference | null; constraint: TextReference | null; alternative: TextReference | null };
type Candidate = { doc: AnalyticsDocument; bucket: NeedBucket; ref: TextReference; terms: Set<string>; vec: Map<string, number>; fields: Fields; duplicateOf: Candidate | null; outcome: Outcome };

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

type Context = ReturnType<typeof sentences>;
type Outcome = { kind: "unresolved" | "resolved" | "successful_switch"; ref: TextReference } | null;
const FAILED = /\b(?:did(?:\s+not|n['’]t)\s+(?:help|fix|work)|still\s+(?:doesn['’]t\s+work|not\s+working)|not\s+(?:fixed|resolved))\b|仍未解决|没有用|没用|还是没好|并未解决/iu;
const RESOLVED = /\b(?:fixed\s+(?:it|the\s+(?:issue|problem))|(?:issue|problem)\s+(?:is\s+)?(?:fixed|resolved)|(?:now\s+works|works\s+now|it\s+worked)|solved\s+(?:it|the\s+problem))\b|(?:已经|终于|彻底|成功)解决|现在(?:可以|正常)了|问题解决了|不再(?:漏水|崩溃|报错)/iu;
const SWITCHED = /\b(?:switched|migrated|moved|changed)\s+(?:from|to)\b|\breplaced\b.+\bwith\b|改用|换成|换到|切换到/iu;

function outcomeEvidence(context: Context): Outcome {
  let switched = false;
  let outcome: Outcome = null;
  for (const { text, ref } of context) {
    if (/[?？]\s*$/u.test(text) || /\b(?:if|might|would|could|wish|hopefully)\b|要是|如果|希望/iu.test(text)) continue;
    if (SWITCHED.test(text) && !/\b(?:never|not)\s+(?:switched|migrated|moved)\b|没有换|没换|未改用/iu.test(text)) switched = true;
    if (FAILED.test(text) || UNRESOLVED_RE.test(text)) outcome = { kind: "unresolved", ref };
    else if (RESOLVED.test(text) && !/\b(?:never|not|hasn['’]t|haven['’]t)\s+(?:been\s+)?(?:fixed|solved|resolved)\b/iu.test(text)) {
      outcome = { kind: switched ? "successful_switch" : "resolved", ref };
    }
  }
  return outcome;
}

type IssuePart = Context[number] & { hits: ReturnType<typeof findCommercialNeeds> };

function issueContext(parts: IssuePart[], at: number) {
  const context = [parts[at]];
  for (const next of parts.slice(at + 1, at + 4)) {
    if (next.ref.field !== parts[at].ref.field) break;
    // A fresh complaint starts a new evidence window. Short outcome updates belong to the current issue.
    if (next.hits.some(hit => hit.bucket !== "switching") &&
        !/^\s*(?:still\b|no (?:fix|solution|workaround)\b|还是|依然|仍未)/iu.test(next.text)) break;
    context.push(next);
  }
  return context;
}

function collectCandidates(doc: AnalyticsDocument, source: Context, parameters: Parameters): Candidate[] {
  const title = doc.title ? tokenizeText(doc.title, { maxTokensPerDoc: 32 }) : [];
  const result: Candidate[] = [];
  const parts = source.flatMap(sentenceClauses).map(part => ({ ...part, hits: findCommercialNeeds(part.text, 0) }));
  for (const [index, part] of parts.entries()) {
    const hits = part.hits.filter(hit => !parameters.intents || parameters.intents.includes(hit.bucket));
    if (!hits.length) continue;
    const context = issueContext(parts, index);
    const fields = explicitFields(context), outcome = outcomeEvidence(context);
    const tokens = tokenizeText(part.text, { maxTokensPerDoc: 120 });
    for (const hit of hits) {
      const cue = new Set(tokenizeText(hit.text));
      const terms = new Set(tokens.filter(t => !cue.has(t)));
      if (terms.size < 2) for (const term of title) if (!cue.has(term)) terms.add(term);
      result.push({ doc, bucket: hit.bucket, ref: part.ref, terms, vec: new Map(), fields, duplicateOf: null, outcome });
    }
  }
  return result;
}

function cosineSparse(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>) {
  let dot = 0, shared = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const [term, w] of small) { const bw = large.get(term); if (bw !== undefined) { dot += w * bw; shared += 1; } }
  return { cosine: dot, shared };
}

type Group = { key: string; seed: Candidate; members: Candidate[]; centroid: Map<string, number>; norm: number;
  semanticMatches?: { reference: TextReference; similarity: number }[] };

// Keep the sum of unit vectors. Renormalizing after every insertion would overweight earlier items.
function addVector(group: Group, vector: Map<string, number>) {
  let squared = group.norm ** 2;
  for (const [term, value] of vector) {
    const old = group.centroid.get(term) ?? 0;
    group.centroid.set(term, old + value);
    squared += 2 * old * value + value * value;
  }
  group.norm = Math.sqrt(squared);
}

function weightCandidates(unique: Candidate[]) {
  const frequencies = new Map<string, number>();
  for (const c of unique) for (const term of c.terms) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
  const weights = new Map<string, number>();
  for (const [term, count] of frequencies) weights.set(term, 1 + Math.log((unique.length + 1) / (count + 1)));
  for (const c of unique) {
    let squared = 0;
    for (const term of c.terms) {
      const weight = weights.get(term)!;
      c.vec.set(term, weight);
      squared += weight * weight;
    }
    const norm = Math.sqrt(squared);
    for (const [term, weight] of c.vec) c.vec.set(term, weight / norm);
  }
  return weights;
}

// A rare identifier can dominate squared TF-IDF weights. Compare the seed's weighted
// intersection and union as a second signal, without allocating a union per match.
function weightedJaccard(a: Set<string>, b: Set<string>, weights: Map<string, number>) {
  let overlap = 0, union = 0;
  for (const term of a) {
    const weight = weights.get(term)!;
    union += weight;
    if (b.has(term)) overlap += weight;
  }
  for (const term of b) if (!a.has(term)) union += weights.get(term)!;
  return union ? overlap / union : 0;
}

function closestGroup(candidate: Candidate, nearby: Map<Group, number>, weights: Map<string, number>) {
  let best: Group | undefined, bestScore = 0;
  for (const [group] of [...nearby].sort((a, b) => b[1] - a[1]).slice(0, 64)) {
    const { cosine: dot, shared } = cosineSparse(candidate.vec, group.centroid);
    const minimum = candidate.terms.size === 1 && group.seed.terms.size === 1 ? 1 : 2;
    if (shared < minimum) continue;
    const cosine = dot / group.norm;
    const overlap = weightedJaccard(candidate.terms, group.seed.terms, weights);
    const score = Math.max(0.85 * cosine, overlap);
    if ((cosine >= 0.34 || overlap >= 0.22) && score > bestScore) {
      best = group;
      bestScore = score;
    }
  }
  return best;
}

function clusterCandidates(candidates: Candidate[], byCommunity: boolean) {
  const owners = new Map<string, Candidate>(), keys = new Map<Candidate, string>();
  for (const c of candidates) {
    const scope = byCommunity ? `${c.bucket}:${c.doc.platform}:${c.doc.community ?? "unknown"}` : c.bucket;
    const key = scope + ":" + issueBoundary(c.ref.text);
    const signature = JSON.stringify([key, normalized(c.ref.text), c.outcome?.kind,
      ...Object.values(c.fields).map(ref => ref && normalized(ref.text))]);
    c.duplicateOf = owners.get(signature) ?? null;
    if (c.duplicateOf) continue;
    owners.set(signature, c);
    keys.set(c, key);
  }
  const weights = weightCandidates([...owners.values()]);
  const groups: Group[] = [], membership = new Map<Candidate, Group>();
  const index = new Map<string, Group[]>();
  for (const c of candidates) {
    if (c.duplicateOf) {
      membership.get(c.duplicateOf)!.members.push(c);
      continue;
    }
    const key = keys.get(c)!;
    const terms = [...c.terms].sort((a, b) => weights.get(b)! - weights.get(a)! || a.localeCompare(b)).slice(0, 12);
    const nearby = new Map<Group, number>();
    for (const term of terms) {
      for (const group of index.get(key + ":" + term) ?? []) {
        nearby.set(group, (nearby.get(group) ?? 0) + weights.get(term)!);
      }
    }
    let group = closestGroup(c, nearby, weights);
    if (!group) {
      group = { key, seed: c, centroid: new Map(), norm: 0, members: [] };
      groups.push(group);
    }
    for (const term of terms) {
      if (group.centroid.has(term)) continue;
      const id = key + ":" + term;
      const posting = index.get(id) ?? [];
      posting.push(group);
      if (posting.length > 128) posting.shift();
      index.set(id, posting);
    }
    addVector(group, c.vec);
    group.members.push(c);
    membership.set(c, group);
  }
  return groups;
}

function representativeExamples(unique: Candidate[], group: Group) {
  const relevance = new Map(unique.map(c => [c, cosineSparse(c.vec, group.centroid).cosine / (group.norm || 1)]));
  const chosen: Candidate[] = [];
  while (chosen.length < 3) {
    let best: Candidate | undefined, bestScore = -Infinity;
    for (const c of unique) {
      if (chosen.some((p) => p.doc.id === c.doc.id)) continue;
      const mmr = 0.7 * relevance.get(c)! - 0.3 * Math.max(0, ...chosen.map((p) => cosineSparse(c.vec, p.vec).cosine));
      if (mmr > bestScore) { best = c; bestScore = mmr; }
    }
    if (!best) break;
    chosen.push(best);
  }
  return chosen.map(c => c.ref);
}

function clusterOutcomes(unique: Candidate[], contentCount: number) {
  const outcomes = new Map<string, NonNullable<Outcome>>();
  for (const c of unique) if (c.outcome) outcomes.set(c.doc.id, c.outcome);
  const observed = [...outcomes.values()];
  const workaroundFailureCount = observed.filter(o => o.kind === "unresolved").length;
  const successfulSwitchCount = observed.filter(o => o.kind === "successful_switch").length;
  const unknownOutcomeCount = contentCount - outcomes.size;
  // Lower bound over all distinct contents, including those without a reported outcome.
  const unmetRatio = Number((workaroundFailureCount / contentCount).toFixed(3));
  return { workaroundFailureCount, successfulSwitchCount, unknownOutcomeCount, unmetRatio,
    evidence: observed.map(o => o.ref) };
}

type Positive = { doc: AnalyticsDocument; terms: Set<string>; ref: TextReference };

function findCounterExamples(terms: string[], group: Group, positives: Map<string, Positive[]>, byCommunity: boolean) {
  const counters = new Map<string, TextReference>();
  if (terms.length < 2) return [];
  const members = new Set(group.members.map(c => c.doc.id));
  const seed = group.seed.doc;
  for (const term of terms) {
    for (const { doc, terms: words, ref } of positives.get(term) ?? []) {
      if (members.has(doc.id) || counters.has(doc.id)) continue;
      if (byCommunity && (seed.community !== doc.community || seed.platform !== doc.platform)) continue;
      if (!terms.some(t => t !== term && words.has(t))) continue;
      counters.set(doc.id, ref);
      if (counters.size === 3) return [...counters.values()];
    }
  }
  return [...counters.values()];
}

function preparePain(documents: AnalyticsDocument[], parameters: Parameters) {
  const candidates: Candidate[] = [], sortedDocs = [...documents].sort((a, b) => a.id.localeCompare(b.id));
  const roleBuckets = new Map<ProductSelectionRole, { docIds: Set<string>; authors: Set<string>; examples: TextReference[] }>();
  const positives = new Map<string, Positive[]>();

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
      if (sp.label !== "positive" || sp.score < 0.25) continue;
      const positive = { doc, terms: new Set(tokenizeText(s.text, { maxTokensPerDoc: 60 })), ref: s.ref };
      for (const term of positive.terms) {
        const entries = positives.get(term) ?? [];
        entries.push(positive);
        positives.set(term, entries);
      }
    }
    candidates.push(...collectCandidates(doc, sourceSentences, parameters));
  }

  const groups = clusterCandidates(candidates, parameters.groupByCommunity === true);
  return { sortedDocs, parameters, roleBuckets, positives, candidates, groups };
}

export function analyzePainPoints(documents: AnalyticsDocument[], parameters: Parameters) {
  return summarizePain(preparePain(documents, parameters));
}

export async function analyzeSemanticPain(documents: AnalyticsDocument[], parameters: Parameters, deadline: number) {
  const prepared = preparePain(documents, parameters);
  const { links, semantic } = await semanticLinks(prepared.groups, deadline);
  const merged = new Set<Group>();
  for (const { leader, member, similarity } of links) {
    (leader.semanticMatches ??= []).push({ reference: member.seed.ref, similarity });
    addVector(leader, member.centroid);
    for (const candidate of member.members) leader.members.push(candidate);
    merged.add(member);
  }
  prepared.groups = prepared.groups.filter(group => !merged.has(group));
  return { ...summarizePain(prepared), semantic };
}

function summarizePain({ sortedDocs, parameters, roleBuckets, positives, candidates, groups }: ReturnType<typeof preparePain>) {

  const switching = parameters.extractSwitchingGraph !== false ? extractCorpusSwitchingGraph(sortedDocs) : undefined;
  const nodes: Record<string, TextReference[]> = { ...(switching?.edgeNodes ?? {}) };
  for (const [role, entry] of roleBuckets.entries()) nodes[`role:${role}`] = entry.examples;

  const clusters = groups.flatMap((group) => {
    const unique = group.members.filter((c) => !c.duplicateOf), contentCount = new Set(unique.map((c) => c.doc.id)).size;
    if (contentCount < (parameters.minClusterSize ?? 1)) return [];
    const terms = extractTfIdfKeywords(unique.map(c => ({ clauses: [[...c.terms]] })), 6);
    const id = createHash("sha256").update(JSON.stringify([group.key, normalized(group.seed.ref.text), group.seed.doc.id])).digest("hex").slice(0, 16);
    const fields: Fields = { expectation: null, constraint: null, alternative: null };
    for (const key of Object.keys(fields) as Array<keyof Fields>) fields[key] = unique.find((c) => c.fields[key])?.fields[key] ?? null;
    const uniqueAuthorCount = new Set(unique.flatMap((c) => (c.doc.author ? [`${c.doc.platform}:${c.doc.author.toLowerCase()}`] : []))).size;
    const uniqueRootCount = new Set(unique.map((c) => threadRootKey(c.doc))).size;
    const crossWeekBuckets = new Set(unique.map((c) => isoWeekBucket(c.doc.publishedAt ?? c.doc.ts)).filter((w): w is string => Boolean(w))).size;
    const { evidence, ...outcomes } = clusterOutcomes(unique, contentCount);
    const { successfulSwitchCount, workaroundFailureCount } = outcomes;
    const counterExamples = findCounterExamples(terms.slice(0, 4).map(t => t.term), group, positives, parameters.groupByCommunity === true);
    const disposition: OpportunityDisposition = uniqueAuthorCount <= 1 && contentCount <= 1 ? "isolated_defect"
      : counterExamples.length >= 2 ? "conflicting_experiences"
      : successfulSwitchCount >= Math.ceil(contentCount * 0.4) && successfulSwitchCount > workaroundFailureCount
        ? "has_viable_alternative" : "unverified_need";
    if (evidence.length) nodes[`pain:${id}:outcome`] = evidence;
    if (group.semanticMatches) {
      nodes[`pain:${id}:semantic`] = [group.seed.ref, ...group.semanticMatches.map(m => m.reference)];
    }
    nodes[`pain:${id}`] = [...unique.map((c) => c.ref), ...Object.values(fields).filter((ref): ref is TextReference => ref !== null)];
    if (counterExamples.length) nodes[`pain:${id}:counter`] = counterExamples;
    return [{ id, bucket: group.seed.bucket, label: terms.slice(0, 3).map((t) => t.term).join(" / ") || group.seed.ref.text.slice(0, 80),
      summary: `${contentCount} distinct stored contents mention ${group.seed.bucket}.`, contentCount, rawContentCount: new Set(group.members.map((c) => c.doc.id)).size,
      duplicateCount: new Set(group.members.map((c) => c.doc.id)).size - contentCount, uniqueAuthorCount, uniqueRootCount, crossWeekBuckets,
      ...outcomes, disposition,
      ...(group.semanticMatches && { semanticMergeCount: group.semanticMatches.length,
        minimumSimilarity: group.semanticMatches.reduce((min, m) => Math.min(min, m.similarity), 1) }),
      communities: [...new Set(unique.map((c) => `${c.doc.platform}:${c.doc.community ?? "unknown"}`))],
      terms, ...fields, examples: representativeExamples(unique, group), counterExamples }];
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
