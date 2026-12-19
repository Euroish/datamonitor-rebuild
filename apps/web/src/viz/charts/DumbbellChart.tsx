import { lazy, Suspense, useMemo } from "react";
import type { EChartsCoreOption } from "echarts/core";
import { buildSoftTooltip, VIZ_THEME } from "../theme";

const LazyEChart = lazy(() =>
  import("../EChartView").then((m) => ({ default: m.EChartView })),
);

export interface DumbbellRow {
  key: string;
  label: string;
  leftValue: number;
  rightValue: number;
  nodeId?: string;
}

interface DumbbellChartProps {
  title: string;
  subtitle?: string | null;
  leftLabel: string;
  rightLabel: string;
  unit?: string;
  rows: readonly DumbbellRow[];
  onSelectRow?: (row: DumbbellRow) => void;
}

/**
 * Connected Dot / Dumbbell Comparison Plot:
 * Compares Candidate A vs Candidate B across attributes, Share-of-Voice volume vs engagement,
 * or Current Window vs Previous Window (`Δ`).
 */
export function DumbbellChart({
  title,
  subtitle,
  leftLabel,
  rightLabel,
  unit = "",
  rows,
  onSelectRow,
}: DumbbellChartProps) {
  const visible = rows.slice(0, 12);
  const height = Math.max(168, visible.length * 32 + 44);

  const option = useMemo<EChartsCoreOption>(() => {
    const categories = visible.map((r) =>
      r.label.length > 18 ? `${r.label.slice(0, 17)}…` : r.label,
    );
    return {
      animationDuration: 220,
      legend: {
        top: 0,
        right: 0,
        textStyle: { color: VIZ_THEME.inkMuted, fontSize: 11, fontFamily: VIZ_THEME.fontFamily },
      },
      grid: { top: 28, bottom: 8, left: 8, right: 20, containLabel: true },
      tooltip: {
        ...buildSoftTooltip(),
        trigger: "axis",
        formatter(params: unknown) {
          const arr = Array.isArray(params) ? params : [params];
          const idx = (arr[0] as { dataIndex?: number } | undefined)?.dataIndex ?? -1;
          const r = visible[idx];
          if (!r) return "";
          const diff = r.rightValue - r.leftValue;
          return `${r.label}\n${leftLabel}：${r.leftValue.toLocaleString("zh-CN")}${unit}\n${rightLabel}：${r.rightValue.toLocaleString("zh-CN")}${unit}\n差值：${diff > 0 ? "+" : ""}${diff.toFixed(1)}${unit}`;
        },
      },
      xAxis: {
        type: "value",
        splitLine: { lineStyle: { color: VIZ_THEME.gridLine, type: "dashed" } },
        axisLabel: { color: VIZ_THEME.inkMuted, fontSize: 11 },
      },
      yAxis: {
        type: "category",
        inverse: true,
        data: categories,
        axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: { color: VIZ_THEME.ink, fontSize: 12, fontFamily: VIZ_THEME.fontFamily },
      },
      series: [
        {
          name: "差值连线",
          type: "custom",
          silent: true,
          renderItem(_params: unknown, api: { value: (i: number) => number; coord: (p: number[]) => number[] }) {
            const yIdx = api.value(0);
            const p1 = api.coord([api.value(1), yIdx]);
            const p2 = api.coord([api.value(2), yIdx]);
            return {
              type: "line",
              shape: { x1: p1[0], y1: p1[1], x2: p2[0], y2: p2[1] },
              style: { stroke: "#A8A29E", lineWidth: 2 },
            };
          },
          data: visible.map((r, i) => [i, r.leftValue, r.rightValue]),
        },
        {
          name: leftLabel,
          type: "scatter",
          symbolSize: 10,
          itemStyle: { color: "#8B8FA8" },
          data: visible.map((r) => ({ value: r.leftValue, nodeId: r.nodeId ?? r.key })),
        },
        {
          name: rightLabel,
          type: "scatter",
          symbolSize: 11,
          itemStyle: { color: VIZ_THEME.series[0] },
          data: visible.map((r) => ({ value: r.rightValue, nodeId: r.nodeId ?? r.key })),
        },
      ],
    };
  }, [visible, leftLabel, rightLabel, unit]);

  if (!visible.length) return null;

  return (
    <section
      aria-label={title}
      data-slot="dumbbell-chart"
      className="rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] p-3.5 shadow-[var(--shadow-xs)] tabular-nums sm:p-4"
    >
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[14px] font-semibold tracking-[-0.015em] text-[var(--color-ink)]">{title}</h3>
        {subtitle ? <span className="text-[11.5px] text-[var(--color-ink-muted)]">{subtitle}</span> : null}
      </div>
      <Suspense fallback={<div style={{ height }} className="flex items-center justify-center text-xs text-[var(--color-ink-muted)]">正在载入对照图…</div>}>
        <LazyEChart
          option={option}
          height={height}
          ariaLabel={`${title}哑铃对照图`}
          onPointClick={(e) => {
            const hit = visible[e.dataIndex];
            if (hit) onSelectRow?.(hit);
          }}
        />
      </Suspense>
    </section>
  );
}
