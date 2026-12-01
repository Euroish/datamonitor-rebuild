import { useVirtualizer } from "@tanstack/react-virtual";
import { Bookmark, Layers, MessageSquare, RefreshCw } from "lucide-react";
import * as m from "motion/react-m";
import { useRef, useState } from "react";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { SPRING_SNAPPY } from "@/ui/MotionShell";
import { FeedListSkeleton } from "@/ui/Skeleton";
import { Sparkline } from "@/ui/Sparkline";
import { StateNotice } from "@/ui/StateNotice";
import { CossTabs } from "@/ui/Tabs";
import type { LaneFilter, ReadingItem } from "./types";

interface FeedListPaneProps {
  viewTitle: string;
  items: readonly ReadingItem[];
  activeId: string | null;
  lane: LaneFilter;
  onLaneChange: (lane: LaneFilter) => void;
  bookmarkedIds: Readonly<Record<string, boolean>>;
  isLoading: boolean;
  isFetching: boolean;
  isDemoPreview: boolean;
  errorMessage: string | null;
  onRefresh: () => void;
  onSelect: (id: string) => void;
}

function SafeThumb({ src }: { src: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  return (
    <div className="h-[64px] w-[86px] shrink-0 overflow-hidden rounded-[9px] bg-[var(--color-inset)] ring-1 ring-black/[0.04]">
      <img
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
        className="h-full w-full object-cover"
      />
    </div>
  );
}

/**
 * Virtualized warm-alabaster Feed List pane with spring active highlight & honest loading/empty/error states.
 */
export function FeedListPane({
  viewTitle,
  items,
  activeId,
  lane,
  onLaneChange,
  bookmarkedIds,
  isLoading,
  isFetching,
  isDemoPreview,
  errorMessage,
  onRefresh,
  onSelect,
}: FeedListPaneProps) {
  const scrollRef = useRef<HTMLDivElement>(null);

  const rowVirtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 148,
    overscan: 5,
  });

  return (
    <section
      aria-label="信息流列表"
      data-slot="folo-feed-list"
      className="flex h-full w-full shrink-0 flex-col bg-[var(--color-canvas)] lg:w-[376px] lg:border-r lg:border-[var(--color-border-subtle)] xl:w-[396px]"
    >
      <div className="flex h-13 shrink-0 items-center justify-between gap-2 px-4">
        <div className="flex items-center gap-2">
          <h1 className="text-[14.5px] font-semibold tracking-[-0.018em] text-[var(--color-ink)]">
            {viewTitle}
          </h1>
          <span className="text-[12px] text-[var(--color-ink-muted)] tabular-nums">
            {items.length}
          </span>
          {isDemoPreview ? <Badge variant="accent">演示预览</Badge> : null}
        </div>

        <div className="flex items-center gap-1.5">
          <CossTabs
            ariaLabel="内容形态筛选"
            value={lane}
            onChange={onLaneChange}
            options={[
              { value: "all", label: "全部" },
              { value: "info", label: "资讯" },
              { value: "social", label: "讨论" },
            ]}
          />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="刷新内容流"
            onClick={onRefresh}
            icon={<RefreshCw className={`size-3.5 ${isFetching ? "animate-spin" : ""}`} />}
          />
        </div>
      </div>

      {isLoading ? (
        <FeedListSkeleton />
      ) : errorMessage && items.length === 0 ? (
        <div className="p-4">
          <StateNotice
            kind="error"
            title="内容流暂时不可达"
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
            title="当前筛选下暂无条目"
            description="尝试切换到「全部」或添加新的自定义 RSS 订阅源以充实阅读流。"
          />
        </div>
      ) : (
        <div ref={scrollRef} className="flex-1 overflow-y-auto px-2.5 pb-4">
          <div style={{ height: `${rowVirtualizer.getTotalSize()}px`, position: "relative" }}>
            {rowVirtualizer.getVirtualItems().map((vRow) => {
              const article = items[vRow.index];
              if (!article) return null;
              const isSelected = activeId === article.id;
              const isSaved = Boolean(bookmarkedIds[article.id]);

              return (
                <div
                  key={article.id}
                  data-index={vRow.index}
                  ref={rowVirtualizer.measureElement}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  className="pb-1.5"
                >
                  <button
                    type="button"
                    data-slot="folo-feed-item"
                    onClick={() => onSelect(article.id)}
                    className={`group relative block w-full cursor-pointer rounded-[var(--radius-tile)] px-3.5 py-3 text-left transition-colors ${
                      isSelected ? "" : "hover:bg-white/65"
                    }`}
                  >
                    {isSelected ? (
                      <m.span
                        layoutId="active-feed-tile"
                        transition={SPRING_SNAPPY}
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 rounded-[var(--radius-tile)] bg-[var(--color-surface)] shadow-[var(--shadow-tile)]"
                      />
                    ) : null}

                    <div className="relative z-10">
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
                          <span aria-hidden="true" className="opacity-50">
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
                        {isSaved ? (
                          <Bookmark className="size-3.5 shrink-0 fill-[var(--color-accent)] text-[var(--color-accent)]" />
                        ) : null}
                      </div>

                      <div className="flex items-start gap-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <h2 className="line-clamp-2 text-[14px] leading-[1.48] font-semibold tracking-[-0.012em] text-[var(--color-ink)]">
                            {article.headline}
                          </h2>
                          <p className="line-clamp-2 text-[12.5px] leading-[1.6] text-[var(--color-ink-secondary)]">
                            {article.tldr}
                          </p>
                        </div>

                        {article.coverUrl ? <SafeThumb src={article.coverUrl} /> : null}
                      </div>

                      <div className="mt-2.5 flex items-center gap-3 text-[11.5px] text-[var(--color-ink-muted)] tabular-nums">
                        <Sparkline
                          values={article.sparkline}
                          width={44}
                          height={14}
                          accent={isSelected}
                        />
                        <span>{article.primaryMetric}</span>
                        <span className="inline-flex items-center gap-1">
                          <MessageSquare className="size-3 opacity-65" />
                          {article.commentsLabel}
                        </span>
                        {article.corroborationCount > 1 ? (
                          <span className="inline-flex items-center gap-1">
                            <Layers className="size-3 opacity-65" />
                            {article.corroborationCount} 源
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
