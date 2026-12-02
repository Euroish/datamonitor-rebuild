import type { EChartsCoreOption } from "echarts/core";
import { VIZ_THEME, buildSoftTooltip, hexToRgba, type VizTheme } from "../theme";

export interface TopicDailyBucket {
  day: string;
  label: string;
  count: number;
}

export interface TopicDailyBarChartInput {
  buckets: readonly TopicDailyBucket[];
  focusedDay?: string | null;
  accentHex?: string;
}

/**
 * Editorial vertical bar chart for R Open Topics (7-day deduplicated posts per UTC day).
 * - Peak day stands out in warm terracotta; clicking any day filters the posts list below.
 */
export function buildTopicDailyBarOption(
  input: TopicDailyBarChartInput,
  theme: VizTheme = VIZ_THEME,
): EChartsCoreOption {
  const accent = input.accentHex ?? theme.series[3];
  const maxVal = Math.max(...input.buckets.map((b) => b.count), 1);

  return {
    animation: true,
    animationDuration: 280,
    animationEasing: "cubicOut",
    grid: {
      top: 28,
      right: 12,
      bottom: 26,
      left: 10,
      containLabel: true,
    },
    tooltip: {
      ...buildSoftTooltip(theme),
      trigger: "axis",
      axisPointer: {
        type: "shadow",
        shadowStyle: { color: "rgba(28, 25, 23, 0.035)" },
      },
      formatter(params: unknown) {
        const rows = Array.isArray(params) ? params : [params];
        const first = rows[0] as { dataIndex?: number } | undefined;
        const idx = typeof first?.dataIndex === "number" ? first.dataIndex : -1;
        const bucket = idx >= 0 ? input.buckets[idx] : undefined;
        if (!bucket) return "";
        return `<div style="min-width:136px;">
          <div style="color:${theme.inkSecondary};font-size:12px;margin-bottom:4px;">${bucket.day}</div>
          <div style="font-size:15px;font-weight:700;color:${theme.ink};font-variant-numeric:tabular-nums;">${bucket.count.toLocaleString("zh-CN")} 篇帖子</div>
          <div style="margin-top:6px;padding-top:5px;border-top:1px solid rgba(28,25,23,0.07);color:${theme.inkMuted};font-size:11px;">点一下只看当天帖子</div>
        </div>`;
      },
    },
    xAxis: {
      type: "category",
      data: input.buckets.map((b) => b.label),
      axisLine: { lineStyle: { color: theme.gridLine } },
      axisTick: { show: false },
      axisLabel: {
        color: theme.inkSecondary,
        fontFamily: theme.fontFamily,
        fontSize: 12,
        margin: 10,
      },
    },
    yAxis: {
      type: "value",
      splitNumber: 3,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: theme.inkMuted,
        fontFamily: theme.fontFamily,
        fontSize: 11.5,
      },
      splitLine: {
        lineStyle: {
          color: theme.gridLine,
          type: "dashed",
        },
      },
    },
    series: [
      {
        name: "每日帖子数",
        type: "bar",
        barMaxWidth: 42,
        data: input.buckets.map((bucket) => {
          const isFocused = input.focusedDay === bucket.day;
          const isPeak = bucket.count === maxVal && bucket.count > 0;
          let fill: string;
          if (input.focusedDay) {
            fill = isFocused ? accent : hexToRgba("#78716C", 0.22);
          } else {
            fill = isPeak ? accent : hexToRgba(theme.ink, 0.78);
          }
          return {
            value: bucket.count,
            itemStyle: {
              color: fill,
              borderRadius: [8, 8, 2, 2],
              borderColor: isFocused ? theme.ink : "transparent",
              borderWidth: isFocused ? 1.5 : 0,
            },
            label: {
              show: true,
              position: "top" as const,
              distance: 6,
              color: isFocused || (isPeak && !input.focusedDay) ? accent : theme.inkSecondary,
              fontFamily: theme.fontFamily,
              fontWeight: isFocused || isPeak ? 700 : 500,
              fontSize: 12,
            },
          };
        }),
      },
    ],
  };
}
