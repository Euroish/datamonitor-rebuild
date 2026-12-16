import {
  Bookmark,
  Image as ImageIcon,
  Languages,
  Layers,
  Loader2,
  MessageSquare,
  RefreshCw,
} from "lucide-react";
import * as m from "motion/react-m";
import { useEffect, useRef, useState } from "react";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { SPRING_SNAPPY } from "@/ui/MotionShell";
import { FeedListSkeleton } from "@/ui/Skeleton";
import { StateNotice } from "@/ui/StateNotice";
import { CossTabs } from "@/ui/Tabs";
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

function HeroFeedCover({
  src,
  alt,
  imageCount,
}: {
  src: string;
  alt: string;
  imageCount: number;
}) {
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  return (
    <div className="relative mt-2.5 overflow-hidden rounded-[10px] bg-[var(--color-inset)] ring-1 ring-black/[0.05]">
      <div className="aspect-[16/9] w-full overflow-hidden">
        <img
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
          className="h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.02]"
        />
      </div>
      {imageCount > 1 ? (
        <span className="absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-full bg-[#1C1917]/72 px-2 py-0.5 text-[10.5px] font-medium text-white backdrop-blur-xs">
          <ImageIcon className="size-3" />
          {imageCount} 图
        </span>
      ) : null}
    </div>
  );
}

function SafeThumb({ src, imageCount }: { src: string; imageCount: number }) {
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  return (
    <div className="relative h-[74px] w-[104px] shrink-0 overflow-hidden rounded-[10px] bg-[var(--color-inset)] ring-1 ring-black/[0.05]">
      <img
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
        className="h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03]"
      />
      {imageCount > 1 ? (
        <span className="absolute right-1 bottom-1 rounded-[5px] bg-[#1C1917]/72 px-1.5 py-0.5 text-[9.5px] font-medium text-white tabular-nums">
          +{imageCount - 1}
        </span>
      ) : null}
    </div>
  );
}

/**
 * Virtualized warm-alabaster Feed List pane with editorial RSS/Reddit imagery,
 * balanced information density, inline translation switch, and smooth active highlight.
 */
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
  const mediaCount = items.filter((item) => item.coverUrl !== null).length;
  const sentinel = useRef<HTMLDivElement>(null);
  const scrollRoot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!hasMore || loadingMore || errorMessage || !onLoadMore || !sentinel.current) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) onLoadMore();
    }, { root: scrollRoot.current, rootMargin: "300px" });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [hasMore, loadingMore, errorMessage, onLoadMore]);

  useEffect(() => {
    if (!onVisibleIdsChange || !scrollRoot.current) return;
    const visible = new Set<string>();
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.contentId!;
        if (entry.isIntersecting) visible.add(id); else visible.delete(id);
      }
      onVisibleIdsChange(items.filter(item => visible.has(item.id)).map(item => item.id));
    }, { root: scrollRoot.current });
    scrollRoot.current.querySelectorAll("[data-content-id]").forEach(element => observer.observe(element));
    return () => observer.disconnect();
  }, [items, onVisibleIdsChange]);

  return (
    <section
      aria-label="内容列表"
      data-slot="feed-list-pane"
      className="flex h-full min-h-0 flex-col bg-[var(--color-canvas)]"
    >
      {/* Clean two-row balanced header: title + language/refresh on top, content filter below */}
      <div className="shrink-0 space-y-2 border-b border-[var(--color-border-subtle)] px-4 pt-3 pb-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="truncate text-[15px] font-semibold tracking-[-0.015em] text-[var(--color-ink)]">
              {viewTitle}
            </h1>
            {isDemoPreview ? <Badge variant="accent">演示数据</Badge> : null}
            {effectiveWindow ? <span className="text-[11px] text-[var(--color-ink-muted)]">近 {effectiveWindow}</span> : null}
            {!isLoading && items.length > 0 ? (
              <span className="text-[11.5px] text-[var(--color-ink-muted)] tabular-nums">
                {items.length} 条
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              active={preferChinese}
              onClick={onTogglePreferChinese}
              title={preferChinese ? "当前优先展示中文翻译，点击切回原文" : "当前展示原文，点击开启中文翻译"}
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

        <div className="flex items-center justify-between gap-2">
          <CossTabs
            ariaLabel="筛选内容类型"
            value={lane}
            onChange={onLaneChange}
            options={[
              { value: "all", label: "全部" },
              { value: "info", label: "文章" },
              { value: "social", label: "帖子" },
              {
                value: "media",
                label: mediaCount > 0 ? `已载入有图 ${mediaCount}` : "已载入有图",
              },
            ]}
          />
        </div>
      </div>

      {translationMessage ? <div className="flex shrink-0 items-center gap-2 px-4 py-2">
        <p role="alert" className="min-w-0 flex-1 text-[12px] text-[var(--color-ink-secondary)]">{translationMessage}</p>
        {onRetryTranslation ? <Button size="sm" variant="ghost" onClick={onRetryTranslation}>重试翻译</Button> : null}
      </div> : null}
      {isLoading ? (
        <FeedListSkeleton />
      ) : errorMessage && items.length === 0 ? (
        <div className="p-4">
          <StateNotice
            kind="error"
            title="暂时无法加载内容"
            description={errorMessage}
            action={
              <Button size="sm" variant="primary" onClick={onRefresh}>
                重试加载
              </Button>
            }
          />
        </div>
      ) : items.length === 0 ? (
        <div className="p-4">
          <StateNotice
            kind="empty"
            title="没有符合条件的内容"
            description={
              lane === "media"
                ? "当前列表里暂时没有带封面的文章，切回「全部」可查看所有内容。"
                : "切换上方标签或点右上角刷新。"
            }
            action={
              lane !== "all" ? (
                <Button size="sm" variant="secondary" onClick={() => onLaneChange("all")}>
                  查看全部
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <div ref={scrollRoot} className="min-h-0 flex-1 overflow-y-auto px-2.5 py-2.5">
          <div className="space-y-2">
            {items.map((article, index) => {
              const isSelected = activeId === article.id;
              const isSaved = Boolean(bookmarkedIds[article.id]);
              const isHeroVisual =
                Boolean(article.coverUrl) &&
                (article.cardLayout === "hero_media" || index === 0);
              const displayHeadline =
                !preferChinese && article.originalHeadline
                  ? article.originalHeadline
                  : article.headline;
              const displayTldr =
                !preferChinese && article.originalTldr ? article.originalTldr : article.tldr;
              const isTranslated =
                preferChinese &&
                article.translationStatus === "ready" &&
                Boolean(article.originalHeadline || article.originalTldr);

              return (
                <div key={article.id}>
                  <button
                    type="button"
                    data-slot="folo-feed-item"
                    data-content-id={article.id}
                    aria-current={isSelected ? "true" : undefined}
                    onClick={() => onSelect(article.id)}
                    className={`group relative block w-full cursor-pointer rounded-[var(--radius-tile)] px-3.5 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 active:bg-[var(--color-inset)] motion-safe:active:scale-[0.995] ${
                      isSelected ? "" : "hover:bg-white/70"
                    }`}
                  >
                    {isSelected ? (
                      <m.span
                        layoutId="active-feed-tile"
                        transition={SPRING_SNAPPY}
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 rounded-[var(--radius-tile)] bg-[var(--color-surface)] shadow-[var(--shadow-tile)] ring-1 ring-[var(--color-border-subtle)]"
                      />
                    ) : null}

                    <div className="relative z-10">
                      {/* Top meta row: source + time + saved dot */}
                      <div className="mb-1.5 flex items-center justify-between gap-2 text-[11.5px] text-[var(--color-ink-muted)]">
                        <span className="flex min-w-0 items-center gap-1.5">
                          {isSelected ? (
                            <span
                              aria-hidden="true"
                              className="size-1.5 shrink-0 rounded-full bg-[var(--color-accent)]"
                            />
                          ) : null}
                          <span
                            className={`inline-flex size-4.5 shrink-0 items-center justify-center rounded-[5px] text-[9px] font-semibold ${article.sourceTone}`}
                          >
                            {article.sourceMono}
                          </span>
                          <span className="truncate font-medium text-[var(--color-ink-secondary)]">
                            {article.community ?? article.sourceLabel}
                          </span>
                          <span aria-hidden="true" className="opacity-45">
                            ·
                          </span>
                          <span
                            className={`shrink-0 tabular-nums ${
                              article.isFetchedTimeOnly ? "text-[var(--color-caution)]" : ""
                            }`}
                          >
                            {article.publishedLabel}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          {isTranslated ? (
                            <span className="rounded-[4px] bg-[var(--color-accent-soft)] px-1 py-0.5 text-[10px] font-medium text-[var(--color-accent)]">
                              译
                            </span>
                          ) : article.translationStatus === "pending" && preferChinese ? (
                            <span className="text-[10px] text-[var(--color-ink-muted)]">译中…</span>
                          ) : null}
                          {isSaved ? (
                            <Bookmark className="size-3.5 shrink-0 fill-[var(--color-accent)] text-[var(--color-accent)]" />
                          ) : null}
                        </span>
                      </div>

                      {/* Content block: Hero 16:9 image OR balanced right-thumb layout */}
                      {isHeroVisual && article.coverUrl ? (
                        <div className="space-y-1">
                          <h2 className="line-clamp-2 text-[14.5px] leading-[1.45] font-semibold tracking-[-0.012em] text-[var(--color-ink)]">
                            {displayHeadline}
                          </h2>
                          {displayTldr ? (
                            <p className="line-clamp-2 text-[12.5px] leading-[1.58] text-[var(--color-ink-secondary)]">
                              {displayTldr}
                            </p>
                          ) : null}
                          <HeroFeedCover
                            src={article.coverUrl}
                            alt={displayHeadline}
                            imageCount={article.images.length}
                          />
                        </div>
                      ) : (
                        <div className="flex items-start gap-3">
                          <div className="min-w-0 flex-1 space-y-1">
                            <h2 className="line-clamp-2 text-[14px] leading-[1.48] font-semibold tracking-[-0.012em] text-[var(--color-ink)]">
                              {displayHeadline}
                            </h2>
                            {displayTldr ? (
                              <p className="line-clamp-2 text-[12.5px] leading-[1.58] text-[var(--color-ink-secondary)]">
                                {displayTldr}
                              </p>
                            ) : null}
                          </div>

                          {article.coverUrl ? (
                            <SafeThumb src={article.coverUrl} imageCount={article.images.length} />
                          ) : null}
                        </div>
                      )}

                      {/* Clean scannable footer: zero fake sparklines */}
                      <div className="mt-2 flex items-center gap-3 text-[11.5px] text-[var(--color-ink-muted)] tabular-nums">
                        <span>{article.primaryMetric}</span>
                        <span className="inline-flex items-center gap-1">
                          <MessageSquare className="size-3 opacity-65" />
                          {article.commentsLabel}
                        </span>
                        {article.corroborationCount > 1 ? (
                          <span className="inline-flex items-center gap-1">
                            <Layers className="size-3 opacity-65" />
                            {article.corroborationCount} 处来源
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </button>
                </div>
              );
            })}
          </div>

          {errorMessage ? <p role="alert" className="px-3 py-2 text-[12px] text-[var(--color-ink-secondary)]">{errorMessage}</p> : null}
          {hasMore && onLoadMore ? (
            <div ref={sentinel} className="pt-2 pb-4 text-center">
              <Button
                size="sm"
                variant="secondary"
                disabled={loadingMore}
                onClick={onLoadMore}
                icon={loadingMore ? <Loader2 className="size-3.5 animate-spin" /> : undefined}
              >
                {loadingMore ? "正在加载更多…" : errorMessage ? "重试加载更多" : "加载更多内容"}
              </Button>
            </div>
          ) : null}
          {endMessage ? <p role="status" className="px-3 py-4 text-center text-[12px] text-[var(--color-ink-muted)]">{endMessage}</p> : null}
        </div>
      )}
    </section>
  );
}
