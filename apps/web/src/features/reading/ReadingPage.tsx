import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { toast } from "sonner";
import type { FeedModeValue } from "@/api/contracts";
import { feedStreamQueryOptions } from "@/api/queries";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Drawer } from "@/ui/Drawer";
import { FeedListPane } from "./FeedListPane";
import { ReaderPane } from "./ReaderPane";
import { DEMO_READING_ITEMS } from "./demoFixtures";
import { mapLiveCardToReadingItem, type LaneFilter, type ReadingItem } from "./types";

/**
 * Folo × Readwise Editorial 2-pane Reading Workspace.
 * - ZERO ECharts imports (strict route isolation).
 * - Fires strictly 1 stream request in parallel with global /v1/auth/session.
 * - Explicit demo preview badge when live API returns 0 items (never silently hides real errors).
 */
export function ReadingPage() {
  const { authGeneration } = useAuthSession();
  const [searchParams] = useSearchParams();
  const modeParam = searchParams.get("mode");
  const mode: FeedModeValue =
    modeParam === "following" || modeParam === "hot" || modeParam === "explore"
      ? modeParam
      : "foryou";
  const isSavedFilter = modeParam === "saved";

  const [lane, setLane] = useState<LaneFilter>("all");
  const [selectedId, setSelectedId] = useState<string>("p-1");
  const [mobileReaderOpen, setMobileReaderOpen] = useState(false);
  const [bookmarkedIds, setBookmarkedIds] = useState<Record<string, boolean>>({ "p-1": true });
  const [usefulIds, setUsefulIds] = useState<Record<string, boolean>>({});
  const [showOriginalLang, setShowOriginalLang] = useState(false);

  const streamQuery = useQuery(feedStreamQueryOptions(mode, authGeneration));

  const liveItems = streamQuery.data?.items ?? [];
  const isDemoPreview = !streamQuery.isLoading && !streamQuery.isError && liveItems.length === 0;

  const articles = useMemo<readonly ReadingItem[]>(() => {
    if (liveItems.length > 0) {
      return liveItems.map(mapLiveCardToReadingItem);
    }
    if (isDemoPreview) {
      return DEMO_READING_ITEMS;
    }
    return [];
  }, [liveItems, isDemoPreview]);

  const filteredArticles = useMemo(() => {
    return articles.filter((item) => {
      if (isSavedFilter && !bookmarkedIds[item.id]) return false;
      if (lane === "info") return item.lane === "info";
      if (lane === "social") return item.lane === "social";
      return true;
    });
  }, [articles, isSavedFilter, bookmarkedIds, lane]);

  const activeArticle = useMemo(() => {
    return filteredArticles.find((a) => a.id === selectedId) ?? filteredArticles[0] ?? null;
  }, [filteredArticles, selectedId]);

  const toggleBookmark = useCallback((id: string) => {
    setBookmarkedIds((prev) => {
      const nextSaved = !prev[id];
      toast(nextSaved ? "已加入稍后读" : "已从稍后读移除", {
        action: {
          label: "撤销",
          onClick: () => setBookmarkedIds((cur) => ({ ...cur, [id]: !nextSaved })),
        },
      });
      return { ...prev, [id]: nextSaved };
    });
  }, []);

  const toggleUseful = useCallback((id: string) => {
    setUsefulIds((prev) => {
      const next = !prev[id];
      if (next) toast.success("已记录「有用」反馈");
      return { ...prev, [id]: next };
    });
  }, []);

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
        const next = filteredArticles[Math.min(filteredArticles.length - 1, currentIdx + 1)];
        if (next) setSelectedId(next.id);
      } else if (e.key === "k" || e.key === "K") {
        const prev = filteredArticles[Math.max(0, currentIdx - 1)];
        if (prev) setSelectedId(prev.id);
      } else if ((e.key === "b" || e.key === "B") && activeArticle) {
        toggleBookmark(activeArticle.id);
      } else if ((e.key === "o" || e.key === "O") && activeArticle && activeArticle.url !== "#") {
        window.open(activeArticle.url, "_blank", "noopener,noreferrer");
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [filteredArticles, activeArticle, toggleBookmark]);

  const viewTitle = isSavedFilter
    ? "稍后读"
    : mode === "following"
      ? "关注动态"
      : mode === "hot"
        ? "全网热门"
        : "全部推荐";

  const errorMessage = streamQuery.isError
    ? streamQuery.error instanceof Error
      ? streamQuery.error.message
      : "请求内容流失败"
    : null;

  return (
    <div data-slot="reading-workspace" className="flex h-full min-h-0 flex-1 overflow-hidden">
      <FeedListPane
        viewTitle={viewTitle}
        items={filteredArticles}
        activeId={activeArticle?.id ?? null}
        lane={lane}
        onLaneChange={setLane}
        bookmarkedIds={bookmarkedIds}
        isLoading={streamQuery.isLoading}
        isFetching={streamQuery.isFetching}
        isDemoPreview={isDemoPreview}
        errorMessage={errorMessage}
        onRefresh={() => void streamQuery.refetch()}
        onSelect={(id) => {
          setSelectedId(id);
          if (window.innerWidth < 1024) {
            setMobileReaderOpen(true);
          }
        }}
      />

      <article
        aria-label="阅读详情"
        data-slot="readwise-reader-pane"
        className="hidden h-full min-w-0 flex-1 flex-col bg-[var(--color-paper)] lg:flex"
      >
        {activeArticle ? (
          <ReaderPane
            article={activeArticle}
            isBookmarked={Boolean(bookmarkedIds[activeArticle.id])}
            isUseful={Boolean(usefulIds[activeArticle.id])}
            showOriginalLang={showOriginalLang}
            onToggleLang={() => setShowOriginalLang((prev) => !prev)}
            onToggleBookmark={() => toggleBookmark(activeArticle.id)}
            onToggleUseful={() => toggleUseful(activeArticle.id)}
          />
        ) : null}
      </article>

      <Drawer
        open={mobileReaderOpen && activeArticle !== null}
        onOpenChange={setMobileReaderOpen}
        title={activeArticle?.sourceLabel ?? "阅读详情"}
        description={activeArticle?.publishedLabel}
      >
        {activeArticle ? (
          <ReaderPane
            article={activeArticle}
            compact
            isBookmarked={Boolean(bookmarkedIds[activeArticle.id])}
            isUseful={Boolean(usefulIds[activeArticle.id])}
            showOriginalLang={showOriginalLang}
            onToggleLang={() => setShowOriginalLang((prev) => !prev)}
            onToggleBookmark={() => toggleBookmark(activeArticle.id)}
            onToggleUseful={() => toggleUseful(activeArticle.id)}
          />
        ) : null}
      </Drawer>
    </div>
  );
}
