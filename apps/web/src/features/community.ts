import type { Range, Stored } from "@contracts/community";

export const DAY = 86400000;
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

export function withinDay(window: Range, day: string) {
  const start = Date.parse(day + "T00:00:00Z");
  return {
    from: new Date(Math.max(start, Date.parse(window.from))).toISOString(),
    to: new Date(Math.min(start + DAY, Date.parse(window.to))).toISOString(),
  };
}
