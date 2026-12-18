import { BarChart, LineChart } from "echarts/charts";
import {
  DataZoomComponent,
  GridComponent,
  MarkAreaComponent,
  TooltipComponent,
} from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { useEffect, useRef } from "react";
import type { EChartsCoreOption } from "echarts/core";

echarts.use([
  LineChart,
  BarChart,
  DataZoomComponent,
  GridComponent,
  TooltipComponent,
  MarkAreaComponent,
  CanvasRenderer,
]);

interface EChartClickEvent {
  dataIndex: number;
  nodeId?: string;
  name: string;
  seriesName?: string;
}

interface EChartViewProps {
  option: EChartsCoreOption;
  height?: number;
  preserveZoom?: boolean;
  onZoomChange?: (zoomed: boolean) => void;
  ariaLabel: string;
  onHoverIndex?: (index:number|null)=>void;
  onPointClick?: (event: EChartClickEvent) => void;
}

/**
 * Modular ECharts Canvas wrapper (lazy-loaded off the Reading route).
 * - Uses ResizeObserver for fluid responsive reflow.
 * - Strictly calls chart.dispose() on unmount to prevent Canvas memory leaks.
 * - Zero network requests on hover; reads only already-loaded projection data.
 */
export function EChartView({
  option,
  height = 272,
  preserveZoom = false,
  onZoomChange,
  ariaLabel,
  onPointClick,
  onHoverIndex,
}: EChartViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const hover = useRef(onHoverIndex);
  hover.current = onHoverIndex;
  const zoomHandlerRef = useRef(onZoomChange);
  zoomHandlerRef.current = onZoomChange;
  const clickHandlerRef = useRef(onPointClick);
  clickHandlerRef.current = onPointClick;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = echarts.init(el, undefined, { renderer: "canvas" });
    chartRef.current = chart;

    const handleClick = (params: {
      data?: unknown;
      dataIndex?: number;
      name?: string;
      seriesName?: string;
    }) => {
      if (typeof params.dataIndex === "number") {
        clickHandlerRef.current?.({
          dataIndex: params.dataIndex,
          nodeId: (params.data as { nodeId?: string } | null)?.nodeId,
          name: params.name ?? "",
          seriesName: params.seriesName,
        });
      }
    };
    chart.on("click", handleClick);
    chart.on("updateAxisPointer", event=>{
      const {axesInfo} = event as {axesInfo?:{axisDim:string;value:number}[]};
      hover.current?.(axesInfo?.find(a=>a.axisDim==="x")?.value ?? null);
    });
    chart.on("globalout",()=>hover.current?.(null));
    chart.on("datazoom", () => {
      if (!zoomHandlerRef.current) return;
      const zoom = chart.getOption().dataZoom as {start:number;end:number}[];
      zoomHandlerRef.current(zoom.some(z => z.start > 0 || z.end < 100));
    });

    const resizeObserver = new ResizeObserver(() => {
      chart.resize();
    });
    resizeObserver.observe(el);

    return () => {
      resizeObserver.disconnect();
      chart.off("click", handleClick);
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const draw = () =>
      chartRef.current?.setOption(
        motion.matches ? { ...option, animation: false } : option,
        { notMerge: !preserveZoom, lazyUpdate: true },
      );
    draw();
    motion.addEventListener("change", draw);
    return () => motion.removeEventListener("change", draw);
  }, [option, preserveZoom]);

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label={ariaLabel}
      data-slot="echart-canvas"
      style={{ height }}
      className="w-full min-w-0 select-none"
    />
  );
}
