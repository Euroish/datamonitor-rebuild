import { computePeriodDelta, type PeriodDelta } from "../../shared/metrics";

// Pure calculations retained from L2. Callers supply authorized, bounded inputs; no project, SQL or template shell.
export function computeOverlapMatrix(
  objects: readonly { key: string; label: string; count: number }[],
  intersections: readonly { rowKey: string; colKey: string; intersectionCount: number }[],
) {
  const interMap = new Map(intersections.map((row) => [`${row.rowKey}\u0000${row.colKey}`, row.intersectionCount]));
  return objects.flatMap((a, i) => objects.map((b, j) => {
    const inter = i === j ? a.count : (interMap.get(`${a.key}\u0000${b.key}`) ?? 0);
    const union = a.count + b.count - inter;
    return {
      rowKey: a.key, rowLabel: a.label, colKey: b.key, colLabel: b.label,
      intersectionCount: inter, unionCount: union,
      jaccardPct: a.count === 0 && b.count === 0 ? 0 : Number(((inter / Math.max(1, union)) * 100).toFixed(1)),
    };
  }));
}

type WindowStatistics = { count: number; avgEngagement: number | null };

/** Use full authorized scope statistics for one platform, never text-sample counts or mixed-platform engagement. */
export function compareWindowStatistics(before: WindowStatistics, after: WindowStatistics) {
  const comparable = before.count > 0 && after.count > 0;
  const compare = (current: number, previous: number): PeriodDelta => comparable
    ? computePeriodDelta(current, previous)
    : { current, previous, delta: Number((current - previous).toFixed(2)), deltaPct: null, status: "unknown" };
  return {
    comparable,
    volume: compare(after.count, before.count),
    avgEngagement: before.avgEngagement === null || after.avgEngagement === null
      ? null : compare(after.avgEngagement, before.avgEngagement),
  };
}

type TermShiftDocument = { id: string; tsMs: number | null; tokenSet: ReadonlySet<string> };
type WindowTermShift = {
  term: string;
  beforeCount: number;
  afterCount: number;
  beforeSharePct: number;
  afterSharePct: number;
  beforeEvidenceIds: string[];
  afterEvidenceIds: string[];
  deltaPctPoints: number;
  direction: "rising" | "falling";
};

export function computeWindowTermShifts(docs: readonly TermShiftDocument[], splitMs: number) {
  const beforeDocs = docs.filter((doc) => doc.tsMs !== null && doc.tsMs < splitMs);
  const afterDocs = docs.filter((doc) => doc.tsMs !== null && doc.tsMs >= splitMs);
  const beforeDf = new Map<string, number>();
  const afterDf = new Map<string, number>();
  for (const doc of beforeDocs) for (const term of doc.tokenSet) beforeDf.set(term, (beforeDf.get(term) ?? 0) + 1);
  for (const doc of afterDocs) for (const term of doc.tokenSet) afterDf.set(term, (afterDf.get(term) ?? 0) + 1);
  const allTerms = new Set([...beforeDf.keys(), ...afterDf.keys()]);
  const shifts: WindowTermShift[] = [];
  for (const term of allTerms) {
    const bc = beforeDf.get(term) ?? 0;
    const ac = afterDf.get(term) ?? 0;
    if (!beforeDocs.length || !afterDocs.length || bc + ac < (docs.length >= 15 ? 3 : 1)) continue;
    const bPct = bc / beforeDocs.length * 100;
    const aPct = ac / afterDocs.length * 100;
    const diff = Number((aPct - bPct).toFixed(1));
    if (Math.abs(diff) < 0.2) continue;
    shifts.push({
      term, beforeCount: bc, afterCount: ac,
      beforeSharePct: Number(bPct.toFixed(1)), afterSharePct: Number(aPct.toFixed(1)),
      beforeEvidenceIds: [], afterEvidenceIds: [], deltaPctPoints: diff,
      direction: diff > 0 ? "rising" : "falling",
    });
  }
  const rising = shifts.filter((row) => row.direction === "rising").sort((a, b) => b.deltaPctPoints - a.deltaPctPoints).slice(0, 12);
  const falling = shifts.filter((row) => row.direction === "falling").sort((a, b) => a.deltaPctPoints - b.deltaPctPoints).slice(0, 12);
  for (const row of [...rising, ...falling]) {
    for (const [windowDocs, ids] of [[beforeDocs, row.beforeEvidenceIds], [afterDocs, row.afterEvidenceIds]] as const) {
      for (const doc of windowDocs) {
        if (doc.tokenSet.has(row.term)) ids.push(doc.id);
        if (ids.length === 3) break;
      }
    }
  }
  return { beforeSampleCount: beforeDocs.length, afterSampleCount: afterDocs.length, rising, falling };
}

function countMissingCalendarDays(sortedIsoDays: readonly string[]): number {
  if (sortedIsoDays.length < 2) return 0;
  const firstMs = Date.parse(`${sortedIsoDays[0]}T00:00:00.000Z`);
  const lastMs = Date.parse(`${sortedIsoDays[sortedIsoDays.length - 1]}T00:00:00.000Z`);
  if (!Number.isFinite(firstMs) || !Number.isFinite(lastMs) || lastMs <= firstMs) return 0;
  return Math.max(0, Math.round((lastMs - firstMs) / 86_400_000) + 1 - sortedIsoDays.length);
}

export function computeHotTermTrends(docs: readonly { bucket: string | null; tokenSet: ReadonlySet<string> }[]) {
  const docsByDay = new Map<string, typeof docs[number][]>();
  for (const doc of docs) {
    if (!doc.bucket) continue;
    const group = docsByDay.get(doc.bucket);
    if (group) group.push(doc);
    else docsByDay.set(doc.bucket, [doc]);
  }
  const buckets = [...docsByDay.keys()].sort();
  const datedTermCounts = new Map<string, number>();
  for (const group of docsByDay.values()) {
    for (const doc of group) for (const term of doc.tokenSet) datedTermCounts.set(term, (datedTermCounts.get(term) ?? 0) + 1);
  }
  const topTerms = [...datedTermCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 6).map(([term]) => term);
  const series = topTerms.map((term) => {
    const points = buckets.map((bucket) => ({
      bucket, count: docsByDay.get(bucket)!.filter((doc) => doc.tokenSet.has(term)).length,
    }));
    const first = points[0]?.count ?? 0;
    const last = points[points.length - 1]?.count ?? 0;
    return {
      term, totalDocCount: datedTermCounts.get(term)!,
      growthPct: points.length > 1 && first > 0 ? Number((((last - first) / first) * 100).toFixed(1)) : null,
      points,
    };
  });
  return { buckets, missingBucketCount: countMissingCalendarDays(buckets), series };
}
