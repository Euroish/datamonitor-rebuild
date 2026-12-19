import { useInfiniteQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { RotateCcw, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { apiRequest } from "@/api/client";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Button } from "./Button";
import { EvidenceRailCard } from "./EvidenceRailCard";
import { EvidenceRailReader } from "./EvidenceRailReader";
import {
  ProvenanceBadge,
  type AnalyticsEvidenceRef,
  type EvidenceRailItem,
  type EvidenceRailProps,
  type EvidenceTabKey,
} from "./EvidenceRailTypes";

export { ProvenanceBadge };
export type { AnalyticsEvidenceRef, EvidenceRailItem };

interface PassagePage {
  total: number;
  next: string | null;
  items: Array<{
    contentId: string;
    platform: string;
    community: string | null;
    publishedAt: string | null;
    title: string | null;
    body: string | null;
    storedCommentCount?: number;
    parents?: Array<{ content_id: string }>;
    reference?: { field: string; start: number; end: number; text: string };
  }>;
}

const TABS: readonly [EvidenceTabKey, string][] = [
  ["all", "全部"],
  ["pro", "依据"],
  ["counter", "反例"],
  ["first", "首发"],
];

export function EvidenceRail({
  title,
  subtitle,
  scopeLabel,
  items: directItems,
  totalCount: directTotal,
  isLoading: directLoading = false,
  errorMessage: directError = null,
  onRetry,
  hasMore: directHasMore = false,
  isFetchingMore: directFetchingMore = false,
  onLoadMore,
  analyticsRef,
  excludedIds,
  onToggleExclude,
  onClearExclusions,
  onClose,
  emptyHint = "点击图表的任意数据点、主题横条或矩阵格，即可在此定位原始讨论。",
}: EvidenceRailProps) {
  const { authGeneration } = useAuthSession();
  const [tab, setTab] = useState<EvidenceTabKey>("all");
  const [sort, setSort] = useState<"relevance" | "score" | "time">("relevance");
  const [search, setSearch] = useState("");
  const [readingIndex, setReadingIndex] = useState<number | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => setReadingIndex(null), [title, analyticsRef?.nodeId, analyticsRef?.resultId]);

  const refQuery = useInfiniteQuery({
    queryKey: ["rail-analytics-evidence", authGeneration, analyticsRef, tab, sort],
    enabled: Boolean(analyticsRef),
    initialPageParam: null as string | null,
    retry: false,
    queryFn: async ({ signal, pageParam }) =>
      (
        await apiRequest<PassagePage>("/analytics/evidence", {
          query: {
            ref: JSON.stringify(analyticsRef),
            after: pageParam,
            sort,
            polarity: tab === "pro" ? "pro" : tab === "counter" ? "counter" : undefined,
            role: tab === "first" ? "first" : undefined,
            limit: 20,
          },
          signal,
          heavy: true,
          authGeneration,
        })
      ).data,
    getNextPageParam: (p) => p.next ?? undefined,
  });

  const merged = useMemo<EvidenceRailItem[]>(() => {
    if (!analyticsRef) return [...(directItems ?? [])];
    return (refQuery.data?.pages ?? []).flatMap((page) =>
      page.items.map((p) => ({
        id: p.contentId,
        rootId: p.parents?.[0]?.content_id ?? p.contentId,
        platform: p.platform,
        community: p.community ? `r/${p.community.replace(/^r\//i, "")}` : null,
        publishedAt: p.publishedAt,
        title: p.title,
        snippet: (p.reference?.field === "title" ? p.title : p.body) ?? p.title ?? "",
        highlight: p.reference ?? null,
        comments: p.storedCommentCount ?? null,
      })),
    );
  }, [analyticsRef, refQuery.data, directItems]);

  const filtered = useMemo(() => {
    let list = merged;
    if (!analyticsRef) {
      if (tab === "pro") list = list.filter((i) => i.polarity === "pro" || (i.score ?? 0) > 10);
      else if (tab === "counter") list = list.filter((i) => i.polarity === "counter" || i.role === "counter");
      else if (tab === "first") list = list.filter((i) => i.role === "first" || i.role === "measured");
    }
    const q = search.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (i) =>
          i.title?.toLowerCase().includes(q) ||
          i.snippet?.toLowerCase().includes(q) ||
          i.authorHandle?.toLowerCase().includes(q) ||
          i.community?.toLowerCase().includes(q),
      );
    }
    if (!analyticsRef && sort !== "relevance") {
      list = [...list].sort((a, b) =>
        sort === "score"
          ? (b.score ?? -Infinity) - (a.score ?? -Infinity)
          : (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""),
      );
    }
    return list;
  }, [merged, analyticsRef, tab, search, sort]);

  const virtualizer = useVirtualizer({
    count: filtered.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 104,
    overscan: 6,
  });

  const activeItem = readingIndex !== null ? (filtered[readingIndex] ?? null) : null;
  if (activeItem) {
    const isExcl = Boolean(
      excludedIds?.has(activeItem.id) || (activeItem.rootId && excludedIds?.has(activeItem.rootId)),
    );
    return (
      <EvidenceRailReader
        item={activeItem}
        index={readingIndex!}
        total={filtered.length}
        isExcluded={isExcl}
        onBack={() => setReadingIndex(null)}
        onStep={(d) => setReadingIndex((i) => Math.max(0, Math.min(filtered.length - 1, (i ?? 0) + d)))}
        onToggleExclude={onToggleExclude}
      />
    );
  }

  const isLoading = analyticsRef ? refQuery.isPending : directLoading;
  const errorMsg = analyticsRef ? (refQuery.isError ? refQuery.error.message : null) : directError;
  const total = analyticsRef ? (refQuery.data?.pages[0]?.total ?? filtered.length) : (directTotal ?? filtered.length);
  const hasMore = analyticsRef ? Boolean(refQuery.hasNextPage) : directHasMore;
  const fetchingMore = analyticsRef ? refQuery.isFetchingNextPage : directFetchingMore;
  const showTabs = Boolean(analyticsRef) || merged.some((i) => i.polarity || i.role);

  return (
    <div data-slot="evidence-rail" className="flex h-full min-h-0 flex-col bg-[var(--color-paper)] text-[13px]">
      <div className="shrink-0 space-y-2 border-b border-[var(--color-border-strong)] px-3.5 py-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="truncate text-[13.5px] font-semibold text-[var(--color-ink)]">{title}</h2>
            <p className="mt-0.5 truncate text-[11.5px] text-[var(--color-ink-muted)] tabular-nums">
              {scopeLabel ? `${scopeLabel} · ` : ""}
              {subtitle ?? `共 ${total.toLocaleString("zh-CN")} 条可追溯记录`}
            </p>
          </div>
          {onClose ? (
            <button type="button" onClick={onClose} aria-label="收起证据栏" className="rounded p-1 text-[var(--color-ink-muted)] hover:bg-[var(--color-inset)]">
              <X className="size-4" />
            </button>
          ) : null}
        </div>
        {excludedIds && excludedIds.size > 0 ? (
          <div className="flex items-center justify-between gap-2 rounded bg-[var(--color-caution-soft)] px-2.5 py-1 text-[11.5px] text-[var(--color-caution)]">
            <span>已排除 {excludedIds.size} 项样本</span>
            {onClearExclusions ? (
              <button type="button" onClick={onClearExclusions} className="inline-flex cursor-pointer items-center gap-1 font-semibold underline">
                <RotateCcw className="size-3" />恢复
              </button>
            ) : null}
          </div>
        ) : null}
        {showTabs ? (
          <div role="tablist" aria-label="证据视角" className="grid grid-cols-4 gap-1 rounded-[var(--radius-control)] bg-[var(--color-inset)] p-0.5 text-[11.5px]">
            {TABS.map(([k, lbl]) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`cursor-pointer rounded-[6px] py-1 font-medium ${tab === k ? "bg-[var(--color-paper)] text-[var(--color-ink)] shadow-[var(--shadow-xs)]" : "text-[var(--color-ink-muted)]"}`}>
                {lbl}
              </button>
            ))}
          </div>
        ) : null}
        <div className="flex items-center gap-1.5">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--color-ink-muted)]" />
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="筛选原句或作者…" aria-label="筛选证据" className="h-7.5 w-full rounded-[var(--radius-control)] bg-[var(--color-canvas)] pr-2 pl-8 text-[12px] ring-1 ring-[var(--color-border)] focus:outline-none" />
          </div>
          <select aria-label="排序" value={sort} onChange={(e) => setSort(e.target.value as "relevance" | "score" | "time")} className="h-7.5 cursor-pointer rounded-[var(--radius-control)] bg-[var(--color-inset)] px-2 text-[11.5px] font-medium text-[var(--color-ink-secondary)]">
            <option value="relevance">相关度</option>
            <option value="score">互动量</option>
            <option value="time">最新</option>
          </select>
        </div>
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-2.5 py-2">
        {isLoading ? (
          <p role="status" className="py-6 text-center text-xs text-[var(--color-ink-muted)]">正在检索原句…</p>
        ) : errorMsg ? (
          <div className="space-y-2 py-6 text-center">
            <p role="alert" className="text-xs text-[var(--color-danger)]">{errorMsg}</p>
            {(onRetry || analyticsRef) && <Button size="sm" variant="secondary" onClick={() => (analyticsRef ? void refQuery.refetch() : onRetry?.())}>重试</Button>}
          </div>
        ) : filtered.length === 0 ? (
          <p className="px-3 py-8 text-center text-xs leading-relaxed text-[var(--color-ink-muted)]">{search.trim() || tab !== "all" ? "无匹配记录。" : emptyHint}</p>
        ) : (
          <>
            <div style={{ height: `${virtualizer.getTotalSize()}px`, width: "100%", position: "relative" }}>
              {virtualizer.getVirtualItems().map((vRow) => {
                const item = filtered[vRow.index]!;
                const isExcl = Boolean(excludedIds?.has(item.id) || (item.rootId && excludedIds?.has(item.rootId)));
                return (
                  <div
                    key={`${item.id}-${vRow.index}`}
                    data-index={vRow.index}
                    ref={virtualizer.measureElement}
                    style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${vRow.start}px)` }}
                    className="pb-1.5"
                  >
                    <EvidenceRailCard
                      item={item}
                      search={search}
                      isExcluded={isExcl}
                      onOpen={() => setReadingIndex(vRow.index)}
                      onToggleExclude={onToggleExclude}
                    />
                  </div>
                );
              })}
            </div>
            {hasMore ? (
              <div className="pt-2 pb-3 text-center">
                <Button size="sm" variant="secondary" disabled={fetchingMore} onClick={() => (analyticsRef ? void refQuery.fetchNextPage() : onLoadMore?.())}>
                  {fetchingMore ? "加载中…" : "更多证据"}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
