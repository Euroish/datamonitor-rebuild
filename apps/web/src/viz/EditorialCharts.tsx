import { lazy, Suspense, useId, useMemo, useState } from "react";
import { buildTopicDailyBarOption } from "./charts/topicDailyChart";
import {
  buildMonitorTrendOption,
  type TrendBucketPoint,
} from "./charts/trendChart";
import { VIZ_THEME } from "./theme";

const Canvas = lazy(() =>
  import("./EChartView").then((m) => ({ default: m.EChartView })),
);
type Bar = {
  missing?: boolean;
  key: string;
  label: string;
  value: number;
  unit?: string;
  canSelect?: boolean;
};
type Common = {
  title: string;
  height?: number;
  selected?: string | null;
  onSelect?: (key: string) => void;
};
const number = (v: number | null) =>
  v === null ? "—" : v.toLocaleString("zh-CN");
const secondary = "text-xs text-[var(--color-ink-secondary)]";
const control =
  "cursor-pointer rounded-lg px-2 py-1.5 hover:bg-[var(--color-inset)] disabled:opacity-40";

export function EditorialBars({
  title,
  items,
  selected,
  onSelect,
  height = 224,
  unit = "条",
}: Common & { items: Bar[]; unit?: string }) {
  const [page, setPage] = useState(0);
  const dates = items.every((i) => /^\d{4}-\d\d-\d\d/.test(i.label));
  const indexed =
    !dates && (items.length > 8 || items.some((i) => i.label.length > 8));
  const size = indexed ? 8 : items.length || 1;
  const start =
    Math.min(page, Math.max(0, Math.ceil(items.length / size) - 1)) * size;
  const visible = items.slice(start, start + size);
  const active = visible.find((i) => i.key === selected);
  const selectable = onSelect
    ? visible.filter((i) => i.canSelect !== false)
    : [];
  const option = useMemo(
    () =>
      buildTopicDailyBarOption({
        buckets: items
          .slice(start, start + size)
          .map((i, n) => ({
            day: i.key,
            label: i.label,
            axisLabel: indexed
              ? String(start + n + 1)
              : dates
                ? i.label.slice(5, 10) + i.label.slice(10).replace(" ", "\n")
                : i.label,
            count: i.value,
            missing: i.missing,
            unit: i.unit ?? unit,
            canSelect: !!onSelect && i.canSelect !== false,
          })),
        focusedDay: active?.key,
        seriesName: title,
      }),
    [items, indexed, dates, start, size, unit, onSelect, active, title],
  );
  const highest = visible.reduce<Bar | undefined>(
    (a, b) => (!a || a.value < b.value ? b : a),
    undefined,
  );
  if (!highest) return <p className={secondary}>暂无可比较的分组。</p>;
  return (
    <div data-chart="columns" className="min-w-0 tabular-nums">
      <Suspense
        fallback={
          <div aria-busy="true" style={{ height }}>
            正在载入图表…
          </div>
        }
      >
        <Canvas
          option={option}
          height={height}
          ariaLabel={`${title}，当前 ${visible.length} 组，最高 ${number(highest.value)} ${highest.unit ?? unit}`}
          onPointClick={(e) => {
            if (e.nodeId) onSelect?.(e.nodeId);
          }}
        />
      </Suspense>
      {indexed ? (
        <>
          <ol className="grid gap-0.5 text-[13px]">
            {visible.map((i, n) => (
              <li key={i.key}>
                <button
                  type="button"
                  disabled={!onSelect || i.canSelect === false}
                  aria-pressed={i.key === selected}
                  onClick={() => onSelect?.(i.key)}
                  className="flex w-full items-baseline gap-2 rounded-lg px-2 py-1.5 text-left enabled:cursor-pointer enabled:hover:bg-[var(--color-inset)] aria-pressed:bg-[var(--color-accent-soft)]"
                >
                  <span className={secondary + " w-5 shrink-0"}>
                    {n + start + 1}
                  </span>
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    {i.label}
                  </span>
                  <strong className="font-medium">
                    {i.missing ? "未观测" : `${number(i.value)} ${i.unit ?? unit}`}
                  </strong>
                </button>
              </li>
            ))}
          </ol>
          {size < items.length && (
            <div
              className={
                "mt-2 flex items-center justify-end gap-2 " + secondary
              }
            >
              <span aria-live="polite">
                {start + 1}–{start + visible.length} / {items.length}
              </span>
              <button
                type="button"
                className={control}
                disabled={!start}
                onClick={() => setPage(start / size - 1)}
              >
                上一组
              </button>
              <button
                type="button"
                className={control}
                disabled={start + size >= items.length}
                onClick={() => setPage(start / size + 1)}
              >
                下一组
              </button>
            </div>
          )}
        </>
      ) : (
        selectable.length > 0 && (
          <label
            className={"mt-2 flex items-center justify-end gap-2 " + secondary}
          >
            选择数据点
            <select
              aria-label={title + "：选择数据点"}
              className="max-w-[65%] cursor-pointer rounded-lg bg-[var(--color-inset)] px-2 py-1.5"
              value={selected ?? ""}
              onChange={(e) => {
                if (e.target.value) onSelect?.(e.target.value);
              }}
            >
              <option value="" disabled>
                按标签选择
              </option>
              {selectable.map((i) => (
                <option key={i.key} value={i.key}>
                  {i.label} · {number(i.value)} {i.unit ?? unit}
                </option>
              ))}
            </select>
          </label>
        )
      )}
    </div>
  );
}
export type TrendMetric = {
  label: string;
  unit: string;
  total: number | null;
  points: TrendBucketPoint[];
  caption?: string;
};
function TrendTable({
  metric,
  selected,
  onSelect,
}: Pick<Common, "selected" | "onSelect"> & { metric: TrendMetric }) {
  const [sort, setSort] = useState<{
    key: "bucketAt" | "value";
    desc: boolean;
  }>({ key: "bucketAt", desc: false });
  const points = [...metric.points].sort((a, b) => {
    const x = a[sort.key],
      y = b[sort.key];
    if (x === y) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return (x < y ? -1 : 1) * (sort.desc ? -1 : 1);
  });
  return (
    <div className="max-h-72 overflow-auto">
      <table
        className="w-full text-left text-sm"
        aria-label={metric.label + "同值表"}
      >
        <thead className="sticky top-0 bg-[var(--color-inset)]">
          <tr>
            {(["bucketAt", "value"] as const).map((k) => (
              <th
                key={k}
                aria-sort={
                  sort.key === k
                    ? sort.desc
                      ? "descending"
                      : "ascending"
                    : "none"
                }
              >
                <button
                  type="button"
                  className={control}
                  onClick={() =>
                    setSort({
                      key: k,
                      desc: k === sort.key ? !sort.desc : k === "value",
                    })
                  }
                >
                  {k === "bucketAt"
                    ? "时间（UTC）"
                    : `${metric.label}（${metric.unit}）`}{" "}
                  {sort.key === k ? (sort.desc ? "↓" : "↑") : "↕"}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {points.map((p) => (
            <tr
              key={p.bucketAt}
              aria-current={selected === p.bucketAt}
              className="border-b border-[var(--color-border)] aria-[current=true]:bg-[var(--color-accent-soft)]"
            >
              <td className="py-2 pl-2">
                {onSelect && p.value !== null && p.canSelect !== false ? (
                  <button
                    type="button"
                    className="cursor-pointer underline underline-offset-4"
                    onClick={() => onSelect(p.bucketAt)}
                  >
                    {p.label}
                  </button>
                ) : (
                  p.label
                )}
                {p.isPartial ? " · 部分时段" : ""}
                {p.isAnomaly ? " · 异动" : ""}
              </td>
              <td className="px-2 text-right">{number(p.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function EditorialTrend({
  title,
  metrics,
  onSelect,
  selected,
  height = 266,
}: Common & { metrics: TrendMetric[] }) {
  const [index, setIndex] = useState(0),
    [table, setTable] = useState(false);
  const metric = metrics[index]!,
    id = useId(),
    single = metrics.length === 1;
  const accent = VIZ_THEME.series[[2, 0, 3, 1][index]!];
  const option = useMemo(
    () =>
      buildMonitorTrendOption({
        seriesName: metric.label,
        unitLabel: metric.unit,
        accentHex: accent,
        points: metric.points.map((p) => ({
          ...p,
          canSelect: !!onSelect && p.canSelect !== false,
        })),
        focusedBucketAt: selected,
      }),
    [metric, accent, onSelect, selected],
  );
  const hasData = metric.points.some((p) => p.value !== null);
  const notes = [
    metric.caption,
    metric.points.some((p) => p.isPartial) && "○ 部分时段",
    metric.points.some((p) => p.isAnomaly) && "◆ 异动",
    metric.points.some((p) => p.value === null) && "— 缺测",
  ]
    .filter(Boolean)
    .join("　");
  return (
    <section
      aria-label={title}
      data-chart="metric-trend"
      className={
        "min-w-0 tabular-nums " +
        (single
          ? ""
          : "overflow-hidden rounded-[var(--radius-panel)] bg-[var(--color-paper)] ring-1 ring-[var(--color-border-strong)]")
      }
    >
      {!single && (
        <div
          role="group"
          aria-label="切换趋势指标"
          style={{
            gridTemplateColumns: `repeat(${metrics.length},minmax(0,1fr))`,
          }}
          className="grid divide-x divide-[var(--color-border)] border-b border-[var(--color-border)]"
        >
          {metrics.map((m, i) => (
            <button
              key={m.label}
              type="button"
              aria-controls={id}
              aria-pressed={index === i}
              onClick={() => setIndex(i)}
              className="relative min-w-0 cursor-pointer bg-[var(--color-canvas)] px-2 py-3 text-left hover:bg-[var(--color-inset)] focus-visible:outline-offset-[-3px] aria-pressed:bg-[var(--color-paper)] motion-safe:transition-colors"
            >
              <small className={secondary}>{m.label}</small>
              <strong className="mt-1 block text-base font-semibold [overflow-wrap:anywhere] sm:text-xl">
                {number(m.total)}{" "}
                <small className="text-xs font-normal">{m.unit}</small>
              </strong>
              {index === i && (
                <i
                  aria-hidden="true"
                  className="absolute inset-x-0 bottom-0 h-0.5"
                  style={{ background: accent }}
                />
              )}
            </button>
          ))}
        </div>
      )}
      <div id={id} className={single ? "" : "p-3"}>
        <div className="flex flex-wrap items-center justify-between gap-1">
          <h3 className="text-sm font-medium">
            {metric.label} · {metric.unit}
          </h3>
          {!single && (
            <button
              type="button"
              className={control + " " + secondary}
              onClick={() => setTable(!table)}
            >
              {table ? "查看折线" : "查看明细表"}
            </button>
          )}
        </div>
        {notes && <p className={"mt-1 " + secondary}>{notes}</p>}
        {table ? (
          <TrendTable metric={metric} selected={selected} onSelect={onSelect} />
        ) : !hasData ? (
          <p className={"py-6 " + secondary}>所选窗口暂无此项测量。</p>
        ) : (
          <Suspense
            fallback={
              <div style={{ height }} aria-busy="true">
                正在载入折线…
              </div>
            }
          >
            <Canvas
              height={height}
              option={option}
              ariaLabel={`${metric.label}趋势折线图，合计 ${number(metric.total)} ${metric.unit}。${notes}`}
              onPointClick={(e) => {
                if (e.nodeId) onSelect?.(e.nodeId);
              }}
            />
          </Suspense>
        )}
      </div>
    </section>
  );
}
