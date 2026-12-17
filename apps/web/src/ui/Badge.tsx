import type { ReactNode } from "react";

type BadgeVariant = "neutral" | "outline" | "accent" | "positive" | "caution" | "danger";

interface BadgeProps {
  variant?: BadgeVariant;
  children: ReactNode;
  className?: string;
}

const VARIANT_CLASS: Record<BadgeVariant, string> = {
  neutral: "border-transparent bg-[var(--color-inset)] text-[var(--color-ink-secondary)]",
  outline: "border-[var(--color-border)] bg-[var(--color-paper)] text-[var(--color-ink-secondary)]",
  accent: "border-transparent bg-[var(--color-accent-soft)] text-[var(--color-accent)]",
  positive: "border-transparent bg-[var(--color-positive-soft)] text-[var(--color-positive)]",
  caution: "border-transparent bg-[var(--color-caution-soft)] text-[var(--color-caution)]",
  danger: "border-transparent bg-[var(--color-danger-soft)] text-[var(--color-danger)]",
};

/**
 * Whisper-quiet warm editorial pill badge (soft tonal separation, zero harsh borders).
 */
export function Badge({ variant = "neutral", children, className = "" }: BadgeProps) {
  return (
    <span
      data-slot="badge"
      className={`inline-flex h-5.5 items-center gap-1 rounded-full border px-2 text-[11px] font-medium leading-none whitespace-nowrap tabular-nums ${VARIANT_CLASS[variant]} ${className}`}
    >
      {children}
    </span>
  );
}
