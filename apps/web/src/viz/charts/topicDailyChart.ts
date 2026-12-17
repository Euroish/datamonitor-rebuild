import type { EChartsCoreOption } from "echarts/core";
import {
  VIZ_THEME,
  buildSoftTooltip,
  hexToRgba,
  type VizTheme,
} from "../theme";

interface TopicDailyBucket {
  missing?: boolean;
  day: string;
  label: string;
  count: number;
  unit?: string;
  axisLabel?: string;
  canSelect?: boolean;
}

interface TopicDailyBarChartInput {
  buckets: readonly TopicDailyBucket[];
  seriesName?: string;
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
    animation: !input.focusedDay && input.buckets.length < 100,
    animationDuration: 280,
    animationEasing: "cubicOut",
    grid: {
      top: 28,
      right: 12,
      bottom: 8,
      left: 10,
      containLabel: true,
    },
    tooltip: {
      ...buildSoftTooltip(theme),
      renderMode: "richText",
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
        if (bucket.missing) return bucket.label + "\n未观测";
        return (
          bucket.label +
          "\n" +
          bucket.count.toLocaleString("zh-CN") +
          " " +
          (bucket.unit ?? "篇帖子")
        );
      },
    },
    xAxis: {
      type: "category",
      data: input.buckets.map((b) => b.axisLabel ?? b.label),
      axisLine: { lineStyle: { color: theme.gridLine } },
      axisTick: { show: false },
      axisLabel: {
        color: theme.inkSecondary,
        fontFamily: theme.fontFamily,
        fontSize: 12,
        margin: 10,
        hideOverlap: true,
        width: 80,
        overflow: "truncate",
      },
    },
    yAxis: {
      type: "value",
      splitNumber: 3,
      minInterval: 1,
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
        name: input.seriesName ?? "每日帖子数",
        type: "bar",
        barMaxWidth: 44,
        labelLayout: { hideOverlap: true },
        data: input.buckets.map((bucket) => {
          const isFocused = input.focusedDay === bucket.day;
          const isPeak = bucket.count === maxVal && bucket.count > 0;
          let fill: string;
          if (input.focusedDay) {
            fill = isFocused ? accent : hexToRgba(theme.inkMuted, 0.38);
          } else {
            fill = isPeak ? accent : hexToRgba(theme.ink, 0.78);
          }
          return {
            nodeId: bucket.canSelect === false ? undefined : bucket.day,
            cursor: bucket.canSelect === false ? "default" : "pointer",
            value: bucket.missing ? null : bucket.count,
            itemStyle: {
              color: fill,
              borderRadius: [5, 5, 1, 1],
              borderColor: isFocused ? theme.ink : "transparent",
              borderWidth: isFocused ? 1.5 : 0,
            },
            label: {
              show:
                input.buckets.length <= 10 ||
                isFocused ||
                (!input.focusedDay && isPeak),
              formatter: () => bucket.count.toLocaleString("zh-CN"),
              position: "top" as const,
              distance: 6,
              color:
                isFocused || (isPeak && !input.focusedDay)
                  ? accent
                  : theme.inkSecondary,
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
