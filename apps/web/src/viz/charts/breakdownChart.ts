import type { EChartsCoreOption } from "echarts/core";
import { VIZ_THEME, buildSoftTooltip, type VizTheme } from "../theme";

export interface BreakdownBarItem {
  key: string;
  label: string;
  value: number;
  sharePct?: number;
}

export interface BreakdownBarChartInput {
  items: BreakdownBarItem[];
  focusedKey?: string | null;
  unitLabel?: string;
  reducedMotion?: boolean;
}

export function buildBreakdownBarOption(
  input: BreakdownBarChartInput,
  theme: VizTheme = VIZ_THEME,
): EChartsCoreOption {
  const ordered = [...input.items].reverse();
  const primary = theme.series[0];

  return {
    animation: !input.reducedMotion,
    animationDuration: 240,
    grid: {
      top: 8,
      right: 52,
      bottom: 8,
      left: 8,
      containLabel: true,
    },
    tooltip: {
      ...buildSoftTooltip(theme),
      trigger: "item",
    },
    xAxis: {
      type: "value",
      show: false,
    },
    yAxis: {
      type: "category",
      data: ordered.map((item) => item.label),
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: theme.inkSecondary,
        fontFamily: theme.fontFamily,
        fontSize: 12,
      },
    },
    series: [
      {
        type: "bar",
        barWidth: 14,
        data: ordered.map((item) => {
          const isMuted = Boolean(input.focusedKey && input.focusedKey !== item.key);
          return {
            value: item.value,
            name: item.label,
            itemStyle: {
              color: isMuted ? theme.mutedBar : primary,
              borderRadius: [0, 6, 6, 0],
            },
          };
        }),
        label: {
          show: true,
          position: "right",
          color: theme.ink,
          fontFamily: theme.fontFamily,
          fontSize: 12,
          formatter(params: { value?: unknown }) {
            const num = typeof params.value === "number" ? params.value : 0;
            return `${num.toLocaleString("zh-CN")}${input.unitLabel ? ` ${input.unitLabel}` : ""}`;
          },
        },
      },
    ],
  };
}
