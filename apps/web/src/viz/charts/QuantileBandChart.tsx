import { lazy, Suspense, useMemo } from "react";
import type { EChartsCoreOption } from "echarts/core";
import { buildSoftTooltip, hexToRgba, VIZ_THEME } from "../theme";

const LazyEChart = lazy(() =>
  import("../EChartView").then((m) => ({ default: m.EChartView })),
);

export interface QuantileDayBucket {
  day: string;
  median: number | null;
  p90: number | null;
  outlierScore: number | null;
  outlierTitle?: string | null;
  outlierId?: string | null;
  observedCount: number;
  totalCount: number;
}

interface QuantileBandChartProps {
  title: string;
  subtitle?: string | null;
  unit?: string;
  buckets: readonly QuantileDayBucket[];
  selectedDay?: string | null;
  onSelectDay?: (day: string, outlierId?: string | null) => void;
  height?: number;
}

/**
 * Post-Age Score Distribution & Outlier Scatter ("是普遍变化还是单帖极端值？"):
 * Plots Daily Median/Average Baseline + P90 Upper Quantile Band + Outlier Peak Diamonds.
 */
export function QuantileBandChart({
  title,
  subtitle,
  unit = "分",
  buckets,
  selectedDay,
  onSelectDay,
  height = 236,
}: QuantileBandChartProps) {
  const hasAny = buckets.some(
    (b) => b.median !== null || b.p90 !== null || b.outlierScore !== null,
  );

  const option = useMemo<EChartsCoreOption>(() => {
    const labels = buckets.map((b) => b.day.slice(5, 10));
    return {
      animationDuration: 240,
      legend: {
        top: 0,
        right: 0,
        itemWidth: 10,
        itemHeight: 6,
        textStyle: { color: VIZ_THEME.inkMuted, fontSize: 11, fontFamily: VIZ_THEME.fontFamily },
      },
      grid: { top: 28, bottom: 8, left: 8, right: 12, containLabel: true },
      tooltip: {
        ...buildSoftTooltip(),
        trigger: "axis",
        formatter(params: unknown) {
          const arr = Array.isArray(params) ? params : [params];
          const idx = (arr[0] as { dataIndex?: number } | undefined)?.dataIndex ?? -1;
          const b = buckets[idx];
          if (!b) return "";
          return [
            `${b.day} UTC（观测 ${b.observedCount}/${b.totalCount} 帖）`,
            b.median != null ? `中位/均值：${Math.round(b.median).toLocaleString("zh-CN")} ${unit}` : null,
            b.p90 != null ? `P90 分位：${Math.round(b.p90).toLocaleString("zh-CN")} ${unit}` : null,
            b.outlierScore != null
              ? `单帖峰值：${b.outlierScore.toLocaleString("zh-CN")} ${unit}${b.outlierTitle ? ` · ${b.outlierTitle.slice(0, 26)}` : ""}`
              : null,
          ]
            .filter(Boolean)
            .join("\n");
        },
      },
      xAxis: {
        type: "category",
        data: labels,
        axisTick: { show: false },
        axisLine: { lineStyle: { color: VIZ_THEME.gridLine } },
        axisLabel: { color: VIZ_THEME.inkMuted, fontSize: 11, hideOverlap: true },
      },
      yAxis: {
        type: "value",
        splitNumber: 3,
        splitLine: { lineStyle: { color: VIZ_THEME.gridLine, type: "dashed" } },
        axisLabel: {
          color: VIZ_THEME.inkMuted,
          fontSize: 11,
          formatter: (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(v)),
        },
      },
      series: [
        {
          name: "P90 分位带",
          type: "line",
          smooth: false,
          connectNulls: false,
          symbol: "none",
          lineStyle: { width: 1, type: "dashed", color: hexToRgba(VIZ_THEME.series[0], 0.45) },
          areaStyle: { color: hexToRgba(VIZ_THEME.series[0], 0.1) },
          data: buckets.map((b) => (b.p90 != null ? Math.round(b.p90) : null)),
        },
        {
          name: "中位/典型水平",
          type: "line",
          smooth: false,
          connectNulls: false,
          symbol: "circle",
          symbolSize: 5,
          lineStyle: { width: 2.2, color: VIZ_THEME.series[2] },
          itemStyle: { color: VIZ_THEME.series[2] },
          data: buckets.map((b) => ({
            value: b.median != null ? Math.round(b.median) : null,
            nodeId: b.day,
          })),
        },
        {
          name: "单帖峰值离群点",
          type: "scatter",
          symbol: "diamond",
          symbolSize: (_val: unknown, params: { dataIndex: number }) =>
            buckets[params.dataIndex]?.day === selectedDay ? 13 : 9,
          itemStyle: { color: "#C85A32" },
          data: buckets.map((b) => ({
            value: b.outlierScore,
            nodeId: b.day,
          })),
        },
      ],
    };
  }, [buckets, unit, selectedDay]);

  return (
    <section
      aria-label={title}
      data-slot="quantile-band-chart"
      className="rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] p-3.5 shadow-[var(--shadow-xs)] tabular-nums sm:p-4"
    >
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[14px] font-semibold tracking-[-0.015em] text-[var(--color-ink)]">{title}</h3>
        {subtitle ? <span className="text-[11.5px] text-[var(--color-ink-muted)]">{subtitle}</span> : null}
      </div>
      {!hasAny ? (
        <div style={{ height: 160 }} className="flex items-center justify-center rounded bg-[var(--color-canvas)] text-xs text-[var(--color-ink-muted)]">
          当前窗口暂无评分快照样本
        </div>
      ) : (
        <Suspense fallback={<div style={{ height }} className="flex items-center justify-center text-xs text-[var(--color-ink-muted)]">正在载入分布图…</div>}>
          <LazyEChart
            option={option}
            height={height}
            ariaLabel={`${title}分位带与离群点图`}
            onPointClick={(e) => {
              if (!e.nodeId) return;
              const hit = buckets.find((b) => b.day === e.nodeId);
              onSelectDay?.(e.nodeId, hit?.outlierId);
            }}
          />
        </Suspense>
      )}
    </section>
  );
}
