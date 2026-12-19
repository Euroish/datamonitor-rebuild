interface MicroSparklineProps {
  values: readonly (number | null)[];
  width?: number;
  height?: number;
  tone?: "up" | "down" | "neutral" | "accent";
  ariaLabel?: string;
}

const STROKE_MAP = {
  up: "#0F766E",
  down: "#C85A32",
  neutral: "#686D83",
  accent: "#5946AE",
} as const;

/**
 * Stateless zero-Canvas SVG sparkline for virtualized 50–500 row Market Screeners
 * and Watchlists. Preserves unobserved `null` buckets as visual breaks rather than zeros.
 */
export function MicroSparkline({
  values,
  width = 86,
  height = 24,
  tone = "neutral",
  ariaLabel = "近期走势",
}: MicroSparklineProps) {
  const valid = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (valid.length === 0) {
    return (
      <span
        aria-label="暂无走势样本"
        className="inline-flex h-6 w-[86px] items-center justify-center text-[11px] text-[var(--color-ink-muted)]"
      >
        —
      </span>
    );
  }

  const min = Math.min(0, ...valid);
  const max = Math.max(1, ...valid);
  const span = Math.max(1, max - min);
  const padX = 3;
  const padY = 3;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;
  const denom = Math.max(1, values.length - 1);

  const xAt = (i: number) => padX + (i / denom) * innerW;
  const yAt = (v: number) => padY + innerH - ((v - min) / span) * innerH;

  const segments: string[] = [];
  let current: string[] = [];
  let lastValidPoint: { x: number; y: number } | null = null;

  values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) {
      if (current.length > 0) {
        segments.push(current.join(" "));
        current = [];
      }
      return;
    }
    const x = Number(xAt(i).toFixed(1));
    const y = Number(yAt(v).toFixed(1));
    current.push(`${current.length === 0 ? "M" : "L"}${x},${y}`);
    lastValidPoint = { x, y };
  });
  if (current.length > 0) segments.push(current.join(" "));

  const stroke = STROKE_MAP[tone];

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={ariaLabel}
      className="shrink-0 overflow-visible"
    >
      <line
        x1={padX}
        x2={width - padX}
        y1={height - padY}
        y2={height - padY}
        stroke="rgba(28, 25, 23, 0.08)"
        strokeWidth="1"
      />
      {segments.map((d, idx) => (
        <path
          key={idx}
          d={d}
          fill="none"
          stroke={stroke}
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
      {lastValidPoint ? (
        <circle
          cx={(lastValidPoint as { x: number; y: number }).x}
          cy={(lastValidPoint as { x: number; y: number }).y}
          r="2.3"
          fill={stroke}
        />
      ) : null}
    </svg>
  );
}
