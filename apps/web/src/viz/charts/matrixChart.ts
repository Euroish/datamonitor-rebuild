import type { EChartsCoreOption } from "echarts/core";
import { VIZ_THEME, buildSoftTooltip, hexToRgba, type VizTheme } from "../theme";

export interface MatrixCellDatum {
  objectIndex: number;
  attributeIndex: number;
  /** Co-occurrence candidate count; `null` marks unmeasured/excluded pairs cleanly. */
  count: number | null;
}

export interface MentionMatrixChartInput {
  objects: readonly string[];
  attributes: readonly string[];
  cells: readonly MatrixCellDatum[];
  accentHex?: string;
}

/**
 * Pure R6-ready co-occurrence candidate matrix builder (ECharts Heatmap).
 * Preserves honest `null` vs `0` semantics and warm editorial tonal scale.
 */
export function buildMentionMatrixOption(
  input: MentionMatrixChartInput,
  theme: VizTheme = VIZ_THEME,
): EChartsCoreOption {
  const accent = input.accentHex ?? theme.series[0];
  const validCounts = input.cells
    .map((c) => c.count)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const maxVal = Math.max(...validCounts, 1);

  return {
    animation: false,
    tooltip: {
      ...buildSoftTooltip(theme),
      position: "top",
    },
    grid: {
      top: 16,
      right: 16,
      bottom: 42,
      left: 112,
    },
    xAxis: {
      type: "category",
      data: [...input.attributes],
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: theme.inkSecondary, fontFamily: theme.fontFamily, fontSize: 12 },
    },
    yAxis: {
      type: "category",
      data: [...input.objects],
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: theme.ink, fontFamily: theme.fontFamily, fontSize: 12 },
    },
    visualMap: {
      show: false,
      min: 0,
      max: maxVal,
      inRange: {
        color: ["#F4F1EA", hexToRgba(accent, 0.28), hexToRgba(accent, 0.72), accent],
      },
    },
    series: [
      {
        name: "共现候选",
        type: "heatmap",
        data: input.cells.map((c) => [c.attributeIndex, c.objectIndex, c.count ?? "-"]),
        label: {
          show: true,
          color: theme.ink,
          fontFamily: theme.fontFamily,
          fontSize: 12,
        },
        itemStyle: {
          borderRadius: 6,
          borderColor: "#FFFFFF",
          borderWidth: 3,
        },
      },
    ],
  };
}
