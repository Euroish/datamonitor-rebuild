import { Ban, RotateCcw } from "lucide-react";
import { lazy, Suspense, useMemo } from "react";
import type { EChartsCoreOption } from "echarts/core";
import { buildSoftTooltip, hexToRgba, VIZ_THEME } from "../theme";

const LazyEChart = lazy(() =>
  import("../EChartView").then((m) => ({ default: m.EChartView })),
);

export interface ContributionSlice {
  id: string;
  label: string;
  value: number;
  isOutlierHead?: boolean;
  contentId?: string | null;
}

interface ContributionWaterfallProps {
  title: string;
  subtitle?: string | null;
  unit?: string;
  totalValue: number;
  previousValue?: number | null;
  slices: readonly ContributionSlice[];
  excludedHead?: boolean;
  onToggleExcludeHead?: () => void;
  onSelectSlice?: (slice: ContributionSlice) => void;
}

/**
 * Pareto Contribution & Outlier Exclusion Chart ("谁推动了变化？"):
 * Breaks total score/replies into Top-1, Top-2..3, Remainder, and Previous Baseline,
 * with a 1-click "Exclude Outlier & Recompute" toggle showing raw vs adjusted totals.
 */
export function ContributionWaterfallChart({
  title,
  subtitle,
  unit = "分",
  totalValue,
  previousValue,
  slices,
  excludedHead = false,
  onToggleExcludeHead,
  onSelectSlice,
}: ContributionWaterfallProps) {
  const head = slices.find((s) => s.isOutlierHead) ?? slices[0];
  const adjustedTotal =
    head && excludedHead ? Math.max(0, totalValue - head.value) : totalValue;
  const headSharePct =
    head && totalValue > 0 ? Math.min(100, Math.round((head.value / totalValue) * 100)) : null;

  const option = useMemo<EChartsCoreOption>(() => {
    const rows = [
      ...slices.map((s) => ({
        id: s.id,
        label: s.label.length > 20 ? `${s.label.slice(0, 19)}…` : s.label,
        fullLabel: s.label,
        value: excludedHead && s === head ? 0 : s.value,
        rawValue: s.value,
        color:
          s === head
            ? "#C85A32"
            : s.id.startsWith("top")
              ? VIZ_THEME.series[1]
              : VIZ_THEME.series[2],
      })),
      ...(previousValue != null
        ? [
            {
              id: "baseline",
              label: "前窗同口径合计",
              fullLabel: "前窗同口径合计",
              value: previousValue,
              rawValue: previousValue,
              color: "#8B8FA8",
            },
          ]
        : []),
    ];

    return {
      animationDuration: 220,
      grid: { top: 8, bottom: 8, left: 6, right: 86, containLabel: true },
      tooltip: {
        ...buildSoftTooltip(),
        trigger: "axis",
        axisPointer: { type: "shadow" },
        formatter(params: unknown) {
          const arr = Array.isArray(params) ? params : [params];
          const idx = (arr[0] as { dataIndex?: number } | undefined)?.dataIndex ?? -1;
          const r = rows[idx];
          if (!r) return "";
          const pct = totalValue > 0 ? ((r.rawValue / totalValue) * 100).toFixed(1) : "0.0";
          return `${r.fullLabel}\n原始贡献：${r.rawValue.toLocaleString("zh-CN")} ${unit}（${pct}%）`;
        },
      },
      xAxis: {
        type: "value",
        splitLine: { lineStyle: { color: VIZ_THEME.gridLine, type: "dashed" } },
        axisLabel: { show: false },
      },
      yAxis: {
        type: "category",
        inverse: true,
        data: rows.map((r) => r.label),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: VIZ_THEME.ink, fontSize: 12, fontFamily: VIZ_THEME.fontFamily },
      },
      series: [
        {
          type: "bar",
          barMaxWidth: 18,
          data: rows.map((r) => ({
            value: r.value,
            nodeId: r.id,
            itemStyle: {
              color: hexToRgba(r.color, r.id === "baseline" ? 0.55 : 0.88),
              borderRadius: [0, 6, 6, 0],
            },
            label: {
              show: true,
              position: "right",
              distance: 6,
              color: VIZ_THEME.inkSecondary,
              fontSize: 11.5,
              fontFamily: VIZ_THEME.fontFamily,
              formatter: () => `${r.value.toLocaleString("zh-CN")} ${unit}`,
            },
          })),
        },
      ],
    };
  }, [slices, head, excludedHead, previousValue, totalValue, unit]);

  const height = Math.max(148, (slices.length + (previousValue != null ? 1 : 0)) * 32 + 28);

  return (
    <section
      aria-label={title}
      data-slot="contribution-waterfall"
      className="rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] p-3.5 shadow-[var(--shadow-xs)] tabular-nums sm:p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-[14px] font-semibold tracking-[-0.015em] text-[var(--color-ink)]">
            {title}
          </h3>
          <p className="mt-0.5 text-[12px] text-[var(--color-ink-secondary)]">
            {excludedHead ? "剔除首项后合计 " : "当前合计 "}
            <strong className="font-semibold text-[var(--color-ink)]">
              {adjustedTotal.toLocaleString("zh-CN")} {unit}
            </strong>
            {headSharePct !== null ? ` · 首项占原总和 ${headSharePct}%` : ""}
            {subtitle ? ` · ${subtitle}` : ""}
          </p>
        </div>

        {head && onToggleExcludeHead ? (
          <button
            type="button"
            aria-pressed={excludedHead}
            onClick={onToggleExcludeHead}
            className={`tactile-press inline-flex cursor-pointer items-center gap-1 rounded-[var(--radius-control)] px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
              excludedHead
                ? "bg-[var(--color-caution-soft)] text-[var(--color-caution)]"
                : "bg-[var(--color-inset)] text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
            }`}
          >
            {excludedHead ? <RotateCcw className="size-3" /> : <Ban className="size-3" />}
            <span>{excludedHead ? "恢复首项" : "排除首项重算"}</span>
          </button>
        ) : null}
      </div>

      <div className="mt-2">
        <Suspense fallback={<div style={{ height }} className="flex items-center justify-center text-xs text-[var(--color-ink-muted)]">正在载入贡献分解…</div>}>
          <LazyEChart
            option={option}
            height={height}
            ariaLabel={`${title}贡献分解图`}
            onPointClick={(e) => {
              const hit = slices.find((s) => s.id === e.nodeId);
              if (hit) onSelectSlice?.(hit);
            }}
          />
        </Suspense>
      </div>
    </section>
  );
}
