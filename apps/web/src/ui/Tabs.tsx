import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import type { ReactNode } from "react";

interface TabOption<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
}

interface CossTabsProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: readonly TabOption<T>[];
  variant?: "pill" | "underline";
  ariaLabel: string;
}

/**
 * Authentic Coss UI Tabs built directly on `@base-ui/react/tabs`.
 * Zero external animation library needed: Base UI computes indicator bounds natively.
 */
export function CossTabs<T extends string>({
  value,
  onChange,
  options,
  variant = "pill",
  ariaLabel,
}: CossTabsProps<T>) {
  return (
    <BaseTabs.Root
      value={value}
      onValueChange={(next) => {
        if (typeof next === "string") onChange(next as T);
      }}
      data-slot="coss-tabs"
    >
      <BaseTabs.List
        aria-label={ariaLabel}
        className={
          variant === "pill"
            ? "relative z-0 inline-flex items-center gap-0.5 rounded-[var(--radius-control)] bg-[var(--color-surface-muted)] p-0.5"
            : "relative z-0 inline-flex items-center gap-4 border-b border-[var(--color-border)]"
        }
      >
        {options.map((opt) => (
          <BaseTabs.Tab
            key={opt.value}
            value={opt.value}
            className={
              variant === "pill"
                ? "relative z-10 inline-flex h-6.5 cursor-pointer items-center gap-1.5 rounded-[6px] px-2.5 text-[12.5px] font-medium whitespace-nowrap text-[var(--color-ink-muted)] transition-colors select-none hover:text-[var(--color-ink)] data-[active]:text-[var(--color-ink)]"
                : "relative z-10 inline-flex h-9 cursor-pointer items-center gap-1.5 text-[13px] font-medium whitespace-nowrap text-[var(--color-ink-muted)] transition-colors select-none hover:text-[var(--color-ink)] data-[active]:text-[var(--color-ink)]"
            }
          >
            {opt.icon}
            {opt.label}
          </BaseTabs.Tab>
        ))}
        <BaseTabs.Indicator
          className={
            variant === "pill"
              ? "pointer-events-none absolute top-0.5 left-0 z-0 h-[calc(100%-4px)] w-[var(--active-tab-width)] translate-x-[var(--active-tab-left)] rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] shadow-[var(--shadow-xs)] transition-all duration-200 ease-out"
              : "pointer-events-none absolute bottom-[-1px] left-0 z-10 h-[2px] w-[var(--active-tab-width)] translate-x-[var(--active-tab-left)] rounded-full bg-[var(--color-ink)] transition-all duration-200 ease-out"
          }
        />
      </BaseTabs.List>
    </BaseTabs.Root>
  );
}
