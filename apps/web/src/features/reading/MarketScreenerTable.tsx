import {
  tableFeatures,
  useTable,
  type ColumnDef,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowUpRight, Star } from "lucide-react";
import { useMemo, useRef } from "react";
import { Link } from "react-router";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { MicroSparkline } from "@/viz/tv/MicroSparkline";
import { buildCalendarDays } from "@/viz/models/chartModels";
import { supplyLabel, type Range } from "./community";
import type { DirectoryItem } from "./useCommunityDirectory";

interface MarketScreenerTableProps {
  items: readonly DirectoryItem[];
  range?: Range;
  days: number;
  focusedSubreddit: string | null;
  followedMap: ReadonlyMap<string, { monitorId: string; enabled: boolean }>;
  onFocusRow: (subreddit: string) => void;
  onToggleFollow?: (subreddit: string) => void;
  hasMore?: boolean;
  isFetchingMore?: boolean;
  onLoadMore?: () => void;
}

const screenerFeatures = tableFeatures({});
type ScreenerColumnDef = ColumnDef<typeof screenerFeatures, DirectoryItem, unknown>;

export function MarketScreenerTable({
  items,
  range,
  days,
  focusedSubreddit,
  followedMap,
  onFocusRow,
  onToggleFollow,
  hasMore,
  isFetchingMore,
  onLoadMore,
}: MarketScreenerTableProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const calendarDays = useMemo(
    () => (range ? buildCalendarDays(range.from, range.to) : []),
    [range],
  );

  const columns = useMemo<ScreenerColumnDef[]>(
    () => [
      {
        id: "watch",
        header: "☆",
        size: 38,
        cell: ({ row }) => {
          const sub = row.original.subreddit;
          const followed = followedMap.has(sub.toLowerCase());
          return (
            <button
              type="button"
              aria-label={followed ? `已关注 r/${sub}` : `关注 r/${sub}`}
              aria-pressed={followed}
              onClick={(e) => {
                e.stopPropagation();
                onToggleFollow?.(sub);
              }}
              className="flex size-6 cursor-pointer items-center justify-center rounded hover:bg-[var(--color-inset)]"
            >
              <Star
                className={`size-3.5 ${
                  followed
                    ? "fill-amber-500 text-amber-500"
                    : "text-[var(--color-ink-subtle)] hover:text-[var(--color-ink)]"
                }`}
              />
            </button>
          );
        },
      },
      {
        id: "symbol",
        header: "社区标的",
        size: 168,
        cell: ({ row }) => {
          const item = row.original;
          return (
            <div className="min-w-0">
              <Link
                to={`/communities/${encodeURIComponent(item.subreddit)}?days=${days}`}
                onClick={(e) => e.stopPropagation()}
                className="inline-flex items-center gap-1 font-semibold text-[var(--color-ink)] hover:text-[var(--color-primary)] hover:underline"
              >
                <span>r/{item.subreddit}</span>
                <ArrowUpRight className="size-3 opacity-55" />
              </Link>
              <div className="truncate text-[10.5px] text-[var(--color-ink-muted)]">
                {item.collectionState === "published"
                  ? "公开可读"
                  : supplyLabel[item.collectionState]}
              </div>
            </div>
          );
        },
      },
      {
        id: "spark",
        header: `近 ${days} 天走势`,
        size: 104,
        cell: ({ row }) => {
          const s = row.original.summary;
          if (!s || !calendarDays.length) return <span className="text-[var(--color-ink-muted)]">—</span>;
          const byDay = new Map(s.trend.map((t) => [t.day, t.postCount]));
          const vals = calendarDays.map((d) => byDay.get(d) ?? null);
          const tone =
            (s.deltaPct ?? 0) > 5 ? "up" : (s.deltaPct ?? 0) < -5 ? "down" : "accent";
          return <MicroSparkline values={vals} tone={tone} ariaLabel={`r/${row.original.subreddit} 走势`} />;
        },
      },
      {
        id: "posts",
        header: "新帖 (较前窗)",
        size: 124,
        cell: ({ row }) => {
          const s = row.original.summary;
          if (!s) return <span className="text-[var(--color-ink-muted)]">点击查看</span>;
          const d = s.deltaPct;
          return (
            <div className="text-right tabular-nums">
              <div className="font-semibold text-[var(--color-ink)]">
                {s.postCount.toLocaleString("zh-CN")}
              </div>
              {d != null ? (
                <span
                  className={`text-[11px] font-medium ${
                    d > 0
                      ? "text-[var(--color-positive)]"
                      : d < 0
                        ? "text-[var(--color-danger)]"
                        : "text-[var(--color-ink-muted)]"
                  }`}
                >
                  {d > 0 ? "+" : ""}
                  {d.toFixed(1)}%
                </span>
              ) : null}
            </div>
          );
        },
      },
      {
        id: "comments",
        header: "可读评论",
        size: 92,
        cell: ({ row }) => {
          const s = row.original.summary;
          return (
            <div className="text-right font-medium tabular-nums text-[var(--color-ink-secondary)]">
              {s ? s.commentCount.toLocaleString("zh-CN") : "—"}
            </div>
          );
        },
      },
      {
        id: "authors",
        header: "独立作者",
        size: 86,
        cell: ({ row }) => {
          const s = row.original.summary;
          return (
            <div className="text-right tabular-nums text-[var(--color-ink-secondary)]">
              {s?.uniqueAuthors != null ? s.uniqueAuthors.toLocaleString("zh-CN") : "—"}
            </div>
          );
        },
      },
      {
        id: "driver",
        header: "核心话题 / 头部驱动与代表证据",
        size: 320,
        cell: ({ row }) => {
          const s = row.original.summary;
          if (!s) {
            return (
              <Link
                to={`/communities/${encodeURIComponent(row.original.subreddit)}`}
                className="text-xs text-[var(--color-primary)] hover:underline"
              >
                打开单标的终端查看样本 →
              </Link>
            );
          }
          const share = s.topDriver?.scoreSharePct;
          const repTitle = s.topDriver?.title ?? s.representativePost?.title;
          return (
            <div className="min-w-0 space-y-0.5">
              {s.topTerms && s.topTerms.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {s.topTerms.slice(0, 3).map((t) => (
                    <Badge key={t} variant="neutral">
                      {t}
                    </Badge>
                  ))}
                  {share != null && share >= 50 ? (
                    <Badge variant="caution">首帖占 {Math.round(share)}%</Badge>
                  ) : null}
                </div>
              ) : share != null && share >= 50 ? (
                <Badge variant="caution">首帖占评分 {Math.round(share)}%</Badge>
              ) : null}
              {repTitle ? (
                <p className="truncate text-[12px] text-[var(--color-ink-secondary)]">
                  {repTitle}
                </p>
              ) : null}
            </div>
          );
        },
      },
      {
        id: "freshness",
        header: "最新有效日",
        size: 96,
        cell: ({ row }) => {
          const latest = row.original.summary?.latestPostPublishedAt;
          return (
            <div className="text-right font-mono text-[11.5px] text-[var(--color-ink-muted)]">
              {latest ? latest.slice(5, 10) : "—"}
            </div>
          );
        },
      },
    ],
    [days, calendarDays, followedMap, onToggleFollow],
  );

  const table = useTable<typeof screenerFeatures, DirectoryItem>({
    features: screenerFeatures,
    data: items as DirectoryItem[],
    columns,
    getRowId: (row) => row.subreddit,
  });

  const tableRows = table.getRowModel().rows;
  const virtualizer = useVirtualizer({
    count: tableRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 52,
    overscan: 10,
  });

  return (
    <section
      aria-label="全市场社区行情筛选表"
      data-slot="market-screener-table"
      className="rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] shadow-[var(--shadow-xs)]"
    >
      <div
        ref={scrollRef}
        className="max-h-[540px] overflow-auto"
      >
        <div className="min-w-[780px]">
          <div className="sticky top-0 z-10 grid grid-cols-[38px_164px_104px_108px_84px_80px_1fr_88px] items-center gap-2 border-b border-[var(--color-border-strong)] bg-[var(--color-inset)] px-3 py-2 text-[11.5px] font-semibold text-[var(--color-ink-secondary)]">
            {(table.getHeaderGroups()[0]?.headers ?? []).map((header) => (
              <div
                key={header.id}
                className={
                  ["posts", "comments", "authors", "freshness"].includes(header.id)
                    ? "text-right"
                    : ""
                }
              >
                <table.FlexRender header={header} />
              </div>
            ))}
          </div>

          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {virtualizer.getVirtualItems().map((vRow) => {
              const row = tableRows[vRow.index]!;
              const isFocused =
                focusedSubreddit?.toLowerCase() === row.original.subreddit.toLowerCase();
              return (
                <div
                  key={row.original.subreddit}
                  data-index={vRow.index}
                  ref={virtualizer.measureElement}
                  onClick={() => onFocusRow(row.original.subreddit)}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  className={`grid cursor-pointer grid-cols-[38px_164px_104px_108px_84px_80px_1fr_88px] items-center gap-2 border-b border-[var(--color-border-subtle)] px-3 py-2 text-[12.5px] transition-colors ${
                    isFocused
                      ? "bg-[var(--color-accent-soft)]/60"
                      : "hover:bg-[var(--color-canvas)]"
                  }`}
                >
                  {row.getAllCells().map((cell) => (
                    <div key={cell.id} className="min-w-0">
                      <table.FlexRender cell={cell} />
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {hasMore ? (
        <div className="border-t border-[var(--color-border-subtle)] py-2.5 text-center">
          <Button size="sm" variant="secondary" disabled={isFetchingMore} onClick={onLoadMore}>
            {isFetchingMore ? "正在载入更多社区…" : `加载更多标的（已载入 ${items.length}）`}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
