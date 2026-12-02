import { createHash } from "node:crypto";
import { parentPort, workerData } from "node:worker_threads";
import type { ResearchDiscoveryResponse } from "../../../packages/contracts/src/research";
import { buildStemCanonicalMap, extractNgrams, tokenizeClauses } from "../../shared/text/analysis";
import { EvidenceIndexWriter } from "./evidence-index";
import { DISCOVERY_TOKEN_LIMIT, hasResearchText, type ResearchTextDocument } from "./text-sample";

export interface DiscoveryAnalysisJob {
  documents: ResearchTextDocument[];
  collectEvidenceIndex?: boolean;
}
type Result = Pick<ResearchDiscoveryResponse, "recognizedTextCount" | "unrecognizedTextCount" | "tokenLimitReachedCount" | "keywords" | "phrases"> & { evidenceIndex?: string[] };
const MAX_EXCERPT_CODE_UNITS = 512;
const MAX_RESULT_BYTES = 1024 * 1024;
type Sentence = {
  field: "title" | "body_text";
  fieldTruncated: boolean;
  text: string;
  start: number;
  end: number;
  clauses: string[][];
};

export function analyzeResearchDiscovery(job: DiscoveryAnalysisJob): Result {
  const segmenter = new Intl.Segmenter("und", { granularity: "sentence" });
  let tokenLimitReachedCount = 0;
  const documents = job.documents.filter(hasResearchText).map((doc) => {
    const sentences: Sentence[] = [];
    let remaining = DISCOVERY_TOKEN_LIMIT;
    for (const [field, text, fieldTruncated] of [
      ["title", doc.title, doc.title_truncated], ["body_text", doc.body_text, doc.body_truncated],
    ] as const) {
      if (!text || remaining === 0) continue;
      for (const part of segmenter.segment(text)) {
        if (remaining === 0) break;
        const clauses = tokenizeClauses(part.segment, { maxTokensPerDoc: remaining });
        remaining -= clauses.reduce((sum, clause) => sum + clause.length, 0);
        const bounded = clauses.map((clause) => clause.filter((term) => term.length <= 80)).filter((clause) => clause.length);
        if (bounded.length) sentences.push({ field, fieldTruncated, text, start: part.index,
          end: part.index + part.segment.length, clauses: bounded });
      }
    }
    if (remaining === 0) tokenLimitReachedCount++;
    return { doc, sentences };
  });

  const df = new Map<string, number>();
  for (const { sentences } of documents) {
    const unique = new Set(sentences.flatMap((sentence) => sentence.clauses.flat()));
    for (const term of unique) df.set(term, (df.get(term) ?? 0) + 1);
  }
  const canonical = buildStemCanonicalMap(df);
  for (const { sentences } of documents) {
    for (const sentence of sentences) {
      sentence.clauses = sentence.clauses.map((clause) => clause.map((term) => canonical.get(term) ?? term));
    }
  }
  const input = documents.map(({ sentences }) => ({ clauses: sentences.flatMap((sentence) => sentence.clauses) }));
  const emptyBreakdown = () => ({ byPlatform: [], distinctPlatformHandles: 0, unknownAuthorCount: 0,
    largestAuthorContentCount: 0, distinctExplicitThreads: 0, unknownThreadCount: 0, largestThreadContentCount: 0,
    evidence: [], evidenceTruncated: false });
  const keywords: Result["keywords"] = extractNgrams(input, 1, 20).map((row) => ({
    term: row.term, contentCount: row.docCount, occurrences: row.termCount, sampleSharePct: row.sharePct,
    ...emptyBreakdown(),
  }));
  const phrases: Result["phrases"] = extractNgrams(input, 2, 10).map((row) => ({
    phrase: row.term, contentCount: row.docCount, occurrences: row.termCount, sampleSharePct: row.sharePct,
    ...emptyBreakdown(),
  }));
  const keywordRows = new Map(keywords.map((row) => [row.term, row]));
  const phraseRows = new Map(phrases.map((row) => [row.phrase, row]));
  const index = job.collectEvidenceIndex ? new EvidenceIndexWriter(keywords.length + phrases.length, 4) : undefined;
  const positions = index ? new Map(job.documents.map((doc, i) => [doc.id, i])) : undefined;
  const buckets = index ? new Map([...keywords, ...phrases].map((row, i) => [row, i])) : undefined;
  const platformTotals = new Map<ResearchTextDocument["platform"], number>();
  for (const { doc } of documents) platformTotals.set(doc.platform, (platformTotals.get(doc.platform) ?? 0) + 1);
  const details = new Map([...keywords, ...phrases].map((row) => [row, {
    platforms: new Map<ResearchTextDocument["platform"], number>(), authors: new Map<string, number>(), threads: new Map<string, number>(),
  }]));

  for (const { doc, sentences } of documents) {
    const docKeywords = new Set<string>();
    const docPhrases = new Set<string>();
    const hashes = new Map<Sentence["field"], string>();
    for (const sentence of sentences) {
      const matchedKeywords = new Set<string>();
      const matchedPhrases = new Set<string>();
      for (const clause of sentence.clauses) {
        for (let i = 0; i < clause.length; i++) {
          const term = clause[i];
          if (keywordRows.has(term) && !docKeywords.has(term)) matchedKeywords.add(term);
          if (i === 0 || clause[i - 1] === term) continue;
          const left = clause[i - 1];
          const phrase = /[\u4e00-\u9fff]/.test(left + term) ? `${left} / ${term}` : `${left} ${term}`;
          if (phraseRows.has(phrase) && !docPhrases.has(phrase)) matchedPhrases.add(phrase);
        }
      }
      for (const [matched, seenInDoc, rows] of [
        [matchedKeywords, docKeywords, keywordRows],
        [matchedPhrases, docPhrases, phraseRows],
      ] as const) {
        for (const key of matched) {
          seenInDoc.add(key);
          const row = rows.get(key)!;
          index?.append(buckets!.get(row)!, positions!.get(doc.id)!, sentence.field === "title" ? 0 : 1, sentence.start, sentence.end);
          const detail = details.get(row)!;
          detail.platforms.set(doc.platform, (detail.platforms.get(doc.platform) ?? 0) + 1);
          if (doc.author_handle?.trim()) {
            const author = JSON.stringify([doc.platform, doc.author_handle]);
            detail.authors.set(author, (detail.authors.get(author) ?? 0) + 1);
          } else row.unknownAuthorCount++;
          if (doc.thread_kind && doc.thread_external_id) {
            const thread = JSON.stringify([doc.platform, doc.thread_kind, doc.thread_external_id]);
            detail.threads.set(thread, (detail.threads.get(thread) ?? 0) + 1);
          } else row.unknownThreadCount++;
          if (row.evidence.length >= 2) continue;
          let hash = hashes.get(sentence.field);
          if (!hash) {
            hash = createHash("sha256").update(sentence.text, "utf8").digest("hex");
            hashes.set(sentence.field, hash);
          }
          let excerptEnd = Math.min(sentence.end, sentence.start + MAX_EXCERPT_CODE_UNITS);
          const last = sentence.text.charCodeAt(excerptEnd - 1);
          if (excerptEnd < sentence.end && last >= 0xd800 && last <= 0xdbff) excerptEnd--;
          row.evidence.push({
            contentId: doc.id, platform: doc.platform, field: sentence.field, projectionSha256: hash,
            fieldTruncated: sentence.fieldTruncated, excerpt: sentence.text.slice(sentence.start, excerptEnd),
            excerptStart: sentence.start, excerptEnd, sentenceStart: sentence.start, sentenceEnd: sentence.end,
            excerptTruncated: excerptEnd < sentence.end,
          });
        }
      }
    }
  }
  for (const row of [...keywords, ...phrases]) {
    const { platforms, authors, threads } = details.get(row)!;
    row.byPlatform = [...platformTotals.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([platform, sampleTextCount]) => {
      const contentCount = platforms.get(platform) ?? 0;
      return { platform, sampleTextCount, contentCount, sharePct: Math.round(contentCount * 1000 / sampleTextCount) / 10 };
    });
    row.distinctPlatformHandles = authors.size;
    row.largestAuthorContentCount = Math.max(0, ...authors.values());
    row.distinctExplicitThreads = threads.size;
    row.largestThreadContentCount = Math.max(0, ...threads.values());
    row.evidenceTruncated = row.contentCount > row.evidence.length;
  }
  const recognizedTextCount = documents.filter(({ sentences }) => sentences.length > 0).length;
  const result = {
    recognizedTextCount, unrecognizedTextCount: documents.length - recognizedTextCount, tokenLimitReachedCount,
    keywords, phrases,
  };
  if (Buffer.byteLength(JSON.stringify(result), "utf8") > MAX_RESULT_BYTES) {
    throw new Error("Discovery result exceeds output byte budget");
  }
  return index ? { ...result, evidenceIndex: index.encode() } : result;
}

if (parentPort) parentPort.postMessage(analyzeResearchDiscovery(workerData as DiscoveryAnalysisJob));
