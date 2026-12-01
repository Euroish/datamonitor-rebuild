import type { EChartsCoreOption } from "echarts/core";
import { buildBreakdownBarOption, type BreakdownBarChartInput } from "./charts/breakdownChart";
import { buildMentionMatrixOption, type MentionMatrixChartInput } from "./charts/matrixChart";
import { buildMonitorTrendOption, type MonitorTrendChartInput } from "./charts/trendChart";
import { VIZ_THEME, type VizTheme } from "./theme";

/**
 * Pure chart registry (Layer 2 of the extensible viz architecture).
 * Adding a new chart type = add 1 pure builder file + 1 entry here.
 * Removing an analysis = delete 1 file; Knip guarantees zero leftover dead code.
 */
interface ChartInputMap {
  "monitor-trend": MonitorTrendChartInput;
  "breakdown-bar": BreakdownBarChartInput;
  "mention-matrix": MentionMatrixChartInput;
}

type ChartKind = keyof ChartInputMap;

type ChartBuilder<K extends ChartKind> = (
  input: ChartInputMap[K],
  theme?: VizTheme,
) => EChartsCoreOption;

const REGISTRY: { [K in ChartKind]: ChartBuilder<K> } = {
  "monitor-trend": buildMonitorTrendOption,
  "breakdown-bar": buildBreakdownBarOption,
  "mention-matrix": buildMentionMatrixOption,
};

export function buildChartOption<K extends ChartKind>(
  kind: K,
  input: ChartInputMap[K],
  theme: VizTheme = VIZ_THEME,
): EChartsCoreOption {
  return REGISTRY[kind](input, theme);
}
