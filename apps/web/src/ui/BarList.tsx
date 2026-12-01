import type { ReactNode } from "react";

interface BarListItem {
  key: string;
  label: string;
  secondary?: string;
  icon?: ReactNode;
  value: number;
  sharePct: number;
}

interface BarListProps {
  items: readonly BarListItem[];
  accentColor?: "blue" | "violet" | "teal";
  focusedKey?: string | null;
  onSelect: (key: string) => void;
}

const FILL_BG = {
  blue: {
    base: "bg-blue-600/[0.08] group-hover:bg-blue-600/[0.12]",
    active: "bg-blue-600/[0.15]",
  },
  violet: {
    base: "bg-violet-600/[0.08] group-hover:bg-violet-600/[0.12]",
    active: "bg-violet-600/[0.15]",
  },
  teal: {
    base: "bg-teal-600/[0.08] group-hover:bg-teal-600/[0.12]",
    active: "bg-teal-600/[0.15]",
  },
} as const;

/**
 * Dub.co signature BarList component.
 * Clean proportional bar fill behind crisp left icon/title and right-aligned tabular count.
 */
export function BarList({
  items,
  accentColor = "blue",
  focusedKey = null,
  onSelect,
}: BarListProps) {
  const maxVal = Math.max(...items.map((i) => i.value), 1);
  const fillPalette = FILL_BG[accentColor];

  return (
    <div className="space-y-1" data-slot="dub-bar-list">
      {items.map((item) => {
        const isActive = focusedKey === item.key;
        const isDimmed = Boolean(focusedKey && !isActive);
        const widthPct = Math.max(4, Math.round((item.value / maxVal) * 100));

        return (
          <button
            key={item.key}
            type="button"
            onClick={() => onSelect(item.key)}
            aria-pressed={isActive}
            className={`group relative flex h-9 w-full cursor-pointer items-center justify-between gap-3 overflow-hidden rounded-[7px] px-2.5 text-left transition-all ${
              isActive
                ? "ring-1 ring-inset ring-neutral-900/20"
                : "hover:bg-neutral-950/[0.02]"
            } ${isDimmed ? "opacity-45 hover:opacity-85" : "opacity-100"}`}
          >
            <span
              aria-hidden="true"
              style={{ width: `${widthPct}%` }}
              className={`pointer-events-none absolute inset-y-0 left-0 rounded-[7px] transition-all duration-300 ease-out ${
                isActive ? fillPalette.active : fillPalette.base
              }`}
            />

            <span className="relative z-10 flex min-w-0 items-center gap-2">
              {item.icon ? (
                <span className="inline-flex shrink-0 items-center justify-center text-[var(--color-ink-secondary)]">
                  {item.icon}
                </span>
              ) : null}
              <span className="truncate text-[13px] font-medium text-[var(--color-ink)]">
                {item.label}
              </span>
              {item.secondary ? (
                <span className="hidden truncate text-[12px] text-[var(--color-ink-muted)] sm:inline">
                  {item.secondary}
                </span>
              ) : null}
            </span>

            <span className="relative z-10 flex shrink-0 items-baseline gap-2.5 tabular-nums">
              <span className="text-[13px] font-semibold text-[var(--color-ink)]">
                {item.value.toLocaleString("zh-CN")}
              </span>
              <span className="w-10 text-right text-[12px] text-[var(--color-ink-muted)]">
                {item.sharePct.toFixed(1)}%
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
