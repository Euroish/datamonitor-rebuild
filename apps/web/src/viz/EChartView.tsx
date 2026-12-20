import {
  BarChart,
  BoxplotChart,
  CustomChart,
  HeatmapChart,
  LineChart,
  PieChart,
  ScatterChart,
} from "echarts/charts";
import {
  BrushComponent,
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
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
  PieChart,
  HeatmapChart,
  ScatterChart,
  BoxplotChart,
  CustomChart,
  DataZoomComponent,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  VisualMapComponent,
  BrushComponent,
  CanvasRenderer,
]);

interface EChartClickEvent {
  dataIndex: number;
  nodeId?: string;
  name: string;
  seriesName?: string;
  value?: unknown;
}

interface EChartViewProps {
  option: EChartsCoreOption;
  height?: number;
  preserveZoom?: boolean;
  onZoomChange?: (zoomed: boolean) => void;
  ariaLabel: string;
  onHoverIndex?: (index: number | null) => void;
  onPointClick?: (event: EChartClickEvent) => void;
}

/**
 * Modular ECharts 6.1 Canvas wrapper (lazy-loaded into `vendor-echarts`).
 * Supports Line, Bar, Heatmap, Scatter, Boxplot, Custom Dumbbell/Gantt, VisualMap, and Brush.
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
      value?: unknown;
    }) => {
      if (typeof params.dataIndex === "number") {
        const record =
          params.data && typeof params.data === "object"
            ? (params.data as { nodeId?: string })
            : null;
        clickHandlerRef.current?.({
          dataIndex: params.dataIndex,
          nodeId: record?.nodeId,
          name: params.name ?? "",
          seriesName: params.seriesName,
          value: params.value,
        });
      }
    };
    chart.on("click", handleClick);
    chart.on("updateAxisPointer", (event) => {
      const { axesInfo } = event as { axesInfo?: { axisDim: string; value: number }[] };
      hover.current?.(axesInfo?.find((a) => a.axisDim === "x")?.value ?? null);
    });
    chart.on("globalout", () => hover.current?.(null));
    chart.on("datazoom", () => {
      if (!zoomHandlerRef.current) return;
      const zoom = chart.getOption().dataZoom as { start: number; end: number }[];
      zoomHandlerRef.current(zoom.some((z) => z.start > 0 || z.end < 100));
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
