import { createHash } from "node:crypto";
import type { ContentPlatform } from "../../../packages/contracts/src/common";
import type { TextReference } from "../../../packages/contracts/src/research-findings";

export type AnalyticsDocumentReferenceLink = {
  relation: string;
  kind: string;
  externalId: string;
};

export type AnalyticsDocument = {
  id: string;
  externalId?: string | null;
  platform: ContentPlatform;
  kind: string;
  community: string | null;
  author: string | null;
  language: string | null;
  domain: string | null;
  ts: string | null;
  publishedAt: string | null;
  firstSeenAt: string;
  url: string | null;
  title: string | null;
  body: string | null;
  score: number | null;
  likes: number | null;
  comments: number | null;
  reposts?: number | null;
  engagement: number;
  fingerprint: string;
  references?: AnalyticsDocumentReferenceLink[];
  platformDetails?: Record<string, unknown> | null;
};

export function documentReference(
  doc: AnalyticsDocument,
  field: "title" | "body_text" = doc.body ? "body_text" : "title",
  start = 0,
  end?: number,
): TextReference {
  const text = (field === "title" ? doc.title : doc.body) ?? "";
  return {
    contentId: doc.id,
    field,
    projectionSha256: createHash("sha256").update(text).digest("hex"),
    start,
    end: end ?? Math.min(text.length, 512),
    text: text.slice(start, end ?? 512),
  };
}

const sentenceSegmenter = new Intl.Segmenter("und", { granularity: "sentence" });

export function sentences(doc: AnalyticsDocument) {
  return (["title", "body_text"] as const).flatMap((field) => {
    const text = (field === "title" ? doc.title : doc.body) ?? "";
    if (!text) return [];
    const source = documentReference(doc, field);
    return Array.from(sentenceSegmenter.segment(text), (s) => ({
      text: s.segment,
      ref: { ...source, start: s.index, end: s.index + s.segment.length, text: s.segment },
    }));
  });
}

/** Keep every offset in the untouched UTF-16 source projection. */
export function clauses(doc: AnalyticsDocument) {
  return sentences(doc).flatMap(sentenceClauses);
}

export function sentenceClauses(sentence: { text: string; ref: TextReference }) {
  const parts: Array<{ text: string; ref: TextReference }> = [];
  let start = 0;
  const append = (end: number) => {
    const raw = sentence.text.slice(start, end);
    const trimmed = raw.trim();
    if (trimmed) {
      const offset = start + raw.indexOf(trimmed);
      parts.push({
        text: trimmed,
        ref: { ...sentence.ref, start: sentence.ref.start + offset, end: sentence.ref.start + offset + trimmed.length, text: trimmed },
      });
    }
  };
  for (const match of sentence.text.matchAll(
    /[,，;；\r\n]+|\b(?:but|however|whereas|although|yet|and)\b|但是|可是|不过|然而|而且|但/giu,
  )) {
    append(match.index);
    start = match.index + match[0].length;
  }
  append(sentence.text.length);
  return parts;
}
