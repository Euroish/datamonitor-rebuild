import type { IntelMonitorDto } from "@/api/contracts";
import type { SourceCoverage } from "@contracts/collection";

export function scheduleStatus(m: IntelMonitorDto) {
  if (!m.enabled || m.pausedReason) return "paused";
  if (!m.sourceCount) return "unbound";
  return m.nextDueAt && Date.parse(m.nextDueAt) < Date.now() - 300_000 ? "overdue" : "configured";
}

export const scheduleLabel = {
  paused: "已暂停", unbound: "未绑定来源", overdue: "已过计划时间", configured: "已配置",
};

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
