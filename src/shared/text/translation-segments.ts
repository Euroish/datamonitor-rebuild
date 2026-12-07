import { createHash } from "node:crypto";
import type { TranslationFragmentDto } from "../../../packages/contracts/src/content";
import { detectNeedsZhTranslation } from "./summary-extract";
import { detectLanguage } from "./language";

export const SEGMENT_VERSION = "segments-v2";
export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export function translationSegments(input: {
  contentId: string; field: string; text: string; sourceVersion: string; language?: string | null;
  preserve?: boolean;
}): TranslationFragmentDto[] {
  const projectionSha256 = sha256(input.text);
  const out: TranslationFragmentDto[] = [];
  const language = input.language ?? detectLanguage(null, input.text.replace(/\p{S}/gu, " "));
  let start = 0;
  let inCode = false;
  while (start < input.text.length) {
    let end = start;
    let bytes = 0;
    let sentenceEnd = start;
    while (end < input.text.length) {
      const char = String.fromCodePoint(input.text.codePointAt(end)!);
      const size = Buffer.byteLength(char);
      if (bytes + size > 4096) break;
      bytes += size;
      end += char.length;
      if (/[.!?。！？]/u.test(char) && (end===input.text.length || /\s/u.test(input.text[end]))) sentenceEnd=end;
      if (char === "\n") break;
    }
    if (end < input.text.length && input.text[end - 1] !== "\n") {
      const space = input.text.lastIndexOf(" ", end);
      if(sentenceEnd>start+(end-start)/2)end=sentenceEnd;
      else if (space > start + (end - start) / 2) end = space + 1;
    }
    const text = input.text.slice(start, end);
    const fenceCount = (text.match(/```|~~~/g) ?? []).length;
    const preserve = input.preserve || inCode || fenceCount > 0;
    if (fenceCount % 2) inCode = !inCode;
    const declared = language?.toLowerCase();
    const detected = detectNeedsZhTranslation(null, text, language);
    const unsupported = Boolean(declared && !/^(en|zh)(-|$)/.test(declared)) || detected.detectedSourceLang === "other_cjk";
    const english = !unsupported && (detected.needsTranslation || (!declared && /^[a-z][a-z -]+$/i.test(text.trim())) || declared?.startsWith("en"));
    const status = preserve || !text.trim() || detected.detectedSourceLang === "zh" || !/[\p{L}]/u.test(text)
      ? "not_needed" : english ? "deferred" : "unavailable";
    const id = sha256(JSON.stringify([input.contentId, input.field, projectionSha256, start, end, SEGMENT_VERSION]));
    out.push({ id, contentId: input.contentId, field: input.field, start, end, projectionSha256,
      sourceVersion: input.sourceVersion, segmentVersion: SEGMENT_VERSION, sourceLang: english ? "en" : detected.detectedSourceLang,
      targetLang: "zh-CN", text, status, translation: null,
      ...(status === "unavailable" ? { reason: "unsupported_language" as const, retryable: false } : {}),
    });
    start = end;
  }
  return out;
}
