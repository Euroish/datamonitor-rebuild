import type { TvSeriesBucket } from "./TvChartCanvas";

export const fmtTv = (v: number | null | undefined) =>
  v == null || !Number.isFinite(v)
    ? "—"
    : Number.isInteger(v)
      ? v.toLocaleString("zh-CN")
      : v.toFixed(1);

export function TvEquivalentTable({
  points,
  primaryLabel,
  volumeLabel,
  hasBaseline,
  onSelectBucket,
}: {
  points: readonly TvSeriesBucket[];
  primaryLabel: string;
  volumeLabel?: string;
  hasBaseline: boolean;
  onSelectBucket?: (bucket: string) => void;
}) {
  return (
    <div className="mt-2 max-h-[250px] overflow-y-auto rounded border border-[var(--color-border)]">
      <table className="w-full text-left text-[12px] tabular-nums">
        <thead className="sticky top-0 bg-[var(--color-inset)] text-[var(--color-ink-secondary)]">
          <tr>
            <th className="px-3 py-1.5">时间 (UTC)</th>
            <th className="px-3 py-1.5 text-right">{primaryLabel}</th>
            {hasBaseline ? <th className="px-3 py-1.5 text-right">前窗</th> : null}
            {volumeLabel ? <th className="px-3 py-1.5 text-right">{volumeLabel}</th> : null}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--color-border-subtle)]">
          {points.map((p) => (
            <tr key={p.bucket} className="hover:bg-[var(--color-canvas)]">
              <td className="px-3 py-1.5">
                {onSelectBucket && p.value !== null ? (
                  <button
                    type="button"
                    onClick={() => onSelectBucket(p.bucket)}
                    className="cursor-pointer font-medium underline"
                  >
                    {p.bucket.slice(0, 16).replace("T", " ")}
                  </button>
                ) : (
                  p.bucket.slice(0, 16).replace("T", " ")
                )}
                {p.value === null ? " · 缺测" : p.isPartial ? " · 部分" : ""}
              </td>
              <td className="px-3 py-1.5 text-right font-medium">{fmtTv(p.value)}</td>
              {hasBaseline ? (
                <td className="px-3 py-1.5 text-right text-[var(--color-ink-muted)]">
                  {fmtTv(p.previousValue)}
                </td>
              ) : null}
              {volumeLabel ? (
                <td className="px-3 py-1.5 text-right">{fmtTv(p.volumeValue)}</td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function TvCoverageStrip({
  points,
  unit,
}: {
  points: readonly TvSeriesBucket[];
  unit: string;
}) {
  if (points.length <= 1) return null;
  const covered = points.filter((p) => p.value !== null && p.value > 0).length;
  return (
    <div className="mt-2 space-y-1">
      <div
        aria-label="覆盖轨道"
        className="flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-[var(--color-inset)]"
      >
        {points.map((p) => (
          <span
            key={p.bucket}
            title={`${p.bucket.slice(0, 10)} · ${
              p.value === null
                ? "未观测缺口"
                : p.isPartial
                  ? "部分时段"
                  : `${fmtTv(p.value)} ${unit}`
            }`}
            className={`flex-1 ${
              p.value === null
                ? "bg-transparent"
                : p.isPartial
                  ? "bg-[var(--color-series-amber)]/55"
                  : p.value > 0
                    ? "bg-[var(--color-series-blue)]/65"
                    : "bg-[var(--color-ink-muted)]/25"
            }`}
          />
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between text-[11px] text-[var(--color-ink-muted)]">
        <span>
          覆盖轨道：有样本 {covered}/{points.length} 桶
          {points.some((p) => p.value === null) ? " · 留白为未观测缺口（不计作 0）" : ""}
        </span>
        <span>滚轮缩放 · 点击数据点核对右侧证据</span>
      </div>
    </div>
  );
}
