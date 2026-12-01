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
    "border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-primary-foreground)] shadow-[var(--shadow-xs)] [box-shadow:inset_0_1px_0_rgba(255,255,255,0.16),0_1px_2px_rgba(0,0,0,0.14)] hover:bg-[var(--color-primary-hover)]",
  outline:
    "border-[var(--color-border-strong)] bg-[var(--color-surface)] text-[var(--color-ink)] shadow-[var(--shadow-xs)] hover:bg-[var(--color-canvas)]",
  secondary:
    "border-transparent bg-[var(--color-surface-muted)] text-[var(--color-ink)] hover:bg-[var(--color-surface-hover)]",
  ghost:
    "border-transparent bg-transparent text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface-muted)] hover:text-[var(--color-ink)]",
};

const SIZE_CLASS: Record<ButtonSize, string> = {
  xs: "h-6.5 px-2 text-[12px] gap-1 rounded-[6px]",
  sm: "h-7.5 px-2.5 text-[13px] gap-1.5 rounded-[var(--radius-control)]",
  default: "h-8.5 px-3 text-[13px] gap-1.5 rounded-[var(--radius-control)]",
  "icon-sm": "size-7.5 rounded-[var(--radius-control)]",
};

/**
 * Authentic Coss UI / Base UI Button primitive.
 * Uses `@base-ui/react/use-render` + `mergeProps` with refined achromatic elevation.
 */
export function Button({
  variant = "outline",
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
    ? "border-[var(--color-border-strong)] bg-[var(--color-surface-active)] text-[var(--color-ink)]"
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
