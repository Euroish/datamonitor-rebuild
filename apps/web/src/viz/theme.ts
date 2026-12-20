/**
 * Luminous dimensional ECharts theme harmonized with Openfield's soft studio light canvas.
 */

interface VizTheme {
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
    "#5B48C2", // Luminous Iris (primary volume)
    "#2563EB", // Vivid Cobalt (engagement)
    "#0D9488", // Radiant Jade (authors / rising)
    "#EA580C", // Warm Coral (alerts / peak)
    "#D97706", // Amber Gold
    "#EC4899", // Rose Accent
  ],
  ink: "#1B1D36",
  inkSecondary: "#525874",
  inkMuted: "#757C98",
  gridLine: "rgba(33, 34, 57, 0.06)",
  focusBand: "rgba(91, 72, 194, 0.07)",
  focusBorder: "rgba(91, 72, 194, 0.36)",
  mutedBar: "rgba(117, 124, 152, 0.16)",
  tooltipBg: "rgba(255, 255, 255, 0.92)",
  tooltipBorder: "rgba(91, 72, 194, 0.14)",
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
    padding: [11, 15],
    textStyle: {
      color: theme.ink,
      fontFamily: theme.fontFamily,
      fontSize: 12.5,
    },
    extraCssText:
      "border-radius: 14px; backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); box-shadow: 0 16px 38px -12px rgba(27, 29, 54, 0.2), 0 2px 8px -2px rgba(27, 29, 54, 0.06); font-variant-numeric: tabular-nums;",
  };
}
