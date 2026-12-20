import * as m from "motion/react-m";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { EASE_EDITORIAL, SPRING_SNAPPY } from "./MotionShell";

interface PillTabOption<T extends string> {
  value: T;
  label: ReactNode;
  badge?: ReactNode;
  title?: string;
}

/**
 * Dimensional segmented pill tabs with shared-layout spring indicator.
 */
export function SlidingPillTabs<T extends string>({
  groupId,
  value,
  options,
  onChange,
  size = "sm",
  className = "",
  ariaLabel,
}: {
  groupId: string;
  value: T;
  options: readonly PillTabOption<T>[];
  onChange: (next: T) => void;
  size?: "xs" | "sm";
  className?: string;
  ariaLabel?: string;
}) {
  const pad = size === "xs" ? "px-2.5 py-1 text-[11.5px]" : "px-3 py-1.5 text-[12px]";
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`inline-flex items-center gap-0.5 rounded-[12px] bg-[var(--color-inset)]/90 p-1 shadow-[inset_0_1px_2px_rgba(27,29,54,0.06)] ${className}`}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            title={opt.title}
            onClick={() => onChange(opt.value)}
            className={`tactile-press relative inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-[9px] font-medium whitespace-nowrap transition-colors ${pad} ${
              active
                ? "text-[var(--color-ink)]"
                : "text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
            }`}
          >
            {active ? (
              <m.span
                layoutId={groupId}
                transition={SPRING_SNAPPY}
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 rounded-[9px] bg-[var(--color-paper)] shadow-[var(--shadow-pill-active)]"
              />
            ) : null}
            <span className="relative z-10 inline-flex items-center gap-1.5">
              {opt.label}
              {opt.badge}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * Staggered soft fade-lift reveal for cards and metric panels.
 */
export function MotionReveal({
  children,
  index = 0,
  className = "",
}: {
  children: ReactNode;
  index?: number;
  className?: string;
}) {
  return (
    <m.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{
        duration: 0.32,
        ease: EASE_EDITORIAL,
        delay: Math.min(index * 0.035, 0.24),
      }}
      className={className}
    >
      {children}
    </m.div>
  );
}

/**
 * Smooth tabular-nums counter that eases from previous value to next value.
 */
export function AnimatedNumber({
  value,
  format = (n: number) => Math.round(n).toLocaleString("zh-CN"),
  className = "",
}: {
  value: number;
  format?: (n: number) => string;
  className?: string;
}) {
  const [display, setDisplay] = useState(value);
  const fromRef = useRef(value);

  useEffect(() => {
    const start = fromRef.current;
    const end = Number.isFinite(value) ? value : 0;
    if (start === end) return;
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      fromRef.current = end;
      setDisplay(end);
      return;
    }
    const duration = 420;
    const t0 = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      const cur = start + (end - start) * eased;
      setDisplay(cur);
      if (p < 1) {
        raf = requestAnimationFrame(tick);
      } else {
        fromRef.current = end;
      }
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      fromRef.current = end;
    };
  }, [value]);

  return <span className={`tabular-nums ${className}`}>{format(display)}</span>;
}

/**
 * Subtle breathing live indicator dot for active monitors, running jobs, and realtime boards.
 */
export function LivePulseDot({
  tone = "positive",
  className = "",
}: {
  tone?: "positive" | "accent" | "caution";
  className?: string;
}) {
  const color =
    tone === "accent"
      ? "bg-[var(--color-accent)]"
      : tone === "caution"
        ? "bg-[var(--color-caution)]"
        : "bg-[var(--color-positive)]";
  return (
    <span className={`relative inline-flex size-2 shrink-0 items-center justify-center ${className}`}>
      <span className={`live-pulse-ring absolute inline-flex size-full rounded-full ${color} opacity-55`} />
      <span className={`relative inline-flex size-2 rounded-full ${color}`} />
    </span>
  );
}
