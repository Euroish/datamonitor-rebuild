/**
 * Sole Evidence.dev-inspired minimalist ECharts theme factory.
 * Neutral chrome, subtle horizontal gridlines, restrained data colors.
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
    "#2563EB", // Evidence Cobalt (volume)
    "#7C3AED", // Dub Violet (engagement)
    "#0D9488", // Dub Teal (authors)
    "#D97706", // Warm Amber
    "#E11D48", // Rose
    "#059669", // Emerald
  ],
  ink: "#171717",
  inkSecondary: "#525252",
  inkMuted: "#737373",
  gridLine: "#EFEFF1",
  focusBand: "rgba(37, 99, 235, 0.065)",
  focusBorder: "rgba(37, 99, 235, 0.35)",
  mutedBar: "rgba(115, 115, 115, 0.22)",
  tooltipBg: "rgba(255, 255, 255, 0.98)",
  tooltipBorder: "rgba(0, 0, 0, 0.09)",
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
    backgroundColor: theme.tooltipBg,
    borderColor: theme.tooltipBorder,
    borderWidth: 1,
    padding: [10, 12],
    textStyle: {
      color: theme.ink,
      fontFamily: theme.fontFamily,
      fontSize: 12,
    },
    extraCssText:
      "border-radius: 10px; box-shadow: 0 10px 28px -8px rgba(0, 0, 0, 0.14), 0 2px 6px -2px rgba(0, 0, 0, 0.05); font-variant-numeric: tabular-nums;",
  };
}
