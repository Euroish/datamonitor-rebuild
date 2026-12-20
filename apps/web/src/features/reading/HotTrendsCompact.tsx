import { ArrowUpRight, Flame, RefreshCw, Sparkles } from "lucide-react";
import { Link } from "react-router";
import { LivePulseDot, MotionReveal, SlidingPillTabs } from "@/ui/MotionPrimitives";
import { SkeletonBlock } from "@/ui/Skeleton";
import { brandFor, parseHeatScore, rankBadgeClass } from "./hotTrendsMeta";
import type { TrendingItem } from "./useTrendingBoards";

interface BoardLite {
  id: string;
  platform: string;
  title: string;
  items: TrendingItem[];
}

function TrendTitle({ item, className }: { item: TrendingItem; className: string }) {
  return /^https?:\/\//i.test(item.url) ? (
    <a href={item.url} target="_blank" rel="noreferrer" className={className}>{item.title}</a>
  ) : (
    <Link to={item.url} className={className}>{item.title}</Link>
  );
}

export function HotTrendsCompact({
  boards,
  selectedBoardId,
  onSelectBoard,
  isPending,
  isFetching,
  onRefresh,
}: {
  boards: BoardLite[];
  selectedBoardId: string;
  onSelectBoard: (id: string) => void;
  isPending: boolean;
  isFetching: boolean;
  onRefresh: () => void;
}) {
  const active = selectedBoardId === "all" ? boards[0] : boards.find((b) => b.id === selectedBoardId) ?? boards[0];
  const items = active?.items.slice(0, 6) ?? [];
  if (!isPending && boards.length === 0) return null;
  const activeBrand = active ? brandFor(active.id, active.platform) : brandFor("hn", "HN");
  const maxHeat = Math.max(1, ...items.map((it) => parseHeatScore(it.heat)));

  return (
    <MotionReveal>
      <section aria-label="全网多平台热搜" className="surface-card overflow-hidden p-4">
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--color-border-subtle)] pb-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center gap-2 text-[14px] font-semibold text-[var(--color-ink)]">
              <span className="inline-flex size-6 items-center justify-center rounded-[8px] bg-gradient-to-br from-[#fb923c] to-[#ea580c] text-white shadow-[0_3px_10px_-3px_rgba(234,88,12,0.5)]">
                <Flame className="size-3.5" />
              </span>
              全网实时热搜
              <LivePulseDot tone="positive" />
            </span>
            {boards.length > 0 ? (
              <SlidingPillTabs
                groupId="discover-hot-platform"
                size="xs"
                ariaLabel="选择热搜平台"
                value={active?.id ?? boards[0]?.id ?? ""}
                onChange={onSelectBoard}
                options={boards.slice(0, 6).map((b) => {
                  const br = brandFor(b.id, b.platform);
                  return {
                    value: b.id,
                    label: (
                      <span className="inline-flex items-center gap-1.5">
                        <span className="inline-block size-1.5 rounded-full" style={{ backgroundColor: br.accent }} />
                        <span>{b.platform}</span>
                      </span>
                    ),
                  };
                })}
              />
            ) : null}
          </div>
          <div className="flex items-center gap-2 text-[12px]">
            <button
              type="button"
              onClick={onRefresh}
              aria-label="刷新热搜"
              className="tactile-press cursor-pointer rounded-[8px] p-1.5 text-[var(--color-ink-muted)] hover:bg-[var(--color-inset)] hover:text-[var(--color-ink)]"
            >
              <RefreshCw className={`size-3.5 ${isFetching ? "animate-spin" : ""}`} />
            </button>
            <Link
              to="/feed?mode=trending"
              className="inline-flex items-center gap-0.5 rounded-full bg-[var(--color-accent-soft)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--color-accent-ink)] transition-colors hover:bg-[var(--color-accent)] hover:text-white"
            >
              全部 {boards.length} 平台 <ArrowUpRight className="size-3.5" />
            </Link>
          </div>
        </div>

        {isPending ? (
          <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }).map((_, i) => <SkeletonBlock key={i} className="h-[72px]" />)}
          </div>
        ) : (
          <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((item, idx) => {
              const ratio = Math.max(12, Math.min(100, Math.round((parseHeatScore(item.heat) / maxHeat) * 100)));
              return (
                <div
                  key={item.id}
                  className="group relative flex flex-col justify-between overflow-hidden rounded-[13px] border border-[var(--color-border)] bg-[var(--color-canvas)]/70 p-3 transition-all duration-200 hover:-translate-y-0.5 hover:border-[var(--color-accent)]/35 hover:bg-white hover:shadow-[var(--shadow-card-hover)]"
                >
                  <div className="flex items-start gap-2.5">
                    <span className={`mt-0.5 flex size-5.5 shrink-0 items-center justify-center rounded-[7px] text-[11px] font-bold tabular-nums ${rankBadgeClass(item.rank || idx + 1)}`}>
                      {item.rank || idx + 1}
                    </span>
                    <TrendTitle item={item} className="line-clamp-2 min-w-0 flex-1 text-[12.5px] leading-snug font-medium text-[var(--color-ink)] group-hover:text-[var(--color-primary)]" />
                  </div>
                  <div className="mt-2.5 space-y-1.5">
                    <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--color-inset)]">
                      <div className="h-full rounded-full transition-all duration-500" style={{ width: `${ratio}%`, background: activeBrand.barGradient }} />
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--color-ink-muted)]">
                      <span className="truncate font-medium tabular-nums">{item.heatLabel ?? item.tag ?? active?.title ?? "热议"}</span>
                      <Link
                        to={`/explore?q=${encodeURIComponent(item.title.slice(0, 60))}`}
                        className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[var(--color-accent-soft)]/80 px-2 py-0.5 text-[10.5px] font-semibold text-[var(--color-accent-ink)] opacity-85 transition-all group-hover:bg-[var(--color-primary)] group-hover:text-white group-hover:opacity-100"
                      >
                        <Sparkles className="size-2.5" />深挖
                      </Link>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </MotionReveal>
  );
}
