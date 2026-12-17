export const DAY = 86400000;
import type { Point, Range, Report, Stored } from "@contracts/community";
export type { Range, Report, Stored, Published } from "@contracts/community";
export const supplyLabel: Record<Stored["collectionState"], string> = {
  historical: "仅历史库存", collecting: "已配置定时调度", paused: "定时关闭",
  blocked: "等待费用对账", manual_only: "仅手动采集", offline: "调度服务离线",
  excluded: "未列入调度名单", provider_disabled: "渠道已停用",
};
export function communityName(raw: string) {
  return raw
    .trim()
    .match(
      /^(?:(?:https?:\/\/)?(?:(?:www|old|new)\.)?reddit\.com\/r\/|\/?r\/)?([a-z0-9_]{2,21})\/?(?:[?#].*)?$/i,
    )?.[1]
    ?.toLowerCase();
}
export function points(r: Report): Point[] {
  return "public" in r
    ? r.buckets.map((b) => ({
        day: b.day,
        postCount: b.count,
        commentCount: 0,
        sumComments: null,
        lateCount: 0,
        coverage: "partial" as const,
      }))
    : r.buckets;
}
export function withinDay(window: Range, day: string) {
  const start = Date.parse(day + "T00:00:00Z");
  return {
    from: new Date(Math.max(start, Date.parse(window.from))).toISOString(),
    to: new Date(Math.min(start + DAY, Date.parse(window.to))).toISOString(),
  };
}
export function coverage(window: Range, buckets: Point[]) {
  const days = buckets.filter(p => p.coverage === "partial");
  const start = Date.parse(window.from.slice(0, 10));
  const length = Math.ceil((Date.parse(window.to) - start) / DAY);
  return {
    last: days.at(-1)?.day,
    partial: days.length,
    missing: length - days.length,
  };
}
export function compareTags(reports: Stored[]) {
  const dates = reports.map(
    (r) => new Set(r.trend.filter((p) => p.postCount).map((p) => p.day)),
  );
  const common = [...dates[0]!].filter((day) =>
    dates.every((set) => set.has(day)),
  );
  const labels = new Set(reports.flatMap((r) => r.flairs.map((t) => t.flair)));
  const rows = [...labels].map((label) => ({
    label,
    cells: reports.map((r) => {
      const tag = r.flairs.find((f) => f.flair === label);
      if (!tag) return null;
      const days = common.length ? common : Object.keys(tag.days);
      const count = days.reduce((sum, d) => sum + (tag.days[d] ?? 0), 0);
      const total = common.length
        ? r.trend.reduce(
            (n, p) => n + (common.includes(p.day) ? p.postCount : 0),
            0,
          )
        : r.summary.postCount;
      return { count, total, rate: Math.round((1000 * count) / total) };
    }),
  }));
  return { common, rows };
}
