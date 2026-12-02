import type { EChartsCoreOption } from "echarts/core";
import { VIZ_THEME, buildSoftTooltip, hexToRgba, type VizTheme } from "../theme";

export interface MatrixCellDatum {
  objectIndex: number;
  attributeIndex: number;
  /** Co-occurrence post count; `null` marks unmeasured/excluded pairs cleanly. */
  count: number | null;
  /** Optional share of object's mentions (%) for rich dual-line cell display. */
  sharePct?: number | null;
  /** Optional reviewed count so user sees where they already checked posts. */
  reviewedCount?: number;
}

export interface MentionMatrixChartInput {
  objects: readonly string[];
  attributes: readonly string[];
  cells: readonly MatrixCellDatum[];
  accentHex?: string;
}

/**
 * High-contrast warm editorial co-occurrence heatmap (ECharts Canvas).
 * - Dual-line cell typography (bold post count + subtle % share).
 * - Contrast-aware label color: warm white on deep terracotta, dark ink on light sand.
 * - Preserves honest `null` ("-") vs `0` semantics.
 */
export function buildMentionMatrixOption(
  input: MentionMatrixChartInput,
  theme: VizTheme = VIZ_THEME,
): EChartsCoreOption {
  const accent = input.accentHex ?? theme.series[3];
  const validCounts = input.cells
    .map((c) => c.count)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const maxVal = Math.max(...validCounts, 1);

  const cellMap = new Map<string, MatrixCellDatum>();
  for (const c of input.cells) {
    cellMap.set(`${c.attributeIndex}:${c.objectIndex}`, c);
  }

  return {
    animation: false,
    tooltip: {
      ...buildSoftTooltip(theme),
      position: "top",
      formatter(params: unknown) {
        const p = params as { value?: [number, number, number | string] } | undefined;
        if (!p?.value) return "";
        const [attrIdx, objIdx, rawCount] = p.value;
        const objLabel = input.objects[objIdx] ?? "";
        const attrLabel = input.attributes[attrIdx] ?? "";
        const cell = cellMap.get(`${attrIdx}:${objIdx}`);
        const countLabel =
          typeof rawCount === "number" ? `${rawCount.toLocaleString("zh-CN")} 篇帖子` : "暂无数据";
        const shareLine =
          cell?.sharePct !== undefined && cell?.sharePct !== null
            ? `<div style="margin-top:3px;color:${theme.inkSecondary};font-size:11.5px;">占提到「${objLabel}」帖子的 ${cell.sharePct.toFixed(1)}%</div>`
            : "";
        return `<div style="min-width:156px;">
          <div style="font-weight:600;color:${theme.ink};margin-bottom:3px;">${objLabel} × ${attrLabel}</div>
          <div style="color:${accent};font-weight:600;font-size:14px;">${countLabel}</div>
          ${shareLine}
          <div style="margin-top:6px;padding-top:5px;border-top:1px solid rgba(28,25,23,0.07);color:${theme.inkMuted};font-size:11px;">点一下查看对应原帖</div>
        </div>`;
      },
    },
    grid: {
      top: 14,
      right: 16,
      bottom: 76,
      left: 118,
    },
    xAxis: {
      type: "category",
      data: [...input.attributes],
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: theme.inkSecondary,
        fontFamily: theme.fontFamily,
        fontSize: 12.5,
        fontWeight: 500,
        margin: 14,
      },
    },
    yAxis: {
      type: "category",
      data: [...input.objects],
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: theme.ink,
        fontFamily: theme.fontFamily,
        fontSize: 13,
        fontWeight: 600,
        margin: 14,
      },
    },
    visualMap: {
      show: true,
      orient: "horizontal",
      right: 16,
      bottom: 4,
      itemWidth: 10,
      itemHeight: 84,
      min: 0,
      max: maxVal,
      text: ["高", "低"],
      textStyle: {
        color: theme.inkMuted,
        fontFamily: theme.fontFamily,
        fontSize: 11,
      },
      inRange: {
        color: ["#F5F2EB", "#F3D9C9", "#E2956C", accent, "#93371B"],
      },
    },
    series: [
      {
        name: "同句提及帖子",
        type: "heatmap",
        data: input.cells.map((c) => [c.attributeIndex, c.objectIndex, c.count ?? "-"]),
        label: {
          show: true,
          formatter(params: unknown) {
            const p = params as { value?: [number, number, number | string] } | undefined;
            if (!p?.value) return "";
            const [attrIdx, objIdx, rawCount] = p.value;
            if (typeof rawCount !== "number") return "{muted|—}";
            const cell = cellMap.get(`${attrIdx}:${objIdx}`);
            const ratio = maxVal > 0 ? rawCount / maxVal : 0;
            const isDarkBg = ratio >= 0.52;
            const countStyle = isDarkBg ? "valLight" : "valDark";
            const subStyle = isDarkBg ? "subLight" : "subDark";
            if (cell?.sharePct !== undefined && cell?.sharePct !== null) {
              return `{${countStyle}|${rawCount}}\n{${subStyle}|${cell.sharePct.toFixed(0)}%}`;
            }
            return `{${countStyle}|${rawCount}}`;
          },
          rich: {
            valDark: {
              color: theme.ink,
              fontFamily: theme.fontFamily,
              fontSize: 15,
              fontWeight: 700,
              lineHeight: 20,
              align: "center",
            },
            subDark: {
              color: theme.inkSecondary,
              fontFamily: theme.fontFamily,
              fontSize: 11,
              fontWeight: 500,
              lineHeight: 14,
              align: "center",
            },
            valLight: {
              color: "#FDFCFA",
              fontFamily: theme.fontFamily,
              fontSize: 15,
              fontWeight: 700,
              lineHeight: 20,
              align: "center",
            },
            subLight: {
              color: "rgba(253, 252, 250, 0.84)",
              fontFamily: theme.fontFamily,
              fontSize: 11,
              fontWeight: 500,
              lineHeight: 14,
              align: "center",
            },
            muted: {
              color: theme.inkMuted,
              fontFamily: theme.fontFamily,
              fontSize: 13,
              align: "center",
            },
          },
        },
        itemStyle: {
          borderRadius: 10,
          borderColor: "#FDFCFA",
          borderWidth: 5,
        },
        emphasis: {
          itemStyle: {
            borderColor: theme.ink,
            borderWidth: 2,
            shadowBlur: 14,
            shadowColor: hexToRgba(theme.ink, 0.16),
          },
        },
      },
    ],
  };
}
