import { lazy, Suspense, useMemo, useState } from "react";
import type { EChartsCoreOption } from "echarts/core";
import type { AnalyticsSentimentOscillatorPoint } from "@/api/contracts";
import { buildSoftTooltip, hexToRgba, VIZ_THEME } from "../theme";

const LazyEChart = lazy(() =>
  import("../EChartView").then((m) => ({ default: m.EChartView })),
);

export interface DivergingStanceRow {
  key: string;
  target: string;
  support: number;
  mixed: number;
  oppose: number;
  supportNodeId?: string;
  opposeNodeId?: string;
  fallbackNodeId?: string;
}

interface DivergingStanceChartProps {
  title: string;
  subtitle?: string | null;
  rows: readonly DivergingStanceRow[];
  oscillator?: readonly AnalyticsSentimentOscillatorPoint[];
  onSelectStance?: (nodeId: string, label: string) => void;
}

/**
 * Zero-Centered Diverging Stance Bar + TradingView Sentiment Oscillator:
 * - Stance tab: `-Opposing% ← Neutral/Mixed% → +Supporting%` per target/entity
 * - Oscillator tab: Net Sentiment Index histogram + EMA Fast / EMA Slow lines + Divergence markers
 */
export function DivergingStanceChart({
  title,
  subtitle,
  rows,
  oscillator,
  onSelectStance,
}: DivergingStanceChartProps) {
  const hasOsc = Boolean(oscillator && oscillator.length > 1);
  const [mode, setMode] = useState<"stance" | "oscillator">(
    rows.length > 0 ? "stance" : hasOsc ? "oscillator" : "stance",
  );

  const stanceOption = useMemo<EChartsCoreOption>(() => {
    const visible = rows.slice(0, 10);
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
        axisPointer: { type: "shadow" },
        formatter(params: unknown) {
          const arr = Array.isArray(params) ? params : [params];
          const idx = (arr[0] as { dataIndex?: number } | undefined)?.dataIndex ?? -1;
          const r = visible[idx];
          if (!r) return "";
          const tot = Math.max(1, r.support + r.mixed + r.oppose);
          return `${r.target}\n支持/正向：${r.support}（${((r.support / tot) * 100).toFixed(0)}%）\n中性/混合：${r.mixed}（${((r.mixed / tot) * 100).toFixed(0)}%）\n反对/负向：${r.oppose}（${((r.oppose / tot) * 100).toFixed(0)}%）`;
        },
      },
      xAxis: {
        type: "value",
        min: -100,
        max: 100,
        splitLine: { lineStyle: { color: VIZ_THEME.gridLine, type: "dashed" } },
        axisLabel: {
          color: VIZ_THEME.inkMuted,
          fontSize: 11,
          formatter: (v: number) => `${Math.abs(v)}%`,
        },
      },
      yAxis: {
        type: "category",
        inverse: true,
        data: visible.map((r) => (r.target.length > 18 ? `${r.target.slice(0, 17)}…` : r.target)),
        axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: { color: VIZ_THEME.ink, fontSize: 12, fontFamily: VIZ_THEME.fontFamily },
      },
      series: [
        {
          name: "反对 / 负向",
          type: "bar",
          stack: "stance",
          barMaxWidth: 18,
          itemStyle: { color: "#C85A32", borderRadius: [5, 0, 0, 5] },
          data: visible.map((r) => {
            const tot = Math.max(1, r.support + r.mixed + r.oppose);
            return {
              value: -Number(((r.oppose / tot) * 100).toFixed(1)),
              nodeId: r.opposeNodeId ?? r.fallbackNodeId ?? r.key,
            };
          }),
        },
        {
          name: "中性 / 混合",
          type: "bar",
          stack: "stance",
          barMaxWidth: 18,
          itemStyle: { color: hexToRgba(VIZ_THEME.inkMuted, 0.3) },
          data: visible.map((r) => {
            const tot = Math.max(1, r.support + r.mixed + r.oppose);
            return {
              value: Number(((r.mixed / tot) * 100).toFixed(1)),
              nodeId: r.fallbackNodeId ?? r.key,
            };
          }),
        },
        {
          name: "支持 / 正向",
          type: "bar",
          stack: "stance",
          barMaxWidth: 18,
          itemStyle: { color: "#0F766E", borderRadius: [0, 5, 5, 0] },
          data: visible.map((r) => {
            const tot = Math.max(1, r.support + r.mixed + r.oppose);
            return {
              value: Number(((r.support / tot) * 100).toFixed(1)),
              nodeId: r.supportNodeId ?? r.fallbackNodeId ?? r.key,
            };
          }),
        },
      ],
    };
  }, [rows]);

  const oscOption = useMemo<EChartsCoreOption>(() => {
    const pts = oscillator ?? [];
    return {
      animationDuration: 220,
      legend: { top: 0, right: 0, textStyle: { color: VIZ_THEME.inkMuted, fontSize: 11 } },
      grid: { top: 28, bottom: 8, left: 8, right: 12, containLabel: true },
      tooltip: { ...buildSoftTooltip(), trigger: "axis" },
      xAxis: {
        type: "category",
        data: pts.map((p) => p.bucket.slice(5, 10)),
        axisTick: { show: false },
        axisLabel: { color: VIZ_THEME.inkMuted, fontSize: 11, hideOverlap: true },
      },
      yAxis: {
        type: "value",
        splitLine: { lineStyle: { color: VIZ_THEME.gridLine, type: "dashed" } },
        axisLabel: { color: VIZ_THEME.inkMuted, fontSize: 11 },
      },
      series: [
        {
          name: "净情绪摆动",
          type: "bar",
          barMaxWidth: 16,
          data: pts.map((p) => ({
            value: Number(p.netSentimentIndex.toFixed(2)),
            nodeId: `bucket:${p.bucket}`,
            itemStyle: {
              color: p.netSentimentIndex >= 0 ? hexToRgba("#0F766E", 0.65) : hexToRgba("#C85A32", 0.68),
            },
          })),
        },
        {
          name: "快线 EMA",
          type: "line",
          smooth: true,
          symbol: "none",
          lineStyle: { width: 2, color: VIZ_THEME.series[0] },
          data: pts.map((p) => Number(p.emaFast.toFixed(2))),
        },
        {
          name: "慢线 EMA",
          type: "line",
          smooth: true,
          symbol: "none",
          lineStyle: { width: 1.6, type: "dashed", color: VIZ_THEME.series[4] },
          data: pts.map((p) => Number(p.emaSlow.toFixed(2))),
        },
      ],
    };
  }, [oscillator]);

  const height = mode === "oscillator" ? 236 : Math.max(168, Math.min(rows.length, 10) * 34 + 44);

  return (
    <section
      aria-label={title}
      data-slot="diverging-stance-chart"
      className="rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] p-3.5 shadow-[var(--shadow-xs)] tabular-nums sm:p-4"
    >
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[14px] font-semibold tracking-[-0.015em] text-[var(--color-ink)]">{title}</h3>
          {subtitle ? <p className="text-[11.5px] text-[var(--color-ink-muted)]">{subtitle}</p> : null}
        </div>
        {rows.length > 0 && hasOsc ? (
          <div className="inline-flex rounded-[var(--radius-control)] bg-[var(--color-inset)] p-0.5 text-[11.5px]">
            <button type="button" aria-pressed={mode === "stance"} onClick={() => setMode("stance")} className={`cursor-pointer rounded-[6px] px-2 py-0.5 font-medium ${mode === "stance" ? "bg-[var(--color-paper)] text-[var(--color-ink)] shadow-[var(--shadow-xs)]" : "text-[var(--color-ink-muted)]"}`}>分歧对比</button>
            <button type="button" aria-pressed={mode === "oscillator"} onClick={() => setMode("oscillator")} className={`cursor-pointer rounded-[6px] px-2 py-0.5 font-medium ${mode === "oscillator" ? "bg-[var(--color-paper)] text-[var(--color-ink)] shadow-[var(--shadow-xs)]" : "text-[var(--color-ink-muted)]"}`}>情绪摆动</button>
          </div>
        ) : null}
      </div>

      {rows.length === 0 && !hasOsc ? (
        <div style={{ height: 148 }} className="flex items-center justify-center rounded bg-[var(--color-canvas)] text-xs text-[var(--color-ink-muted)]">
          当前范围暂无已归类的立场或情绪分面
        </div>
      ) : (
        <Suspense fallback={<div style={{ height }} className="flex items-center justify-center text-xs text-[var(--color-ink-muted)]">正在载入立场图…</div>}>
          <LazyEChart
            option={mode === "oscillator" ? oscOption : stanceOption}
            height={height}
            ariaLabel={`${title}分歧与摆动图`}
            onPointClick={(e) => {
              if (e.nodeId) onSelectStance?.(e.nodeId, `${e.name} · ${e.seriesName ?? ""}`);
            }}
          />
        </Suspense>
      )}
    </section>
  );
}
