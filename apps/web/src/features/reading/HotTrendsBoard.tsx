import { Flame, RefreshCw, Search, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { FEED_CHANNELS } from "@/app/AppContextSidebar";
import { LivePulseDot, MotionReveal, SlidingPillTabs } from "@/ui/MotionPrimitives";
import { SkeletonBlock } from "@/ui/Skeleton";
import { HotTrendsCompact } from "./HotTrendsCompact";
import { brandFor, parseHeatScore, rankBadgeClass } from "./hotTrendsMeta";
import { useTrendingBoards, type TrendingItem } from "./useTrendingBoards";

function TrendTitle({ item, className }: { item: TrendingItem; className: string }) {
  return /^https?:\/\//i.test(item.url) ? (
    <a href={item.url} target="_blank" rel="noreferrer" className={className}>{item.title}</a>
  ) : (
    <Link to={item.url} className={className}>{item.title}</Link>
  );
}

export function HotTrendsBoard({ variant = "full" }: { variant?: "compact" | "full" }) {
  const query = useTrendingBoards();
  const [selectedBoardId, setSelectedBoardId] = useState("all");
  const [filterText, setFilterText] = useState("");

  const boards = useMemo(
    () => (query.data?.boards ?? []).filter((b) => b.items.length > 0),
    [query.data],
  );

  const visibleBoards = useMemo(() => {
    const base = selectedBoardId === "all" ? boards : boards.filter((b) => b.id === selectedBoardId);
    const q = filterText.trim().toLowerCase();
    if (!q) return base;
    return base
      .map((b) => ({
        ...b,
        items: b.items.filter(
          (i) => i.title.toLowerCase().includes(q) || (i.tag ?? "").toLowerCase().includes(q),
        ),
      }))
      .filter((b) => b.items.length > 0);
  }, [boards, selectedBoardId, filterText]);

  if (variant === "compact") {
    return (
      <HotTrendsCompact
        boards={boards}
        selectedBoardId={selectedBoardId}
        onSelectBoard={setSelectedBoardId}
        isPending={query.isPending}
        isFetching={query.isFetching}
        onRefresh={() => void query.refetch()}
      />
    );
  }

  return (
    <div className="canvas-ambient flex h-full min-h-0 flex-col">
      <header className="surface-glass sticky top-0 z-10 shrink-0 border-b border-[var(--color-border)] px-4 py-3 shadow-[0_1px_0_rgba(255,255,255,0.85)] sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="flex items-center gap-2 text-[16px] font-bold tracking-[-0.02em] text-[var(--color-ink)]">
              <span className="inline-flex size-7 items-center justify-center rounded-[9px] bg-gradient-to-br from-[#fb923c] to-[#ea580c] text-white shadow-[0_4px_12px_-3px_rgba(234,88,12,0.5)]">
                <Flame className="size-4" />
              </span>
              全网多平台热搜
              <LivePulseDot tone="positive" />
            </h1>
            <nav aria-label="信息流频道" className="inline-flex items-center gap-0.5 rounded-[12px] bg-[var(--color-inset)]/90 p-1 text-[12px]">
              {FEED_CHANNELS.map((ch) => (
                <Link
                  key={ch.key}
                  to={ch.to}
                  className={`rounded-[9px] px-2.5 py-1 font-medium transition-all ${
                    ch.key === "trending"
                      ? "bg-[var(--color-paper)] text-[var(--color-primary)] shadow-[var(--shadow-pill-active)]"
                      : "text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
                  }`}
                >
                  {ch.label}
                </Link>
              ))}
            </nav>
          </div>
          <div className="flex items-center gap-2">
            <label className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2.5 size-3.5 text-[var(--color-ink-muted)]" />
              <input
                type="search"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder="筛选热搜关键词…"
                className="h-8.5 w-48 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-paper)] pl-8 pr-3 text-[12px] shadow-[var(--shadow-xs)] outline-none transition-all focus:border-[var(--color-primary)] focus:shadow-[0_0_0_3px_rgba(91,72,194,0.12)] sm:w-56"
              />
            </label>
            <button
              type="button"
              onClick={() => void query.refetch()}
              className="tactile-press inline-flex h-8.5 cursor-pointer items-center gap-1.5 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-paper)] px-3 text-[12px] font-medium text-[var(--color-ink-secondary)] shadow-[var(--shadow-xs)] hover:border-[var(--color-accent)]/35 hover:text-[var(--color-ink)]"
            >
              <RefreshCw className={`size-3.5 ${query.isFetching ? "animate-spin" : ""}`} />刷新
            </button>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <SlidingPillTabs
            groupId="hot-trends-board-filter"
            size="xs"
            ariaLabel="按平台筛选热榜"
            value={selectedBoardId}
            onChange={setSelectedBoardId}
            options={[
              { value: "all", label: `全部平台 (${boards.length})` },
              ...boards.map((b) => {
                const br = brandFor(b.id, b.platform);
                return {
                  value: b.id,
                  label: (
                    <span className="inline-flex items-center gap-1.5">
                      <span className="inline-block size-2 rounded-full" style={{ backgroundColor: br.accent }} />
                      <span>{b.platform}</span>
                    </span>
                  ),
                };
              }),
            ]}
          />
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
        {query.isPending ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="surface-card space-y-3 p-4">
                <SkeletonBlock className="h-6 w-36" />
                {Array.from({ length: 6 }).map((__, j) => <SkeletonBlock key={j} className="h-9 w-full" />)}
              </div>
            ))}
          </div>
        ) : visibleBoards.length === 0 ? (
          <div className="surface-card mx-auto max-w-md p-10 text-center text-[13px] text-[var(--color-ink-muted)]">
            {filterText ? `没有匹配 “${filterText}” 的热搜条目。` : "暂无可用热搜榜单，请稍后刷新。"}
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {visibleBoards.map((board, bIdx) => {
              const brand = brandFor(board.id, board.platform);
              const maxHeat = Math.max(1, ...board.items.map((it) => parseHeatScore(it.heat)));
              return (
                <MotionReveal key={board.id} index={bIdx}>
                  <section className="surface-card-interactive flex h-full flex-col overflow-hidden">
                    <div aria-hidden="true" className="h-1 w-full" style={{ background: brand.barGradient }} />
                    <div className="flex items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] px-4 py-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-[10px] text-[11px] font-bold tracking-tight" style={{ backgroundColor: brand.softBg, color: brand.accent }}>
                          {brand.short}
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <h2 className="truncate text-[14.5px] font-bold tracking-[-0.015em] text-[var(--color-ink)]">{board.platform}</h2>
                            <span className="rounded-full bg-[var(--color-inset)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--color-ink-secondary)]">{board.title}</span>
                          </div>
                          {board.subtitle ? <p className="truncate text-[11.5px] text-[var(--color-ink-muted)]">{board.subtitle}</p> : null}
                        </div>
                      </div>
                      <span className="shrink-0 rounded-full bg-[var(--color-canvas)] px-2.5 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--color-ink-secondary)] shadow-[var(--shadow-xs)]">{board.items.length} 条</span>
                    </div>
                    <ol className="divide-y divide-[var(--color-border-subtle)]/80 px-2.5 py-1.5">
                      {board.items.slice(0, 15).map((item, idx) => {
                        const rank = item.rank || idx + 1;
                        const heatRatio = Math.max(10, Math.min(100, Math.round((parseHeatScore(item.heat) / maxHeat) * 100)));
                        return (
                          <li key={item.id} className="group flex items-start gap-2.5 rounded-[10px] px-2 py-2 transition-colors hover:bg-[var(--color-canvas)]/90">
                            <span className={`mt-0.5 flex size-5.5 shrink-0 items-center justify-center rounded-[7px] text-[11px] font-bold tabular-nums ${rankBadgeClass(rank)}`}>{rank}</span>
                            <div className="min-w-0 flex-1">
                              <TrendTitle item={item} className="line-clamp-2 text-[12.5px] leading-snug font-medium text-[var(--color-ink)] transition-colors group-hover:text-[var(--color-primary)]" />
                              <div className="mt-1.5 flex items-center gap-2 text-[11px] text-[var(--color-ink-muted)]">
                                <span className="h-1 w-14 shrink-0 overflow-hidden rounded-full bg-[var(--color-inset)]">
                                  <span className="block h-full rounded-full" style={{ width: `${heatRatio}%`, background: brand.barGradient }} />
                                </span>
                                {item.heatLabel ? <span className="font-medium tabular-nums">{item.heatLabel}</span> : null}
                                {item.commentCount != null && item.commentCount > 0 ? <span className="tabular-nums">{item.commentCount.toLocaleString("zh-CN")} 评论</span> : null}
                                {item.tag ? <span className="rounded-md bg-[var(--color-inset)] px-1.5 py-0.2 text-[10px] font-medium text-[var(--color-ink-secondary)]">{item.tag}</span> : null}
                              </div>
                            </div>
                            <Link to={`/explore?q=${encodeURIComponent(item.title.slice(0, 60))}`} title="带入研究工作台深挖" className="mt-0.5 inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[var(--color-accent-soft)]/70 px-2 py-0.5 text-[11px] font-semibold text-[var(--color-accent-ink)] opacity-75 transition-all group-hover:bg-[var(--color-primary)] group-hover:text-white group-hover:opacity-100">
                              <Sparkles className="size-3" />深挖
                            </Link>
                          </li>
                        );
                      })}
                    </ol>
                  </section>
                </MotionReveal>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
