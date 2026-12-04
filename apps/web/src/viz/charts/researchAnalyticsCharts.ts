import type { EChartsCoreOption } from "echarts/core";
import type { L3SentimentSummary, L3TopicItem } from "@/api/contracts";
import { buildSoftTooltip, hexToRgba, VIZ_THEME, type VizTheme } from "../theme";

export interface SentimentTrendChartInput {
  trend: L3SentimentSummary["trend"];
}

export interface TopicClustersChartInput {
  topics: L3TopicItem[];
  activeTopicIndex?: number | null;
}

function shortDate(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[2]}-${m[3]}` : iso.slice(0, 10);
}

export function buildSentimentTrendOption(
  input: SentimentTrendChartInput,
  theme: VizTheme = VIZ_THEME,
): EChartsCoreOption {
  const labels = input.trend.map((t) => shortDate(t.bucket));
  const positiveHex = theme.series[5];
  const negativeHex = theme.series[3];
  return {
    animationDuration: 360,
    color: [positiveHex, "#A8A29E", negativeHex, "#D6D3D1"],
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      ...buildSoftTooltip(theme),
    },
    legend: {
      top: 0,
      right: 0,
      itemWidth: 10,
      itemHeight: 10,
      textStyle: { color: theme.inkSecondary, fontSize: 11.5, fontFamily: theme.fontFamily },
    },
    grid: { top: 32, right: 14, bottom: 26, left: 40, containLabel: false },
    xAxis: {
      type: "category",
      data: labels,
      axisLine: { lineStyle: { color: theme.gridLine } },
      axisTick: { show: false },
      axisLabel: { color: theme.inkMuted, fontSize: 11, fontFamily: theme.fontFamily },
    },
    yAxis: {
      type: "value",
      minInterval: 1,
      splitLine: { lineStyle: { color: theme.gridLine, type: "dashed" } },
      axisLabel: { color: theme.inkMuted, fontSize: 11, fontFamily: theme.fontFamily },
    },
    series: [
      {
        name: "正向",
        type: "bar",
        stack: "sentiment",
        barMaxWidth: 26,
        data: input.trend.map((t) => t.positive),
      },
      {
        name: "中性",
        type: "bar",
        stack: "sentiment",
        barMaxWidth: 26,
        data: input.trend.map((t) => t.neutral),
      },
      {
        name: "负向",
        type: "bar",
        stack: "sentiment",
        barMaxWidth: 26,
        data: input.trend.map((t) => t.negative),
      },
      {
        name: "未分类",
        type: "bar",
        stack: "sentiment",
        barMaxWidth: 26,
        itemStyle: { borderRadius: [4, 4, 0, 0] },
        data: input.trend.map((t) => t.unclassified),
      },
    ],
  };
}

export function buildTopicClustersBarOption(
  input: TopicClustersChartInput,
  theme: VizTheme = VIZ_THEME,
): EChartsCoreOption {
  const ordered = [...input.topics].reverse();
  const accentHex = theme.series[3];
  return {
    animationDuration: 360,
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      ...buildSoftTooltip(theme),
      formatter: (params: unknown) => {
        const list = Array.isArray(params) ? params : [params];
        const first = list[0] as { dataIndex?: number } | undefined;
        const item = first?.dataIndex !== undefined ? ordered[first.dataIndex] : undefined;
        if (!item) return "";
        const terms = item.topTerms
          .slice(0, 5)
          .map((t) => t.term)
          .join(" · ");
        return `<div style="max-width:260px">
          <div style="font-weight:600;margin-bottom:4px">#${item.topicIndex + 1} ${item.label}</div>
          <div>${item.docCount} 篇（占 ${item.sharePct.toFixed(1)}%）</div>
          <div style="color:${theme.inkMuted};margin-top:4px;font-size:11px">${terms}</div>
        </div>`;
      },
    },
    grid: { top: 8, right: 56, bottom: 10, left: 168, containLabel: false },
    xAxis: {
      type: "value",
      minInterval: 1,
      splitLine: { lineStyle: { color: theme.gridLine, type: "dashed" } },
      axisLabel: { color: theme.inkMuted, fontSize: 11, fontFamily: theme.fontFamily },
    },
    yAxis: {
      type: "category",
      data: ordered.map((t) => `#${t.topicIndex + 1} ${t.label.slice(0, 20)}`),
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: theme.inkSecondary,
        fontSize: 12,
        fontFamily: theme.fontFamily,
        width: 156,
        overflow: "truncate",
      },
    },
    series: [
      {
        type: "bar",
        barMaxWidth: 22,
        data: ordered.map((t) => ({
          value: t.docCount,
          itemStyle: {
            color:
              input.activeTopicIndex === t.topicIndex
                ? accentHex
                : hexToRgba(accentHex, 0.58),
            borderRadius: [0, 5, 5, 0],
          },
        })),
        label: {
          show: true,
          position: "right",
          color: theme.inkSecondary,
          fontSize: 11.5,
          fontFamily: theme.fontFamily,
          formatter: (p: { dataIndex: number }) => {
            const item = ordered[p.dataIndex];
            return item ? `${item.sharePct.toFixed(0)}%` : "";
          },
        },
      },
    ],
  };
}
