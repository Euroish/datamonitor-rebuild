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
  const compare = "#A3A3A3";

  const labels = input.points.map((p) => p.label);
  const focusedIndex = input.focusedBucketAt
    ? input.points.findIndex((p) => p.bucketAt === input.focusedBucketAt)
    : -1;

  const hasComparison = input.points.some(
    (p) => p.previousValue !== undefined && p.previousValue !== null,
  );

  const mainData = input.points.map((point, index) => {
    const isFocused = index === focusedIndex;
    if (point.value === null) return null;
    if (point.isPartial) {
      return {
        value: point.value,
        symbol: "emptyCircle",
        symbolSize: isFocused ? 9 : 7,
        itemStyle: {
          color: "#FFFFFF",
          borderColor: primary,
          borderWidth: 2,
          borderType: "dashed" as const,
        },
      };
    }
    if (isFocused) {
      return {
        value: point.value,
        symbol: "circle",
        symbolSize: 8,
        itemStyle: {
          color: primary,
          borderColor: "#FFFFFF",
          borderWidth: 2.5,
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
      smooth: 0.22,
      connectNulls: false,
      showSymbol: true,
      symbol: "circle",
      symbolSize: 6,
      lineStyle: {
        color: primary,
        width: 2,
        cap: "round",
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
            { offset: 0, color: hexToRgba(primary, 0.14) },
            { offset: 1, color: hexToRgba(primary, 0.0) },
          ],
        },
      },
      emphasis: {
        focus: "series",
        itemStyle: {
          borderColor: "#FFFFFF",
          borderWidth: 2,
        },
      },
      data: mainData,
      markArea:
        focusedIndex >= 0
          ? {
              silent: true,
              itemStyle: {
                color: hexToRgba(primary, 0.08),
                borderColor: hexToRgba(primary, 0.35),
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
      name: "上期对照",
      type: "line",
      smooth: 0.22,
      connectNulls: false,
      showSymbol: false,
      lineStyle: {
        color: compare,
        width: 1.4,
        type: "dashed",
      },
      itemStyle: { color: compare },
      data: input.points.map((p) => p.previousValue ?? null),
    });
  }

  return {
    animation: !input.reducedMotion && input.points.length <= 120,
    animationDuration: 260,
    animationEasing: "cubicOut",
    grid: {
      top: 18,
      right: 18,
      bottom: 26,
      left: 14,
      containLabel: true,
    },
    tooltip: {
      ...buildSoftTooltip(theme),
      trigger: "axis",
      axisPointer: {
        type: "line",
        lineStyle: {
          color: "rgba(0, 0, 0, 0.16)",
          width: 1,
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
          ? `<span style="margin-left:6px;padding:1px 6px;border-radius:4px;background:rgba(217,119,6,0.1);color:#B45309;font-size:11px;">进行中</span>`
          : "";
        const valueHtml =
          point.value === null
            ? `<span style="color:${theme.inkMuted};">未收录（缺测）</span>`
            : `<strong style="color:${theme.ink};font-variant-numeric:tabular-nums;">${point.value.toLocaleString("zh-CN")}${unit}</strong>`;

        const compareHtml =
          point.previousValue !== undefined && point.previousValue !== null
            ? `<div style="margin-top:3px;color:${theme.inkSecondary};font-size:11px;">上期对照：${point.previousValue.toLocaleString("zh-CN")}${unit}</div>`
            : "";

        return `<div><div style="color:${theme.inkSecondary};margin-bottom:4px;font-weight:500;">${point.label}${partialBadge}</div><div>${input.seriesName}：${valueHtml}</div>${compareHtml}<div style="margin-top:5px;color:${theme.inkMuted};font-size:11px;">点击时间桶聚焦对应原文证据</div></div>`;
      },
    },
    xAxis: {
      type: "category",
      boundaryGap: false,
      data: labels,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: theme.inkMuted,
        fontFamily: theme.fontFamily,
        fontSize: 11,
        margin: 12,
      },
    },
    yAxis: {
      type: "value",
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: {
        lineStyle: {
          color: theme.gridLine,
          type: "solid",
        },
      },
      axisLabel: {
        color: theme.inkMuted,
        fontFamily: theme.fontFamily,
        fontSize: 11,
      },
    },
    series,
  };
}
