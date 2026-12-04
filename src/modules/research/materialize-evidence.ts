import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { MentionMatrixResponse, ResearchDiscoveryResponse } from "../../../packages/contracts/src/research";
import { fail } from "../../shared/errors";
import { readResearchSampleDocuments, type ResearchSampleDependencies } from "./sample-snapshot";
import { findNeedExpressions, needExpressionContext, needExpressionForPair } from "./need-expressions";
import type { ResearchTextDocument } from "./text-sample";

function safeBoundary(text: string, index: number, direction: "before" | "after") {
  if (index > 0 && index < text.length) {
    const left = text.charCodeAt(index - 1), right = text.charCodeAt(index);
    if (left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff) {
      return direction === "before" ? index - 1 : index + 1;
    }
  }
  return index;
}

async function projections(client: PoolClient, dependencies: ResearchSampleDependencies, records: number[][]) {
  const ids = records.map(([index]) => {
    const document = dependencies.documents[index];
    if (!document) fail(409, "Research evidence is no longer available; run the analysis again");
    return document.id;
  });
  const documents = await readResearchSampleDocuments(client, dependencies.selection, [...new Set(ids)]);
  return (record: number[]): { doc: ResearchTextDocument; field: "title" | "body_text"; text: string; hash: string; truncated: boolean } => {
    const dependency = dependencies.documents[record[0]];
    const doc = documents.get(dependency.id);
    const field = record[1] === 0 ? "title" : "body_text";
    const text = doc?.[field];
    if (!doc || doc.fingerprint !== dependency.fingerprint || text === null || text === undefined) {
      fail(409, "Research evidence is no longer available; run the analysis again");
    }
    return { doc, field, text, hash: createHash("sha256").update(text, "utf8").digest("hex"),
      truncated: field === "title" ? doc.title_truncated : doc.body_truncated };
  };
}

export async function materializeDiscoveryEvidence(client: PoolClient, dependencies: ResearchSampleDependencies, records: number[][]):
Promise<ResearchDiscoveryResponse["keywords"][number]["evidence"]> {
  const projection = await projections(client, dependencies, records);
  return records.map((record) => {
    const { doc, field, text, hash, truncated } = projection(record);
    const start = record[2], end = record[3];
    const excerptEnd = safeBoundary(text, Math.min(end, start + 512), "before");
    return { contentId: doc.id, platform: doc.platform, field, projectionSha256: hash, fieldTruncated: truncated,
      excerpt: text.slice(start, excerptEnd), excerptStart: start, excerptEnd,
      sentenceStart: start, sentenceEnd: end, excerptTruncated: excerptEnd < end };
  });
}

export async function materializeMentionEvidence(
  client: PoolClient, dependencies: ResearchSampleDependencies, records: number[][], needExpressionRecords: boolean[] = [],
): Promise<MentionMatrixResponse["cells"][number]["evidence"]> {
  const projection = await projections(client, dependencies, records);
  return records.map((record, index) => {
    const { doc, field, text, hash, truncated } = projection(record);
    const [, , sentenceStart, sentenceEnd, objectStart, objectEnd, attributeStart, attributeEnd, flags] = record;
    const cue = needExpressionRecords[index] ? needExpressionForPair(
      findNeedExpressions(text.slice(sentenceStart, sentenceEnd), sentenceStart),
      { start: objectStart, end: objectEnd }, { start: attributeStart, end: attributeEnd },
    ) : undefined;
    if (needExpressionRecords[index] && !cue) fail(409, "Research evidence is no longer available; run the analysis again");
    const start = safeBoundary(text, Math.max(sentenceStart, Math.min(objectStart, attributeStart, cue?.start ?? Infinity) - 60), "before");
    const end = safeBoundary(text, Math.min(sentenceEnd, Math.max(objectEnd, attributeEnd, cue?.end ?? 0) + 60), "after");
    return {
      contentId: doc.id, platform: doc.platform, field, projectionSha256: hash, fieldTruncated: truncated,
      excerpt: text.slice(start, end), excerptStart: start, excerptEnd: end,
      excerptTruncated: start > sentenceStart || end < sentenceEnd,
      objectMatch: { text: text.slice(objectStart, objectEnd), start: objectStart, end: objectEnd, ambiguous: Boolean(flags & 1) },
      attributeMatch: { text: text.slice(attributeStart, attributeEnd), start: attributeStart, end: attributeEnd, ambiguous: Boolean(flags & 2) },
      ...(cue ? { needExpressionMatch: cue, needExpressionContext: needExpressionContext(text, start, end) } : {}),
    };
  });
}
