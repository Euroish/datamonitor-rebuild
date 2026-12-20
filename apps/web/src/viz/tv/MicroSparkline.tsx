import { useId } from "react";

interface MicroSparklineProps {
  values: readonly (number | null)[];
  width?: number;
  height?: number;
  tone?: "up" | "down" | "neutral" | "accent";
  ariaLabel?: string;
}

const STROKE_MAP = {
  up: "#0D9488",
  down: "#DC4C3E",
  neutral: "#6C728D",
  accent: "#5B48C2",
} as const;

interface Pt {
  x: number;
  y: number;
}

function smoothPath(pts: Pt[]): string {
  const first = pts[0];
  if (!first) return "";
  if (pts.length === 1) return `M${first.x},${first.y}`;
  let d = `M${first.x},${first.y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const p3 = pts[Math.min(pts.length - 1, i + 2)]!;
    const cp1x = Number((p1.x + (p2.x - p0.x) / 6).toFixed(1));
    const cp1y = Number((p1.y + (p2.y - p0.y) / 6).toFixed(1));
    const cp2x = Number((p2.x - (p3.x - p1.x) / 6).toFixed(1));
    const cp2y = Number((p2.y - (p3.y - p1.y) / 6).toFixed(1));
    d += ` C${cp1x},${cp1y} ${cp2x},${cp2y} ${p2.x},${p2.y}`;
  }
  return d;
}

/**
 * Smooth Catmull-Rom cubic Bezier SVG sparkline with soft gradient fill and luminous terminal point.
 * Preserves unobserved `null` buckets as visual breaks rather than zeros.
 */
export function MicroSparkline({
  values,
  width = 88,
  height = 26,
  tone = "neutral",
  ariaLabel = "近期走势",
}: MicroSparklineProps) {
  const gradId = useId();
  const valid = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (valid.length === 0) {
    return (
      <span
        aria-label="暂无走势样本"
        className="inline-flex h-6 w-[88px] items-center justify-center text-[11px] text-[var(--color-ink-muted)]"
      >
        —
      </span>
    );
  }

  const min = Math.min(0, ...valid);
  const max = Math.max(1, ...valid);
  const span = Math.max(1, max - min);
  const padX = 4;
  const padY = 4;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;
  const denom = Math.max(1, values.length - 1);
  const baseY = height - padY;

  const xAt = (i: number) => Number((padX + (i / denom) * innerW).toFixed(1));
  const yAt = (v: number) => Number((padY + innerH - ((v - min) / span) * innerH).toFixed(1));

  const runs: Pt[][] = [];
  let cur: Pt[] = [];
  let lastPt: Pt | null = null;

  values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) {
      if (cur.length > 0) {
        runs.push(cur);
        cur = [];
      }
      return;
    }
    const p = { x: xAt(i), y: yAt(v) };
    cur.push(p);
    lastPt = p;
  });
  if (cur.length > 0) runs.push(cur);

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
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.28" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0.01" />
        </linearGradient>
      </defs>
      <line
        x1={padX}
        x2={width - padX}
        y1={baseY}
        y2={baseY}
        stroke="rgba(33, 34, 57, 0.07)"
        strokeWidth="1"
      />
      {runs.map((pts, idx) => {
        const lineD = smoothPath(pts);
        const areaD =
          pts.length >= 2
            ? `${lineD} L${pts[pts.length - 1]!.x},${baseY} L${pts[0]!.x},${baseY} Z`
            : null;
        return (
          <g key={idx}>
            {areaD ? <path d={areaD} fill={`url(#${gradId})`} /> : null}
            <path
              d={lineD}
              fill="none"
              stroke={stroke}
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        );
      })}
      {lastPt ? (
        <g>
          <circle cx={(lastPt as Pt).x} cy={(lastPt as Pt).y} r="4.6" fill={stroke} fillOpacity="0.18" />
          <circle cx={(lastPt as Pt).x} cy={(lastPt as Pt).y} r="2.4" fill={stroke} stroke="#fff" strokeWidth="1" />
        </g>
      ) : null}
    </svg>
  );
}
