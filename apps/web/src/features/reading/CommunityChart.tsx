import { lazy, Suspense, useMemo, useState } from "react";
import type { Point } from "@contracts/community";
import { buildSoftTooltip, VIZ_THEME } from "@/viz/theme";

const Canvas = lazy(() => import("@/viz/EChartView").then(m => ({default: m.EChartView})));

export function CommunityChart({ area, buckets, comments, selected, select, onZoomChange }: {
  area:boolean; buckets: Point[]; comments: boolean; selected?: string; select: (day: string) => void; onZoomChange: (zoomed:boolean) => void;
}) {
  const [hover, move] = useState<number|null>(null);
  const day = hover===null ? buckets.find(b=>b.day===selected) : buckets[hover];
  const peak = buckets.reduce((a,b)=>(comments?a.commentCount>=b.commentCount:a.postCount>=b.postCount)?a:b);
  const preview = day ?? peak;
  const first = preview.activity?.top[0];
  const title = comments ? "可读评论" : "收录帖子";
  const option = useMemo(() => {
    const accent = comments ? "#188579" : "#6652cd";
    const count = (p: Point) => comments ? p.commentCount : p.postCount;
    return {
      animationDuration: 380, animationDurationUpdate: 220, animationEasing:"cubicOut" as const,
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
        name: title, ...(area ? {
          type:"line",smooth:false,connectNulls:false,symbol:"circle",symbolSize:6,showAllSymbol:true,
          lineStyle:{width:2.6,color:accent},
          areaStyle:{color:{type:"linear",x:0,y:0,x2:0,y2:1,colorStops:[
            {offset:0,color:comments?"#63cdbc":"#9d8eec"},{offset:1,color:"#ffffff"}]}},
        } : {type:"bar",barMaxWidth:38,barWidth:"72%"}),
        emphasis: { itemStyle: { color: accent } },
        data: buckets.map(p => ({
          nodeId: p.day, value: count(p) || null, ...(area && selected===p.day ? {symbolSize:13} : {}),
          itemStyle: { color: selected === p.day ? VIZ_THEME.ink : accent,
            opacity: selected && selected !== p.day ? 0.55 : 1, borderRadius: [7, 7, 2, 2] },
        })),
      }],
    };
  }, [area,buckets, comments, selected, title]);
  return <Suspense fallback={<div style={{height:310}}>正在载入趋势…</div>}>
    <Canvas option={option} onHoverIndex={move} preserveZoom onZoomChange={onZoomChange} height={310} ariaLabel={title + " · UTC 日趋势，逐日数据见明细"}
      onPointClick={p => { if (p.nodeId) select(p.nodeId); }}/>
    <button className="day-lens" onClick={()=>select(preview.day)} title="点击锁定日期">
      <strong>{day ? "" : "峰值 · "}{preview.day.slice(5)}</strong>
      <span>{preview.postCount || "—"} 帖 · {preview.commentCount || "—"} 条评论</span>
      {first && <span>{first.replies} 条回复 · {first.title || "活跃讨论"}</span>}
    </button>
  </Suspense>;
}
