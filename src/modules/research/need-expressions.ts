export const NEED_EXPRESSION_METHOD = "explicit-need-cues-v1";

type Span = { start: number; end: number };
export type NeedExpressionMatch = Span & { text: string };

// These are literal cues for review, not a classifier of needs, speakers or sentiment.
export function findNeedExpressions(sentence: string, offset: number): NeedExpressionMatch[] {
  const cues = /\b(?:i|we)\s+(?:(?:really|just|do\s+not|don['’]t)\s+)?(?:need|want|wish|hope|struggle)\b|\b(?:i(?:['’]m|\s+am)|we(?:['’]re|\s+are))\s+(?:looking\s+for|struggling)\b|(?:我们|我)(?:真的|很|并不|不|没有)?(?:想要|想找|需要|希望|想|难以)/giu;
  return Array.from(sentence.matchAll(cues), (match) => ({
    text: match[0], start: offset + match.index, end: offset + match.index + match[0].length,
  }));
}

export function needExpressionForPair(cues: NeedExpressionMatch[], object: Span, attribute: Span): NeedExpressionMatch | undefined {
  return cues.find((cue) => Math.max(cue.end, object.end, attribute.end) - Math.min(cue.start, object.start, attribute.start) <= 400);
}

export function needExpressionContext(text: string, excerptStart: number, excerptEnd: number) {
  let start = Math.max(0, excerptStart - 160);
  let end = Math.min(text.length, excerptEnd + 160);
  if (start > 0 && text.charCodeAt(start) >= 0xdc00 && text.charCodeAt(start) <= 0xdfff &&
      text.charCodeAt(start - 1) >= 0xd800 && text.charCodeAt(start - 1) <= 0xdbff) start--;
  if (end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff &&
      text.charCodeAt(end) >= 0xdc00 && text.charCodeAt(end) <= 0xdfff) end++;
  return { text: text.slice(start, end), start, end, truncated: start > 0 || end < text.length };
}
