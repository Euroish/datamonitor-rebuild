import { Crop, Hand, Table2 } from "lucide-react";
import { lazy, Suspense, useMemo, useRef, useState } from "react";
import type { TvSeriesBucket } from "./TvChartCanvas";
import { fmtTv, TvCoverageStrip, TvEquivalentTable } from "./TvChartParts";

const LazyTvCanvas = lazy(() =>
  import("./TvChartCanvas").then((m) => ({ default: m.TvChartCanvas })),
);

export type { TvSeriesBucket };

export interface TvSeriesDefinition {
  id: string;
  label: string;
  unit: string;
  color?: string;
  volumeLabel?: string;
  secondaryLabel?: string;
  points: readonly TvSeriesBucket[];
}

interface TvMultiPaneChartProps {
  title: string;
  subtitle?: string | null;
  seriesList: readonly TvSeriesDefinition[];
  activeSeriesId?: string;
  onSeriesChange?: (id: string) => void;
  rangeOptions?: readonly { id: string; label: string }[];
  activeRangeId?: string;
  onRangeChange?: (id: string) => void;
  selectedBucket?: string | null;
  onSelectBucket?: (bucket: string) => void;
  brushRange?: { from: string; to: string } | null;
  onBrushRangeChange?: (range: { from: string; to: string } | null) => void;
  lastReadAt?: string | null;
  height?: number;
}

export function TvMultiPaneChart({
  title,
  subtitle,
  seriesList,
  activeSeriesId,
  onSeriesChange,
  rangeOptions,
  activeRangeId,
  onRangeChange,
  selectedBucket,
  onSelectBucket,
  brushRange,
  onBrushRangeChange,
  lastReadAt,
  height = 292,
}: TvMultiPaneChartProps) {
  const [internalId, setInternalId] = useState(seriesList[0]?.id ?? "");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [showBaseline, setShowBaseline] = useState(true);
  const [showTable, setShowTable] = useState(false);
  const [brushMode, setBrushMode] = useState(false);
  const [drag, setDrag] = useState<{ s: number; e: number } | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);

  const active = seriesList.find((s) => s.id === (activeSeriesId ?? internalId)) ?? seriesList[0];
  const pts = active?.points ?? [];
  const hasBase = useMemo(() => pts.some((p) => p.previousValue != null), [pts]);
  const hasValid = useMemo(() => pts.some((p) => p.value !== null && Number.isFinite(p.value)), [pts]);

  const peakIdx = useMemo(() => {
    let b = 0, bv = -Infinity;
    pts.forEach((p, i) => { if (p.value !== null && p.value > bv) { bv = p.value; b = i; } });
    return b;
  }, [pts]);

  const pinIdx = selectedBucket ? pts.findIndex((p) => p.bucket === selectedBucket) : -1;
  const rd = pts[hoverIdx !== null && pts[hoverIdx] ? hoverIdx : pinIdx >= 0 ? pinIdx : peakIdx];
  const deltaPct = rd && rd.value != null && rd.previousValue != null && rd.previousValue > 0
    ? ((rd.value - rd.previousValue) / rd.previousValue) * 100
    : null;
  const lastReadSec = lastReadAt && Number.isFinite(Date.parse(lastReadAt)) ? Math.floor(Date.parse(lastReadAt) / 1000) : null;

  const pickIdx = (x: number) => {
    const r = overlayRef.current?.getBoundingClientRect();
    if (!r || !pts.length) return 0;
    return Math.round(Math.max(0, Math.min(1, (x - r.left) / Math.max(1, r.width))) * (pts.length - 1));
  };

  if (!active) return null;

  return (
    <section
      aria-label={title}
      data-slot="tv-multipane-chart"
      className="rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] p-3.5 shadow-[var(--shadow-xs)] tabular-nums sm:p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] pb-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <h3 className="mr-1 text-[14px] font-semibold tracking-[-0.015em] text-[var(--color-ink)]">{title}</h3>
          {seriesList.length > 1 ? (
            <div role="group" aria-label="指标切换" className="inline-flex flex-wrap rounded-[var(--radius-control)] bg-[var(--color-inset)] p-0.5 text-[11.5px]">
              {seriesList.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  aria-pressed={s.id === active.id}
                  onClick={() => { setInternalId(s.id); onSeriesChange?.(s.id); }}
                  className={`cursor-pointer rounded-[6px] px-2 py-0.5 font-medium ${s.id === active.id ? "bg-[var(--color-paper)] text-[var(--color-ink)] shadow-[var(--shadow-xs)]" : "text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]"}`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          ) : null}
          {subtitle ? <span className="text-[11.5px] text-[var(--color-ink-muted)]">{subtitle}</span> : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
          {hasBase ? (
            <button type="button" aria-pressed={showBaseline} onClick={() => setShowBaseline((v) => !v)} className={`cursor-pointer rounded-[var(--radius-control)] px-2 py-1 font-medium ${showBaseline ? "bg-[var(--color-accent-soft)] text-[var(--color-primary)]" : "bg-[var(--color-inset)] text-[var(--color-ink-muted)]"}`}>
              前窗基准
            </button>
          ) : null}
          {onBrushRangeChange && pts.length > 2 ? (
            <button type="button" aria-pressed={brushMode} onClick={() => setBrushMode((v) => !v)} className={`inline-flex cursor-pointer items-center gap-1 rounded-[var(--radius-control)] px-2 py-1 font-medium ${brushMode ? "bg-[var(--color-primary)] text-white" : "bg-[var(--color-inset)] text-[var(--color-ink-secondary)]"}`}>
              {brushMode ? <Crop className="size-3" /> : <Hand className="size-3" />}
              {brushMode ? "拖拽中" : "框选区间"}
            </button>
          ) : null}
          {rangeOptions?.length ? (
            <div role="group" aria-label="时间跨度" className="inline-flex rounded-[var(--radius-control)] bg-[var(--color-inset)] p-0.5">
              {rangeOptions.map((r) => (
                <button key={r.id} type="button" aria-pressed={r.id === activeRangeId} onClick={() => onRangeChange?.(r.id)} className={`cursor-pointer rounded-[6px] px-2 py-0.5 font-semibold ${r.id === activeRangeId ? "bg-[var(--color-paper)] text-[var(--color-ink)] shadow-[var(--shadow-xs)]" : "text-[var(--color-ink-muted)]"}`}>
                  {r.label}
                </button>
              ))}
            </div>
          ) : null}
          <button type="button" aria-pressed={showTable} onClick={() => setShowTable((v) => !v)} className="inline-flex cursor-pointer items-center gap-1 rounded-[var(--radius-control)] bg-[var(--color-inset)] px-2 py-1 text-[var(--color-ink-secondary)]">
            <Table2 className="size-3.5" />
            <span className="hidden sm:inline">{showTable ? "图表" : "同值表"}</span>
          </button>
        </div>
      </div>

      {rd ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[12px]">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-mono text-[11.5px] font-semibold text-[var(--color-ink-secondary)]">{rd.bucket.slice(0, 16).replace("T", " ")} UTC</span>
            <span><span className="text-[var(--color-ink-muted)]">{active.label} </span><strong className="font-semibold text-[var(--color-ink)]">{fmtTv(rd.value)} {active.unit}</strong></span>
            {deltaPct !== null ? <span className={`font-semibold ${deltaPct >= 0 ? "text-[var(--color-positive)]" : "text-[var(--color-danger)]"}`}>{deltaPct >= 0 ? "+" : ""}{deltaPct.toFixed(1)}% 较前窗</span> : null}
            {active.volumeLabel && rd.volumeValue != null ? <span className="text-[var(--color-ink-secondary)]">{active.volumeLabel} <strong>{fmtTv(rd.volumeValue)}</strong></span> : null}
            {active.secondaryLabel && rd.secondaryValue != null ? <span className="text-[var(--color-series-teal)]">{active.secondaryLabel} <strong>{fmtTv(rd.secondaryValue)}</strong></span> : null}
            {rd.markerText ? <span className="rounded-full bg-[var(--color-caution-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-caution)]">{rd.markerText}</span> : null}
          </div>
          <div className="flex items-center gap-2 text-[11.5px]">
            {brushRange && onBrushRangeChange ? <button type="button" onClick={() => onBrushRangeChange(null)} className="cursor-pointer rounded-full bg-[var(--color-accent-soft)] px-2.5 py-0.5 font-medium text-[var(--color-primary)]">框选 {brushRange.from.slice(5, 10)} — {brushRange.to.slice(5, 10)} ×</button> : null}
            {selectedBucket && onSelectBucket ? <button type="button" onClick={() => onSelectBucket(selectedBucket)} className="cursor-pointer rounded-full bg-[var(--color-inset)] px-2.5 py-0.5 font-medium text-[var(--color-ink)]">已选 {selectedBucket.slice(5, 10)} ×</button> : null}
          </div>
        </div>
      ) : null}

      {showTable ? (
        <TvEquivalentTable points={pts} primaryLabel={active.label} volumeLabel={active.volumeLabel} hasBaseline={hasBase} onSelectBucket={onSelectBucket} />
      ) : !hasValid ? (
        <div style={{ height: Math.max(148, height - 60) }} className="mt-2 flex items-center justify-center rounded bg-[var(--color-canvas)] text-xs text-[var(--color-ink-muted)]">当前时间窗暂无有效观测样本</div>
      ) : (
        <div className="relative mt-2">
          <Suspense fallback={<div style={{ height }} className="flex items-center justify-center text-xs text-[var(--color-ink-muted)]">正在载入多轨图表…</div>}>
            <LazyTvCanvas points={pts} primaryLabel={active.label} primaryColor={active.color} secondaryLabel={active.secondaryLabel} showBaseline={showBaseline} showVolumePane={Boolean(active.volumeLabel)} height={height} selectedBucket={selectedBucket} lastReadTimeSec={lastReadSec} onHoverBucket={setHoverIdx} onClickBucket={(b) => onSelectBucket?.(b)} />
          </Suspense>
          {brushMode && onBrushRangeChange ? (
            <div ref={overlayRef} role="application" aria-label="拖拽选区" onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); const i = pickIdx(e.clientX); setDrag({ s: i, e: i }); }} onPointerMove={(e) => { if (drag) setDrag({ ...drag, e: pickIdx(e.clientX) }); }} onPointerUp={() => { if (!drag) return; const lo = Math.min(drag.s, drag.e), hi = Math.max(drag.s, drag.e); setDrag(null); setBrushMode(false); if (pts[lo] && pts[hi]) onBrushRangeChange({ from: pts[lo].bucket, to: pts[hi].bucket }); }} className="absolute inset-0 z-10 cursor-crosshair select-none">
              {drag ? <div style={{ left: `${(Math.min(drag.s, drag.e) / Math.max(1, pts.length - 1)) * 100}%`, width: `${(Math.max(1, Math.abs(drag.e - drag.s)) / Math.max(1, pts.length - 1)) * 100}%` }} className="h-full border-x border-[var(--color-primary)] bg-[var(--color-primary)]/14" /> : null}
            </div>
          ) : null}
        </div>
      )}

      <TvCoverageStrip points={pts} unit={active.unit} />
    </section>
  );
}
