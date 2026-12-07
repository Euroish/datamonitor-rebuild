import { createHash } from "node:crypto";
import type { MentionMatrixRequest, MentionMatrixResponse } from "../../../packages/contracts/src/research";
import { fail } from "../../shared/errors";
import { EvidenceIndexWriter } from "./evidence-index";
import { findNeedExpressions, needExpressionContext, type NeedExpressionMatch } from "./need-expressions";
import { hasResearchText, type ResearchTextDocument } from "./text-sample";

type Definition = MentionMatrixRequest["objects"][number];
type Cell = MentionMatrixResponse["cells"][number];
type Match = Cell["evidence"][number]["objectMatch"];

export interface MentionAnalysisJob {
  objects: Definition[];
  attributes: Definition[];
  documents: ResearchTextDocument[];
  collectEvidenceIndex?: boolean;
  identifyNeedExpressions?: boolean;
}

export function normalizeMentionDefinitions(definitions: Definition[]): Definition[] {
  const labels = new Set<string>();
  return definitions.map(({ label, aliases }) => {
    const cleanLabel = label.trim();
    if (!cleanLabel || /[\u0000-\u001f\u007f]/u.test(cleanLabel)) fail(422, "Invalid mention label");
    const key = cleanLabel.toLowerCase();
    if (labels.has(key)) fail(422, "Mention labels must be unique within each dimension");
    labels.add(key);
    const seen = new Set<string>();
    const cleanAliases = aliases.map((alias) => {
      const value = alias.trim();
      if (!value || /[\u0000-\u001f\u007f]/u.test(value)) fail(422, "Invalid mention alias");
      return value;
    }).filter((alias) => {
      const normalized = alias.toLowerCase();
      if (seen.has(normalized)) return false;
      seen.add(normalized);
      return true;
    });
    return { label: cleanLabel, aliases: cleanAliases };
  });
}

function compileDefinitions(definitions: Definition[]) {
  const aliasCounts = new Map<string, number>();
  for (const definition of definitions) {
    for (const alias of definition.aliases) {
      const key = alias.toLowerCase();
      aliasCounts.set(key, (aliasCounts.get(key) ?? 0) + 1);
    }
  }
  return definitions.map((definition) => definition.aliases.map((alias) => {
    const literal = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // ASCII word boundaries avoid matching "price" in "overpriced" without excluding adjacent CJK text.
    const before = /^[a-z0-9_]/i.test(alias) ? "(?<![a-z0-9_])" : "";
    const after = /[a-z0-9_]$/i.test(alias) ? "(?![a-z0-9_])" : "";
    return { regex: new RegExp(`${before}${literal}${after}`, "giu"), ambiguous: (aliasCounts.get(alias.toLowerCase()) ?? 0) > 1 };
  }));
}

function matchesInSentence(sentence: string, offset: number, aliases: ReturnType<typeof compileDefinitions>[number]): Match[] {
  const matches: Match[] = [];
  for (const alias of aliases) {
    alias.regex.lastIndex = 0;
    for (const match of sentence.matchAll(alias.regex)) {
      const start = offset + match.index;
      matches.push({ text: match[0], start, end: start + match[0].length, ambiguous: alias.ambiguous });
    }
  }
  return matches.sort((a, b) => a.start - b.start || a.end - b.end);
}

function nearbyPair(objects: Match[], attributes: Match[], cue?: NeedExpressionMatch): [Match, Match] | null {
  const preceding = (left: Match[], right: Match[]): [Match, Match] | null => {
    const byEnd = [...left].sort((a, b) => a.end - b.end);
    let i = 0;
    let closest: Match | undefined;
    for (const later of right) {
      while (i < byEnd.length && byEnd[i].end <= later.start) {
        if (!closest || byEnd[i].start > closest.start) closest = byEnd[i];
        i++;
      }
      if (closest && Math.max(later.end, cue?.end ?? later.end) - Math.min(closest.start, cue?.start ?? closest.start) <= 400) {
        return [closest, later];
      }
    }
    return null;
  };
  const objectFirst = preceding(objects, attributes);
  if (objectFirst) return objectFirst;
  const attributeFirst = preceding(attributes, objects);
  return attributeFirst ? [attributeFirst[1], attributeFirst[0]] : null;
}

function safeBoundary(text: string, index: number, direction: "before" | "after") {
  if (index > 0 && index < text.length) {
    const left = text.charCodeAt(index - 1);
    const right = text.charCodeAt(index);
    if (left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff) {
      return direction === "before" ? index - 1 : index + 1;
    }
  }
  return index;
}

function mentionEvidence(
  doc: ResearchTextDocument, field: "title" | "body_text", text: string, fieldTruncated: boolean,
  sentence: { index: number; segment: string }, pair: [Match, Match], hash: string, cue?: NeedExpressionMatch,
): Cell["evidence"][number] {
  const start = safeBoundary(text, Math.max(sentence.index, Math.min(pair[0].start, pair[1].start, cue?.start ?? Infinity) - 60), "before");
  const end = safeBoundary(text, Math.min(sentence.index + sentence.segment.length, Math.max(pair[0].end, pair[1].end, cue?.end ?? 0) + 60), "after");
  return {
    contentId: doc.id, platform: doc.platform, field, projectionSha256: hash, fieldTruncated,
    excerpt: text.slice(start, end), excerptStart: start, excerptEnd: end,
    excerptTruncated: start > sentence.index || end < sentence.index + sentence.segment.length,
    objectMatch: pair[0], attributeMatch: pair[1],
    ...(cue ? { needExpressionMatch: cue, needExpressionContext: needExpressionContext(text, start, end) } : {}),
  };
}

function percentage(numerator: number, denominator: number): number | null {
  return denominator ? Math.round(numerator * 10_000 / denominator) / 100 : null;
}

function excludeLargestGroup(
  groups: Map<string, number>, matchedGroups: Map<string, number>, objectCount: number, matchedCount: number,
): Cell["sensitivity"]["withoutLargestKnownAuthor"] {
  if (!groups.size) return null;
  const largest = Math.max(...groups.values());
  const tiedKeys = [...groups.entries()].filter(([, count]) => count === largest).map(([key]) => key);
  const excludedCounts = tiedKeys.map((key) => matchedGroups.get(key) ?? 0);
  const excludedMin = Math.min(...excludedCounts);
  const excludedMax = Math.max(...excludedCounts);
  const remainingObjects = objectCount - largest;
  const remainingMin = matchedCount - excludedMax;
  const remainingMax = matchedCount - excludedMin;
  return {
    excludedObjectCount: largest, excludedCoMentionCountMin: excludedMin, excludedCoMentionCountMax: excludedMax,
    remainingObjectCount: remainingObjects, remainingCoMentionCountMin: remainingMin, remainingCoMentionCountMax: remainingMax,
    remainingSharePctMin: percentage(remainingMin, remainingObjects), remainingSharePctMax: percentage(remainingMax, remainingObjects),
    tiedLargestGroups: tiedKeys.length,
  };
}

export function summarizeMentionComparisons(
  attributes: Definition[], cells: Cell[],
): MentionMatrixResponse["comparisons"] {
  return attributes.map((attribute) => {
    const eligible = cells.filter((cell) => cell.attributeLabel === attribute.label && cell.objectMentionCount > 0);
    const minimumObjectMentionCount = eligible.length ? Math.min(...eligible.map((cell) => cell.objectMentionCount)) : null;
    const ambiguousObjectLabels = eligible.filter((cell) => cell.objectAmbiguousAliasCount > 0 || cell.ambiguousEvidenceCount > 0)
      .map((cell) => cell.objectLabel);
    const overlappingObjectLabels = eligible.filter((cell) => cell.objectMultiMentionCount > 0).map((cell) => cell.objectLabel);
    if (eligible.length < 2) {
      return { attributeLabel: attribute.label, status: "insufficient_objects", eligibleObjectCount: eligible.length,
        minimumObjectMentionCount, ambiguousObjectLabels, overlappingObjectLabels, leadingObjectLabels: [], highestSharePct: null };
    }
    if (eligible.every((cell) => cell.contentCount === 0)) {
      return { attributeLabel: attribute.label, status: "no_co_mentions", eligibleObjectCount: eligible.length,
        minimumObjectMentionCount, ambiguousObjectLabels, overlappingObjectLabels, leadingObjectLabels: [], highestSharePct: null };
    }
    if (ambiguousObjectLabels.length) {
      return { attributeLabel: attribute.label, status: "ambiguous_aliases", eligibleObjectCount: eligible.length,
        minimumObjectMentionCount, ambiguousObjectLabels, overlappingObjectLabels, leadingObjectLabels: [], highestSharePct: null };
    }
    const highest = eligible.reduce((best, cell) =>
      cell.contentCount * best.objectMentionCount > best.contentCount * cell.objectMentionCount ? cell : best);
    return {
      attributeLabel: attribute.label, status: "compared", eligibleObjectCount: eligible.length, minimumObjectMentionCount,
      ambiguousObjectLabels, overlappingObjectLabels,
      leadingObjectLabels: eligible.filter((cell) =>
        cell.contentCount * highest.objectMentionCount === highest.contentCount * cell.objectMentionCount).map((cell) => cell.objectLabel),
      highestSharePct: percentage(highest.contentCount, highest.objectMentionCount),
    };
  });
}

export function analyzeMentionMatrix(job: MentionAnalysisJob): Cell[] & { evidenceIndex?: string[] } {
  const objects = compileDefinitions(job.objects);
  const attributes = compileDefinitions(job.attributes);
  const cells: Cell[] = job.objects.flatMap((object) => job.attributes.map((attribute) => ({
    objectLabel: object.label,
    attributeLabel: attribute.label,
    objectMentionCount: 0,
    objectUnknownAuthorCount: 0,
    objectUnknownThreadCount: 0,
    objectAmbiguousAliasCount: 0,
    objectMultiMentionCount: 0,
    contentCount: 0,
    ambiguousEvidenceCount: 0,
    sampleSharePct: null,
    shareOfObjectMentionsPct: null,
    sensitivity: { withoutLargestKnownAuthor: null, withoutLargestExplicitThread: null },
    review: null,
    distinctPlatformHandles: 0,
    unknownAuthorCount: 0,
    largestAuthorContentCount: 0,
    distinctExplicitThreads: 0,
    unknownThreadCount: 0,
    largestThreadContentCount: 0,
    evidence: [],
    evidenceTruncated: false,
    ...(job.identifyNeedExpressions ? { needExpressionCandidates: {
      contentCount: 0, ambiguousEvidenceCount: 0, sampleSharePct: null,
      distinctPlatformHandles: 0, unknownAuthorCount: 0, largestAuthorContentCount: 0,
      distinctExplicitThreads: 0, unknownThreadCount: 0, largestThreadContentCount: 0,
      evidence: [], evidenceTruncated: false,
    } } : {}),
  })));
  const evidenceIndex = job.collectEvidenceIndex ? new EvidenceIndexWriter(cells.length * (job.identifyNeedExpressions ? 2 : 1), 9) : undefined;
  const counts = cells.map(() => ({ authors: new Map<string, number>(), threads: new Map<string, number>() }));
  const needCounts = job.identifyNeedExpressions
    ? cells.map(() => ({ authors: new Map<string, number>(), threads: new Map<string, number>() })) : [];
  const objectCounts = objects.map(() => ({
    total: 0, ambiguous: 0, overlapping: 0, unknownAuthors: 0, unknownThreads: 0,
    authors: new Map<string, number>(), threads: new Map<string, number>(),
  }));
  const withTextCount = job.documents.filter(hasResearchText).length;
  const segmenter = new Intl.Segmenter("und", { granularity: "sentence" });

  for (const [docIndex, doc] of job.documents.entries()) {
    const found = new Set<number>();
    const foundNeeds = new Set<number>();
    const foundObjects = new Set<number>();
    const ambiguousObjects = new Set<number>();
    const authorKey = doc.author_handle?.trim() ? JSON.stringify([doc.platform, doc.author_handle]) : null;
    const threadKey = doc.thread_kind && doc.thread_external_id
      ? JSON.stringify([doc.platform, doc.thread_kind, doc.thread_external_id]) : null;
    for (const [field, text, fieldTruncated] of [
      ["title", doc.title, doc.title_truncated],
      ["body_text", doc.body_text, doc.body_truncated],
    ] as const) {
      if (!text) continue;
      let hash: string | undefined;
      for (const sentence of segmenter.segment(text)) {
        const objectMatches = objects.map((aliases) => matchesInSentence(sentence.segment, sentence.index, aliases));
        const attributeMatches = attributes.map((aliases) => matchesInSentence(sentence.segment, sentence.index, aliases));
        const cues = job.identifyNeedExpressions ? findNeedExpressions(sentence.segment, sentence.index) : [];
        for (let oi = 0; oi < objects.length; oi++) {
          if (!objectMatches[oi].length) continue;
          foundObjects.add(oi);
          if (objectMatches[oi].some((match) => match.ambiguous)) ambiguousObjects.add(oi);
          for (let ai = 0; ai < attributes.length; ai++) {
            const cellIndex = oi * attributes.length + ai;
            if (!attributeMatches[ai].length) continue;
            const cell = cells[cellIndex];
            if (found.has(cellIndex) && (!cell.needExpressionCandidates || foundNeeds.has(cellIndex) || !cues.length)) continue;
            const pair = found.has(cellIndex) ? null : nearbyPair(objectMatches[oi], attributeMatches[ai]);
            if (pair) {
              found.add(cellIndex);
              evidenceIndex?.append(cellIndex, docIndex, field === "title" ? 0 : 1, sentence.index,
                sentence.index + sentence.segment.length, pair[0].start, pair[0].end, pair[1].start, pair[1].end,
                Number(pair[0].ambiguous) | (Number(pair[1].ambiguous) << 1));
              const count = counts[cellIndex];
              cell.contentCount++;
              if (pair[0].ambiguous || pair[1].ambiguous) cell.ambiguousEvidenceCount++;
              if (authorKey) count.authors.set(authorKey, (count.authors.get(authorKey) ?? 0) + 1);
              else cell.unknownAuthorCount++;
              if (threadKey) count.threads.set(threadKey, (count.threads.get(threadKey) ?? 0) + 1);
              else cell.unknownThreadCount++;
              if (cell.evidence.length < 4) {
                hash ??= createHash("sha256").update(text, "utf8").digest("hex");
                cell.evidence.push(mentionEvidence(doc, field, text, fieldTruncated, sentence, pair, hash));
              }
            }
            if (!cell.needExpressionCandidates || foundNeeds.has(cellIndex)) continue;
            for (const cue of cues) {
              const needPair = nearbyPair(objectMatches[oi], attributeMatches[ai], cue);
              if (!needPair) continue;
              foundNeeds.add(cellIndex);
              evidenceIndex?.append(cells.length + cellIndex, docIndex, field === "title" ? 0 : 1, sentence.index,
                sentence.index + sentence.segment.length, needPair[0].start, needPair[0].end, needPair[1].start, needPair[1].end,
                Number(needPair[0].ambiguous) | (Number(needPair[1].ambiguous) << 1));
              const candidate = cell.needExpressionCandidates;
              const count = needCounts[cellIndex];
              candidate.contentCount++;
              if (needPair[0].ambiguous || needPair[1].ambiguous) candidate.ambiguousEvidenceCount++;
              if (authorKey) count.authors.set(authorKey, (count.authors.get(authorKey) ?? 0) + 1);
              else candidate.unknownAuthorCount++;
              if (threadKey) count.threads.set(threadKey, (count.threads.get(threadKey) ?? 0) + 1);
              else candidate.unknownThreadCount++;
              if (candidate.evidence.length < 4) {
                hash ??= createHash("sha256").update(text, "utf8").digest("hex");
                candidate.evidence.push(mentionEvidence(doc, field, text, fieldTruncated, sentence, needPair, hash, cue));
              }
              break;
            }
          }
        }
      }
    }
    for (const oi of foundObjects) {
      const total = objectCounts[oi];
      total.total++;
      if (ambiguousObjects.has(oi)) total.ambiguous++;
      if (foundObjects.size > 1) total.overlapping++;
      if (authorKey) total.authors.set(authorKey, (total.authors.get(authorKey) ?? 0) + 1);
      else total.unknownAuthors++;
      if (threadKey) total.threads.set(threadKey, (total.threads.get(threadKey) ?? 0) + 1);
      else total.unknownThreads++;
    }
  }

  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    const { authors, threads } = counts[i];
    const object = objectCounts[Math.floor(i / attributes.length)];
    cell.objectMentionCount = object.total;
    cell.objectUnknownAuthorCount = object.unknownAuthors;
    cell.objectUnknownThreadCount = object.unknownThreads;
    cell.objectAmbiguousAliasCount = object.ambiguous;
    cell.objectMultiMentionCount = object.overlapping;
    cell.evidenceTruncated = cell.contentCount > cell.evidence.length;
    cell.sampleSharePct = percentage(cell.contentCount, withTextCount);
    cell.shareOfObjectMentionsPct = percentage(cell.contentCount, object.total);
    cell.sensitivity.withoutLargestKnownAuthor = excludeLargestGroup(object.authors, authors, object.total, cell.contentCount);
    cell.sensitivity.withoutLargestExplicitThread = excludeLargestGroup(object.threads, threads, object.total, cell.contentCount);
    cell.distinctPlatformHandles = authors.size;
    cell.largestAuthorContentCount = Math.max(0, ...authors.values());
    cell.distinctExplicitThreads = threads.size;
    cell.largestThreadContentCount = Math.max(0, ...threads.values());
    if (cell.needExpressionCandidates) {
      const candidate = cell.needExpressionCandidates;
      const need = needCounts[i];
      candidate.sampleSharePct = percentage(candidate.contentCount, withTextCount);
      candidate.distinctPlatformHandles = need.authors.size;
      candidate.largestAuthorContentCount = Math.max(0, ...need.authors.values());
      candidate.distinctExplicitThreads = need.threads.size;
      candidate.largestThreadContentCount = Math.max(0, ...need.threads.values());
      candidate.evidenceTruncated = candidate.contentCount > candidate.evidence.length;
    }
  }
  return evidenceIndex ? Object.assign(cells, { evidenceIndex: evidenceIndex.encode() }) : cells;
}

export interface MentionAnalysisResult { cells: Cell[]; evidenceIndex?: string[] }

// Array metadata survives structured clone but is discarded by JSON transport.
export function runCpuJob(job: MentionAnalysisJob): MentionAnalysisResult {
  const analyzed = analyzeMentionMatrix(job);
  return { cells: Array.from(analyzed), evidenceIndex: analyzed.evidenceIndex };
}
