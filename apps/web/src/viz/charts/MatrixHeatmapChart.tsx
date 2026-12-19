import { lazy, Suspense, useMemo } from "react";
import type { EChartsCoreOption } from "echarts/core";
import { buildSoftTooltip, hexToRgba, VIZ_THEME } from "../theme";

const LazyEChart = lazy(() =>
  import("../EChartView").then((m) => ({ default: m.EChartView })),
);

export interface MatrixHeatmapCell {
  rowKey: string;
  colKey: string;
  value: number | null;
  secondaryText?: string | null;
  status?: "satisfied" | "conflict" | "mixed" | "eliminated_hard_constraint" | "unverified";
  nodeId?: string;
}

interface MatrixHeatmapChartProps {
  title: string;
  subtitle?: string | null;
  unit?: string;
  rows: readonly { key: string; label: string }[];
  cols: readonly { key: string; label: string }[];
  cells: readonly MatrixHeatmapCell[];
  selectedNodeId?: string | null;
  onSelectCell?: (cell: MatrixHeatmapCell) => void;
  compactCells?: boolean;
}

const STATUS_COLOR: Record<NonNullable<MatrixHeatmapCell["status"]>, string> = {
  satisfied: "#0F766E",
  conflict: "#C26D1C",
  mixed: "#5946AE",
  eliminated_hard_constraint: "#C2410C",
  unverified: "#94A3B8",
};

/**
 * Interactive 2D Heatmap Matrix (ECharts HeatmapChart):
 * Supports Community × Topic, Scenario × Candidate (satisfaction/conflict/hard-constraint),
 * Peer Community × Flair (‰), and 7×24 UTC Posting Activity.
 */
export function MatrixHeatmapChart({
  title,
  subtitle,
  unit = "条",
  rows,
  cols,
  cells,
  selectedNodeId,
  onSelectCell,
  compactCells = false,
}: MatrixHeatmapChartProps) {
  const cellMap = useMemo(() => {
    const m = new Map<string, MatrixHeatmapCell>();
    cells.forEach((c) => m.set(`${c.rowKey}::${c.colKey}`, c));
    return m;
  }, [cells]);

  const maxVal = useMemo(
    () => Math.max(1, ...cells.map((c) => c.value ?? 0)),
    [cells],
  );

  const option = useMemo<EChartsCoreOption>(() => {
    const data: Array<Record<string, unknown>> = [];
    rows.forEach((r, yIdx) => {
      cols.forEach((c, xIdx) => {
        const hit = cellMap.get(`${r.key}::${c.key}`);
        const val = hit?.value ?? null;
        const focused = Boolean(selectedNodeId && hit?.nodeId === selectedNodeId);
        let fill = "rgba(28, 25, 23, 0.03)";
        if (hit?.status) {
          fill = hexToRgba(STATUS_COLOR[hit.status], val ? 0.24 + 0.52 * (val / maxVal) : 0.16);
        } else if (val !== null && val > 0) {
          fill = hexToRgba(VIZ_THEME.series[0], 0.12 + 0.72 * (val / maxVal));
        }
        data.push({
          value: [xIdx, yIdx, val ?? -1],
          nodeId: hit?.nodeId,
          rawCell: hit,
          itemStyle: {
            color: fill,
            borderColor: focused ? VIZ_THEME.ink : "#FFFFFF",
            borderWidth: focused ? 2 : 1.5,
            borderRadius: compactCells ? 3 : 5,
          },
          label: {
            show: !compactCells || (val !== null && val > 0 && cols.length <= 12),
            color: val && val / maxVal > 0.62 ? "#FFFFFF" : VIZ_THEME.ink,
            fontSize: compactCells ? 10 : 11,
            fontWeight: focused ? 700 : 500,
            formatter: () =>
              hit?.status === "eliminated_hard_constraint"
                ? `✕ ${val ?? 0}`
                : val === null
                  ? "—"
                  : val > 0
                    ? val.toLocaleString("zh-CN")
                    : "",
          },
        });
      });
    });

    return {
      animationDuration: 200,
      grid: {
        top: 8,
        bottom: compactCells ? 22 : 34,
        left: 6,
        right: 10,
        containLabel: true,
      },
      tooltip: {
        ...buildSoftTooltip(),
        formatter(param: unknown) {
          const rec = (param as { data?: { rawCell?: MatrixHeatmapCell; value?: number[] } })?.data;
          const [xIdx, yIdx] = rec?.value ?? [-1, -1];
          const r = rows[yIdx ?? -1];
          const c = cols[xIdx ?? -1];
          if (!r || !c) return "";
          const hit = rec?.rawCell;
          if (!hit || hit.value === null) return `${r.label} × ${c.label}\n未观测 / 无命中`;
          return `${r.label} × ${c.label}\n${hit.value.toLocaleString("zh-CN")} ${unit}${hit.secondaryText ? `\n${hit.secondaryText}` : ""}`;
        },
      },
      xAxis: {
        type: "category",
        data: cols.map((c) => (c.label.length > 12 ? `${c.label.slice(0, 11)}…` : c.label)),
        axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: {
          color: VIZ_THEME.inkSecondary,
          fontSize: compactCells ? 10.5 : 11.5,
          interval: compactCells ? 2 : 0,
          rotate: !compactCells && cols.length > 6 ? 20 : 0,
        },
      },
      yAxis: {
        type: "category",
        inverse: true,
        data: rows.map((r) => (r.label.length > 16 ? `${r.label.slice(0, 15)}…` : r.label)),
        axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: { color: VIZ_THEME.ink, fontSize: compactCells ? 11 : 12 },
      },
      series: [
        {
          type: "heatmap",
          data,
        },
      ],
    };
  }, [rows, cols, cellMap, maxVal, selectedNodeId, compactCells, unit]);

  const height = Math.max(
    compactCells ? 196 : 180,
    rows.length * (compactCells ? 22 : 34) + (compactCells ? 40 : 56),
  );

  if (!rows.length || !cols.length) return null;

  return (
    <section
      aria-label={title}
      data-slot="matrix-heatmap-chart"
      className="rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] p-3.5 shadow-[var(--shadow-xs)] tabular-nums sm:p-4"
    >
      <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[14px] font-semibold tracking-[-0.015em] text-[var(--color-ink)]">{title}</h3>
        {subtitle ? <span className="text-[11.5px] text-[var(--color-ink-muted)]">{subtitle}</span> : null}
      </div>
      <Suspense fallback={<div style={{ height }} className="flex items-center justify-center text-xs text-[var(--color-ink-muted)]">正在载入矩阵…</div>}>
        <LazyEChart
          option={option}
          height={height}
          ariaLabel={`${title}二维矩阵热力图`}
          onPointClick={(e) => {
            const arr = Array.isArray(e.value) ? (e.value as number[]) : null;
            if (!arr) return;
            const r = rows[arr[1]!];
            const c = cols[arr[0]!];
            if (!r || !c) return;
            const hit = cellMap.get(`${r.key}::${c.key}`);
            if (hit) onSelectCell?.(hit);
          }}
        />
      </Suspense>
    </section>
  );
}
