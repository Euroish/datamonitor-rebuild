interface SparklineProps {
  values: ReadonlyArray<number | null>;
  width?: number;
  height?: number;
  ariaLabel?: string;
}

/**
 * Native SVG sparkline (0 KB chart library cost).
 * Breaks cleanly across null missing values and aligns nicely with tabular figures.
 */
export function Sparkline({
  values,
  width = 68,
  height = 22,
  ariaLabel = "热度趋势微图",
}: SparklineProps) {
  const valid = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (valid.length < 2) {
    return (
      <span
        aria-label={ariaLabel}
        className="inline-block text-[11px] text-[var(--color-ink-muted)] tabular-nums"
      >
        —
      </span>
    );
  }

  const min = Math.min(...valid);
  const max = Math.max(...valid);
  const span = max - min || 1;
  const padY = 3;
  const stepX = width / Math.max(1, values.length - 1);

  const segments: string[] = [];
  let current: string[] = [];

  values.forEach((val, idx) => {
    if (val === null || !Number.isFinite(val)) {
      if (current.length > 0) {
        segments.push(current.join(" "));
        current = [];
      }
      return;
    }
    const x = Number((idx * stepX).toFixed(1));
    const y = Number((height - padY - ((val - min) / span) * (height - padY * 2)).toFixed(1));
    current.push(`${current.length === 0 ? "M" : "L"}${x},${y}`);
  });
  if (current.length > 0) segments.push(current.join(" "));

  const lastIdx = values.reduce<number>((acc, val, i) => (val !== null ? i : acc), -1);
  const lastVal = lastIdx >= 0 ? values[lastIdx] : null;
  const lastX = lastIdx >= 0 ? Number((lastIdx * stepX).toFixed(1)) : 0;
  const lastY =
    typeof lastVal === "number"
      ? Number((height - padY - ((lastVal - min) / span) * (height - padY * 2)).toFixed(1))
      : 0;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={ariaLabel}
      data-slot="sparkline"
      className="shrink-0 overflow-visible"
    >
      {segments.map((d, i) => (
        <path
          key={i}
          d={d}
          fill="none"
          stroke="var(--color-ink-muted)"
          strokeWidth={1.4}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
      {lastIdx >= 0 ? (
        <circle cx={lastX} cy={lastY} r={1.9} fill="var(--color-ink-secondary)" />
      ) : null}
    </svg>
  );
}
