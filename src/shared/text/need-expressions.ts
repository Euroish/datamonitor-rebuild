import type { NeedBucket } from "../../../packages/contracts/src/research-findings";

export const NEED_EXPRESSION_METHOD = "explicit-need-cues-v1";
export const COMMERCIAL_NEED_METHOD = "commercial-need-cues-v1";

// One literal cue per bucket and field; candidates require source review.
export function findCommercialNeeds(text: string, offset: number): Array<NeedExpressionMatch & { bucket: NeedBucket }> {
  const patterns: Array<[NeedBucket, RegExp]> = [
    ["switching", /\balternatives?\s+to\b|\bswitch(?:ing)?\s+(?:from|to)\b|\breplac(?:e[ds]?|ing|ements?\s+for)\b|\bmigrat(?:e|ing)\s+away\b|平替|替代|劝退|换(?:个|一个|成|掉)/giu],
    ["solution_seeking", /\blooking\s+for\s+(?:a\s+|an\s+)?(?:tools?|apps?|services?|solutions?|ways?|alternatives?)\b|\bis\s+there\s+(?:any|a|an)\b|\bwould\s+pay\s+for\b|\b(?:can|could)\s+(?:anyone|someone)\s+recommend\b|求推荐|有没有好用的|付费也行|有偿求|寻找.{0,8}(?:工具|软件|方案)/giu],
    ["workflow_friction", /\bworkarounds?\b|\bwast(?:e|ing)\s+hours\b|\bannoying\s+that\b|\bbroken\b|\b(?:keeps?\s+crashing|doesn['’]t\s+work)\b|太难用|每次都要手动|不支持|总是崩溃|老是报错|操作繁琐/giu],
    ["pricing_friction", /\btoo\s+expensive\b|\boverpriced\b|\bper\s+seat\b|\bprice\s+hike\b|太贵|涨价|收费不合理|价格.{0,5}(?:离谱|过高)/giu],
    ["comparison", /\bvs\.?\b(?!\s+code\b)|\bworth\s+it\b|\bshould\s+I\s+use\b|选哪个|值不值得|对比|哪个好/giu],
  ];
  return patterns.flatMap(([bucket, pattern]) => {
    for (const match of text.matchAll(pattern)) {
      const prefix = text.slice(Math.max(0, match.index - 28), match.index);
      if (bucket !== "comparison" && /\b(?:not|never|don['’]t|no\s+need\s+to)\s+(?:\w+\s+){0,2}$|(?:不想|不需要|没必要|不是要|并非).{0,3}$/iu.test(prefix)) continue;
      return [{ bucket, text: match[0], start: offset + match.index, end: offset + match.index + match[0].length }];
    }
    return [];
  });
}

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
