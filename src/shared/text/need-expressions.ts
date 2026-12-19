import type { NeedBucket, ProductSelectionRole } from "../../../packages/contracts/src/research-findings";
import { scoreBilingualSentiment } from "./sentiment";

export const NEED_EXPRESSION_METHOD = "explicit-need-cues-v1";
export const COMMERCIAL_NEED_METHOD = "commercial-need-cues-v1";

type Span = { start: number; end: number };
export type NeedExpressionMatch = Span & { text: string };

const INCIDENTAL_CONTAINER_RE =
  /\b(?:fits?\s+(?:(?:a|an|my|two|1|2)\s+)?(?:\d+(?:\.\d+)?\s*(?:ml|oz|l|liters?)\s+)?(?:water\s+bottles?|bottles?|hydro\s*flask|nalgene|owala|yeti)|side\s+pockets?\s+(?:for|fits?)|(?:bottle|cup)\s+(?:pocket|holder)s?\s+fits?)\b|(?:侧袋|水壶袋|网袋|背包|包里).{0,10}(?:放|塞|装).{0,6}(?:水杯|水瓶|保温杯)|(?:水杯|水瓶).{0,6}(?:当作|作为).{0,6}(?:参照|对比大小)/iu;

export function isIncidentalMention(text: string): boolean {
  return INCIDENTAL_CONTAINER_RE.test(text);
}

// One literal cue per bucket and field; candidates require source review.
export function findCommercialNeeds(text: string, offset: number): Array<NeedExpressionMatch & { bucket: NeedBucket }> {
  if (isIncidentalMention(text)) return [];
  const patterns: Array<[NeedBucket, RegExp]> = [
    ["switching", /\balternatives?\s+to\b|\bswitch(?:ed|ing)?\s+(?:from|to)\b|\breplac(?:e[ds]?|ing|ements?\s+for)\b|\bmigrat(?:e[ds]?|ing)\s+(?:away|from|to)\b|\bditched\b|平替|替代|劝退|改用|换成|换(?:个|一个|掉)/giu],
    ["solution_seeking", /\blooking\s+for\s+(?:a\s+|an\s+)?(?:tools?|apps?|services?|solutions?|ways?|alternatives?|bottles?|lids?|models?|products?)\b|\bis\s+there\s+(?:any|a|an)\b|\bwould\s+pay\s+for\b|\b(?:can|could)\s+(?:anyone|someone)\s+recommend\b|\bwhat\s+do\s+you\s+use\s+for\b|\brecommend(?:ations?)?\s+for\b|\bneed\s+(?:a|an)\s+[a-z0-9_-]+\s+(?:that|with|without|for)\b|求推荐|有没有好用的|付费也行|有偿求|寻找.{0,8}(?:工具|软件|方案|水杯|水瓶|杯子)|有没有.{0,12}(?:推荐|工具|软件|方案|水杯|水瓶|杯子|型号)|用什么.{0,8}(?:好|解决)/giu],
    ["workflow_friction", /\bworkarounds?\b|\bwast(?:e|ing)\s+hours\b|\bannoying\s+that\b|\bbroken\b|\b(?:keeps?\s+crashing|doesn['’]t\s+work|hard\s+to\s+clean|leaks?\s+(?:everywhere|constantly|when)|smells?\s+(?:bad|weird|musty)|mold\s+in)\b|太难用|每次都要手动|不支持|总是崩溃|老是报错|操作繁琐|很难洗|难清洗|藏污纳垢|有异味|发臭|漏水|发霉/giu],
    ["pricing_friction", /\btoo\s+expensive\b|\boverpriced\b|\bper\s+seat\b|\bprice\s+hike\b|太贵|涨价|收费不合理|价格.{0,5}(?:离谱|过高)/giu],
    ["comparison", /\bvs\.?\b(?!\s+code\b)|\bworth\s+it\b|\bshould\s+I\s+(?:use|buy|get)\b|选哪个|值不值得|对比|哪个好|怎么选/giu],
  ];
  return patterns.flatMap(([bucket, pattern]) => {
    for (const match of text.matchAll(pattern)) {
      const prefix = text.slice(Math.max(0, match.index - 28), match.index);
      if (
        bucket !== "comparison" &&
        /\b(?:not|never|don['’]t|doesn['’]t|no|without|zero|no\s+need\s+to)\s+(?:\w+\s+){0,2}$|(?:不想|不需要|没必要|不是要|并非|没有|毫无|完全不|从不|无).{0,3}$/iu.test(prefix)
      ) {
        continue;
      }
      return [{ bucket, text: match[0], start: offset + match.index, end: offset + match.index + match[0].length }];
    }
    return [];
  });
}

export function classifyProductSelectionRoles(
  text: string,
  offset: number,
): Array<NeedExpressionMatch & { role: ProductSelectionRole }> {
  const incidental = INCIDENTAL_CONTAINER_RE.exec(text);
  if (incidental) {
    return [
      {
        role: "incidental_mention",
        text: incidental[0],
        start: offset + incidental.index,
        end: offset + incidental.index + incidental[0].length,
      },
    ];
  }
  const rolePatterns: Array<[ProductSelectionRole, RegExp]> = [
    [
      "hard_constraint",
      /\b(?:no\s+straws?|without\s+(?:a\s+)?straw|strawless|must\s+(?:have|be|fit|support)|cannot\s+have|deal\s*-?\s*breaker|dishwasher[\s-]safe|under\s+\$\d+|at\s+most\s+\$\d+)\b|(?:不要|无|不带|拒绝|排除)吸管|必须(?:要|有|能|支持|防漏)?|硬性(?:要求|条件)|一票否决|能进洗碗机|\d+\s*(?:元|块|刀)(?:以内|以下)/iu,
    ],
    [
      "failure_defect",
      /\b(?:leaks?|leaking|leaked|broke\s+after|cracked|shattered|rusted|rusting|mold(?:y)?|mildew|smells?\s+(?:bad|weird|awful|musty)|stinks?|peeling|warped|returned\s+it|warranty\s+claim|stopped\s+working)\b|漏水|渗水|异味|臭味|发臭|发霉|长霉|藏污纳垢|积垢|生锈|掉漆|裂了|摔坏|坏了|退货|返修|售后/iu,
    ],
    [
      "purchase_intent",
      /\b(?:looking\s+for|in\s+the\s+market\s+for|want\s+to\s+buy|thinking\s+of\s+(?:buying|getting)|recommend(?:ations?)?\s+for|which\s+one\s+should\s+i\s+(?:buy|get))\b|求推荐|想买|准备买|打算买|打算入|准备入手|选哪款|买哪个/iu,
    ],
    [
      "usage_feedback",
      /\b(?:been\s+using|used\s+(?:it|mine|this)\s+for\s+\d+|after\s+\d+\s+(?:months?|years?|weeks?)|daily\s+driver|holds\s+ice|easy\s+to\s+clean)\b|用了.{0,6}(?:个月|年|周|天)|实测|使用体验|日常使用|很好洗|易清洗|保温效果/iu,
    ],
  ];

  const out: Array<NeedExpressionMatch & { role: ProductSelectionRole }> = [];
  for (const [role, re] of rolePatterns) {
    const m = re.exec(text);
    if (!m) continue;
    if (role === "failure_defect") {
      const pre = text.slice(Math.max(0, m.index - 20), m.index);
      if (/\b(?:no|never|zero|without|doesn['’]t|didn['’]t|not)\s+(?:\w+\s+)?$|(?:不|没|没有|无|零|完全不|从不).{0,2}$/iu.test(pre)) {
        continue;
      }
    }
    out.push({ role, text: m[0], start: offset + m.index, end: offset + m.index + m[0].length });
  }
  return out;
}

const ENTITY_STOP = new Set([
  "it", "this", "that", "them", "they", "one", "ones", "mine", "yours", "something", "anything", "nothing",
  "the", "my", "our", "their", "a", "an", "another", "other", "new", "old",
  "它", "这个", "那个", "别的", "其他", "新款", "老款", "旧款",
]);

function cleanEntityName(raw: string): string | null {
  let cleaned = raw
    .trim()
    .replace(/^(?:the|my|our|a|an)\s+/i, "")
    .replace(/[.,;!?，。；！？)\]】]+$/u, "")
    .trim();
  // Because JS /i flag makes [A-Z] match lowercase words, trim trailing lowercase non-model words on 2-word captures
  const parts = cleaned.split(/\s+/);
  if (
    parts.length === 2 &&
    /^[a-z]/.test(parts[1]) &&
    !/^(?:pro|max|plus|ultra|mini|air|lite|cloud|code|cli|sdk|os|v\d+)$/i.test(parts[1])
  ) {
    cleaned = parts[0];
  }
  if (cleaned.length < 2 || cleaned.length > 36) return null;
  if (ENTITY_STOP.has(cleaned.toLowerCase())) return null;
  if (!/[A-Za-z\u4e00-\u9fff]{2,}/.test(cleaned)) return null;
  if (/^(?:about|around|nearly|over|under|almost|approx|version|ver|step|tier|day|week|month|year|page|part)\b/i.test(cleaned)) return null;
  if (/^\d+(?:[.,:/-]\d+)*(?:\s*(?:gb|mb|kb|tb|ms|s|sec|min|hr|hz|w|kw|v|mah|mm|cm|ml|oz|lb|kg|fps|tok|t\/s|%|x|k|m|b))?$/i.test(cleaned)) return null;
  return cleaned;
}

/**
 * Extracts explicit experiential switching transitions (`from -> to`),
 * rejecting hypothetical questions ("Should I switch from X to Y?").
 */
export function extractSwitchingTransitions(
  sentence: string,
): Array<{ from: string; to: string; reason: string | null }> {
  const trimmed = sentence.trim();
  if (!trimmed || /[?？]$/.test(trimmed)) return [];
  if (
    /\b(?:should\s+(?:i|we)|worth\s+switching|thinking\s+(?:about|of)\s+switching|considering\s+switching|would\s+you\s+switch|if\s+i\s+switch)\b|(?:要不要|该不该|值不值得|考虑|打算|纠结要不要).{0,8}(?:换|改用|切到)/iu.test(
      trimmed,
    )
  ) {
    return [];
  }

  const transitions: Array<{ from: string; to: string; reason: string | null }> = [];
  const patterns: Array<{ re: RegExp; reverse?: boolean }> = [
    {
      re: /\b(?:switched|migrated|moved)\s+from\s+(?<from>[A-Za-z\u4e00-\u9fff][\w.+/-]{1,24}(?:\s+[A-Z0-9][\w.+/-]{1,24})?)\s+to\s+(?<to>[A-Za-z\u4e00-\u9fff][\w.+/-]{1,24}(?:\s+[A-Z0-9][\w.+/-]{1,24})?)/giu,
    },
    {
      re: /\b(?:replaced|swapped|ditched|dropped)\s+(?:my\s+|our\s+|the\s+)?(?<from>[A-Za-z0-9][\w.+/-]{1,24}(?:\s+[A-Z0-9][\w.+/-]{1,24})?)\s+(?:with|for)\s+(?:a\s+|an\s+|the\s+)?(?<to>[A-Za-z0-9][\w.+/-]{1,24}(?:\s+[A-Z0-9][\w.+/-]{1,24})?)/giu,
    },
    {
      re: /(?:从|把)\s*(?<from>[A-Za-z0-9\u4e00-\u9fff.+_-]{2,18})\s*(?:换成|换到|改用|切到|转到|升级到)\s*(?:了\s*)?(?<to>[A-Za-z0-9\u4e00-\u9fff.+_-]{2,18})/gu,
    },
    {
      re: /(?:放弃|退掉|卸载|弃用)(?:了)?\s*(?<from>[A-Za-z0-9\u4e00-\u9fff.+_-]{2,18})[，,\s]*(?:改用|换成|换到|入了|买了)\s*(?:了\s*)?(?<to>[A-Za-z0-9\u4e00-\u9fff.+_-]{2,18})/gu,
    },
  ];

  const reasonMatch =
    /\b(?:because|since|due\s+to|after)\s+([^.!?;,\n]{4,80})/i.exec(trimmed)?.[1] ??
    /(?:因为|由于|结果|毕竟)([^。！？；\n]{3,50})/u.exec(trimmed)?.[1] ??
    null;

  for (const { re } of patterns) {
    for (const m of trimmed.matchAll(re)) {
      const from = cleanEntityName(m.groups?.from ?? "");
      const to = cleanEntityName(m.groups?.to ?? "");
      if (!from || !to || from.toLowerCase() === to.toLowerCase()) continue;
      transitions.push({ from, to, reason: reasonMatch ? reasonMatch.trim() : null });
    }
  }
  return transitions;
}

/**
 * Classifies how a matched sentence/clause evaluates a candidate attribute
 * (satisfied vs conflict vs explicit exclusion vs unknown co-mention).
 */
export function scoreAttributeClausePolarity(
  clauseText: string,
  attributeAliases: readonly string[],
): "satisfied" | "conflict" | "negated_exclusion" | "unknown" {
  const lower = clauseText.toLowerCase();
  for (const alias of attributeAliases) {
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const exclusionRe = new RegExp(
      `(?:\\b(?:no|without|avoid|hate|refuse|never\\s+buy\\s+with|don['’]t\\s+want)\\s+(?:a\\s+|any\\s+)?${escaped})|(?:(?:不要|无|不带|拒绝|排除|讨厌)\\s*${escaped})`,
      "iu",
    );
    if (exclusionRe.test(clauseText)) {
      // Distinguish "no leaks" (defect absence = satisfied) from "no straw" (feature exclusion)
      if (/^(?:leak|leaks|leaking|odor|smell|mold|rust|bug|issue|problem|crash|漏水|渗水|异味|发霉|生锈|故障|报错)/i.test(alias)) {
        return "satisfied";
      }
      return "negated_exclusion";
    }
  }
  if (
    /\b(?:doesn['’]t\s+leak|never\s+leaks?|leak[\s-]*proof|zero\s+leaks?|no\s+(?:leaks?|odor|smell|mold|issues?)|easy\s+to\s+clean|dishwasher[\s-]*safe)\b|不漏水|完全防漏|密封好|无异味|没有异味|好清洗|易清洗|不发霉/iu.test(
      lower,
    )
  ) {
    return "satisfied";
  }
  const sent = scoreBilingualSentiment(clauseText);
  if (sent.label === "positive") return "satisfied";
  if (sent.label === "negative") return "conflict";
  return "unknown";
}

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
