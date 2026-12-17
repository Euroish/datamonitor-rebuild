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
 * Warm editorial Tabs built directly on `@base-ui/react/tabs`.
 * Native Base UI indicator motion with zero external motion bundle cost.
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
            ? "relative z-0 inline-flex items-center gap-0.5 rounded-[10px] bg-[var(--color-inset)] p-0.5"
            : "relative z-0 inline-flex items-center gap-5"
        }
      >
        {options.map((opt) => (
          <BaseTabs.Tab
            key={opt.value}
            value={opt.value}
            className={
              variant === "pill"
                ? "relative z-10 inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[8px] px-2.5 text-[12.5px] font-medium whitespace-nowrap text-[var(--color-ink-secondary)] transition-colors outline-none hover:text-[var(--color-ink)] data-[active]:text-[var(--color-ink)]"
                : "relative z-10 inline-flex h-10 cursor-pointer items-center gap-1.5 px-0.5 text-[13px] font-medium whitespace-nowrap text-[var(--color-ink-muted)] transition-colors outline-none hover:text-[var(--color-ink)] data-[active]:text-[var(--color-ink)]"
            }
          >
            {opt.icon}
            <span>{opt.label}</span>
          </BaseTabs.Tab>
        ))}

        <BaseTabs.Indicator
          className={
            variant === "pill"
              ? "pointer-events-none absolute top-0.5 left-0 z-0 h-[calc(100%-4px)] w-[var(--active-tab-width)] translate-x-[var(--active-tab-left)] rounded-[8px] bg-[var(--color-surface)] shadow-[var(--shadow-tile)] transition-[transform,width] duration-200 ease-[var(--sift-ease-out)]"
              : "pointer-events-none absolute bottom-0 left-0 z-0 h-[2px] w-[var(--active-tab-width)] translate-x-[var(--active-tab-left)] rounded-full bg-[var(--color-ink)] transition-[transform,width] duration-200 ease-[var(--sift-ease-out)]"
          }
        />
      </BaseTabs.List>
    </BaseTabs.Root>
  );
}
