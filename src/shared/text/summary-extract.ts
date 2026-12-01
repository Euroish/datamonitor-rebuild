import { createHash } from "node:crypto";

export type SummaryVariant = "card" | "detail";

export const TRANSLATION_PROMPT_VERSION = "extractive-mmr-v1";

export interface ExtractedKeySummary {
  title: string | null;
  sentences: string[];
  summaryText: string | null;
  contentHash: string;
  needsTranslation: boolean;
  detectedSourceLang: string | null;
}

const ENGLISH_STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "being", "but", "by", "can", "could",
  "did", "do", "does", "for", "from", "had", "has", "have", "he", "her", "here", "him", "his",
  "how", "i", "if", "in", "into", "is", "it", "its", "just", "may", "more", "most", "new", "no",
  "not", "now", "of", "on", "one", "only", "or", "other", "our", "out", "over", "s", "said",
  "same", "she", "should", "so", "some", "such", "t", "than", "that", "the", "their", "them",
  "then", "there", "these", "they", "this", "those", "through", "to", "too", "under", "up",
  "us", "very", "was", "we", "were", "what", "when", "where", "which", "who", "why", "will",
  "with", "would", "you", "your",
]);

const FACT_ACTION_VERBS =
  /\b(?:announces?|announced|introduces?|introduced|launches?|launched|releases?|released|ships?|shipped|reduces?|reduced|improves?|improved|increases?|increased|cuts?|drops?|grows?|grew|reports?|reported|shows?|showed|reveals?|revealed|warns?|warned|fixes?|fixed|adds?|added|supports?|enables?|replaces?|acquired|raises?|raised|benchmarks?|outperforms?)\b/i;

const BOILERPLATE_SENTENCE_RE =
  /^(?:read more|continue reading|click here|subscribe(?:\s+to)?|sign up(?:\s+for)?|follow us|share this|photo by|image credit|illustration by|credit:|copyright\s+©?|all rights reserved|originally published|sponsored by|advertisement|comments?\s*$|view comments|leave a comment|related:)/i;

const ABBREV_DOT_RE =
  /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|U\.S|U\.K|No|Inc|Ltd|Corp|Co|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\./gi;

const URL_RE = /https?:\/\/[^\s<>()]+/gi;
const CJK_RE = /[\u4e00-\u9fff]/g;
const KANA_HANGUL_RE = /[\u3040-\u30ff\uac00-\ud7af]/g;
const LATIN_RE = /[A-Za-z]/g;

function cleanSourceText(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|h[1-6]|blockquote|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function tokenizeInformative(text: string): string[] {
  const matches = text.toLowerCase().match(/[a-z][a-z0-9_+-]{1,}|[\u4e00-\u9fff]{2,}/g) ?? [];
  return matches.filter((tok) => !ENGLISH_STOPWORDS.has(tok));
}

function jaccardSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (!a.size || !b.size) return 0;
  let intersect = 0;
  for (const token of a) {
    if (b.has(token)) intersect++;
  }
  const union = a.size + b.size - intersect;
  return union > 0 ? intersect / union : 0;
}

/**
 * Reliable short-title-safe check for whether an item should be translated into Simplified Chinese.
 * Avoids franc-min false negatives on short English headlines like "React 19.2 released".
 */
export function detectNeedsZhTranslation(
  title: string | null | undefined,
  text: string | null | undefined,
  declaredLanguage?: string | null,
): { needsTranslation: boolean; detectedSourceLang: string | null } {
  const combined = `${title ?? ""} ${text ?? ""}`.replace(URL_RE, " ").trim();
  if (!combined) return { needsTranslation: false, detectedSourceLang: null };

  const cjkCount = (combined.match(CJK_RE) ?? []).length;
  const kanaHangulCount = (combined.match(KANA_HANGUL_RE) ?? []).length;
  const latinCount = (combined.match(LATIN_RE) ?? []).length;
  const totalAlpha = cjkCount + kanaHangulCount + latinCount;
  if (totalAlpha === 0) return { needsTranslation: false, detectedSourceLang: null };

  // Check Japanese Kana / Korean Hangul BEFORE CJK Kanji ratio, because Japanese mixes Kanji with Kana.
  if (kanaHangulCount >= 4 && kanaHangulCount / totalAlpha >= 0.15) {
    return { needsTranslation: false, detectedSourceLang: "other_cjk" };
  }

  // Already predominantly Chinese
  if (cjkCount >= 6 && cjkCount / totalAlpha >= 0.18) {
    return { needsTranslation: false, detectedSourceLang: "zh" };
  }
  if (cjkCount >= 3 && latinCount < 8) {
    return { needsTranslation: false, detectedSourceLang: "zh" };
  }

  const latinWords = combined.match(/\b[A-Za-z][A-Za-z'-]{1,}\b/g) ?? [];
  const langLower = declaredLanguage?.trim().toLowerCase() ?? "";
  if (langLower === "zh" || langLower.startsWith("zh-")) {
    return { needsTranslation: false, detectedSourceLang: "zh" };
  }
  if (langLower === "en" || langLower.startsWith("en-")) {
    if (latinWords.length >= 2) return { needsTranslation: true, detectedSourceLang: "en" };
  }
  if (latinWords.length >= 2 && latinCount / totalAlpha >= 0.45) {
    return { needsTranslation: true, detectedSourceLang: "en" };
  }
  return { needsTranslation: false, detectedSourceLang: langLower || null };
}

function splitIntoCandidateSentences(cleanedBody: string): string[] {
  if (!cleanedBody) return [];
  const paragraphs = cleanedBody
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const out: string[] = [];
  for (const para of paragraphs) {
    // Protect URLs, version numbers/decimals, and common abbreviations from sentence splits.
    const protectedText = para
      .replace(URL_RE, (m) => m.replace(/\./g, "\u0000"))
      .replace(/(\d)\.(\d)/g, "$1\u0000$2")
      .replace(ABBREV_DOT_RE, (m) => m.replace(/\./g, "\u0000"));

    const rawParts = protectedText.split(/(?<=[.!?。！？])\s+(?=[A-Z0-9"“'(‘\u4e00-\u9fff])|(?<=[。！？])/g);
    for (const part of rawParts) {
      const restored = part.replace(/\u0000/g, ".").replace(/\s+/g, " ").trim();
      if (!restored) continue;
      // Split overly long single-line runs on semicolons / em-dashes when needed.
      if (restored.length > 380) {
        const subParts = restored.split(/\s*(?:;|—|--)\s+/).map((s) => s.trim()).filter(Boolean);
        for (const sub of subParts) {
          out.push(sub.length > 360 ? `${sub.slice(0, 357).trimEnd()}...` : sub);
        }
      } else {
        out.push(restored);
      }
      if (out.length >= 60) return out;
    }
  }
  return out;
}

function isUsableSentence(sentence: string): boolean {
  const withoutUrls = sentence.replace(URL_RE, "").trim();
  if (withoutUrls.length < 22) return false;
  if (BOILERPLATE_SENTENCE_RE.test(withoutUrls)) return false;
  // Filter hashtag/mention-only lines
  const words = withoutUrls.split(/\s+/).filter((w) => !w.startsWith("#") && !w.startsWith("@"));
  if (words.length < 4 && (withoutUrls.match(CJK_RE) ?? []).length < 8) return false;
  return true;
}

/**
 * Multi-signal MMR extractive key-sentence selector (< 1 ms, zero LLM, deterministic).
 * Ranks sentences by title relevance, term salience, factual density, U-shaped position,
 * and length fit, then applies Maximal Marginal Relevance to avoid redundant picks and
 * restores original reading order for smooth comprehension.
 */
export function extractKeySummary(input: {
  title: string | null | undefined;
  text: string | null | undefined;
  declaredLanguage?: string | null;
  variant: SummaryVariant;
}): ExtractedKeySummary {
  const cleanTitle = cleanSourceText(input.title).replace(/\n+/g, " ").slice(0, 260) || null;
  const cleanBody = cleanSourceText(input.text).slice(0, 12_000);
  const { needsTranslation, detectedSourceLang } = detectNeedsZhTranslation(
    cleanTitle,
    cleanBody,
    input.declaredLanguage,
  );

  const maxSentences = input.variant === "detail" ? 6 : 3;
  const charBudget = input.variant === "detail" ? 1150 : 460;

  const rawCandidates = splitIntoCandidateSentences(cleanBody);
  const filtered = rawCandidates.filter(isUsableSentence);
  const pool = filtered.length > 0 ? filtered : rawCandidates.slice(0, maxSentences);

  const titleTokens = new Set(tokenizeInformative(cleanTitle ?? ""));

  // Document-level term frequencies for salience
  const termFreq = new Map<string, number>();
  const candInfos = pool.map((text, index) => {
    const tokens = tokenizeInformative(text);
    const tokenSet = new Set(tokens);
    for (const tok of tokens) termFreq.set(tok, (termFreq.get(tok) ?? 0) + 1);
    return { index, text, tokens, tokenSet };
  });

  const maxTf = Math.max(1, ...termFreq.values());
  const totalCount = Math.max(1, candInfos.length);

  const scored = candInfos.map((cand) => {
    // 1. Title relevance (penalize exact duplicate of title)
    let titleScore = 0;
    if (titleTokens.size > 0 && cand.tokenSet.size > 0) {
      const sim = jaccardSimilarity(titleTokens, cand.tokenSet);
      if (sim > 0.78) {
        titleScore = -0.35;
      } else {
        let overlap = 0;
        for (const t of titleTokens) if (cand.tokenSet.has(t)) overlap++;
        titleScore = Math.min(1, overlap / Math.min(titleTokens.size, 6)) * 0.30;
      }
    }

    // 2. Term salience (mean normalized log-TF)
    let salience = 0;
    if (cand.tokens.length > 0) {
      let sum = 0;
      for (const tok of cand.tokens) {
        sum += Math.log1p(termFreq.get(tok) ?? 1) / Math.log1p(maxTf);
      }
      salience = Math.min(1, sum / cand.tokens.length) * 0.30;
    }

    // 3. Information / factual density (numbers, versions, percentages, action verbs, proper nouns)
    let fact = 0;
    if (/\b\d+(?:\.\d+)?(?:%|x|ms|s|mb|gb|tb|k|m|b)?\b/i.test(cand.text)) fact += 0.08;
    if (FACT_ACTION_VERBS.test(cand.text)) fact += 0.07;
    const midCaps = cand.text.slice(1).match(/\b[A-Z][a-zA-Z0-9+.-]{2,}\b/g) ?? [];
    if (midCaps.length >= 2) fact += 0.05;

    // 4. Mild U-shaped position prior (early context + concluding takeaway, not Lead-1 monopoly)
    const relPos = cand.index / Math.max(1, totalCount - 1);
    let posScore = 0.04;
    if (cand.index === 0) posScore = 0.14;
    else if (cand.index === 1) posScore = 0.11;
    else if (cand.index === 2) posScore = 0.08;
    else if (totalCount >= 5 && relPos >= 0.85) posScore = 0.09;

    // 5. Length sweet spot (45..260 chars)
    const len = cand.text.length;
    const lenScore = len >= 45 && len <= 260 ? 0.05 : len < 35 ? -0.04 : 0.01;

    return {
      ...cand,
      baseScore: titleScore + salience + fact + posScore + lenScore,
    };
  });

  // MMR diversity selection
  const selected: typeof scored = [];
  const remaining = [...scored];
  let usedChars = 0;
  const lambda = 0.72;

  while (remaining.length > 0 && selected.length < maxSentences) {
    let bestIdx = -1;
    let bestMmr = -Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const cand = remaining[i];
      if (selected.length > 0 && usedChars + cand.text.length + 1 > charBudget) continue;
      let maxSim = 0;
      for (const picked of selected) {
        const sim = jaccardSimilarity(cand.tokenSet, picked.tokenSet);
        if (sim > maxSim) maxSim = sim;
      }
      if (maxSim > 0.55 && selected.length > 0) continue;
      const mmr = lambda * cand.baseScore - (1 - lambda) * maxSim;
      if (mmr > bestMmr || (mmr === bestMmr && cand.index < (remaining[bestIdx]?.index ?? Infinity))) {
        bestMmr = mmr;
        bestIdx = i;
      }
    }

    if (bestIdx === -1) break;
    const [picked] = remaining.splice(bestIdx, 1);
    selected.push(picked);
    usedChars += picked.text.length + 1;
  }

  // Restore original reading order so the summary reads coherently
  selected.sort((a, b) => a.index - b.index);
  const sentences = selected.map((s) => s.text);
  const summaryText = sentences.length > 0 ? sentences.join(" ") : null;

  const contentHash = createHash("sha256")
    .update(`${TRANSLATION_PROMPT_VERSION}|${input.variant}|${cleanTitle ?? ""}\n${sentences.join("\n")}`)
    .digest("hex");

  return {
    title: cleanTitle,
    sentences,
    summaryText,
    contentHash,
    needsTranslation,
    detectedSourceLang,
  };
}
