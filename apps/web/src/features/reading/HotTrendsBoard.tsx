import { ArrowUpRight, Flame, RefreshCw, Search, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { FEED_CHANNELS } from "@/app/AppContextSidebar";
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
    const active = selectedBoardId === "all" ? boards[0] : boards.find((b) => b.id === selectedBoardId) ?? boards[0];
    const items = active?.items.slice(0, 6) ?? [];
    if (!query.isPending && boards.length === 0) return null;

    return (
      <section aria-label="全网多平台热搜" className="rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] p-3.5 shadow-[var(--shadow-xs)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] pb-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-[var(--color-ink)]">
              <Flame className="size-4 text-[var(--color-series-amber)]" />全网实时热搜
            </span>
            <div className="flex flex-wrap items-center gap-1">
              {boards.slice(0, 7).map((b) => (
                <button key={b.id} type="button" onClick={() => setSelectedBoardId(b.id)} className={`cursor-pointer rounded-full px-2.5 py-0.5 text-[11.5px] font-medium ${active?.id === b.id ? "bg-[var(--color-primary)] text-white" : "bg-[var(--color-inset)] text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"}`}>
                  {b.title}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-2 text-[12px]">
            <button type="button" onClick={() => void query.refetch()} aria-label="刷新热搜" className="cursor-pointer rounded-md p-1 text-[var(--color-ink-muted)] hover:bg-[var(--color-inset)]">
              <RefreshCw className={`size-3.5 ${query.isFetching ? "animate-spin" : ""}`} />
            </button>
            <Link to="/feed?mode=trending" className="inline-flex items-center gap-0.5 font-medium text-[var(--color-primary)] hover:underline">
              全部热榜 <ArrowUpRight className="size-3.5" />
            </Link>
          </div>
        </div>
        {query.isPending ? (
          <div className="mt-2.5 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-14 animate-pulse rounded-[var(--radius-tile)] bg-[var(--color-inset)]" />)}
          </div>
        ) : (
          <div className="mt-2.5 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((item) => (
              <div key={item.id} className="group flex items-start gap-2.5 rounded-[var(--radius-tile)] border border-[var(--color-border-subtle)] bg-[var(--color-canvas)]/70 p-2.5 transition-colors hover:border-[var(--color-primary)]/45 hover:bg-[var(--color-paper)]">
                <span className={`mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md text-[11px] font-bold tabular-nums ${item.rank <= 3 ? "bg-[var(--color-primary)] text-white" : "bg-[var(--color-inset)] text-[var(--color-ink-secondary)]"}`}>{item.rank}</span>
                <div className="min-w-0 flex-1">
                  <TrendTitle item={item} className="line-clamp-2 text-[12.5px] font-medium leading-snug text-[var(--color-ink)] hover:text-[var(--color-primary)]" />
                  <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-[var(--color-ink-muted)] tabular-nums">
                    <span className="truncate">{item.heatLabel || item.tag || active?.title}</span>
                    <Link to={`/explore?q=${encodeURIComponent(item.title.slice(0, 48))}`} className="shrink-0 font-medium text-[var(--color-primary)] hover:underline">深挖 →</Link>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--color-canvas)]">
      <header className="shrink-0 space-y-2.5 border-b border-[var(--color-border)] bg-[var(--color-paper)] px-5 py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Flame className="size-4 text-[var(--color-series-amber)]" />
            <h1 className="text-[15.5px] font-semibold tracking-[-0.015em] text-[var(--color-ink)]">全网多平台热搜</h1>
            <nav aria-label="信息流频道" className="ml-1 flex flex-wrap items-center gap-1 text-[12px]">
              {FEED_CHANNELS.map((ch) => (
                <Link key={ch.key} to={ch.to} className={`rounded-full px-2.5 py-0.5 font-medium ${ch.key === "trending" ? "bg-[var(--color-primary)] text-white" : "bg-[var(--color-inset)] text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"}`}>
                  {ch.label}
                </Link>
              ))}
            </nav>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--color-ink-muted)]" />
              <input type="search" value={filterText} onChange={(e) => setFilterText(e.target.value)} placeholder="筛选热搜关键词…" className="w-[190px] rounded-[var(--radius-control)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] py-1 pr-2.5 pl-8 text-[12px] outline-none focus:border-[var(--color-primary)]" />
            </div>
            <button type="button" onClick={() => void query.refetch()} className="inline-flex cursor-pointer items-center gap-1 rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-paper)] px-2.5 py-1 text-[12px] text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]">
              <RefreshCw className={`size-3.5 ${query.isFetching ? "animate-spin" : ""}`} />刷新
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" onClick={() => setSelectedBoardId("all")} className={`cursor-pointer rounded-full px-3 py-1 text-[12px] font-medium ${selectedBoardId === "all" ? "bg-[var(--color-ink)] text-white" : "bg-[var(--color-inset)] text-[var(--color-ink-secondary)]"}`}>全部平台 ({boards.length})</button>
          {boards.map((b) => (
            <button key={b.id} type="button" onClick={() => setSelectedBoardId(b.id)} className={`cursor-pointer rounded-full px-3 py-1 text-[12px] font-medium ${selectedBoardId === b.id ? "bg-[var(--color-ink)] text-white" : "bg-[var(--color-inset)] text-[var(--color-ink-secondary)]"}`}>{b.title}</button>
          ))}
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
        {query.isPending ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-[320px] animate-pulse rounded-[var(--radius-panel)] bg-[var(--color-paper)]" />)}
          </div>
        ) : visibleBoards.length === 0 ? (
          <div className="rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] p-8 text-center text-[13px] text-[var(--color-ink-muted)]">暂未匹配到相关热搜条目，请点击刷新或切换平台查看。</div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {visibleBoards.map((board) => (
              <section key={board.id} className="flex flex-col rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] shadow-[var(--shadow-xs)]">
                <div className="flex items-center justify-between border-b border-[var(--color-border-subtle)] px-4 py-3">
                  <div>
                    <h2 className="text-[14px] font-semibold text-[var(--color-ink)]">{board.title}</h2>
                    {board.subtitle ? <p className="text-[11px] text-[var(--color-ink-muted)]">{board.subtitle}</p> : null}
                  </div>
                  <span className="rounded-full bg-[var(--color-inset)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-ink-secondary)] tabular-nums">{board.items.length} 条</span>
                </div>
                <ol className="divide-y divide-[var(--color-border-subtle)] px-2 py-1">
                  {board.items.slice(0, 15).map((item) => (
                    <li key={item.id} className="group flex items-start gap-2.5 rounded-[8px] px-2 py-2.5 hover:bg-[var(--color-canvas)]">
                      <span className={`mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md text-[11px] font-bold tabular-nums ${item.rank === 1 ? "bg-[#c2410c] text-white" : item.rank <= 3 ? "bg-[var(--color-primary)] text-white" : "bg-[var(--color-inset)] text-[var(--color-ink-muted)]"}`}>{item.rank}</span>
                      <div className="min-w-0 flex-1">
                        <TrendTitle item={item} className="line-clamp-2 text-[13px] font-medium leading-snug text-[var(--color-ink)] hover:text-[var(--color-primary)]" />
                        <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--color-ink-muted)] tabular-nums">
                          <div className="flex items-center gap-2">
                            {item.heatLabel ? <span>{item.heatLabel}</span> : null}
                            {item.commentCount ? <span>{item.commentCount} 评论</span> : null}
                            {item.tag ? <span className="rounded bg-[var(--color-inset)] px-1.5 text-[10.5px]">{item.tag}</span> : null}
                          </div>
                          <Link to={`/explore?q=${encodeURIComponent(item.title.slice(0, 48))}`} className="inline-flex items-center gap-0.5 font-medium text-[var(--color-primary)] opacity-80 hover:underline group-hover:opacity-100"><Sparkles className="size-3" />深挖</Link>
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
