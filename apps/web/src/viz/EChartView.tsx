import { BarChart, HeatmapChart, LineChart } from "echarts/charts";
import {
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  TooltipComponent,
  VisualMapComponent,
} from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { useEffect, useRef } from "react";
import type { EChartsCoreOption } from "echarts/core";

echarts.use([
  LineChart,
  BarChart,
  HeatmapChart,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  MarkAreaComponent,
  VisualMapComponent,
  CanvasRenderer,
]);

interface EChartClickEvent {
  dataIndex: number;
  name: string;
  seriesName?: string;
}

interface EChartViewProps {
  option: EChartsCoreOption;
  height?: number;
  ariaLabel: string;
  onPointClick?: (event: EChartClickEvent) => void;
}

/**
 * Modular ECharts Canvas wrapper (lazy-loaded off the Reading route).
 * - Uses ResizeObserver for fluid responsive reflow.
 * - Strictly calls chart.dispose() on unmount to prevent Canvas memory leaks.
 * - Zero network requests on hover; reads only already-loaded projection data.
 */
export function EChartView({ option, height = 272, ariaLabel, onPointClick }: EChartViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const clickHandlerRef = useRef(onPointClick);
  clickHandlerRef.current = onPointClick;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = echarts.init(el, undefined, { renderer: "canvas" });
    chartRef.current = chart;

    const handleClick = (params: { dataIndex?: number; name?: string; seriesName?: string }) => {
      if (typeof params.dataIndex === "number") {
        clickHandlerRef.current?.({
          dataIndex: params.dataIndex,
          name: params.name ?? "",
          seriesName: params.seriesName,
        });
      }
    };
    chart.on("click", handleClick);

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
    chartRef.current?.setOption(option, { notMerge: true, lazyUpdate: true });
  }, [option]);

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label={ariaLabel}
      data-slot="echart-canvas"
      style={{ height }}
      className="w-full cursor-pointer select-none"
    />
  );
}
