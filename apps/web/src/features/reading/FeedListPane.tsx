import { useVirtualizer } from "@tanstack/react-virtual";
import { Languages, Loader2, RefreshCw, Rss } from "lucide-react";
import { useEffect, useRef } from "react";
import { Link, useLocation, useOutletContext } from "react-router";
import { FEED_CHANNELS } from "@/app/AppContextSidebar";
import type { AppShellOutletContext } from "@/app/AppShell";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { FeedListSkeleton } from "@/ui/Skeleton";
import { StateNotice } from "@/ui/StateNotice";
import { CossTabs } from "@/ui/Tabs";
import { FeedCardTile } from "./FeedCardTile";
import type { LaneFilter, ReadingItem } from "./types";

interface FeedListPaneProps {
  viewTitle: string;
  effectiveWindow?: string;
  items: readonly ReadingItem[];
  activeId: string | null;
  lane: LaneFilter;
  onLaneChange: (lane: LaneFilter) => void;
  preferChinese: boolean;
  onTogglePreferChinese: () => void;
  bookmarkedIds: Readonly<Record<string, boolean>>;
  isLoading: boolean;
  isFetching: boolean;
  isDemoPreview: boolean;
  errorMessage: string | null;
  translationMessage?: string | null;
  onRetryTranslation?: () => void;
  hasMore?: boolean;
  endMessage?: string | null;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  onRefresh: () => void;
  onSelect: (id: string) => void;
  onVisibleIdsChange?: (ids: string[]) => void;
}

export function FeedListPane({
  viewTitle,
  effectiveWindow,
  items,
  activeId,
  lane,
  onLaneChange,
  preferChinese,
  onTogglePreferChinese,
  bookmarkedIds,
  isLoading,
  isFetching,
  isDemoPreview,
  errorMessage,
  translationMessage,
  onRetryTranslation,
  hasMore = false,
  endMessage,
  loadingMore = false,
  onLoadMore,
  onRefresh,
  onSelect,
  onVisibleIdsChange,
}: FeedListPaneProps) {
  const location = useLocation();
  const shellCtx = useOutletContext<AppShellOutletContext | undefined>();
  const params = new URLSearchParams(location.search);
  const currentChannel =
    location.pathname === "/stories" ? "stories" : (params.get("mode") ?? "foryou");

  const mediaCount = items.filter((item) => item.coverUrl !== null).length;
  const scrollRoot = useRef<HTMLDivElement>(null);

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRoot.current,
    estimateSize: (idx) =>
      items[idx]?.coverUrl && (items[idx]?.cardLayout === "hero_media" || idx === 0) ? 290 : 126,
    overscan: 6,
  });

  const virtualRows = virtualizer.getVirtualItems();

  useEffect(() => {
    if (!onVisibleIdsChange) return;
    onVisibleIdsChange(virtualRows.map((r) => items[r.index]!.id));
  }, [virtualRows, items, onVisibleIdsChange]);

  useEffect(() => {
    const last = virtualRows.at(-1);
    if (
      last &&
      last.index >= items.length - 3 &&
      hasMore &&
      !loadingMore &&
      !errorMessage &&
      onLoadMore
    ) {
      onLoadMore();
    }
  }, [virtualRows, items.length, hasMore, loadingMore, errorMessage, onLoadMore]);

  return (
    <section
      aria-label="内容列表"
      data-slot="feed-list-pane"
      className="flex h-full min-h-0 flex-col bg-[var(--color-canvas)]"
    >
      <div className="shrink-0 space-y-2 border-b border-[var(--color-border-subtle)] px-4 pt-3 pb-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="truncate text-[15px] font-semibold tracking-[-0.015em] text-[var(--color-ink)]">
              {viewTitle}
            </h1>
            {isDemoPreview ? <Badge variant="accent">演示数据</Badge> : null}
            {effectiveWindow ? (
              <span className="text-[11px] text-[var(--color-ink-muted)]">近 {effectiveWindow}</span>
            ) : null}
            {!isLoading && items.length > 0 ? (
              <span className="text-[11.5px] text-[var(--color-ink-muted)] tabular-nums">
                {items.length} 条
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {shellCtx?.onOpenRssDrawer ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={shellCtx.onOpenRssDrawer}
                aria-label="管理订阅源"
                icon={<Rss className="size-3.5 text-[var(--color-accent)]" />}
              >
                订阅
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              active={preferChinese}
              onClick={onTogglePreferChinese}
              icon={<Languages className="size-3.5" />}
            >
              {preferChinese ? "中文" : "原文"}
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="刷新内容流"
              onClick={onRefresh}
              icon={<RefreshCw className={`size-3.5 ${isFetching ? "animate-spin" : ""}`} />}
            />
          </div>
        </div>

        {/* Compact Channel Filter Pills (replaces 224px permanent AppContextSidebar) */}
        <nav aria-label="频道切换" className="flex items-center gap-1 overflow-x-auto pb-0.5 text-[12px]">
          {FEED_CHANNELS.map((ch) => {
            const active = currentChannel === ch.key;
            return (
              <Link
                key={ch.key}
                to={ch.to}
                className={`shrink-0 rounded-full px-2.5 py-1 font-medium transition-colors ${
                  active
                    ? "bg-[var(--color-primary)] text-white"
                    : "bg-[var(--color-inset)] text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
                }`}
              >
                {ch.label}
              </Link>
            );
          })}
        </nav>

        <div className="flex items-center justify-between gap-2">
          <CossTabs
            ariaLabel="筛选内容类型"
            value={lane}
            onChange={onLaneChange}
            options={[
              { value: "all", label: "全部" },
              { value: "info", label: "文章" },
              { value: "social", label: "帖子" },
              { value: "media", label: mediaCount > 0 ? `有图 ${mediaCount}` : "有图" },
            ]}
          />
        </div>
      </div>

      {translationMessage ? (
        <div className="flex shrink-0 items-center gap-2 px-4 py-1.5">
          <p role="alert" className="min-w-0 flex-1 text-[12px] text-[var(--color-ink-secondary)]">
            {translationMessage}
          </p>
          {onRetryTranslation ? (
            <Button size="sm" variant="ghost" onClick={onRetryTranslation}>重试翻译</Button>
          ) : null}
        </div>
      ) : null}

      {isLoading ? (
        <FeedListSkeleton />
      ) : errorMessage && items.length === 0 ? (
        <div className="p-4">
          <StateNotice
            kind="error"
            title="暂时无法加载内容"
            description={errorMessage}
            action={<Button size="sm" variant="primary" onClick={onRefresh}>重试加载</Button>}
          />
        </div>
      ) : items.length === 0 ? (
        <div className="p-4">
          <StateNotice
            kind="empty"
            title="没有符合条件的内容"
            description={lane === "media" ? "当前列表暂无配图文章，切回「全部」查看全部内容。" : "切换上方频道或点右上角刷新。"}
            action={lane !== "all" ? <Button size="sm" variant="secondary" onClick={() => onLaneChange("all")}>查看全部</Button> : undefined}
          />
        </div>
      ) : (
        <div ref={scrollRoot} className="min-h-0 flex-1 overflow-y-auto px-2.5 py-2.5">
          <div style={{ height: `${virtualizer.getTotalSize()}px`, width: "100%", position: "relative" }}>
            {virtualRows.map((vRow) => {
              const article = items[vRow.index]!;
              return (
                <div
                  key={article.id}
                  data-index={vRow.index}
                  ref={virtualizer.measureElement}
                  style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${vRow.start}px)` }}
                  className="pb-2"
                >
                  <FeedCardTile
                    article={article}
                    index={vRow.index}
                    isSelected={activeId === article.id}
                    isSaved={Boolean(bookmarkedIds[article.id])}
                    preferChinese={preferChinese}
                    onSelect={() => onSelect(article.id)}
                  />
                </div>
              );
            })}
          </div>

          {errorMessage ? (
            <p role="alert" className="px-3 py-2 text-[12px] text-[var(--color-ink-secondary)]">{errorMessage}</p>
          ) : null}
          {hasMore && onLoadMore ? (
            <div className="pt-2 pb-4 text-center">
              <Button
                size="sm"
                variant="secondary"
                disabled={loadingMore}
                onClick={onLoadMore}
                icon={loadingMore ? <Loader2 className="size-3.5 animate-spin" /> : undefined}
              >
                {loadingMore ? "正在加载更多…" : "加载更多内容"}
              </Button>
            </div>
          ) : null}
          {endMessage ? (
            <p role="status" className="px-3 py-4 text-center text-[12px] text-[var(--color-ink-muted)]">{endMessage}</p>
          ) : null}
        </div>
      )}
    </section>
  );
}
