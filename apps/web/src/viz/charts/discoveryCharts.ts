import type { EChartsCoreOption } from "echarts/core";
import type { DeepDiscoverySummary, NeedBucket } from "@/api/contracts";
import { buildSoftTooltip, hexToRgba, VIZ_THEME, type VizTheme } from "../theme";

export interface NeedBucketsChartInput {
  buckets: Array<{
    bucket: NeedBucket;
    label: string;
    contentCount: number;
    uniqueAuthorCount: number;
    colorHex: string;
  }>;
  activeBucket: NeedBucket | null;
}

export function buildNeedBucketsBarOption(
  input: NeedBucketsChartInput,
  theme: VizTheme = VIZ_THEME,
): EChartsCoreOption {
  const ordered = [...input.buckets].reverse();
  const labels = ordered.map((b) => b.label);

  return {
    animationDuration: 320,
    animationEasing: "cubicOut",
    grid: { top: 10, right: 56, bottom: 16, left: 88, containLabel: false },
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "none" },
      ...buildSoftTooltip(theme),
      formatter: (params: unknown) => {
        const list = Array.isArray(params) ? params : [params];
        const first = list[0] as { dataIndex?: number } | undefined;
        const item = typeof first?.dataIndex === "number" ? ordered[first.dataIndex] : undefined;
        if (!item) return "";
        return [
          `<div style="font-weight:600;margin-bottom:4px;">${item.label}</div>`,
          `<div>去重匹配：<b>${item.contentCount.toLocaleString("zh-CN")}</b> 条</div>`,
          `<div>独立作者：<b>${item.uniqueAuthorCount.toLocaleString("zh-CN")}</b> 位</div>`,
          `<div style="color:${theme.inkMuted};font-size:11.5px;margin-top:4px;">点击查看该桶原文与上下文</div>`,
        ].join("");
      },
    },
    xAxis: {
      type: "value",
      splitNumber: 3,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: theme.gridLine } },
      axisLabel: { color: theme.inkMuted, fontSize: 11, fontFamily: theme.fontFamily },
    },
    yAxis: {
      type: "category",
      data: labels,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: theme.ink,
        fontSize: 12.5,
        fontWeight: 500,
        fontFamily: theme.fontFamily,
      },
    },
    series: [
      {
        type: "bar",
        barMaxWidth: 20,
        data: ordered.map((item) => {
          const dim = input.activeBucket !== null && input.activeBucket !== item.bucket;
          return {
            value: item.contentCount,
            itemStyle: {
              color: dim ? hexToRgba(item.colorHex, 0.28) : item.colorHex,
              borderRadius: [0, 7, 7, 0],
            },
          };
        }),
        label: {
          show: true,
          position: "right",
          color: theme.inkSecondary,
          fontSize: 11.5,
          fontFamily: theme.fontFamily,
          formatter: (p: { dataIndex?: number }) => {
            const item = typeof p.dataIndex === "number" ? ordered[p.dataIndex] : undefined;
            return item ? `${item.contentCount} (${item.uniqueAuthorCount}人)` : "";
          },
        },
      },
    ],
  };
}

export interface TermTrendsChartInput {
  termTrends: DeepDiscoverySummary["termTrends"];
  termGlosses?: Map<string, string>;
}

export function buildTermTrendsLineOption(
  input: TermTrendsChartInput,
  theme: VizTheme = VIZ_THEME,
): EChartsCoreOption {
  const { buckets, series } = input.termTrends;
  const topSeries = series.slice(0, 5);
  const shortLabels = buckets.map((b) => (b.length >= 10 ? b.slice(5, 10) : b));

  return {
    animationDuration: 360,
    animationEasing: "cubicOut",
    grid: { top: 34, right: 16, bottom: 26, left: 40 },
    legend: {
      top: 0,
      left: 0,
      icon: "circle",
      itemWidth: 8,
      itemHeight: 8,
      itemGap: 14,
      textStyle: { color: theme.inkSecondary, fontSize: 11.5, fontFamily: theme.fontFamily },
    },
    tooltip: {
      trigger: "axis",
      ...buildSoftTooltip(theme),
    },
    xAxis: {
      type: "category",
      data: shortLabels,
      boundaryGap: false,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: theme.inkMuted, fontSize: 11, fontFamily: theme.fontFamily },
    },
    yAxis: {
      type: "value",
      minInterval: 1,
      splitNumber: 3,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: theme.gridLine } },
      axisLabel: { color: theme.inkMuted, fontSize: 11, fontFamily: theme.fontFamily },
    },
    series: topSeries.map((item, idx) => {
      const color = theme.series[idx % theme.series.length]!;
      const byBucket = new Map(item.points.map((pt) => [pt.bucket, pt.count]));
      const gloss = input.termGlosses?.get(item.term);
      const displayName = gloss ? `${gloss} (${item.term})` : item.term;
      return {
        name: displayName,
        type: "line",
        smooth: 0.25,
        connectNulls: false,
        showSymbol: buckets.length <= 10,
        symbolSize: 5,
        lineStyle: { width: 2, color },
        itemStyle: { color },
        data: buckets.map((b) => byBucket.get(b) ?? null),
      };
    }),
  };
}
