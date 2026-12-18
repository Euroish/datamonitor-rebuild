import type { SourceCoverage } from "@contracts/collection";

// /sources/coverage accepts up to 20 IDs. Keep one result per source even for a 30-community monitor.
export function coverageGroups(ids: string[]) {
  const unique = [...new Set(ids)].sort();
  const groups: string[][] = [];
  for (let start = 0; start < unique.length; start += 20) groups.push(unique.slice(start, start + 20));
  return groups;
}

export function sourceHistory(data: SourceCoverage, id: string) {
  const scheduled = data.progress.find(p => p.sourceId === id && p.lane === "scheduled");
  const totals = { posts: 0, comments: 0, articles: 0 };
  for (const row of data.daily) {
    if (row.sourceId !== id) continue;
    totals.posts += row.posts;
    totals.comments += row.comments;
    totals.articles += row.articles;
  }
  return { scheduled, totals };
}
