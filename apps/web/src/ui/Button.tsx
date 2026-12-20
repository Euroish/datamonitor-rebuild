import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import type { ReactNode } from "react";

type ButtonVariant = "primary" | "outline" | "secondary" | "ghost";
type ButtonSize = "xs" | "sm" | "default" | "icon-sm";

interface ButtonProps extends useRender.ComponentProps<"button"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  active?: boolean;
  icon?: ReactNode;
}

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary:
    "border-transparent bg-gradient-to-b from-[#6955d1] to-[#523fb6] text-[var(--color-primary-foreground)] shadow-[var(--shadow-primary-btn)] hover:from-[#5e4ac7] hover:to-[#4735a3] hover:-translate-y-[0.5px]",
  outline:
    "border-[var(--color-border-strong)] bg-[var(--color-surface)] text-[var(--color-ink)] shadow-[var(--shadow-xs)] hover:border-[var(--color-accent)]/30 hover:bg-white hover:shadow-[var(--shadow-tile)]",
  secondary:
    "border-transparent bg-[var(--color-inset)] text-[var(--color-ink)] shadow-[inset_0_1px_0_rgba(255,255,255,0.65)] hover:bg-[var(--color-surface-hover)]",
  ghost:
    "border-transparent bg-transparent text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface-muted)] hover:text-[var(--color-ink)]",
};

const SIZE_CLASS: Record<ButtonSize, string> = {
  xs: "h-6.5 px-2.5 text-[12px] gap-1 rounded-[7px]",
  sm: "h-7.5 px-2.5 text-[13px] gap-1.5 rounded-[var(--radius-control)]",
  default: "h-8.5 px-3.5 text-[13px] gap-1.5 rounded-[var(--radius-control)]",
  "icon-sm": "size-7.5 rounded-[var(--radius-control)]",
};

/**
 * Soft editorial Coss/Base UI Button primitive.
 * Uses `@base-ui/react/use-render` + `mergeProps` with tonal elevation instead of stiff wireframe borders.
 */
export function Button({
  variant = "secondary",
  size = "default",
  active = false,
  icon,
  className = "",
  render,
  children,
  type = "button",
  ...rest
}: ButtonProps) {
  const visualClass = active
    ? "border-transparent bg-[var(--color-inset)] text-[var(--color-ink)] shadow-[var(--shadow-xs)]"
    : VARIANT_CLASS[variant];

  const defaultProps: useRender.ElementProps<"button"> = {
    type: render ? undefined : type,
    className: `tactile-press relative inline-flex shrink-0 cursor-pointer items-center justify-center border font-medium whitespace-nowrap select-none outline-none disabled:pointer-events-none disabled:opacity-50 ${SIZE_CLASS[size]} ${visualClass} ${className}`,
    children: (
      <>
        {icon ? <span className="inline-flex shrink-0 items-center opacity-80">{icon}</span> : null}
        {children}
      </>
    ),
  };

  return useRender({
    defaultTagName: "button",
    render,
    props: mergeProps<"button">(defaultProps, rest),
  });
}
