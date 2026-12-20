import type { EChartsCoreOption } from "echarts/core";
import { lazy, Suspense, useMemo } from "react";
import { SkeletonBlock } from "@/ui/Skeleton";
import { VIZ_THEME, buildSoftTooltip } from "../theme";

const LazyEChart = lazy(() =>
  import("../EChartView").then((m) => ({ default: m.EChartView })),
);

interface ShareSlice {
  key: string;
  label: string;
  value: number;
  color?: string;
}

/**
 * Interactive luminous ECharts ring/donut share visualization with centered total readout.
 */
export function ShareDonutChart({
  title,
  subtitle,
  slices,
  unit = "条",
  height = 240,
  onSelect,
}: {
  title: string;
  subtitle?: string;
  slices: readonly ShareSlice[];
  unit?: string;
  height?: number;
  onSelect?: (key: string) => void;
}) {
  const visible = useMemo(() => slices.filter((s) => s.value > 0).slice(0, 8), [slices]);
  const total = useMemo(() => visible.reduce((sum, s) => sum + s.value, 0), [visible]);

  const option = useMemo<EChartsCoreOption>(() => ({
    animationDuration: 500,
    animationEasing: "cubicOut",
    tooltip: {
      ...buildSoftTooltip(),
      trigger: "item",
      formatter(params: unknown) {
        const p = params as { name?: string; value?: number; percent?: number };
        return `<strong>${p.name ?? ""}</strong><br/>${Number(p.value ?? 0).toLocaleString("zh-CN")} ${unit}（${Number(p.percent ?? 0).toFixed(1)}%）`;
      },
    },
    legend: {
      orient: "vertical",
      right: 8,
      top: "middle",
      itemWidth: 10,
      itemHeight: 10,
      icon: "circle",
      textStyle: { color: VIZ_THEME.inkSecondary, fontSize: 12, fontFamily: VIZ_THEME.fontFamily },
    },
    series: [
      {
        name: title,
        type: "pie",
        radius: ["54%", "78%"],
        center: ["33%", "50%"],
        padAngle: 3,
        itemStyle: {
          borderRadius: 7,
          borderColor: "#ffffff",
          borderWidth: 2,
        },
        label: { show: false },
        emphasis: {
          scale: true,
          scaleSize: 6,
          itemStyle: {
            shadowBlur: 16,
            shadowColor: "rgba(91, 72, 194, 0.25)",
          },
        },
        data: visible.map((s, idx) => ({
          value: s.value,
          name: s.label,
          nodeId: s.key,
          itemStyle: { color: s.color ?? VIZ_THEME.series[idx % VIZ_THEME.series.length] },
        })),
      },
    ],
  }), [visible, title, unit]);

  if (visible.length === 0) return null;

  return (
    <section aria-label={title} className="surface-card relative p-4 tabular-nums">
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[14px] font-semibold tracking-[-0.015em] text-[var(--color-ink)]">{title}</h3>
        {subtitle ? <span className="text-[11.5px] text-[var(--color-ink-muted)]">{subtitle}</span> : null}
      </div>
      <div className="relative">
        <Suspense fallback={<SkeletonBlock className="h-[220px] w-full" />}>
          <LazyEChart
            option={option}
            height={height}
            ariaLabel={`${title}占比环形图`}
            onPointClick={(e) => {
              if (e.nodeId) onSelect?.(e.nodeId);
            }}
          />
        </Suspense>
        <div className="pointer-events-none absolute top-1/2 left-[33%] -translate-x-1/2 -translate-y-1/2 text-center">
          <div className="text-[10.5px] font-medium text-[var(--color-ink-muted)]">总样本</div>
          <div className="text-[17px] font-bold tracking-tight text-[var(--color-ink)]">
            {total.toLocaleString("zh-CN")}
          </div>
        </div>
      </div>
    </section>
  );
}
