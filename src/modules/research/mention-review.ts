import type { MentionMatrixRequest, MentionMatrixResponse } from "../../../packages/contracts/src/research";
import { fail } from "../../shared/errors";
import { evidenceForDocument } from "./evidence-index";

type Review = NonNullable<MentionMatrixRequest["review"]>;
type Cell = MentionMatrixResponse["cells"][number];
export type MentionReviewPopulation = NonNullable<Review["population"]>;
export type MentionReviewEntry = Omit<Review["entries"][number], "objectLabel" | "attributeLabel"> & {
  objectIndex: number;
  attributeIndex: number;
};

export function findMentionReviewRecord(
  buckets: ReadonlyMap<number, Buffer>, cell: number, cellCount: number, documentIndex: number | undefined,
  reference: MentionReviewEntry["reference"], population: MentionReviewPopulation, identifyNeedExpressions: boolean,
): { record: number[]; needExpression: boolean } {
  const candidates = population === "need_expressions" ? [cellCount + cell]
    : identifyNeedExpressions ? [cellCount + cell, cell] : [cell];
  for (const bucket of candidates) {
    const bytes = buckets.get(bucket);
    const record = bytes && evidenceForDocument(bytes, 9, documentIndex);
    if (record && record[1] === (reference.field === "title" ? 0 : 1) &&
        record[4] === reference.objectStart && record[5] === reference.objectEnd &&
        record[6] === reference.attributeStart && record[7] === reference.attributeEnd) {
      return { record, needExpression: bucket !== cell };
    }
  }
  fail(422, "Review evidence does not match this analysis");
}

export function summarizeMentionReview(
  cells: Cell[], entries: MentionReviewEntry[], evidence: Cell["evidence"], attributeCount: number,
  population: MentionReviewPopulation,
): Array<NonNullable<Cell["review"]>> {
  const reviews = cells.map((cell) => {
    const candidateCount = population === "need_expressions"
      ? cell.needExpressionCandidates?.contentCount : cell.contentCount;
    if (candidateCount === undefined) fail(409, "Research need expression result is unavailable; run the analysis again");
    return { candidateCount, supports: 0, contradicts: 0, uncertain: 0, irrelevant: 0, unreviewed: candidateCount,
      evidence: [] as NonNullable<Cell["review"]>["evidence"] };
  });
  for (const [index, entry] of entries.entries()) {
    const item = evidence[index];
    if (item.projectionSha256 !== entry.reference.projectionSha256) fail(422, "Review evidence does not match this analysis");
    const review = reviews[entry.objectIndex * attributeCount + entry.attributeIndex];
    review[entry.verdict]++;
    review.unreviewed--;
    review.evidence.push({ verdict: entry.verdict, evidence: item });
  }
  return reviews;
}
