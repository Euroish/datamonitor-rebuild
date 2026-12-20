import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import type { ContentTranslationDto, FeedModeValue } from "@/api/contracts";
import {
  contentDetailQueryOptions,
  contentThreadQueryOptions,
  feedStreamQueryOptions,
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
import { HotTrendsBoard } from "./HotTrendsBoard";
import { ReaderPane } from "./ReaderPane";
import { savedAnnotationsOptions, useFavorite } from "./useFavorite";
import { DEMO_READING_ITEMS } from "./demoFixtures";
import {
  applyTranslationToReadingItem,
  mapContentDetailToReadingItem,
  mapLiveCardToReadingItem,
  type LaneFilter,
  type ReadingItem,
} from "./types";

const Market = lazy(() =>
  import("./MarketDiscoverWorkspace").then((m) => ({
    default: m.MarketDiscoverWorkspace,
  })),
);

export function ReadingPage() {
  const [params] = useSearchParams();
  const { authGeneration, status } = useAuthSession();
  const pathname = useLocation().pathname;
  if (
    (pathname === "/feed" && !params.has("mode") && !params.has("item") && !params.has("lane")) ||
    params.get("mode") === "trending"
  ) {
    return <HotTrendsBoard variant="full" />;
  }
  if (
    pathname === "/feed" ||
    params.has("mode") ||
    params.has("item") ||
    params.has("lane")
  ) {
    return <ReaderWorkspace />;
  }
  const loading = <p className="p-6 text-sm text-[var(--color-ink-secondary)]" role="status">正在加载社区发现…</p>;
  if (status === "loading") return loading;
  return (
    <Suspense fallback={loading}>
      <Market key={authGeneration} />
    </Suspense>
  );
}

function ReaderWorkspace() {
  const { authGeneration, isAuthenticated, openAuthPrompt } = useAuthSession();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const { preferChinese, toggleMode } = useTranslationPreference();

  const modeParam = searchParams.get("mode");
  const deepLinkItemId = searchParams.get("item");
  const navigate = useNavigate();
  const origin = useLocation().state?.readingOrigin;
  const fromLibrary = Boolean(deepLinkItemId && origin);
  const mode: FeedModeValue =
    modeParam === "following" || modeParam === "hot" || modeParam === "explore"
      ? modeParam
      : "foryou";
  const isSavedFilter = modeParam === "saved";

  const laneParam = searchParams.get("lane");
  const lane: LaneFilter = laneParam === "info" || laneParam === "social" || laneParam === "media" || laneParam === "all" ? laneParam : isSavedFilter ? "all" : mode === 'hot' ? 'social' : "info";
  const setLane = (value: LaneFilter) => {
    const next = new URLSearchParams(searchParams);
    next.set("lane", value);
    next.delete("item");
    setSearchParams(next);
    setMobileReaderOpen(false);
  };
  const [selectedId, setSelectedId] = useState<string>(deepLinkItemId ?? "p-1");
  const [desktopReader, setDesktopReader] = useState(() => window.matchMedia('(min-width: 1024px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(min-width: 1024px)');
    const change = () => setDesktopReader(media.matches);
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  const [mobileReaderOpen, setMobileReaderOpen] = useState(Boolean(deepLinkItemId));
  const [usefulIds, setUsefulIds] = useState<Record<string, boolean>>({});
  const [manualDetailTranslateId, setManualDetailTranslateId] = useState<string | null>(null);
  const [translateCommentsForId, setTranslateCommentsForId] = useState<string | null>(null);
  const [commentLimit, setCommentLimit] = useState(20);
  const [visibleIds, setVisibleIds] = useState<string[]>([]);
  const onVisibleIdsChange = useCallback((ids: string[]) => setVisibleIds(previous =>
    previous.join(",") === ids.join(",") ? previous : ids), []);
  useEffect(() => { setCommentLimit(20); }, [selectedId]);

  useEffect(() => {
    if (deepLinkItemId) {
      setSelectedId(deepLinkItemId);
      if (window.innerWidth < 1024) {
        setMobileReaderOpen(true);
      }
    }
  }, [deepLinkItemId]);

  const channelScope = lane === "info" || lane === "social" ? lane : "all";
  const streamOptions = feedStreamQueryOptions(mode, authGeneration, channelScope);
  const streamQuery = useInfiniteQuery({ ...streamOptions, enabled: !isSavedFilter && (mode !== "following" || isAuthenticated) });
  const savedQuery = useQuery(savedAnnotationsOptions(authGeneration, isSavedFilter && isAuthenticated));
  const liveCards = useMemo(() => [...new Map((streamQuery.data?.pages ?? [])
    .flatMap(page => page.items).map(card => [card.id, card])).values()], [streamQuery.data]);
  const bookmarkedIds = useMemo(() => Object.fromEntries([
    ...liveCards.map(card => [card.id, card.viewerState.bookmarked] as const),
    ...(savedQuery.data ?? []).map(item => [item.content_id, item.favorite] as const),
  ]), [liveCards, savedQuery.data]);

  // Seed viewer bookmarked/useful state from live cards once loaded
  useEffect(() => {
    if (liveCards.length === 0) return;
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
        .filter(card => visibleIds.includes(card.id))
        .filter((card) => card.translation?.status === "pending" || card.translation?.status === "deferred")
        .map((card) => card.id),
    [liveCards, visibleIds],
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
    if (isSavedFilter) return (savedQuery.data ?? []).filter(item => item.favorite).map(item => ({
      id: item.content_id, platform: "", isLiveRecord: true, cardLayout: "compact_signal", lane: "info",
      sourceLabel: "收藏", sourceMono: "", sourceTone: "", community: null, authorHandle: "",
      publishedLabel: "", isFetchedTimeOnly: true, completeness: "仅标题",
      headline: item.title ?? "已收藏内容", tldr: item.body_text?.slice(0, 200) ?? "", keyPoints: [],
      translationStatus: null, body: [], coverUrl: null, images: [], corroborationCount: 1,
      primaryMetric: "", commentsLabel: "", collectedComments: 0, reportedComments: null, comments: [], url: "#",
    } satisfies ReadingItem));
    if (liveCards.length > 0) {
      return liveCards.map((card) =>
        mapLiveCardToReadingItem(card, streamTranslations.map[card.id] ?? null),
      );
    }
    if (isDemoPreview) {
      return DEMO_READING_ITEMS;
    }
    return [];
  }, [liveCards, streamTranslations.map, isDemoPreview, isSavedFilter, savedQuery.data]);

  const filteredArticles = useMemo(() => {
    return articles.filter((item) => {
      if (lane === "info") return item.lane === "info";
      if (lane === "social") return item.lane === "social";
      if (lane === "media") return item.coverUrl !== null;
      return true;
    });
  }, [articles, lane]);

  const listSelectedArticle = useMemo(() => {
    return filteredArticles.find((a) => a.id === selectedId) ?? filteredArticles[0] ?? null;
  }, [filteredArticles, selectedId]);

  const isStandaloneDeepLink = Boolean(
    deepLinkItemId && (fromLibrary || !filteredArticles.some((item) => item.id === deepLinkItemId)),
  );

  // Automatic and manual selection use the same detail record whenever the reader is visible.
  const currentItemId = isStandaloneDeepLink ? deepLinkItemId : listSelectedArticle?.id;
  const detailTargetId = (desktopReader || mobileReaderOpen) && isRealContentUuid(currentItemId)
    ? currentItemId! : null;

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
    initialMap: detailTargetId ? { [detailTargetId]: detailQuery.data?.translation } : undefined,
  });
  const detailTranslationQuery = { data: detailTargetId ? detailTranslations.map[detailTargetId] : undefined,
    isFetching: detailTranslations.isSubmitting || detailTranslations.hasPending };

  useEffect(() => {
    if (
      manualDetailTranslateId &&
      manualDetailTranslateId === detailTargetId &&
      detailTranslationQuery.data
    ) {
      if (["pending", "deferred"].includes(detailTranslationQuery.data.status)) return;
      if (detailTranslationQuery.data.status === "unavailable") {
        toast.info("当前摘要暂不可译，已保留原文。");
      } else if (detailTranslationQuery.data.status === "ready") {
        toast.success("已生成中文要点与摘要");
      }
      setManualDetailTranslateId(null);
    }
  }, [manualDetailTranslateId, detailTargetId, detailTranslationQuery.data]);

  const activeArticle = useMemo<ReadingItem | null>(() => {
    if (detailTargetId && detailQuery.data) {
      const effectiveTr: ContentTranslationDto | null =
        detailTranslations.hasInvalidSource ? null : detailTranslationQuery.data ?? detailQuery.data.translation ?? null;
      return mapContentDetailToReadingItem(
        detailQuery.data.content,
        effectiveTr,
        threadQuery.data?.nodes,
        isStandaloneDeepLink || detailTranslations.hasInvalidSource ? null : listSelectedArticle,
      );
    }
    if (isStandaloneDeepLink && detailTargetId) return null;
    if (listSelectedArticle && detailTranslationQuery.data && detailTargetId === listSelectedArticle.id) {
      return applyTranslationToReadingItem(listSelectedArticle, detailTranslationQuery.data);
    }
    return listSelectedArticle;
  }, [
    detailTargetId,
    detailQuery.data,
    detailTranslationQuery.data,
    detailTranslations.hasInvalidSource,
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
      toast.info("当前评论暂不可译，已保留原文。");
      setTranslateCommentsForId(null);
    }
  }, [showTranslatedComments, commentTranslations.isFetching, commentTranslations.hasUnavailable]);

  const favorite = useFavorite(activeArticle && isRealContentUuid(activeArticle.id) ? activeArticle.id : null,
    Boolean(activeArticle && bookmarkedIds[activeArticle.id]));
  const toggleBookmark = favorite.toggle;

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
        if (isAuthenticated) {
          void recordFeedEvent("open", id, authGeneration).catch(() => undefined);
        }
      }
      if (isRealContentUuid(id) && deepLinkItemId !== id) {
        const nextParams = new URLSearchParams(searchParams);
        nextParams.set("item", id);
        setSearchParams(nextParams, { replace: true });
      }
      if (window.innerWidth < 1024) {
        setMobileReaderOpen(true);
      }
    },
    [isAuthenticated, authGeneration, deepLinkItemId, searchParams, setSearchParams],
  );

  const handleBackFromStandalone = useCallback(() => {
    if (fromLibrary) { void navigate(-1); return; }
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete("item");
    setSearchParams(nextParams, { replace: true });
    if (filteredArticles[0]) {
      setSelectedId(filteredArticles[0].id);
    }
  }, [searchParams, setSearchParams, filteredArticles, fromLibrary, navigate]);

  const handleLoadMore = () => {
    if (streamQuery.hasNextPage && !streamQuery.isFetching) void streamQuery.fetchNextPage({ cancelRefetch: false });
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
        favorite.toggle();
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
        ? lane === "info" ? "热门文章" : lane === "social" ? "热门讨论" : "热门内容"
        : mode === "explore"
          ? "探索发现"
          : "信息流";

  const backLabel = fromLibrary ? `返回${origin}` : `返回「${viewTitle}」`;
  if (isStandaloneDeepLink && detailTargetId && !activeArticle) {
    return (
      <main className="space-y-4 p-6">
        <button className="underline" onClick={handleBackFromStandalone}>{backLabel}</button>
        {detailQuery.isError ? (
          <p role="alert">原文暂不可读 · <button className="underline" onClick={() => void detailQuery.refetch()}>重试</button></p>
        ) : <p role="status">正在读取原文…</p>}
      </main>
    );
  }

  const errorMessage =
    isSavedFilter && savedQuery.error instanceof Error ? savedQuery.error.message :
    ((isSavedFilter || mode === "following") && !isAuthenticated) ? "登录后可查看收藏与订阅。" :
    streamQuery.isError && streamQuery.error instanceof Error
      ? streamQuery.error.message
      : streamQuery.isError
        ? "暂时无法加载阅读列表"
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
          effectiveWindow={isSavedFilter ? undefined : streamQuery.data?.pages[0]?.window}
          items={filteredArticles}
          activeId={activeArticle?.id ?? null}
          lane={lane}
          onLaneChange={setLane}
          preferChinese={preferChinese}
          onTogglePreferChinese={toggleMode}
          bookmarkedIds={activeArticle ? { ...bookmarkedIds, [activeArticle.id]: favorite.favorite } : bookmarkedIds}
          onVisibleIdsChange={onVisibleIdsChange}
          isLoading={isSavedFilter ? savedQuery.isLoading : streamQuery.isLoading}
          isFetching={isSavedFilter ? savedQuery.isFetching : streamQuery.isFetching}
          isDemoPreview={isDemoPreview}
          errorMessage={errorMessage}
          translationMessage={streamTranslations.errorMessage}
          onRetryTranslation={streamTranslations.retry}
          hasMore={!isDemoPreview && Boolean(streamQuery.hasNextPage) && !isSavedFilter}
          loadingMore={streamQuery.isFetchingNextPage}
          onLoadMore={handleLoadMore}
          endMessage={!isSavedFilter && liveCards.length && !streamQuery.hasNextPage ? "当前推荐范围暂无更多内容。" : null}
          onRefresh={() => {
            if (isSavedFilter) void savedQuery.refetch();
            else void queryClient.resetQueries({ queryKey: streamOptions.queryKey, exact: true });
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
            detailError={detailQuery.isError ? detailQuery.error.message : null}
            onRetryDetail={() => void detailQuery.refetch()}
            isBookmarked={favorite.favorite}
            savingBookmark={favorite.pending}
            translationMessage={detailTranslations.errorMessage}
            isSubmittingTranslation={detailTranslations.isSubmitting}
            translationRetryable={detailTranslations.canRetry}
            isUseful={Boolean(usefulIds[activeArticle.id])}
            preferChinese={preferChinese}
            onToggleLang={toggleMode}
            onToggleBookmark={favorite.toggle}
            onToggleUseful={() => toggleUseful(activeArticle.id)}
            isDetailLoading={detailQuery.isFetching && detailTargetId === activeArticle.id}
            isThreadLoading={threadQuery.isFetching && detailTargetId === activeArticle.id}
            isTranslating={
              detailTranslationQuery.isFetching && detailTargetId === activeArticle.id
            }
            onRequestTranslation={() => {
              if (!isRealContentUuid(activeArticle.id)) return;
              if (!isAuthenticated) { openAuthPrompt("登录后生成译文"); return; }
              detailTranslations.retry();
              setManualDetailTranslateId(activeArticle.id);
              if (!preferChinese) toggleMode();
            }}
            backBannerLabel={isStandaloneDeepLink ? backLabel : null}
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
                ? "这里还没有可读的内容。"
                : "从左侧列表选择任意文章或帖子开始阅读"}
            </p>
            {liveCards.length === 0 && !streamQuery.isLoading && !streamQuery.isError ? (
              <button
                type="button"
                onClick={() => setShowSampleReading(true)}
                className="cursor-pointer rounded-full bg-[var(--color-inset)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--color-ink)] transition-colors hover:bg-[var(--color-surface-hover)]"
              >
                看看阅读示例
              </button>
            ) : null}
          </div>
        )}
      </section>

      {/* Mobile Reader Drawer */}
      <Drawer
        open={!desktopReader && mobileReaderOpen && activeArticle !== null}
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
            backBannerLabel={fromLibrary ? backLabel : null}
            onBackFromItem={fromLibrary ? handleBackFromStandalone : undefined}
            detailError={detailQuery.isError ? detailQuery.error.message : null}
            onRetryDetail={() => void detailQuery.refetch()}
            isBookmarked={favorite.favorite}
            savingBookmark={favorite.pending}
            translationMessage={detailTranslations.errorMessage}
            isSubmittingTranslation={detailTranslations.isSubmitting}
            translationRetryable={detailTranslations.canRetry}
            isUseful={Boolean(usefulIds[activeArticle.id])}
            preferChinese={preferChinese}
            onToggleLang={toggleMode}
            onToggleBookmark={favorite.toggle}
            onToggleUseful={() => toggleUseful(activeArticle.id)}
            isDetailLoading={detailQuery.isFetching && detailTargetId === activeArticle.id}
            isThreadLoading={threadQuery.isFetching && detailTargetId === activeArticle.id}
            isTranslating={
              detailTranslationQuery.isFetching && detailTargetId === activeArticle.id
            }
            onRequestTranslation={() => {
              if (!isRealContentUuid(activeArticle.id)) return;
              if (!isAuthenticated) { openAuthPrompt("登录后生成译文"); return; }
              detailTranslations.retry();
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
