import Sentiment from "sentiment";
import { stripHtmlToPlainText } from "./html";
import {
  ZH_DEFECT_NOUNS,
  ZH_INTENSIFIERS,
  ZH_NEGATIVE_TERMS,
  ZH_NEGATORS,
  ZH_POSITIVE_TERMS,
} from "./zh-sentiment-lexicon";

// Direct internal load avoids mutating sentiment's shared global labels object.
import enLabelsRaw from "sentiment/languages/en/labels.json";

export const SENTIMENT_ALGO_VERSION = "afinn_zh_contrast_v2";

const TECH_SENTIMENT_EXTRAS: Record<string, number> = {
  reliable: 2,
  accurate: 2,
  seamless: 3,
  breakthrough: 3,
  affordable: 2,
  cheaper: 2,
  faster: 2,
  fastest: 3,
  intuitive: 2,
  productive: 2,
  durable: 2,
  sturdy: 2,
  leakproof: 2,
  hygienic: 2,
  works: 1,
  working: 1,
  resolved: 2,
  fixed: 2,
  upgraded: 2,
  upgrade: 1,
  hallucinate: -2,
  hallucination: -2,
  hallucinations: -2,
  buggy: -2,
  crashed: -2,
  crashes: -2,
  crashing: -2,
  slower: -2,
  slowest: -3,
  overpriced: -2,
  useless: -2,
  outage: -3,
  unusable: -3,
  regression: -2,
  downgrade: -2,
  lag: -2,
  laggy: -2,
  freeze: -2,
  frozen: -2,
  inaccurate: -2,
  unstable: -2,
  blocked: -1,
  leaks: -2,
  leaking: -2,
  leaked: -2,
  moldy: -3,
  mold: -2,
  smelly: -2,
  stinks: -3,
  rusted: -2,
  flimsy: -2,
};

const EN_NEGATORS = new Set([
  "not", "no", "never", "dont", "don't", "didnt", "didn't", "doesnt", "doesn't",
  "cant", "can't", "cannot", "isnt", "isn't", "wasnt", "wasn't", "wont", "won't",
  "without", "hardly", "barely", "neither", "nor", "lack", "lacks", "lacking",
]);

const EN_INTENSIFIERS = new Set([
  "very", "extremely", "super", "really", "so", "incredibly", "totally", "completely", "highly", "much",
]);

const EN_STOP_LOOKBACK = new Set(["and", "or", "while", "whereas", "because", "since", "if", "when"]);

const mergedEnLabels: Record<string, number> = {
  ...(enLabelsRaw as Record<string, number>),
  ...TECH_SENTIMENT_EXTRAS,
};

const sentimentAnalyzer = new Sentiment();
sentimentAnalyzer.registerLanguage("en_siftline", {
  labels: mergedEnLabels,
  scoringStrategy: {
    apply(tokens: string[], cursor: number, tokenScore: number) {
      let negCount = 0;
      let intensifierMult = 1;
      let nonInvertingBoost = false;
      for (let look = cursor - 1; look >= Math.max(0, cursor - 4); look--) {
        const w = tokens[look];
        if (EN_STOP_LOOKBACK.has(w)) break;
        if (
          (w === "not" && tokens[look + 1] === "only") ||
          (w === "no" && (tokens[look + 1] === "wonder" || tokens[look + 1] === "doubt"))
        ) {
          nonInvertingBoost = true;
          continue;
        }
        if (EN_NEGATORS.has(w)) {
          negCount += 1;
        } else if (EN_INTENSIFIERS.has(w)) {
          intensifierMult *= 1.35;
        }
      }
      if (nonInvertingBoost && negCount === 0) {
        return tokenScore * 1.25 * intensifierMult;
      }
      if (negCount % 2 === 1) {
        // Litotes dampening ("not bad", "not terrible") yields mild positive rather than extreme +3
        if (tokenScore < 0) {
          return Math.min(1.3, Math.abs(tokenScore) * 0.45);
        }
        return -tokenScore * intensifierMult;
      }
      return tokenScore * intensifierMult;
    },
  },
});

const ZH_POS_LIST = [...new Set(ZH_POSITIVE_TERMS)].sort((a, b) => b.length - a.length);
const ZH_NEG_LIST = [...new Set(ZH_NEGATIVE_TERMS)].sort((a, b) => b.length - a.length);
const ZH_POS_SET = new Set(ZH_POS_LIST);
const ZH_NEG_SET = new Set(ZH_NEG_LIST);

const ZH_DOUBLE_NEG_RE = /(?:不得不|不能不|毫无疑问|不无|并非不|未尝不|不是不|没不)$/u;
const ZH_NEG_MODIFIER_RE = new RegExp(
  `(?<neg>${[...ZH_NEGATORS].sort((a, b) => b.length - a.length).join("|")})` +
    `(?<mid>(?:非常|特别|极其|超级|相当|十分|极为|格外|无比|很|太|超|真|挺|怎么|那么|算|够|大|任何|一点|丝毫|完全|再|更|有|啥|什么|曾|会|能){0,2})$`,
  "u",
);
const ZH_ATTENUATING_MID_RE = /^(?:很|太|怎么|那么|算|够|大|挺|真)$/u;
const ZH_EMPHATIC_MID_RE = /(?:任何|一点|丝毫|完全|绝对)/u;

const EN_DEFECT_ABSENCE_RE =
  /\b(?:no|zero|without(?:\s+any)?|free\s+(?:of|from))\s+(?:issues?|problems?|bugs?|leaks?|leaking|odors?|smells?|crashes?|lag|errors?|defects?|complaints?|mold|rust)\b|\b(?:leak|odor|smell|bug|problem|hassle|rust|mold)[\s-]+free\b/gi;

/**
 * Splits text around contrastive conjunctions ("but", "however", "但是", "不过", etc.)
 * while avoiding splitting "not only ... but also ...".
 */
export function splitContrastiveClauses(text: string): Array<{ text: string; weight: number }> {
  const parts = text
    .split(/(?<!\bnot\s+only\s+[^.!?;,\n]{1,40})\b(?:but(?!\s+also\b)|however|although|though|yet|unfortunately|nevertheless|except)\b|但是|但(?!是?也)|不过|然而|可惜|只是/i)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length <= 1) {
    return [{ text, weight: 1 }];
  }
  return parts.map((clause, idx) => ({
    text: clause,
    weight: idx === parts.length - 1 ? 1.4 : 0.6,
  }));
}

function scoreChineseSpans(clause: string): { score: number; hits: number } {
  let score = 0;
  let hits = 0;
  const zhSpans = clause.match(/[\u4e00-\u9fff]+/g) ?? [];
  for (const span of zhSpans) {
    let i = 0;
    while (i < span.length) {
      let matchedTerm = "";
      let matchedPol = 0;
      const maxWin = Math.min(6, span.length - i);
      for (let len = maxWin; len >= 1; len--) {
        const cand = span.slice(i, i + len);
        if (ZH_POS_SET.has(cand)) {
          matchedTerm = cand;
          matchedPol = 1;
          break;
        }
        if (ZH_NEG_SET.has(cand)) {
          matchedTerm = cand;
          matchedPol = -1;
          break;
        }
      }
      if (!matchedTerm) {
        i += 1;
        continue;
      }
      hits++;
      const prefix = span.slice(Math.max(0, i - 6), i);
      if (ZH_DOUBLE_NEG_RE.test(prefix)) {
        score += matchedPol * 1.2;
      } else {
        const negMatch = ZH_NEG_MODIFIER_RE.exec(prefix);
        if (negMatch?.groups) {
          const neg = negMatch.groups.neg;
          const mid = negMatch.groups.mid ?? "";
          if (matchedPol < 0 && ZH_DEFECT_NOUNS.has(matchedTerm)) {
            // "没有任何问题", "无异味", "不漏水" -> explicit absence of defect is positive satisfaction
            score += 0.9;
          } else if (matchedPol > 0 && (neg === "不太" || ZH_ATTENUATING_MID_RE.test(mid))) {
            // "不是很好用", "不太稳定", "不算太快" -> attenuated negative
            score += -0.85;
          } else {
            const boost = ZH_EMPHATIC_MID_RE.test(mid) || neg === "毫不" || neg === "绝不" ? 1.35 : 1.0;
            score += matchedPol * -1.0 * boost;
          }
        } else {
          const nearPrefix = span.slice(Math.max(0, i - 3), i);
          const mult = [...ZH_INTENSIFIERS, "完全"].some((it) => nearPrefix.includes(it)) ? 1.4 : 1;
          score += matchedPol * mult;
        }
      }
      i += matchedTerm.length;
    }
  }
  return { score, hits };
}

function scoreEnglishClause(clause: string): { score: number; hits: number } {
  let bonusScore = 0;
  let bonusHits = 0;
  const masked = clause.replace(EN_DEFECT_ABSENCE_RE, () => {
    bonusScore += 1.65;
    bonusHits += 1;
    return " ";
  });

  // Evaluate punctuation-delimited subclauses independently so "No, it works great" never bleeds negation.
  const subclauses = masked
    .split(/[,;:—–()!?]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  let enRawScore = 0;
  let enHits = 0;
  for (const sub of subclauses) {
    const res = sentimentAnalyzer.analyze(sub, { language: "en_siftline" });
    enHits += res.calculation.length;
    enRawScore += res.score;
  }

  return {
    score: enRawScore / 2.2 + bonusScore,
    hits: enHits + bonusHits,
  };
}

export type EmotionTone = "praise" | "frustration" | "question" | "skepticism" | "informative";

export function classifyEmotionTone(
  raw: string | null | undefined,
  precomputed?: { label: "positive" | "neutral" | "negative" | "unclassified"; score: number },
): EmotionTone {
  const cleaned = (raw ?? "").trim();
  if (!cleaned) return "informative";
  const res = precomputed ?? scoreBilingualSentiment(cleaned);
  if (
    /\b(?:doubt|skeptic(?:al)?|overhyped|marketing\s+bs|astroturf|cherry[\s-]picked|unconvinced|misleading)\b|存疑|噱头|吹牛|水军|夸大|智商税|画饼/iu.test(
      cleaned,
    )
  ) {
    return "skepticism";
  }
  if (res.label === "negative" && res.score <= -0.2) {
    return "frustration";
  }
  if (/[?？]\s*$/.test(cleaned) || /\b(?:how\s+do|anyone\s+know|is\s+there|which\s+one)\b|请问|求助|有人知道|怎么选/iu.test(cleaned)) {
    return "question";
  }
  if (res.label === "positive" && res.score >= 0.2) {
    return "praise";
  }
  if (/[?？]/.test(cleaned)) {
    return "question";
  }
  if (res.label === "negative") return "frustration";
  if (res.label === "positive") return "praise";
  return "informative";
}

/**
 * Shared bilingual sentiment analyzer backed by AFINN-165 (`sentiment`),
 * expanded Chinese social/tech/hardware lexicon, subclause negation/intensifier parsing,
 * defect-absence recognition, and contrastive-clause weighting. Never fabricates polarity when 0 cues match.
 */
export function scoreBilingualSentiment(raw: string | null | undefined): {
  label: "positive" | "neutral" | "negative" | "unclassified";
  score: number;
} {
  const cleaned = stripHtmlToPlainText(raw)
    .replace(/\[([^\]]+)\]\(https?:\/\/[^)\s]+\)/gi, " $1 ")
    .replace(/https?:\/\/[^\s)>\]"']+/gi, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return { label: "unclassified", score: 0 };

  const clauses = splitContrastiveClauses(cleaned);
  let totalScore = 0;
  let totalHits = 0;

  for (const { text: clause, weight } of clauses) {
    const enRes = scoreEnglishClause(clause);
    const zhRes = scoreChineseSpans(clause);

    const clauseHits = enRes.hits + zhRes.hits;
    if (clauseHits > 0) {
      totalHits += clauseHits;
      totalScore += (enRes.score + zhRes.score) * weight;
    }
  }

  if (totalHits === 0) {
    return { label: "unclassified", score: 0 };
  }

  const normalized = Math.max(-1, Math.min(1, totalScore / Math.max(1, Math.sqrt(totalHits) * 1.6)));
  const rounded = Number(normalized.toFixed(4));
  if (rounded >= 0.15) return { label: "positive", score: rounded };
  if (rounded <= -0.15) return { label: "negative", score: rounded };
  return { label: "neutral", score: rounded };
}
