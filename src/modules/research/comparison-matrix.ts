import { fail } from "../../shared/errors";
import type { AnalyticsModule } from "../../../packages/contracts/src/analytics";
import type { CandidateMatrixCell, TextReference } from "../../../packages/contracts/src/research-findings";
import { literalPattern } from "../../shared/text/features";
import { extractSwitchingTransitions, scoreAttributeClausePolarity } from "../../shared/text/need-expressions";
import { computeDistinctiveTermsForGroups, extractTfIdfKeywords, tokenizeClauses } from "../../shared/text/analysis";
import { documentReference, sentences, type AnalyticsDocument } from "./analytics-text";

function literal(text: string, aliases: string[]) {
  return new RegExp(literalPattern(aliases), "iu").test(text);
}

export function runComparisonMatrixModule(
  activeDocs: AnalyticsDocument[],
  parameters: Extract<AnalyticsModule, { id: "comparison" }>["parameters"],
  exact?: Record<string, unknown>,
) {
  if (activeDocs.length * parameters.groups.length * Math.max(1, parameters.attributes?.length ?? 0) > 2_000_000) {
    fail(422, "Comparison exceeds 2 million document/group/attribute operations; reduce sampleLimit or groups");
  }
  const groups = parameters.groups.map((g) => ({
    ...g,
    members: activeDocs.filter(
      (d) => (!g.communities || g.communities.includes(d.community ?? "")) && (!g.aliases || literal(`${d.title ?? ""}\n${d.body ?? ""}`, g.aliases)),
    ),
  }));
  const attributes = parameters.attributes ?? [];
  const spanNodes: Record<string, TextReference[]> = {};

  const cells: Array<CandidateMatrixCell & { unit: string }> = groups.flatMap((g) =>
    attributes.map((a) => {
      const allMatches: TextReference[] = [], supportRefs: TextReference[] = [], conflictRefs: TextReference[] = [];
      let satisfiedCount = 0, conflictCount = 0, negatedExclusionCount = 0, unknownCount = 0;
      const authors = new Set<string>();

      for (const d of g.members) {
        const spans = parameters.unit === "document"
          ? literal(`${d.title ?? ""}\n${d.body ?? ""}`, a.aliases) ? [{ text: `${d.title ?? ""}\n${d.body ?? ""}`, ref: documentReference(d) }] : []
          : sentences(d).filter((s) => literal(s.text, a.aliases) && (!g.aliases || literal(s.text, g.aliases)));
        if (!spans.length) continue;
        if (d.author) authors.add(`${d.platform}:${d.author.toLowerCase()}`);
        for (const sp of spans) {
          const sw = g.aliases ? extractSwitchingTransitions(sp.text) : [];
          if (sw.some((tr) => literal(tr.to, g.aliases!) && !literal(tr.from, g.aliases!)) && !literal(sp.text.replace(/\b(?:because|since|due\s+to)\b[\s\S]*$/i, ""), a.aliases)) {
            continue;
          }
          allMatches.push(sp.ref);
          const pol = parameters.polarityBreakdown === false ? "unknown" : scoreAttributeClausePolarity(sp.text, a.aliases);
          if (pol === "satisfied") { satisfiedCount++; supportRefs.push(sp.ref); }
          else if (pol === "conflict") { conflictCount++; conflictRefs.push(sp.ref); }
          else if (pol === "negated_exclusion") { negatedExclusionCount++; conflictRefs.push(sp.ref); }
          else unknownCount++;
        }
      }
      const baseKey = `cell:${g.id}:${a.id}`;
      spanNodes[baseKey] = allMatches;
      if (supportRefs.length) spanNodes[`${baseKey}:support`] = supportRefs;
      if (conflictRefs.length) spanNodes[`${baseKey}:conflict`] = conflictRefs;

      const count = parameters.unit === "document" ? new Set(allMatches.map((m) => m.contentId)).size : allMatches.length;
      const negTotal = conflictCount + negatedExclusionCount;
      const status: CandidateMatrixCell["status"] =
        a.hardConstraint && negTotal >= 1 && negTotal >= satisfiedCount ? "eliminated_hard_constraint"
          : satisfiedCount > 0 && negTotal > 0 ? "mixed"
          : negTotal > 0 ? "conflict"
          : satisfiedCount > 0 ? "satisfied" : "unverified";

      return {
        groupId: g.id, attributeId: a.id, count, unit: parameters.unit ?? "sentence",
        satisfiedCount, conflictCount, negatedExclusionCount, unknownCount, uniqueAuthors: authors.size, status,
        supportingRefsPrefix: `${baseKey}:support`, conflictRefsPrefix: `${baseKey}:conflict`,
      };
    }),
  );

  const tokenSets = activeDocs.map((d) => new Set(tokenizeClauses(`${d.title ?? ""} ${d.body ?? ""}`).flat()));
  const indices = new Map(activeDocs.map((d, i) => [d.id, i]));
  const distinctive = computeDistinctiveTermsForGroups(
    groups.map((g) => ({ objectKey: g.id, label: g.label, docIndices: g.members.map((d) => indices.get(d.id)!) })),
    tokenSets,
  );
  const groupData = groups.map((g) => ({
    id: g.id, label: g.label, selectedCount: g.members.length, selectedShare: g.members.length / Math.max(1, activeDocs.length),
    distinctiveTerms: distinctive.find((d) => d.objectKey === g.id)?.distinctiveTerms,
    terms: extractTfIdfKeywords(g.members.map((d) => ({ clauses: tokenizeClauses(`${d.title ?? ""} ${d.body ?? ""}`) })), 12),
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
