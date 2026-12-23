import { useMemo } from "react";
import type { IntelMonitorDto, MonitorTrendDto } from "@contracts/intelligence";
import { buildMonitorTvSeries } from "@/viz/models/chartModels";
import { TvMultiPaneChart } from "@/viz/tv/TvMultiPaneChart";
import type { MonitorDrillFilter } from "./MonitorDetailCanvas";

export function MonitorTrend({
  monitor,
  overview,
  drill,
  onChangeDrill,
}: {
  monitor: IntelMonitorDto;
  overview: MonitorTrendDto;
  drill: MonitorDrillFilter;
  onChangeDrill: (patch: Partial<MonitorDrillFilter>, openEvidence?: boolean) => void;
}) {
  const platforms = useMemo(
    () => [...new Set([...overview.current, ...overview.previous].map((r) => r.platform))],
    [overview],
  );

  const tvPoints = useMemo(
    () => buildMonitorTvSeries(overview, drill.platform ?? undefined),
    [overview, drill.platform],
  );

  return (
    <div className="space-y-2.5">
      {platforms.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
          <span className="text-[var(--color-ink-tertiary)]">平台切分：</span>
          <button
            type="button"
            onClick={() => onChangeDrill({ platform: null })}
            className={`rounded-full border px-2.5 py-0.5 ${
              !drill.platform
                ? "border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent-ink)]"
                : "border-[var(--color-border-subtle)]"
            }`}
          >
            全部平台
          </button>
          {platforms.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => onChangeDrill({ platform: drill.platform === p ? null : p }, true)}
              className={`rounded-full border px-2.5 py-0.5 ${
                drill.platform === p
                  ? "border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent-ink)]"
                  : "border-[var(--color-border-subtle)]"
              }`}
            >
              {p.toUpperCase()}
            </button>
          ))}
        </div>
      )}

      <p className="text-[12px] text-[var(--color-ink-secondary)]">
        {overview.freshness.mode === "precomputed" ? "后台快照" : "实时汇总"} · {overview.freshness.asOf.slice(0, 16).replace("T", " ")} UTC
        {overview.freshness.stale && " · 新数据待更新"} · 按发布时间统计，缺失时用首次收录时间
      </p>
      <TvMultiPaneChart
        title={`${monitor.name} · 每日收录与前窗基线`}
        subtitle={
          drill.day
            ? `已锁定 ${drill.day} UTC`
            : "点击日期核对当日原帖，首尾日仅统计窗口内时段"
        }
        seriesList={[
          { id: "posts", label: "收录主帖", unit: "篇", volumeLabel: "平台累计评论", points: tvPoints },
        ]}
        selectedBucket={drill.day ?? null}
        lastReadAt={monitor.lastReadAt}
        onSelectBucket={(b) => onChangeDrill({ day: drill.day === b ? null : b }, true)}
        height={265}
      />
    </div>
  );
}
