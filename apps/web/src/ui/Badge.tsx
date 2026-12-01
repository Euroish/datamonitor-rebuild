import type { ReactNode } from "react";

type BadgeVariant = "neutral" | "outline" | "positive" | "caution" | "danger";

interface BadgeProps {
  variant?: BadgeVariant;
  children: ReactNode;
  className?: string;
}

const VARIANT_CLASS: Record<BadgeVariant, string> = {
  neutral: "border-transparent bg-[var(--color-surface-muted)] text-[var(--color-ink-secondary)]",
  outline: "border-[var(--color-border-strong)] bg-[var(--color-surface)] text-[var(--color-ink-secondary)]",
  positive: "border-transparent bg-[var(--color-positive-soft)] text-[var(--color-positive)]",
  caution: "border-transparent bg-[var(--color-caution-soft)] text-[var(--color-caution)]",
  danger: "border-transparent bg-[var(--color-danger-soft)] text-[var(--color-danger)]",
};

/**
 * Coss UI compact badge (5.5px radius, whisper-quiet hierarchy).
 */
export function Badge({ variant = "neutral", children, className = "" }: BadgeProps) {
  return (
    <span
      data-slot="badge"
      className={`inline-flex h-5 items-center gap-1 rounded-[5px] border px-1.5 text-[11px] font-medium leading-none whitespace-nowrap tabular-nums ${VARIANT_CLASS[variant]} ${className}`}
    >
      {children}
    </span>
  );
}
