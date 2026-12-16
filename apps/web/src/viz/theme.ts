/**
 * Sole Evidence.dev-inspired minimalist ECharts theme factory harmonized with warm editorial paper.
 * Warm stone typography, whisper-soft horizontal gridlines, restrained data hues.
 */

export interface VizTheme {
  series: readonly [string, string, string, string, string, string];
  ink: string;
  inkSecondary: string;
  inkMuted: string;
  gridLine: string;
  focusBand: string;
  focusBorder: string;
  mutedBar: string;
  tooltipBg: string;
  tooltipBorder: string;
  fontFamily: string;
}

export const VIZ_THEME: VizTheme = {
  series: [
    "#2557D6", // Editorial Cobalt (volume)
    "#6D4AFF", // Refined Iris (engagement)
    "#0F766E", // Editorial Pine (authors)
    "#C85A32", // Warm Persimmon
    "#C26D1C", // Warm Ochre
    "#059669", // Emerald
  ],
  ink: "#1C1917",
  inkSecondary: "#57534E",
  inkMuted: "#78716C",
  gridLine: "#EFECE5",
  focusBand: "rgba(37, 87, 214, 0.06)",
  focusBorder: "rgba(37, 87, 214, 0.34)",
  mutedBar: "rgba(120, 113, 108, 0.2)",
  tooltipBg: "rgba(253, 252, 250, 0.98)",
  tooltipBorder: "rgba(28, 25, 23, 0.08)",
  fontFamily:
    '"Inter Variable", -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
};

export function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function buildSoftTooltip(theme: VizTheme = VIZ_THEME) {
  return {
    confine: true,
    backgroundColor: theme.tooltipBg,
    borderColor: theme.tooltipBorder,
    borderWidth: 1,
    padding: [10, 14],
    textStyle: {
      color: theme.ink,
      fontFamily: theme.fontFamily,
      fontSize: 12.5,
    },
    extraCssText:
      "border-radius: 12px; box-shadow: 0 12px 32px -10px rgba(28, 25, 23, 0.14), 0 2px 8px -2px rgba(28, 25, 23, 0.05); font-variant-numeric: tabular-nums;",
  };
}
