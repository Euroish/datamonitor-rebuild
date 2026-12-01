interface SparklineProps {
  values: ReadonlyArray<number | null>;
  width?: number;
  height?: number;
  accent?: boolean;
  ariaLabel?: string;
}

/**
 * Native SVG sparkline (0 KB chart library cost).
 * Breaks cleanly across null missing values and harmonizes with warm editorial ink.
 */
export function Sparkline({
  values,
  width = 52,
  height = 16,
  accent = false,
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
  const padY = 2.5;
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
    const norm = (val - min) / span;
    const y = Number((height - padY - norm * (height - padY * 2)).toFixed(1));
    current.push(`${current.length === 0 ? "M" : "L"}${x} ${y}`);
  });

  if (current.length > 0) segments.push(current.join(" "));

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={ariaLabel}
      className="inline-block shrink-0 align-middle"
    >
      {segments.map((d, idx) => (
        <path
          key={idx}
          d={d}
          fill="none"
          stroke={accent ? "var(--color-accent)" : "var(--color-ink-muted)"}
          strokeWidth={1.45}
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity={accent ? 0.9 : 0.72}
        />
      ))}
    </svg>
  );
}
