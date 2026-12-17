import type { EChartsCoreOption } from "echarts/core";
import {
  VIZ_THEME,
  buildSoftTooltip,
  hexToRgba,
  type VizTheme,
} from "../theme";

export interface TrendBucketPoint {
  bucketAt: string;
  label: string;
  isAnomaly?: boolean;
  canSelect?: boolean;
  /** `null` explicitly represents an uncollected/missing bucket (never coerced to 0). */
  value: number | null;
  /** Optional comparison period baseline value. */
  previousValue?: number | null;
  /** True when the current time bucket is still accumulating data. */
  isPartial?: boolean;
}

interface MonitorTrendChartInput {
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
  const compare = theme.series[0];

  const labels = input.points.map((p) => {
    if (!/^\d{4}-\d{2}-\d{2}/.test(p.label)) return p.label;
    return p.label.slice(5, 10) + p.label.slice(10).replace(" ", "\n");
  });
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
    if (point.isAnomaly) {
      return {
        value: point.value,
        symbol: "diamond",
        symbolSize: isFocused ? 16 : 12,
        itemStyle: {
          color: theme.series[3],
          borderWidth: 2,
          borderColor: isFocused ? theme.ink : "#FDFCFA",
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
    if (isPeak && peakValue > 0) {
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
          position:
            index === input.points.length - 1
              ? "insideTopRight"
              : index === 0
                ? "insideTopLeft"
                : "top",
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
      symbolSize: input.points.length > 45 ? 3 : 6,
    };
  });

  const series: Record<string, unknown>[] = [
    {
      name: input.seriesName,
      type: "line",
      smooth: false,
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
      data: mainData.map((p, i) =>
        p === null
          ? null
          : {
              ...p,
              nodeId:
                input.points[i]!.canSelect === false
                  ? undefined
                  : input.points[i]!.bucketAt,
              cursor:
                input.points[i]!.canSelect === false ? "default" : "pointer",
            },
      ),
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
      smooth: false,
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
    animation:
      !input.reducedMotion && focusedIndex < 0 && input.points.length <= 120,
    animationDuration: 230,
    animationEasing: "cubicOut",
    grid: {
      top: 28,
      right: 18,
      bottom: 8,
      left: 12,
      containLabel: true,
    },
    tooltip: {
      ...buildSoftTooltip(theme),
      renderMode: "richText",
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
        return (
          point.label +
          "\n" +
          input.seriesName +
          "：" +
          (point.value === null
            ? "缺测"
            : point.value.toLocaleString("zh-CN") + unit) +
          (point.isPartial ? " · 部分时段" : "") +
          (point.isAnomaly ? " · 异动" : "") +
          (point.previousValue != null
            ? "\n上一周期：" +
              point.previousValue.toLocaleString("zh-CN") +
              unit
            : "")
        );
      },
    },
    xAxis: {
      type: "category",
      boundaryGap: true,
      data: labels,
      axisLine: { lineStyle: { color: theme.gridLine } },
      axisTick: { show: false },
      axisLabel: {
        color: theme.inkMuted,
        fontFamily: theme.fontFamily,
        fontSize: 11.5,
        margin: 12,
        hideOverlap: true,
      },
    },
    yAxis: {
      type: "value",
      splitNumber: 4,
      minInterval: 1,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: theme.inkMuted,
        fontFamily: theme.fontFamily,
        fontSize: 11.5,
        formatter(val: number) {
          if (val >= 1000)
            return `${(val / 1000).toFixed(val % 1000 === 0 ? 0 : 1)}k`;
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
