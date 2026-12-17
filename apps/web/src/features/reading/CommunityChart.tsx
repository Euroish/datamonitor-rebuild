import { lazy, Suspense, useMemo } from "react";
import type { Point } from "@contracts/community";
import { buildSoftTooltip, VIZ_THEME } from "@/viz/theme";

const Canvas = lazy(() => import("@/viz/EChartView").then(m => ({default: m.EChartView})));

export function CommunityChart({ buckets, comments, selected, select, onZoomChange }: {
  buckets: Point[]; comments: boolean; selected?: string; select: (day: string) => void; onZoomChange: (zoomed:boolean) => void;
}) {
  const title = comments ? "可读评论" : "收录帖子";
  const option = useMemo(() => {
    const accent = comments ? "#17756f" : "#b54b26";
    const count = (p: Point) => comments ? p.commentCount : p.postCount;
    return {
      animation: false,
      grid: { left: 8, right: 12, top: 20, bottom: 53, containLabel: true },
      tooltip: {
        ...buildSoftTooltip(), trigger: "axis", renderMode: "richText", confine: true,
        axisPointer: { type: "cross", snap: true, label: { show: false } },
        formatter: (rows: { dataIndex: number }[]) => {
          const p = buckets[rows[0]!.dataIndex]!;
          const late = comments ? p.commentLateCount : p.postLateCount;
          return p.day + " UTC\n" + title + "  " + (count(p) || "无样本") +
            (late ? "\n跨日收录  " + late : "");
        },
      },
      dataZoom: [
        { type: "inside", zoomOnMouseWheel: "shift", moveOnMouseMove: true, minValueSpan: 2 },
        { type: "slider", height: 24, bottom: 4, showDetail: false, brushSelect: true,
          minValueSpan: 2, borderColor: "transparent", fillerColor: "rgba(110,105,93,.09)" },
      ],
      xAxis: { type: "category", data: buckets.map(p => p.day), axisTick: { show: false },
        axisLine: { lineStyle: { color: VIZ_THEME.gridLine } },
        axisLabel: { hideOverlap: true, formatter: (day: string) => day.slice(5), color: VIZ_THEME.inkSecondary } },
      yAxis: { type: "value", minInterval: 1, splitNumber: 4, axisLabel: { color: VIZ_THEME.inkMuted },
        splitLine: { lineStyle: { color: VIZ_THEME.gridLine, type: "dashed" } } },
      series: [{
        type: "bar", name: title, barMaxWidth: 38, barWidth: "72%",
        emphasis: { itemStyle: { color: accent } },
        data: buckets.map(p => ({
          nodeId: p.day, value: count(p) || null,
          itemStyle: { color: selected === p.day ? VIZ_THEME.ink : accent,
            opacity: selected && selected !== p.day ? 0.55 : 1, borderRadius: [2, 2, 0, 0] },
        })),
      }],
    };
  }, [buckets, comments, selected, title]);
  return <Suspense fallback={<div style={{height:310}}>正在载入趋势…</div>}>
    <Canvas option={option} preserveZoom onZoomChange={onZoomChange} height={310} ariaLabel={title + " · UTC 日趋势，逐日数据见明细"}
      onPointClick={p => { if (p.nodeId) select(p.nodeId); }}/>
  </Suspense>;
}
