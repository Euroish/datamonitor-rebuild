import { createHash } from "node:crypto";
import { parentPort, workerData } from "node:worker_threads";
import type { MentionMatrixRequest, MentionMatrixResponse } from "../../../packages/contracts/src/research";
import { fail } from "../../shared/errors";
import { hasResearchText, type ResearchTextDocument } from "./text-sample";

type Definition = MentionMatrixRequest["objects"][number];
type Cell = MentionMatrixResponse["cells"][number];
type Match = Cell["evidence"][number]["objectMatch"];

export interface MentionAnalysisJob {
  objects: Definition[];
  attributes: Definition[];
  documents: ResearchTextDocument[];
  evidencePage?: { objectIndex: number; attributeIndex: number; offset: number; limit: number };
  reviewEntries?: Array<Omit<NonNullable<MentionMatrixRequest["review"]>["entries"][number], "objectLabel" | "attributeLabel"> & {
    objectIndex: number; attributeIndex: number;
  }>;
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

function nearbyPair(objects: Match[], attributes: Match[]): [Match, Match] | null {
  const preceding = (left: Match[], right: Match[]): [Match, Match] | null => {
    const byEnd = [...left].sort((a, b) => a.end - b.end);
    let i = 0;
    let closest: Match | undefined;
    for (const later of right) {
      while (i < byEnd.length && byEnd[i].end <= later.start) {
        if (!closest || byEnd[i].start > closest.start) closest = byEnd[i];
        i++;
      }
      if (closest && later.end - closest.start <= 400) return [closest, later];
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

export function analyzeMentionMatrix(job: MentionAnalysisJob): Cell[] {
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
    review: job.reviewEntries ? { supports: 0, contradicts: 0, uncertain: 0, irrelevant: 0, unreviewed: 0, evidence: [] } : null,
    distinctPlatformHandles: 0,
    unknownAuthorCount: 0,
    largestAuthorContentCount: 0,
    distinctExplicitThreads: 0,
    unknownThreadCount: 0,
    largestThreadContentCount: 0,
    evidence: [],
    evidenceTruncated: false,
  })));
  const counts = cells.map(() => ({ authors: new Map<string, number>(), threads: new Map<string, number>() }));
  const objectCounts = objects.map(() => ({
    total: 0, ambiguous: 0, overlapping: 0, unknownAuthors: 0, unknownThreads: 0,
    authors: new Map<string, number>(), threads: new Map<string, number>(),
  }));
  const reviewEntries = new Map(job.reviewEntries?.map((entry) =>
    [`${entry.reference.contentId}:${entry.objectIndex}:${entry.attributeIndex}`, entry]));
  const withTextCount = job.documents.filter(hasResearchText).length;
  const segmenter = new Intl.Segmenter("und", { granularity: "sentence" });

  for (const doc of job.documents) {
    const found = new Set<number>();
    const foundObjects = new Set<number>();
    const ambiguousObjects = new Set<number>();
    for (const [field, text, fieldTruncated] of [
      ["title", doc.title, doc.title_truncated],
      ["body_text", doc.body_text, doc.body_truncated],
    ] as const) {
      if (!text) continue;
      let hash: string | undefined;
      for (const sentence of segmenter.segment(text)) {
        const objectMatches = objects.map((aliases) => matchesInSentence(sentence.segment, sentence.index, aliases));
        const attributeMatches = attributes.map((aliases) => matchesInSentence(sentence.segment, sentence.index, aliases));
        for (let oi = 0; oi < objects.length; oi++) {
          if (!objectMatches[oi].length) continue;
          foundObjects.add(oi);
          if (objectMatches[oi].some((match) => match.ambiguous)) ambiguousObjects.add(oi);
          for (let ai = 0; ai < attributes.length; ai++) {
            const cellIndex = oi * attributes.length + ai;
            if (found.has(cellIndex) || !attributeMatches[ai].length) continue;
            const pair = nearbyPair(objectMatches[oi], attributeMatches[ai]);
            if (!pair) continue;
            found.add(cellIndex);
            const cell = cells[cellIndex];
            const count = counts[cellIndex];
            cell.contentCount++;
            if (pair[0].ambiguous || pair[1].ambiguous) cell.ambiguousEvidenceCount++;
            if (doc.author_handle?.trim()) {
              const key = JSON.stringify([doc.platform, doc.author_handle]);
              count.authors.set(key, (count.authors.get(key) ?? 0) + 1);
            } else cell.unknownAuthorCount++;
            if (doc.thread_kind && doc.thread_external_id) {
              const key = JSON.stringify([doc.platform, doc.thread_kind, doc.thread_external_id]);
              count.threads.set(key, (count.threads.get(key) ?? 0) + 1);
            } else cell.unknownThreadCount++;
            const selected = job.evidencePage?.objectIndex === oi && job.evidencePage.attributeIndex === ai
              ? job.evidencePage : undefined;
            const offset = selected?.offset ?? 0;
            const limit = selected?.limit ?? 4;
            const inPage = cell.contentCount > offset && cell.contentCount <= offset + limit;
            const assessment = reviewEntries.get(`${doc.id}:${oi}:${ai}`);
            if (!inPage && !assessment) continue;
            hash ??= createHash("sha256").update(text, "utf8").digest("hex");
            const reference = assessment?.reference;
            const validReference = reference && reference.field === field && reference.projectionSha256 === hash
              && reference.objectStart === pair[0].start && reference.objectEnd === pair[0].end
              && reference.attributeStart === pair[1].start && reference.attributeEnd === pair[1].end;
            if (!inPage && !validReference) continue;
            const start = safeBoundary(text, Math.max(sentence.index, Math.min(pair[0].start, pair[1].start) - 60), "before");
            const end = safeBoundary(text, Math.min(sentence.index + sentence.segment.length, Math.max(pair[0].end, pair[1].end) + 60), "after");
            const evidence = {
              contentId: doc.id, platform: doc.platform, field, projectionSha256: hash, fieldTruncated,
              excerpt: text.slice(start, end), excerptStart: start, excerptEnd: end,
              excerptTruncated: start > sentence.index || end < sentence.index + sentence.segment.length,
              objectMatch: pair[0], attributeMatch: pair[1],
            };
            if (inPage) cell.evidence.push(evidence);
            if (assessment && validReference && cell.review) {
              cell.review[assessment.verdict]++;
              cell.review.evidence.push({ verdict: assessment.verdict, evidence });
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
      if (doc.author_handle?.trim()) {
        const key = JSON.stringify([doc.platform, doc.author_handle]);
        total.authors.set(key, (total.authors.get(key) ?? 0) + 1);
      } else total.unknownAuthors++;
      if (doc.thread_kind && doc.thread_external_id) {
        const key = JSON.stringify([doc.platform, doc.thread_kind, doc.thread_external_id]);
        total.threads.set(key, (total.threads.get(key) ?? 0) + 1);
      } else total.unknownThreads++;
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
    if (cell.review) cell.review.unreviewed = cell.contentCount - cell.review.evidence.length;
    cell.distinctPlatformHandles = authors.size;
    cell.largestAuthorContentCount = Math.max(0, ...authors.values());
    cell.distinctExplicitThreads = threads.size;
    cell.largestThreadContentCount = Math.max(0, ...threads.values());
  }
  return cells;
}

if (parentPort) parentPort.postMessage(analyzeMentionMatrix(workerData as MentionAnalysisJob));
