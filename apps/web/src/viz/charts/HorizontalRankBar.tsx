import type { EChartsCoreOption } from "echarts/core";
import { lazy, Suspense, useMemo } from "react";
import { SkeletonBlock } from "@/ui/Skeleton";
import { VIZ_THEME, buildSoftTooltip, hexToRgba } from "../theme";

const LazyEChart = lazy(() =>
  import("../EChartView").then((m) => ({ default: m.EChartView })),
);

interface RankBarItem {
  key: string;
  label: string;
  value: number;
  sharePct?: number;
  badgeText?: string | null;
  accentHex?: string;
  canSelect?: boolean;
}

interface HorizontalRankBarProps {
  title: string;
  subtitle?: string;
  unit?: string;
  items: readonly RankBarItem[];
  denominator?: number | null;
  selectedKey?: string | null;
  onSelect?: (key: string) => void;
  maxRows?: number;
}

export function HorizontalRankBar({
  title,
  subtitle,
  unit = "条",
  items,
  denominator,
  selectedKey,
  onSelect,
  maxRows = 10,
}: HorizontalRankBarProps) {
  const visible = items.slice(0, maxRows);
  const height = Math.max(156, visible.length * 34 + 34);

  const option = useMemo<EChartsCoreOption>(() => {
    const denom =
      denominator && denominator > 0
        ? denominator
        : visible.reduce((sum, r) => sum + Math.max(0, r.value), 0) || 1;

    return {
      animationDuration: 460,
      animationEasing: "cubicOut",
      grid: { top: 8, bottom: 8, left: 6, right: 96, containLabel: true },
      tooltip: {
        ...buildSoftTooltip(),
        trigger: "axis",
        axisPointer: { type: "shadow", shadowStyle: { color: "rgba(91,72,194,0.045)" } },
        formatter(params: unknown) {
          const arr = Array.isArray(params) ? params : [params];
          const idx = (arr[0] as { dataIndex?: number } | undefined)?.dataIndex ?? -1;
          const row = visible[idx];
          if (!row) return "";
          const pct = row.sharePct ?? (row.value / denom) * 100;
          return `<strong>${row.label}</strong><br/>${row.value.toLocaleString("zh-CN")} ${unit}（${pct.toFixed(1)}%）${row.badgeText ? `<br/>${row.badgeText}` : ""}`;
        },
      },
      xAxis: {
        type: "value",
        splitLine: { lineStyle: { color: VIZ_THEME.gridLine, type: "dashed" } },
        axisLabel: { show: false },
        axisLine: { show: false },
        axisTick: { show: false },
      },
      yAxis: {
        type: "category",
        inverse: true,
        data: visible.map((r) => (r.label.length > 22 ? `${r.label.slice(0, 21)}…` : r.label)),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: VIZ_THEME.ink,
          fontFamily: VIZ_THEME.fontFamily,
          fontSize: 12,
          fontWeight: 500,
        },
      },
      series: [
        {
          name: title,
          type: "bar",
          barMaxWidth: 16,
          showBackground: true,
          backgroundStyle: {
            color: "rgba(91, 72, 194, 0.055)",
            borderRadius: [8, 8, 8, 8],
          },
          data: visible.map((row, idx) => {
            const focused = selectedKey === row.key;
            const baseHex = row.accentHex ?? VIZ_THEME.series[idx % 3] ?? VIZ_THEME.series[0];
            const pct = row.sharePct ?? (row.value / denom) * 100;
            const grad = selectedKey && !focused
              ? hexToRgba(VIZ_THEME.inkMuted, 0.25)
              : {
                  type: "linear" as const,
                  x: 0,
                  y: 0,
                  x2: 1,
                  y2: 0,
                  colorStops: [
                    { offset: 0, color: hexToRgba(baseHex, 0.58) },
                    { offset: 1, color: baseHex },
                  ],
                };
            return {
              value: row.value,
              nodeId: row.canSelect === false ? undefined : row.key,
              cursor: row.canSelect === false || !onSelect ? "default" : "pointer",
              itemStyle: {
                color: grad,
                borderRadius: [4, 8, 8, 4],
                shadowBlur: focused ? 12 : 0,
                shadowColor: hexToRgba(baseHex, 0.35),
              },
              label: {
                show: true,
                position: "right",
                distance: 8,
                color: focused ? VIZ_THEME.ink : VIZ_THEME.inkSecondary,
                fontFamily: VIZ_THEME.fontFamily,
                fontSize: 11.5,
                fontWeight: focused ? 700 : 500,
                formatter: () => `${row.value.toLocaleString("zh-CN")} (${pct.toFixed(0)}%)`,
              },
            };
          }),
        },
      ],
    };
  }, [visible, denominator, title, unit, selectedKey, onSelect]);

  if (visible.length === 0) {
    return (
      <div className="surface-card p-4 text-[12.5px] text-[var(--color-ink-muted)]">
        <strong className="block text-[13.5px] text-[var(--color-ink)]">{title}</strong>
        <span className="mt-1 block">当前范围暂无可排序的分组样本。</span>
      </div>
    );
  }

  return (
    <section
      aria-label={title}
      data-slot="horizontal-rank-bar"
      className="surface-card p-4 tabular-nums"
    >
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[14px] font-semibold tracking-[-0.015em] text-[var(--color-ink)]">{title}</h3>
        {subtitle ? <span className="text-[11.5px] text-[var(--color-ink-muted)]">{subtitle}</span> : null}
      </div>
      <Suspense fallback={<SkeletonBlock className="h-[180px] w-full" />}>
        <LazyEChart
          option={option}
          height={height}
          ariaLabel={`${title}横向条形图，共 ${visible.length} 项`}
          onPointClick={(e) => {
            if (e.nodeId) onSelect?.(e.nodeId);
          }}
        />
      </Suspense>
    </section>
  );
}
