import type { EChartsCoreOption } from "echarts/core";
import { VIZ_THEME, buildSoftTooltip, hexToRgba, type VizTheme } from "../theme";

export interface TrendBucketPoint {
  bucketAt: string;
  label: string;
  /** `null` explicitly represents an uncollected/missing bucket (never coerced to 0). */
  value: number | null;
  /** Optional comparison period baseline value. */
  previousValue?: number | null;
  /** True when the current time bucket is still accumulating data. */
  isPartial?: boolean;
}

export interface MonitorTrendChartInput {
  seriesName: string;
  unitLabel?: string;
  accentHex?: string;
  points: TrendBucketPoint[];
  focusedBucketAt?: string | null;
  reducedMotion?: boolean;
}

export function buildMonitorTrendOption(
  input: MonitorTrendChartInput,
  theme: VizTheme = VIZ_THEME,
): EChartsCoreOption {
  const primary = input.accentHex ?? theme.series[0];
  const compare = "#A8A29E";

  const labels = input.points.map((p) => p.label);
  const focusedIndex = input.focusedBucketAt
    ? input.points.findIndex((p) => p.bucketAt === input.focusedBucketAt)
    : -1;

  const hasComparison = input.points.some(
    (p) => p.previousValue !== undefined && p.previousValue !== null,
  );

  // Identify peak valid point so the chart immediately draws the eye to the highest spike
  let peakIndex = -1;
  let peakValue = -Infinity;
  input.points.forEach((p, idx) => {
    if (p.value !== null && !p.isPartial && p.value > peakValue) {
      peakValue = p.value;
      peakIndex = idx;
    }
  });

  const mainData = input.points.map((point, index) => {
    const isFocused = index === focusedIndex;
    const isPeak = index === peakIndex;
    if (point.value === null) return null;
    if (point.isPartial) {
      return {
        value: point.value,
        symbol: "emptyCircle",
        symbolSize: isFocused ? 10 : 8,
        itemStyle: {
          color: "#FDFCFA",
          borderColor: primary,
          borderWidth: 2.2,
          borderType: "dashed" as const,
        },
      };
    }
    if (isFocused) {
      return {
        value: point.value,
        symbol: "circle",
        symbolSize: 10,
        itemStyle: {
          color: primary,
          borderColor: "#FDFCFA",
          borderWidth: 3,
          shadowBlur: 10,
          shadowColor: hexToRgba(primary, 0.35),
        },
      };
    }
    if (isPeak) {
      return {
        value: point.value,
        symbol: "circle",
        symbolSize: 8,
        itemStyle: {
          color: "#FDFCFA",
          borderColor: primary,
          borderWidth: 2.5,
        },
        label: {
          show: true,
          position: "top" as const,
          distance: 7,
          formatter: () => `${point.value?.toLocaleString("zh-CN") ?? ""}`,
          color: primary,
          fontFamily: theme.fontFamily,
          fontWeight: 600,
          fontSize: 11.5,
          backgroundColor: "rgba(253, 252, 250, 0.92)",
          padding: [2, 6],
          borderRadius: 6,
          borderColor: hexToRgba(primary, 0.22),
          borderWidth: 1,
        },
      };
    }
    return {
      value: point.value,
      symbol: "circle",
      symbolSize: 0,
    };
  });

  const series: Record<string, unknown>[] = [
    {
      name: input.seriesName,
      type: "line",
      smooth: 0.24,
      connectNulls: false,
      showSymbol: true,
      symbol: "circle",
      symbolSize: 7,
      lineStyle: {
        color: primary,
        width: 2.5,
        cap: "round",
        join: "round",
        shadowBlur: 10,
        shadowOffsetY: 4,
        shadowColor: hexToRgba(primary, 0.16),
      },
      itemStyle: { color: primary },
      areaStyle: {
        color: {
          type: "linear",
          x: 0,
          y: 0,
          x2: 0,
          y2: 1,
          colorStops: [
            { offset: 0, color: hexToRgba(primary, 0.22) },
            { offset: 0.65, color: hexToRgba(primary, 0.06) },
            { offset: 1, color: hexToRgba(primary, 0.0) },
          ],
        },
      },
      emphasis: {
        focus: "series",
        scale: 1.3,
        itemStyle: {
          color: primary,
          borderColor: "#FDFCFA",
          borderWidth: 2.5,
        },
      },
      data: mainData,
      markArea:
        focusedIndex >= 0
          ? {
              silent: true,
              itemStyle: {
                color: hexToRgba(primary, 0.09),
                borderColor: hexToRgba(primary, 0.32),
                borderWidth: 1,
                borderType: "dashed",
              },
              data: [[{ xAxis: focusedIndex }, { xAxis: focusedIndex }]],
            }
          : undefined,
    },
  ];

  if (hasComparison) {
    series.push({
      name: "上一周期",
      type: "line",
      smooth: 0.24,
      connectNulls: false,
      showSymbol: false,
      lineStyle: {
        color: compare,
        width: 1.5,
        type: "dashed",
      },
      itemStyle: { color: compare },
      data: input.points.map((p) => p.previousValue ?? null),
    });
  }

  return {
    animation: !input.reducedMotion && input.points.length <= 120,
    animationDuration: 320,
    animationEasing: "cubicOut",
    grid: {
      top: 28,
      right: 18,
      bottom: 26,
      left: 12,
      containLabel: true,
    },
    tooltip: {
      ...buildSoftTooltip(theme),
      trigger: "axis",
      axisPointer: {
        type: "line",
        lineStyle: {
          color: hexToRgba(primary, 0.35),
          width: 1.2,
          type: "dashed",
        },
      },
      formatter(params: unknown) {
        const rows = Array.isArray(params) ? params : [params];
        const first = rows[0] as { dataIndex?: number } | undefined;
        const idx = typeof first?.dataIndex === "number" ? first.dataIndex : -1;
        const point = idx >= 0 ? input.points[idx] : undefined;
        if (!point) return "";

        const unit = input.unitLabel ? ` ${input.unitLabel}` : "";
        const partialBadge = point.isPartial
          ? `<span style="margin-left:6px;padding:1px 6px;border-radius:99px;background:rgba(180,83,9,0.1);color:#B45309;font-size:11px;font-weight:500;">统计中</span>`
          : "";
        const valueHtml =
          point.value === null
            ? `<span style="color:${theme.inkMuted};">当天无记录</span>`
            : `<strong style="color:${theme.ink};font-size:15px;font-variant-numeric:tabular-nums;">${point.value.toLocaleString("zh-CN")}${unit}</strong>`;

        let compareHtml = "";
        if (point.previousValue !== undefined && point.previousValue !== null) {
          let deltaSpan = "";
          if (point.value !== null && point.previousValue > 0) {
            const pct = ((point.value - point.previousValue) / point.previousValue) * 100;
            const sign = pct >= 0 ? "+" : "";
            const color = pct >= 0 ? "#0F766E" : "#C2410C";
            deltaSpan = `<span style="margin-left:6px;color:${color};font-weight:600;">${sign}${pct.toFixed(0)}%</span>`;
          }
          compareHtml = `<div style="margin-top:4px;color:${theme.inkSecondary};font-size:11.5px;">上一周期：${point.previousValue.toLocaleString("zh-CN")}${unit}${deltaSpan}</div>`;
        }

        const hintHtml =
          point.value !== null
            ? `<div style="margin-top:6px;padding-top:5px;border-top:1px solid rgba(28,25,23,0.07);color:${theme.inkMuted};font-size:11px;">点一下查看当天帖子</div>`
            : "";

        return `<div style="min-width:144px;">
          <div style="color:${theme.inkSecondary};margin-bottom:4px;font-size:12px;font-weight:500;">${point.label}${partialBadge}</div>
          <div style="display:flex;align-items:baseline;gap:6px;">
            <span style="display:inline-block;width:7px;height:7px;border-radius:99px;background:${primary};"></span>
            ${valueHtml}
          </div>
          ${compareHtml}
          ${hintHtml}
        </div>`;
      },
    },
    xAxis: {
      type: "category",
      boundaryGap: false,
      data: labels,
      axisLine: { lineStyle: { color: theme.gridLine } },
      axisTick: { show: false },
      axisLabel: {
        color: theme.inkMuted,
        fontFamily: theme.fontFamily,
        fontSize: 11.5,
        margin: 12,
      },
    },
    yAxis: {
      type: "value",
      splitNumber: 4,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: theme.inkMuted,
        fontFamily: theme.fontFamily,
        fontSize: 11.5,
        formatter(val: number) {
          if (val >= 1000) return `${(val / 1000).toFixed(val % 1000 === 0 ? 0 : 1)}k`;
          return String(val);
        },
      },
      splitLine: {
        lineStyle: {
          color: theme.gridLine,
          width: 1,
          type: "dashed",
        },
      },
    },
    series,
  };
}
