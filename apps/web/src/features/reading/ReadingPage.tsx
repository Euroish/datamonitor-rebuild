import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { toast } from "sonner";
import type { ContentTranslationDto, FeedCardDto, FeedModeValue } from "@/api/contracts";
import {
  contentDetailQueryOptions,
  contentThreadQueryOptions,
  feedStreamQueryOptions,
  fetchMoreFeedStream,
  recordFeedEvent,
} from "@/api/queries";
import { useAuthSession } from "@/app/AuthSessionProvider";
import {
  isRealContentUuid,
  useContentTranslations,
  useTranslationPreference,
} from "@/features/translation/useContentTranslations";
import { Drawer } from "@/ui/Drawer";
import { FeedListPane } from "./FeedListPane";
import { ReaderPane } from "./ReaderPane";
import { DEMO_READING_ITEMS } from "./demoFixtures";
import {
  applyTranslationToReadingItem,
  mapContentDetailToReadingItem,
  mapLiveCardToReadingItem,
  type LaneFilter,
  type ReadingItem,
} from "./types";

/**
 * Folo × Readwise Editorial 2-pane Reading Workspace.
 * - ZERO ECharts imports (strict route isolation).
 * - Landing fires strictly 1 stream request in parallel with global /v1/auth/session.
 * - Selecting a live post loads full cleaned body (/v1/content/:id), thread (/thread),
 *   and detail Chinese translation (/translation?variant=detail) on demand.
 * - Supports `/?item=<uuid>` deep-link from ⌘K search with clean return-to-list navigation.
 */
export function ReadingPage() {
  const { authGeneration, isAuthenticated } = useAuthSession();
  const [searchParams, setSearchParams] = useSearchParams();
  const { preferChinese, toggleMode } = useTranslationPreference();

  const modeParam = searchParams.get("mode");
  const deepLinkItemId = searchParams.get("item");
  const mode: FeedModeValue =
    modeParam === "following" || modeParam === "hot" || modeParam === "explore"
      ? modeParam
      : "foryou";
  const isSavedFilter = modeParam === "saved";

  const [lane, setLane] = useState<LaneFilter>("all");
  const [selectedId, setSelectedId] = useState<string>(deepLinkItemId ?? "p-1");
  const [userInteractedItemId, setUserInteractedItemId] = useState<string | null>(
    isRealContentUuid(deepLinkItemId) ? deepLinkItemId : null,
  );
  const [mobileReaderOpen, setMobileReaderOpen] = useState(Boolean(deepLinkItemId));
  const [bookmarkedIds, setBookmarkedIds] = useState<Record<string, boolean>>({ "p-1": true });
  const [usefulIds, setUsefulIds] = useState<Record<string, boolean>>({});
  const [extraLiveCards, setExtraLiveCards] = useState<FeedCardDto[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMoreLive, setHasMoreLive] = useState(true);
  const [manualDetailTranslateId, setManualDetailTranslateId] = useState<string | null>(null);
  const [translateCommentsForId, setTranslateCommentsForId] = useState<string | null>(null);
  const [commentLimit, setCommentLimit] = useState(20);
  useEffect(() => { setCommentLimit(20); }, [selectedId]);

  useEffect(() => {
    setExtraLiveCards([]);
    setHasMoreLive(true);
  }, [mode, authGeneration]);

  useEffect(() => {
    if (deepLinkItemId) {
      setSelectedId(deepLinkItemId);
      if (isRealContentUuid(deepLinkItemId)) {
        setUserInteractedItemId(deepLinkItemId);
      }
      if (window.innerWidth < 1024) {
        setMobileReaderOpen(true);
      }
    }
  }, [deepLinkItemId]);

  const streamQuery = useQuery(feedStreamQueryOptions(mode, authGeneration));

  const liveCards = useMemo(() => {
    const base = streamQuery.data?.items ?? [];
    if (extraLiveCards.length === 0) return base;
    const seen = new Set(base.map((item) => item.id));
    return [...base, ...extraLiveCards.filter((item) => !seen.has(item.id))];
  }, [streamQuery.data?.items, extraLiveCards]);

  // Seed viewer bookmarked/useful state from live cards once loaded
  useEffect(() => {
    if (liveCards.length === 0) return;
    setBookmarkedIds((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const card of liveCards) {
        if (card.viewerState.bookmarked && !next[card.id]) {
          next[card.id] = true;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    setUsefulIds((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const card of liveCards) {
        if (card.viewerState.useful && !next[card.id]) {
          next[card.id] = true;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [liveCards]);

  // Only hydrate pending stream translations (zero extra call on landing unless backend marked pending!)
  const pendingStreamIds = useMemo(
    () =>
      liveCards
        .filter((card) => card.translation?.status === "pending" || card.translation?.status === "deferred")
        .map((card) => card.id),
    [liveCards],
  );
  const streamTranslations = useContentTranslations({
    ids: pendingStreamIds,
    variant: "card",
    enabled: preferChinese && pendingStreamIds.length > 0,
  });

  const [showSampleReading, setShowSampleReading] = useState(false);
  const isDemoPreview =
    showSampleReading && !streamQuery.isLoading && !streamQuery.isError && liveCards.length === 0;

  const articles = useMemo<readonly ReadingItem[]>(() => {
    if (liveCards.length > 0) {
      return liveCards.map((card) =>
        mapLiveCardToReadingItem(card, streamTranslations.map[card.id] ?? null),
      );
    }
    if (isDemoPreview) {
      return DEMO_READING_ITEMS;
    }
    return [];
  }, [liveCards, streamTranslations.map, isDemoPreview]);

  const filteredArticles = useMemo(() => {
    return articles.filter((item) => {
      if (isSavedFilter && !bookmarkedIds[item.id]) return false;
      if (lane === "info") return item.lane === "info";
      if (lane === "social") return item.lane === "social";
      if (lane === "media") return item.coverUrl !== null;
      return true;
    });
  }, [articles, isSavedFilter, bookmarkedIds, lane]);

  const listSelectedArticle = useMemo(() => {
    return filteredArticles.find((a) => a.id === selectedId) ?? filteredArticles[0] ?? null;
  }, [filteredArticles, selectedId]);

  const isStandaloneDeepLink = Boolean(
    deepLinkItemId && !articles.some((item) => item.id === deepLinkItemId),
  );

  // On-demand detail & thread fetch ONLY when user clicks a live item or opens a ?item=<uuid> deep link
  const detailTargetId =
    isStandaloneDeepLink && isRealContentUuid(deepLinkItemId)
      ? deepLinkItemId
      : userInteractedItemId &&
          listSelectedArticle?.id === userInteractedItemId &&
          isRealContentUuid(userInteractedItemId)
        ? userInteractedItemId
        : null;

  const detailQuery = useQuery(
    contentDetailQueryOptions(detailTargetId, authGeneration, Boolean(detailTargetId)),
  );
  const threadQuery = useQuery(
    contentThreadQueryOptions(detailTargetId, authGeneration, Boolean(detailTargetId)),
  );

  const shouldFetchDetailTranslation = Boolean(
    detailTargetId &&
      (manualDetailTranslateId === detailTargetId ||
        (preferChinese &&
          detailQuery.data &&
          detailQuery.data.translation?.status !== "ready" &&
          detailQuery.data.translation?.status !== "not_needed" &&
          detailQuery.data.translation?.status !== "unavailable")),
  );

  const detailTranslations = useContentTranslations({
    ids: detailTargetId ? [detailTargetId] : [], variant: "detail", enabled: shouldFetchDetailTranslation,
  });
  const detailTranslationQuery = { data: detailTargetId ? detailTranslations.map[detailTargetId] : undefined,
    isFetching: detailTranslations.isFetching || detailTranslations.hasPending };

  useEffect(() => {
    if (
      manualDetailTranslateId &&
      manualDetailTranslateId === detailTargetId &&
      detailTranslationQuery.data
    ) {
      if (["pending", "deferred"].includes(detailTranslationQuery.data.status)) return;
      if (detailTranslationQuery.data.status === "unavailable") {
        toast.info("当前服务器未开启自动翻译服务（MTranServer），已保留原文展示");
      } else if (detailTranslationQuery.data.status === "ready") {
        toast.success("已生成中文要点与摘要");
      }
      setManualDetailTranslateId(null);
    }
  }, [manualDetailTranslateId, detailTargetId, detailTranslationQuery.data]);

  const activeArticle = useMemo<ReadingItem | null>(() => {
    if (detailTargetId && detailQuery.data) {
      const effectiveTr: ContentTranslationDto | null =
        detailTranslationQuery.data ?? detailQuery.data.translation ?? null;
      return mapContentDetailToReadingItem(
        detailQuery.data.content,
        effectiveTr,
        threadQuery.data?.nodes,
        isStandaloneDeepLink ? null : listSelectedArticle,
      );
    }
    if (listSelectedArticle && detailTranslationQuery.data && detailTargetId === listSelectedArticle.id) {
      return applyTranslationToReadingItem(listSelectedArticle, detailTranslationQuery.data);
    }
    return listSelectedArticle;
  }, [
    detailTargetId,
    detailQuery.data,
    detailTranslationQuery.data,
    threadQuery.data?.nodes,
    isStandaloneDeepLink,
    listSelectedArticle,
  ]);

  // On-demand comment translation when user clicks "翻译评论"
  const activeCommentIds = useMemo(
    () => (activeArticle?.comments ?? []).slice(0, commentLimit).map((c) => c.id).filter(isRealContentUuid),
    [activeArticle, commentLimit],
  );
  const showTranslatedComments = Boolean(
    activeArticle && translateCommentsForId === activeArticle.id,
  );
  const commentTranslations = useContentTranslations({
    ids: activeCommentIds,
    variant: "body",
    enabled: showTranslatedComments && activeCommentIds.length > 0,
  });

  useEffect(() => {
    if (
      showTranslatedComments &&
      !commentTranslations.isFetching &&
      commentTranslations.hasUnavailable
    ) {
      toast.info("当前服务器未开启自动翻译服务（MTranServer），评论保持原文显示");
      setTranslateCommentsForId(null);
    }
  }, [showTranslatedComments, commentTranslations.isFetching, commentTranslations.hasUnavailable]);

  const toggleBookmark = useCallback(
    (id: string) => {
      setBookmarkedIds((prev) => {
        const nextSaved = !prev[id];
        if (isAuthenticated && isRealContentUuid(id) && nextSaved) {
          void recordFeedEvent("bookmark", id, authGeneration).catch(() => undefined);
        }
        toast(nextSaved ? "已加入稍后读" : "已从稍后读移除", {
          action: {
            label: "撤销",
            onClick: () => setBookmarkedIds((cur) => ({ ...cur, [id]: !nextSaved })),
          },
        });
        return { ...prev, [id]: nextSaved };
      });
    },
    [isAuthenticated, authGeneration],
  );

  const toggleUseful = useCallback(
    (id: string) => {
      setUsefulIds((prev) => {
        const next = !prev[id];
        if (next) {
          if (isAuthenticated && isRealContentUuid(id)) {
            void recordFeedEvent("useful", id, authGeneration).catch(() => undefined);
          }
          toast.success("已记录「有用」反馈");
        }
        return { ...prev, [id]: next };
      });
    },
    [isAuthenticated, authGeneration],
  );

  const handleSelectArticle = useCallback(
    (id: string) => {
      setSelectedId(id);
      if (isRealContentUuid(id)) {
        setUserInteractedItemId(id);
        if (isAuthenticated) {
          void recordFeedEvent("open", id, authGeneration).catch(() => undefined);
        }
      }
      if (deepLinkItemId) {
        const nextParams = new URLSearchParams(searchParams);
        nextParams.delete("item");
        setSearchParams(nextParams, { replace: true });
      }
      if (window.innerWidth < 1024) {
        setMobileReaderOpen(true);
      }
    },
    [isAuthenticated, authGeneration, deepLinkItemId, searchParams, setSearchParams],
  );

  const handleBackFromStandalone = useCallback(() => {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete("item");
    setSearchParams(nextParams, { replace: true });
    if (filteredArticles[0]) {
      setSelectedId(filteredArticles[0].id);
    }
  }, [searchParams, setSearchParams, filteredArticles]);

  const handleLoadMore = async () => {
    if (loadingMore || liveCards.length === 0) return;
    setLoadingMore(true);
    try {
      const next = await fetchMoreFeedStream(
        mode,
        liveCards.map((c) => c.id),
        authGeneration,
      );
      const existing = new Set(liveCards.map((c) => c.id));
      const fresh = next.items.filter((item) => !existing.has(item.id));
      if (fresh.length === 0) {
        setHasMoreLive(false);
        toast.info("已经到底，暂无更多新内容");
      } else {
        setExtraLiveCards((prev) => [...prev, ...fresh]);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加载更多失败");
    } finally {
      setLoadingMore(false);
    }
  };

  // Keyboard reading ergonomics: J/K step items, B bookmark, O open original URL
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || filteredArticles.length === 0) return;

      const currentIdx = activeArticle
        ? filteredArticles.findIndex((item) => item.id === activeArticle.id)
        : 0;

      if (e.key === "j" || e.key === "J") {
        e.preventDefault();
        const nextItem = filteredArticles[Math.min(filteredArticles.length - 1, currentIdx + 1)];
        if (nextItem) handleSelectArticle(nextItem.id);
      } else if (e.key === "k" || e.key === "K") {
        e.preventDefault();
        const prevItem = filteredArticles[Math.max(0, currentIdx - 1)];
        if (prevItem) handleSelectArticle(prevItem.id);
      } else if ((e.key === "b" || e.key === "B") && activeArticle) {
        e.preventDefault();
        toggleBookmark(activeArticle.id);
      } else if (
        (e.key === "o" || e.key === "O") &&
        activeArticle?.url &&
        activeArticle.url !== "#"
      ) {
        e.preventDefault();
        window.open(activeArticle.url, "_blank", "noopener,noreferrer");
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [filteredArticles, activeArticle, toggleBookmark, handleSelectArticle]);

  const viewTitle = isSavedFilter
    ? "稍后读"
    : mode === "following"
      ? "我的订阅"
      : mode === "hot"
        ? "全网热门"
        : mode === "explore"
          ? "探索发现"
          : "今日阅读";

  const errorMessage =
    streamQuery.isError && streamQuery.error instanceof Error
      ? streamQuery.error.message
      : streamQuery.isError
        ? "无法连接后端内容流接口"
        : null;

  return (
    <div
      data-slot="reading-workspace"
      className="flex h-full min-h-0 w-full overflow-hidden bg-[var(--color-canvas)]"
    >
      {/* Pane 1: Warm Alabaster Virtualized Feed List */}
      <div className="h-full min-h-0 w-full shrink-0 border-r border-[var(--color-border-subtle)] lg:w-[410px] xl:w-[445px]">
        <FeedListPane
          viewTitle={viewTitle}
          items={filteredArticles}
          activeId={activeArticle?.id ?? null}
          lane={lane}
          onLaneChange={setLane}
          preferChinese={preferChinese}
          onTogglePreferChinese={toggleMode}
          bookmarkedIds={bookmarkedIds}
          isLoading={streamQuery.isLoading}
          isFetching={streamQuery.isFetching}
          isDemoPreview={isDemoPreview}
          errorMessage={errorMessage}
          hasMore={!isDemoPreview && liveCards.length > 0 && hasMoreLive && !isSavedFilter}
          loadingMore={loadingMore}
          onLoadMore={() => void handleLoadMore()}
          onRefresh={() => {
            setExtraLiveCards([]);
            setHasMoreLive(true);
            void streamQuery.refetch();
          }}
          onSelect={handleSelectArticle}
        />
      </div>

      {/* Pane 2: Desktop Warm Editorial Paper Reader */}
      <section
        aria-label="正文阅读"
        data-slot="reader-pane"
        className="hidden h-full min-h-0 min-w-0 flex-1 bg-[var(--color-paper)] lg:block"
      >
        {activeArticle ? (
          <ReaderPane
            article={activeArticle}
            isBookmarked={Boolean(bookmarkedIds[activeArticle.id])}
            isUseful={Boolean(usefulIds[activeArticle.id])}
            preferChinese={preferChinese}
            onToggleLang={toggleMode}
            onToggleBookmark={() => toggleBookmark(activeArticle.id)}
            onToggleUseful={() => toggleUseful(activeArticle.id)}
            isDetailLoading={detailQuery.isFetching && detailTargetId === activeArticle.id}
            isThreadLoading={threadQuery.isFetching && detailTargetId === activeArticle.id}
            isTranslating={
              detailTranslationQuery.isFetching && detailTargetId === activeArticle.id
            }
            onRequestTranslation={() => {
              if (!isRealContentUuid(activeArticle.id)) return;
              setUserInteractedItemId(activeArticle.id);
              setManualDetailTranslateId(activeArticle.id);
              if (!preferChinese) toggleMode();
            }}
            backBannerLabel={isStandaloneDeepLink ? `返回「${viewTitle}」` : null}
            onBackFromItem={isStandaloneDeepLink ? handleBackFromStandalone : undefined}
            commentTranslations={commentTranslations.map}
            commentLimit={commentLimit}
            onShowMoreComments={() => setCommentLimit(n => n + 20)}
            showTranslatedComments={showTranslatedComments}
            translatingComments={commentTranslations.isFetching}
            onToggleTranslateComments={() => {
              setTranslateCommentsForId((cur) =>
                cur === activeArticle.id ? null : activeArticle.id,
              );
            }}
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center text-[13.5px] text-[var(--color-ink-muted)]">
            <p>
              {liveCards.length === 0 && !streamQuery.isLoading && !streamQuery.isError
                ? "当前阅读流暂无可展示内容。"
                : "从左侧列表选择任意文章或帖子开始阅读"}
            </p>
            {liveCards.length === 0 && !streamQuery.isLoading && !streamQuery.isError ? (
              <button
                type="button"
                onClick={() => setShowSampleReading(true)}
                className="cursor-pointer rounded-full bg-[var(--color-inset)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--color-ink)] transition-colors hover:bg-[var(--color-surface-hover)]"
              >
                体验示例阅读内容
              </button>
            ) : null}
          </div>
        )}
      </section>

      {/* Mobile Reader Drawer */}
      <Drawer
        open={mobileReaderOpen && activeArticle !== null}
        onOpenChange={(next) => {
          setMobileReaderOpen(next);
          if (!next && isStandaloneDeepLink) {
            handleBackFromStandalone();
          }
        }}
        title={activeArticle?.sourceLabel ?? "阅读详情"}
        description={activeArticle?.community ?? undefined}
      >
        {activeArticle ? (
          <ReaderPane
            article={activeArticle}
            compact
            isBookmarked={Boolean(bookmarkedIds[activeArticle.id])}
            isUseful={Boolean(usefulIds[activeArticle.id])}
            preferChinese={preferChinese}
            onToggleLang={toggleMode}
            onToggleBookmark={() => toggleBookmark(activeArticle.id)}
            onToggleUseful={() => toggleUseful(activeArticle.id)}
            isDetailLoading={detailQuery.isFetching && detailTargetId === activeArticle.id}
            isThreadLoading={threadQuery.isFetching && detailTargetId === activeArticle.id}
            isTranslating={
              detailTranslationQuery.isFetching && detailTargetId === activeArticle.id
            }
            onRequestTranslation={() => {
              if (!isRealContentUuid(activeArticle.id)) return;
              setUserInteractedItemId(activeArticle.id);
              setManualDetailTranslateId(activeArticle.id);
              if (!preferChinese) toggleMode();
            }}
            commentTranslations={commentTranslations.map}
            commentLimit={commentLimit}
            onShowMoreComments={() => setCommentLimit(n => n + 20)}
            showTranslatedComments={showTranslatedComments}
            translatingComments={commentTranslations.isFetching}
            onToggleTranslateComments={() => {
              setTranslateCommentsForId((cur) =>
                cur === activeArticle.id ? null : activeArticle.id,
              );
            }}
          />
        ) : null}
      </Drawer>
    </div>
  );
}
