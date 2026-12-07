import { extractTfIdfKeywords, tokenizeClauses } from "../../shared/text/analysis";

export function computeEngagementRate(input: {
  score?: number | null;
  likes?: number | null;
  comments?: number | null;
  reposts?: number | null;
  bookmarks?: number | null;
  views?: number | null;
  followers?: number | null;
}): { rate: number | null; basis: "by_views" | "by_followers" | "unavailable" } {
  const numerator =
    Math.max(0, input.score ?? 0) +
    Math.max(0, input.likes ?? 0) +
    2 * Math.max(0, input.comments ?? 0) +
    2 * Math.max(0, input.reposts ?? 0) +
    3 * Math.max(0, input.bookmarks ?? 0);
  if (input.views && input.views > 0) {
    return { rate: Number((numerator / input.views).toFixed(4)), basis: "by_views" };
  }
  if (input.followers && input.followers > 0) {
    return { rate: Number((numerator / input.followers).toFixed(4)), basis: "by_followers" };
  }
  return { rate: null, basis: "unavailable" };
}

export function packXAccountBatches(handles: readonly string[], batchSize = 15): string[][] {
  const clean = [
    ...new Set(
      handles
        .map((h) => h.trim().replace(/^@/, "").toLowerCase())
        .filter((h) => /^[a-z0-9_]{1,15}$/.test(h)),
    ),
  ];
  const size = Math.max(1, Math.min(20, batchSize));
  const batches: string[][] = [];
  for (let i = 0; i < clean.length; i += size) {
    batches.push(clean.slice(i, i + size));
  }
  return batches;
}

export function computeShareOfVoice(
  entries: ReadonlyArray<{ label: string; role: string; mentions: number; engagement: number }>,
) {
  const totalMentions = entries.reduce((sum, e) => sum + e.mentions, 0);
  const totalEngagement = entries.reduce((sum, e) => sum + e.engagement, 0);
  return entries.map((e) => ({
    label: e.label,
    role: e.role,
    mentions: e.mentions,
    engagement: Number(e.engagement.toFixed(2)),
    volumeShare: totalMentions > 0 ? Number((e.mentions / totalMentions).toFixed(4)) : 0,
    weightedShare: totalEngagement > 0 ? Number((e.engagement / totalEngagement).toFixed(4)) : 0,
  }));
}

export function mergeTopDomains(
  lists: ReadonlyArray<ReadonlyArray<{ domain: string; count: number; totalEngagement: number }>>,
  limit = 12,
) {
  const acc = new Map<string, { domain: string; count: number; totalEngagement: number }>();
  for (const items of lists) {
    for (const item of items) {
      const prev = acc.get(item.domain) ?? { domain: item.domain, count: 0, totalEngagement: 0 };
      prev.count += item.count;
      prev.totalEngagement += item.totalEngagement;
      acc.set(item.domain, prev);
    }
  }
  return [...acc.values()]
    .map((d) => ({ ...d, totalEngagement: Number(d.totalEngagement.toFixed(2)) }))
    .sort((a, b) => b.totalEngagement - a.totalEngagement || b.count - a.count)
    .slice(0, limit);
}

export function extractCooccurringTerms(
  samples: ReadonlyArray<{ title: string | null; excerpt: string | null; hashtags: readonly string[] }>,
  seedTerms: readonly string[], limit = 15,
): Array<{ term: string; count: number; documentCount: number; eligibleDocumentCount: number; methodVersion: string }> {
  const excluded = new Set(seedTerms.flatMap(t => tokenizeClauses(t).flat()));
  const docs = samples.map(s => ({ clauses: tokenizeClauses([s.title, s.excerpt, ...s.hashtags].filter(Boolean).join(" ")) }))
    .filter(d => d.clauses.some(c => c.length));
  return extractTfIdfKeywords(docs, limit + excluded.size).filter(t => !excluded.has(t.term)).slice(0, limit)
    .map(t => ({ term: t.term, count: t.docCount, documentCount: t.docCount,
      eligibleDocumentCount: docs.length, methodVersion: "shared-df-v3" }));
}
