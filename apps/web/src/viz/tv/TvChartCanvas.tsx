import {
  AreaSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type HistogramData,
  type IChartApi,
  type MouseEventParams,
  type SeriesMarker,
  type SingleValueData,
  type Time,
  type UTCTimestamp,
  type WhitespaceData,
} from "lightweight-charts";
import { useEffect, useMemo, useRef } from "react";
import { VIZ_THEME, hexToRgba } from "../theme";

export interface TvSeriesBucket {
  bucket: string;
  timeSec: number;
  value: number | null;
  previousValue?: number | null;
  secondaryValue?: number | null;
  volumeValue?: number | null;
  isAnomaly?: boolean;
  isPartial?: boolean;
  markerText?: string | null;
  markerShape?: "circle" | "arrowUp" | "arrowDown" | "square";
  markerColor?: string;
}

interface TvChartCanvasProps {
  points: readonly TvSeriesBucket[];
  primaryLabel: string;
  primaryColor?: string;
  secondaryLabel?: string;
  secondaryColor?: string;
  showBaseline?: boolean;
  showVolumePane?: boolean;
  volumeColor?: string;
  height?: number;
  selectedBucket?: string | null;
  lastReadTimeSec?: number | null;
  onHoverBucket?: (index: number | null) => void;
  onClickBucket?: (bucket: string, index: number) => void;
}

function toUtcTime(sec: number): UTCTimestamp {
  return Math.floor(sec) as UTCTimestamp;
}

/**
 * TradingView `lightweight-charts` v5 multi-pane canvas:
 * - Pane 0: Primary AreaSeries + optional Previous-Window dashed LineSeries + optional Secondary LineSeries + SeriesMarkers
 * - Pane 1: Synchronized Volume / Comment / Author HistogramSeries
 * - Preserves unobserved buckets via `{ time }` WhitespaceData (never coerced to 0).
 */
export function TvChartCanvas({
  points,
  primaryColor = VIZ_THEME.series[0],
  secondaryColor = VIZ_THEME.series[2],
  showBaseline = true,
  showVolumePane = true,
  volumeColor = VIZ_THEME.series[1],
  height = 308,
  selectedBucket,
  lastReadTimeSec,
  onHoverBucket,
  onClickBucket,
}: TvChartCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const hoverRef = useRef(onHoverBucket);
  hoverRef.current = onHoverBucket;
  const clickRef = useRef(onClickBucket);
  clickRef.current = onClickBucket;

  // Deduplicate and strictly sort ascending by timestamp as required by lightweight-charts v5
  const ordered = useMemo(() => {
    const byTime = new Map<number, { idx: number; pt: TvSeriesBucket }>();
    points.forEach((pt, idx) => {
      byTime.set(Math.floor(pt.timeSec), { idx, pt });
    });
    return [...byTime.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([sec, v]) => ({ sec, ...v }));
  }, [points]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || ordered.length === 0) return;

    const hasSecondary = ordered.some((r) => r.pt.secondaryValue != null);
    const hasBaseline =
      showBaseline && ordered.some((r) => r.pt.previousValue != null);
    const hasVolume =
      showVolumePane && ordered.some((r) => r.pt.volumeValue != null);

    const chart: IChartApi = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: VIZ_THEME.inkMuted,
        fontFamily: VIZ_THEME.fontFamily,
        fontSize: 11.5,
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: "rgba(28, 25, 23, 0.04)" },
        horzLines: { color: VIZ_THEME.gridLine, style: LineStyle.Dashed },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: hexToRgba(primaryColor, 0.38),
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: VIZ_THEME.ink,
        },
        horzLine: {
          color: hexToRgba(primaryColor, 0.28),
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: primaryColor,
        },
      },
      rightPriceScale: {
        borderVisible: false,
        scaleMargins: { top: 0.12, bottom: 0.08 },
      },
      leftPriceScale: {
        visible: hasSecondary,
        borderVisible: false,
        scaleMargins: { top: 0.14, bottom: 0.1 },
      },
      timeScale: {
        borderColor: VIZ_THEME.gridLine,
        rightOffset: 2,
        minBarSpacing: 4,
        timeVisible: ordered.length <= 48 && ordered.some((o) => o.pt.bucket.length > 10),
        secondsVisible: false,
      },
      handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { mouseWheel: false, pinch: true, axisPressedMouseMove: true },
    });

    const primarySeries = chart.addSeries(
      AreaSeries,
      {
        lineColor: primaryColor,
        lineWidth: 3,
        topColor: hexToRgba(primaryColor, 0.28),
        bottomColor: hexToRgba(primaryColor, 0.01),
        crosshairMarkerRadius: 5.5,
        crosshairMarkerBorderColor: "#ffffff",
        crosshairMarkerBorderWidth: 2,
        lastValueVisible: false,
        priceLineVisible: false,
        priceFormat: { type: "volume" },
        autoscaleInfoProvider: (original: () => { priceRange: { minValue: number; maxValue: number } } | null) => {
          const res = original();
          if (!res) return null;
          return {
            ...res,
            priceRange: {
              minValue: Math.max(0, Math.min(0, res.priceRange.minValue)),
              maxValue: Math.max(res.priceRange.maxValue, 1),
            },
          };
        },
      },
      0,
    );

    const primaryData: Array<SingleValueData<Time> | WhitespaceData<Time>> =
      ordered.map(({ sec, pt }) =>
        pt.value === null || !Number.isFinite(pt.value)
          ? { time: toUtcTime(sec) }
          : { time: toUtcTime(sec), value: pt.value },
      );
    primarySeries.setData(primaryData);

    if (hasBaseline) {
      const baselineSeries = chart.addSeries(
        LineSeries,
        {
          color: "#8B8FA8",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          crosshairMarkerVisible: false,
          lastValueVisible: false,
          priceLineVisible: false,
          priceFormat: { type: "volume" },
        },
        0,
      );
      baselineSeries.setData(
        ordered.map(({ sec, pt }) =>
          pt.previousValue == null
            ? { time: toUtcTime(sec) }
            : { time: toUtcTime(sec), value: pt.previousValue },
        ),
      );
    }

    if (hasSecondary) {
      const secSeries = chart.addSeries(
        LineSeries,
        {
          priceScaleId: "left",
          color: secondaryColor,
          lineWidth: 2,
          lastValueVisible: false,
          priceLineVisible: false,
        },
        0,
      );
      secSeries.setData(
        ordered.map(({ sec, pt }) =>
          pt.secondaryValue == null
            ? { time: toUtcTime(sec) }
            : { time: toUtcTime(sec), value: pt.secondaryValue },
        ),
      );
    }

    // Attach v5 createSeriesMarkers for non-overlapping top anomalies, selected day, and lastReadAt pin
    const minSec = ordered[0]?.sec ?? 0;
    const maxSec = ordered[ordered.length - 1]?.sec ?? minSec;
    const minLabelGapSec = Math.max(86_400, Math.floor((maxSec - minSec) * 0.16));
    const anomalyCandidates = ordered
      .filter(({ pt }) => pt.value !== null && (pt.isAnomaly || pt.markerText))
      .sort((a, b) => (b.pt.value ?? 0) - (a.pt.value ?? 0));
    const labeledAnomalySecs = new Set<number>();
    const dotAnomalySecs = new Set<number>();
    for (const cand of anomalyCandidates) {
      const tooClose = [...labeledAnomalySecs].some((s) => Math.abs(s - cand.sec) < minLabelGapSec);
      if (!tooClose && labeledAnomalySecs.size < 3) {
        labeledAnomalySecs.add(cand.sec);
      } else if (dotAnomalySecs.size < 5 && ![...labeledAnomalySecs, ...dotAnomalySecs].some((s) => Math.abs(s - cand.sec) < minLabelGapSec * 0.45)) {
        dotAnomalySecs.add(cand.sec);
      }
    }

    const markers: SeriesMarker<Time>[] = [];
    ordered.forEach(({ sec, pt }) => {
      if (pt.value === null) return;
      if (selectedBucket && pt.bucket === selectedBucket) {
        markers.push({
          time: toUtcTime(sec),
          position: "aboveBar",
          shape: "arrowDown",
          color: VIZ_THEME.ink,
          text: "已选",
        });
      } else if (labeledAnomalySecs.has(sec)) {
        markers.push({
          time: toUtcTime(sec),
          position: "aboveBar",
          shape: pt.markerShape ?? "circle",
          color: pt.markerColor ?? "#C85A32",
          text: pt.markerText ?? "异动",
        });
      } else if (dotAnomalySecs.has(sec)) {
        markers.push({
          time: toUtcTime(sec),
          position: "aboveBar",
          shape: "circle",
          color: pt.markerColor ?? "#C85A32",
        });
      } else if (
        lastReadTimeSec &&
        Math.abs(sec - lastReadTimeSec) < 43_200
      ) {
        markers.push({
          time: toUtcTime(sec),
          position: "belowBar",
          shape: "arrowUp",
          color: "#0F766E",
          text: "上次已读",
        });
      }
    });
    const markerPrimitive = createSeriesMarkers(primarySeries, markers);

    if (hasVolume) {
      const histSeries = chart.addSeries(
        HistogramSeries,
        {
          color: hexToRgba(volumeColor, 0.55),
          priceFormat: { type: "volume" },
          priceLineVisible: false,
          lastValueVisible: false,
        },
        1,
      );
      const volData: Array<HistogramData<Time> | WhitespaceData<Time>> =
        ordered.map(({ sec, pt }) =>
          pt.volumeValue == null
            ? { time: toUtcTime(sec) }
            : {
                time: toUtcTime(sec),
                value: pt.volumeValue,
                color:
                  selectedBucket === pt.bucket
                    ? VIZ_THEME.ink
                    : pt.isAnomaly
                      ? hexToRgba("#C85A32", 0.78)
                      : hexToRgba(volumeColor, 0.48),
              },
        );
      histSeries.setData(volData);
      chart.panes()[1]?.setHeight(Math.max(72, Math.round(height * 0.28)));
    }

    chart.timeScale().fitContent();

    const indexBySec = new Map<number, { idx: number; bucket: string }>();
    ordered.forEach((o) => indexBySec.set(o.sec, { idx: o.idx, bucket: o.pt.bucket }));

    const handleMove = (param: MouseEventParams<Time>) => {
      if (!param.time || typeof param.time !== "number") {
        hoverRef.current?.(null);
        return;
      }
      const hit = indexBySec.get(param.time);
      hoverRef.current?.(hit ? hit.idx : null);
    };

    const handleClick = (param: MouseEventParams<Time>) => {
      if (!param.time || typeof param.time !== "number") return;
      const hit = indexBySec.get(param.time);
      if (hit) clickRef.current?.(hit.bucket, hit.idx);
    };

    chart.subscribeCrosshairMove(handleMove);
    chart.subscribeClick(handleClick);

    return () => {
      markerPrimitive.setMarkers([]);
      chart.unsubscribeCrosshairMove(handleMove);
      chart.unsubscribeClick(handleClick);
      chart.remove();
    };
  }, [
    ordered,
    primaryColor,
    secondaryColor,
    showBaseline,
    showVolumePane,
    volumeColor,
    height,
    selectedBucket,
    lastReadTimeSec,
  ]);

  return (
    <div
      ref={containerRef}
      data-slot="tv-chart-canvas"
      style={{ height }}
      className="w-full min-w-0 select-none"
    />
  );
}
