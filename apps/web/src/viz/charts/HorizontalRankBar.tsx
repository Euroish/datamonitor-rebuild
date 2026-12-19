import { lazy, Suspense, useMemo } from "react";
import type { EChartsCoreOption } from "echarts/core";
import { buildSoftTooltip, hexToRgba, VIZ_THEME } from "../theme";

const LazyEChart = lazy(() =>
  import("../EChartView").then((m) => ({ default: m.EChartView })),
);

interface RankBarItem {
  key: string;
  label: string;
  value: number;
  sharePct?: number | null;
  badgeText?: string | null;
  accentHex?: string;
  canSelect?: boolean;
}

interface HorizontalRankBarProps {
  title: string;
  subtitle?: string | null;
  unit?: string;
  items: readonly RankBarItem[];
  denominator?: number | null;
  selectedKey?: string | null;
  onSelect?: (key: string) => void;
  maxRows?: number;
}

/**
 * Horizontal Ranked Bar Chart replacing vertical numbered columns:
 * Renders full readable CJK/English labels on Y-axis, proportional bars,
 * inline count + % share + optional momentum badge, and 1-click drill-down.
 */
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
  const height = Math.max(152, visible.length * 32 + 34);

  const option = useMemo<EChartsCoreOption>(() => {
    const denom =
      denominator && denominator > 0
        ? denominator
        : visible.reduce((sum, r) => sum + Math.max(0, r.value), 0) || 1;

    return {
      animationDuration: 240,
      grid: { top: 8, bottom: 8, left: 6, right: 92, containLabel: true },
      tooltip: {
        ...buildSoftTooltip(),
        trigger: "axis",
        axisPointer: { type: "shadow", shadowStyle: { color: "rgba(28,25,23,0.035)" } },
        formatter(params: unknown) {
          const arr = Array.isArray(params) ? params : [params];
          const idx = (arr[0] as { dataIndex?: number } | undefined)?.dataIndex ?? -1;
          const row = visible[idx];
          if (!row) return "";
          const pct = row.sharePct ?? (row.value / denom) * 100;
          return `${row.label}\n${row.value.toLocaleString("zh-CN")} ${unit}（${pct.toFixed(1)}%）${row.badgeText ? `\n${row.badgeText}` : ""}`;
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
          barMaxWidth: 18,
          data: visible.map((row, idx) => {
            const focused = selectedKey === row.key;
            const baseHex = row.accentHex ?? (idx === 0 ? VIZ_THEME.series[0] : VIZ_THEME.series[1]);
            const pct = row.sharePct ?? (row.value / denom) * 100;
            return {
              value: row.value,
              nodeId: row.canSelect === false ? undefined : row.key,
              cursor: row.canSelect === false || !onSelect ? "default" : "pointer",
              itemStyle: {
                color: selectedKey
                  ? focused
                    ? baseHex
                    : hexToRgba(VIZ_THEME.inkMuted, 0.28)
                  : hexToRgba(baseHex, idx === 0 ? 0.92 : 0.72),
                borderRadius: [0, 6, 6, 0],
              },
              label: {
                show: true,
                position: "right",
                distance: 6,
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
      <div className="rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] p-4 text-[12.5px] text-[var(--color-ink-muted)]">
        <strong className="block text-[13.5px] text-[var(--color-ink)]">{title}</strong>
        <span className="mt-1 block">当前范围暂无可排序的分组样本。</span>
      </div>
    );
  }

  return (
    <section
      aria-label={title}
      data-slot="horizontal-rank-bar"
      className="rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] p-3.5 shadow-[var(--shadow-xs)] tabular-nums sm:p-4"
    >
      <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[14px] font-semibold tracking-[-0.015em] text-[var(--color-ink)]">{title}</h3>
        {subtitle ? <span className="text-[11.5px] text-[var(--color-ink-muted)]">{subtitle}</span> : null}
      </div>
      <Suspense fallback={<div style={{ height }} className="flex items-center justify-center text-xs text-[var(--color-ink-muted)]">正在载入排行图…</div>}>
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
