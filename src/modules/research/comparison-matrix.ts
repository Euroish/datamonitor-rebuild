import { fail } from "../../shared/errors";
import type { AnalyticsModule } from "../../../packages/contracts/src/analytics";
import type { CandidateMatrixCell, TextReference } from "../../../packages/contracts/src/research-findings";
import { literalPattern } from "../../shared/text/features";
import { extractSwitchingTransitions, scoreAttributeClausePolarity } from "../../shared/text/need-expressions";
import { computeDistinctiveTermsForGroups, extractTfIdfKeywords, tokenizeClauses } from "../../shared/text/analysis";
import { documentReference, sentences, type AnalyticsDocument } from "./analytics-text";

type Parameters = Extract<AnalyticsModule, { id: "comparison" }>["parameters"];
type Attribute = NonNullable<Parameters["attributes"]>[number];

function matcher(aliases: string[]) {
  return new RegExp(literalPattern(aliases), "iu");
}

function cellEvidence() {
  return {
    all: [] as TextReference[], support: [] as TextReference[], conflicts: [] as TextReference[],
    authors: new Set<string>(), negated: 0,
  };
}

function cellStatus(hard: boolean | undefined, positive: number, negative: number): CandidateMatrixCell["status"] {
  if (hard && negative > 0 && negative >= positive) return "eliminated_hard_constraint";
  if (negative) return positive ? "mixed" : "conflict";
  return positive ? "satisfied" : "unverified";
}

function finishCell(groupId: string, attribute: Attribute, unit: "document" | "sentence",
  evidence: ReturnType<typeof cellEvidence>, nodes: Record<string, TextReference[]>) {
  const { all, support, conflicts, authors, negated } = evidence;
  const key = `cell:${groupId}:${attribute.id}`;
  nodes[key] = all;
  if (support.length) nodes[`${key}:support`] = support;
  if (conflicts.length) nodes[`${key}:conflict`] = conflicts;
  return {
    groupId, attributeId: attribute.id, unit,
    count: unit === "document" ? new Set(all.map(ref => ref.contentId)).size : all.length,
    satisfiedCount: support.length, conflictCount: conflicts.length - negated, negatedExclusionCount: negated,
    unknownCount: all.length - support.length - conflicts.length, uniqueAuthors: authors.size,
    status: cellStatus(attribute.hardConstraint, support.length, conflicts.length),
    supportingRefsPrefix: `${key}:support`, conflictRefsPrefix: `${key}:conflict`,
  };
}

function isDestination(text: string, group: RegExp) {
  return extractSwitchingTransitions(text).some(tr => group.test(tr.to) && !group.test(tr.from));
}

function collectSpan(span: ReturnType<typeof sentences>[number], pattern: RegExp | undefined,
  cells: { attribute: Attribute & { pattern: RegExp }; evidence: ReturnType<typeof cellEvidence> }[],
  author: string | null, scorePolarity: boolean) {
  let destination: boolean | undefined;
  for (const { attribute, evidence } of cells) {
    if (!attribute.pattern.test(span.text)) continue;
    destination ??= !!pattern && isDestination(span.text, pattern);
    if (destination && !attribute.pattern.test(span.text.replace(/\b(?:because|since|due\s+to)\b[\s\S]*$/i, ""))) continue;
    evidence.all.push(span.ref);
    if (author) evidence.authors.add(author);
    if (!scorePolarity) continue;
    const polarity = scoreAttributeClausePolarity(span.text, attribute.aliases);
    if (polarity === "satisfied") evidence.support.push(span.ref);
    if (polarity === "conflict" || polarity === "negated_exclusion") evidence.conflicts.push(span.ref);
    if (polarity === "negated_exclusion") evidence.negated++;
  }
}

export function runComparisonMatrixModule(
  activeDocs: AnalyticsDocument[],
  parameters: Parameters,
  exact?: Record<string, unknown>,
) {
  const attributes = (parameters.attributes ?? []).map(a => ({ ...a, pattern: matcher(a.aliases) }));
  if (activeDocs.length * parameters.groups.length * Math.max(1, attributes.length) > 2_000_000) {
    fail(422, "Comparison exceeds 2 million document/group/attribute operations; reduce sampleLimit or groups");
  }
  const unit = parameters.unit ?? "sentence";
  const spanNodes: Record<string, TextReference[]> = {};
  const groups = parameters.groups.map(g => ({ ...g, members: [] as AnalyticsDocument[] }));
  const targets = groups.map(group => ({
    group, pattern: group.aliases && matcher(group.aliases),
    cells: attributes.map(attribute => ({ attribute, evidence: cellEvidence() })),
    docIndices: [] as number[],
  }));

  for (const [index, doc] of activeDocs.entries()) {
    const text = `${doc.title ?? ""}\n${doc.body ?? ""}`;
    let spans: ReturnType<typeof sentences> | undefined;
    const author = doc.author ? `${doc.platform}:${doc.author.toLowerCase()}` : null;
    for (const { group, pattern, cells, docIndices } of targets) {
      if (group.communities && !group.communities.includes(doc.community ?? "")) continue;
      if (pattern && !pattern.test(text)) continue;
      group.members.push(doc);
      docIndices.push(index);
      if (!cells.length) continue;
      spans ??= unit === "document" ? [{ text, ref: documentReference(doc) }] : sentences(doc);
      for (const span of spans) {
        if (unit === "sentence" && pattern && !pattern.test(span.text)) continue;
        collectSpan(span, pattern, cells, author, parameters.polarityBreakdown !== false);
      }
    }
  }
  const cells = targets.flatMap(target => target.cells.map(({ attribute, evidence }) =>
    finishCell(target.group.id, attribute, unit, evidence, spanNodes)));
  const tokens = activeDocs.map(d => ({ clauses: tokenizeClauses(`${d.title ?? ""} ${d.body ?? ""}`) }));
  const distinctive = computeDistinctiveTermsForGroups(
    targets.map(({ group, docIndices }) => ({ objectKey: group.id, label: group.label, docIndices })),
    tokens.map(d => new Set(d.clauses.flat())),
  );
  const groupData = targets.map(({ group, docIndices }, i) => ({
    id: group.id, label: group.label, selectedCount: docIndices.length, selectedShare: docIndices.length / Math.max(1, activeDocs.length),
    distinctiveTerms: distinctive[i].distinctiveTerms,
    terms: extractTfIdfKeywords(docIndices.map(index => tokens[index]), 12),
  }));
  const memberSets = groups.map((g) => new Set(g.members.map((d) => d.id)));
  const overlaps = groups.flatMap((a, ai) =>
    groups.map((b, bi) => ({ row: a.id, column: b.id, count: [...memberSets[ai]].filter((id) => memberSets[bi].has(id)).length })),
  );

  return {
    data: { groups: groupData, cells, overlaps, cooccurrencePopulation: "selected_texts", ...(exact ?? {}) },
    groups,
    spanNodes,
  };
}
