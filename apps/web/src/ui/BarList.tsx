import type { ReactNode } from "react";

export interface BarListItem {
  key: string;
  label: string;
  secondary?: string;
  icon?: ReactNode;
  value: number;
  sharePct: number;
}

interface BarListProps {
  items: readonly BarListItem[];
  accentColor?: "blue" | "violet" | "teal" | "amber";
  focusedKey?: string | null;
  onSelect: (key: string) => void;
}

const FILL_BG = {
  blue: {
    base: "bg-[#2557D6]/[0.075] group-hover:bg-[#2557D6]/[0.12]",
    active: "bg-[#2557D6]/[0.15]",
  },
  violet: {
    base: "bg-[#6D4AFF]/[0.075] group-hover:bg-[#6D4AFF]/[0.12]",
    active: "bg-[#6D4AFF]/[0.15]",
  },
  teal: {
    base: "bg-[#0F766E]/[0.08] group-hover:bg-[#0F766E]/[0.125]",
    active: "bg-[#0F766E]/[0.16]",
  },
  amber: {
    base: "bg-[#C85A32]/[0.09] group-hover:bg-[#C85A32]/[0.14]",
    active: "bg-[#C85A32]/[0.19]",
  },
} as const;

/**
 * Dub.co signature BarList harmonized with warm editorial paper surfaces.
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
    <div className="space-y-1.5" data-slot="dub-bar-list">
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
            className={`group relative flex h-9.5 w-full cursor-pointer items-center justify-between gap-3 overflow-hidden rounded-[9px] px-3 text-left transition-all ${
              isActive
                ? "ring-1 ring-inset ring-[#1C1917]/18"
                : "hover:bg-[#1C1917]/[0.02]"
            } ${isDimmed ? "opacity-45 hover:opacity-85" : "opacity-100"}`}
          >
            <span
              aria-hidden="true"
              style={{ width: `${widthPct}%` }}
              className={`pointer-events-none absolute inset-y-0 left-0 rounded-[9px] transition-all duration-300 ease-out ${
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
