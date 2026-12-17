import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  contentDetailQueryOptions,
  contentThreadQueryOptions,
} from "@/api/queries";
import { useAuthSession } from "@/app/AuthSessionProvider";
import {
  isRealContentUuid,
  useContentTranslations,
  useTranslationPreference,
} from "@/features/translation/useContentTranslations";
import { Drawer } from "@/ui/Drawer";
import { ReaderPane } from "./ReaderPane";
import { useFavorite } from "./useFavorite";
import { mapContentDetailToReadingItem, type ReadingItem } from "./types";

export interface PostReaderDrawerSeed {
  id: string;
  platform: string;
  title: string;
  snippet?: string | null;
  url?: string | null;
  publishedAt?: string | null;
  community?: string | null;
  authorHandle?: string | null;
  imageUrl?: string | null;
}

interface PostReaderDrawerProps {
  seed: PostReaderDrawerSeed | null;
  onClose: () => void;
}

/**
 * Shared in-app Post Reader Drawer used by Open Topics and Monitors so clicking any post
 * opens full text, crawled images, thread comments, and Chinese translation without tab-bounce.
 */
export function PostReaderDrawer({ seed, onClose }: PostReaderDrawerProps) {
  return (
    <Drawer open={seed !== null} onOpenChange={open => { if (!open) onClose(); }}
      size="wide" title={seed?.community ?? "帖子详情"} description="完整正文、配图与原帖评论">
      {seed && <PostReader key={seed.id} seed={seed}/>}
    </Drawer>
  );
}

export function PostReader({ seed }: { seed: PostReaderDrawerSeed }) {
  const { authGeneration, isAuthenticated, openAuthPrompt } = useAuthSession();
  const { preferChinese, toggleMode } = useTranslationPreference();
  const [useful, setUseful] = useState(false);
  const [manualTranslate, setManualTranslate] = useState(false);
  const [showTranslatedComments, setShowTranslatedComments] = useState(false);
  const [commentLimit, setCommentLimit] = useState(20);

  const realId = seed && isRealContentUuid(seed.id) ? seed.id : null;

  useEffect(() => {
    setUseful(false);
    setManualTranslate(false);
    setShowTranslatedComments(false);
    setCommentLimit(20);
  }, [seed?.id]);

  const favorite = useFavorite(realId);
  const detailQuery = useQuery(contentDetailQueryOptions(realId, authGeneration, Boolean(realId)));
  const threadQuery = useQuery(contentThreadQueryOptions(realId, authGeneration, Boolean(realId)));

  const shouldTranslateDetail = Boolean(
    realId &&
      (manualTranslate ||
        (preferChinese &&
          detailQuery.data &&
          detailQuery.data.translation?.status !== "ready" &&
          detailQuery.data.translation?.status !== "not_needed" &&
          detailQuery.data.translation?.status !== "unavailable")),
  );

  const detailTranslations = useContentTranslations({
    ids: realId ? [realId] : [], variant: "detail", enabled: shouldTranslateDetail,
    initialMap: realId ? { [realId]: detailQuery.data?.translation } : undefined,
  });
  const detailTranslationQuery = { data: realId ? detailTranslations.map[realId] : undefined,
    isFetching: detailTranslations.isSubmitting || detailTranslations.hasPending };

  useEffect(() => {
    if (manualTranslate && detailTranslationQuery.data) {
      if (["pending", "deferred"].includes(detailTranslationQuery.data.status)) return;
      if (detailTranslationQuery.data.status === "unavailable") {
        toast.info("当前摘要暂不可译，已保留原文。");
      } else if (detailTranslationQuery.data.status === "ready") {
        toast.success("已生成中文摘要与要点");
      }
      setManualTranslate(false);
    }
  }, [manualTranslate, detailTranslationQuery.data]);

  const fallbackItem = useMemo<ReadingItem | null>(() => {
    if (!seed) return null;
    const isReddit = seed.platform === "reddit";
    const isX = seed.platform === "x";
    return {
      id: seed.id,
      platform: seed.platform,
      isLiveRecord: Boolean(realId),
      cardLayout: seed.imageUrl ? "hero_media" : "link_preview",
      lane: seed.platform === "web" ? "info" : "social",
      sourceLabel: isReddit ? "Reddit" : isX ? "X" : "文章",
      sourceMono: isReddit ? "r/" : isX ? "X" : "W",
      sourceTone: isReddit
        ? "bg-[#C85A32]/[0.11] text-[#B84A24]"
        : isX
          ? "bg-[#1C1917]/[0.08] text-[#2E2A27]"
          : "bg-[#2557D6]/[0.1] text-[#2557D6]",
      community: seed.community ?? null,
      authorHandle: seed.authorHandle ?? (isReddit ? "Reddit 用户" : "作者"),
      publishedLabel: seed.publishedAt
        ? new Date(seed.publishedAt).toLocaleString("zh-CN", {
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
          })
        : "时间未知",
      isFetchedTimeOnly: !seed.publishedAt,
      completeness: seed.snippet ? "内容摘录" : "仅标题",
      headline: seed.title,
      tldr: seed.snippet ?? "",
      keyPoints: [],
      translationStatus: null,
      body: seed.snippet ? [seed.snippet] : [],
      coverUrl: seed.imageUrl ?? null,
      images: seed.imageUrl ? [{ url: seed.imageUrl, altText: seed.title }] : [],
      corroborationCount: 1,
      primaryMetric: seed.platform.toUpperCase(),
      commentsLabel: "暂无评论",
      collectedComments: 0,
      reportedComments: null,
      comments: [],
      url: seed.url ?? "#",
    };
  }, [seed, realId]);

  const article = useMemo<ReadingItem | null>(() => {
    if (detailQuery.data) {
      return mapContentDetailToReadingItem(
        detailQuery.data.content,
        detailTranslations.hasInvalidSource ? null : detailTranslationQuery.data ?? detailQuery.data.translation ?? null,
        threadQuery.data?.nodes,
        detailTranslations.hasInvalidSource ? null : fallbackItem,
      );
    }
    return fallbackItem;
  }, [detailQuery.data, detailTranslationQuery.data, detailTranslations.hasInvalidSource, threadQuery.data?.nodes, fallbackItem]);

  const commentIds = useMemo(
    () => (article?.comments ?? []).slice(0, commentLimit).map((c) => c.id).filter(isRealContentUuid),
    [article, commentLimit],
  );
  const commentTranslations = useContentTranslations({
    ids: commentIds,
    variant: "body",
    enabled: showTranslatedComments && commentIds.length > 0,
  });

  useEffect(() => {
    if (showTranslatedComments && !commentTranslations.isFetching && commentTranslations.hasUnavailable) {
      toast.info("当前评论暂不可译，已保留原文。");
      setShowTranslatedComments(false);
    }
  }, [showTranslatedComments, commentTranslations.isFetching, commentTranslations.hasUnavailable]);

  if (detailQuery.isError) return <p role="alert" className="p-4">
    无法读取这篇原文。<button className="underline" onClick={() => void detailQuery.refetch()}>重试</button>
  </p>;
  return article ? (
        <ReaderPane
          article={article}
          compact
          isBookmarked={favorite.favorite}
          savingBookmark={favorite.pending}
          translationMessage={detailTranslations.errorMessage}
            isSubmittingTranslation={detailTranslations.isSubmitting}
            translationRetryable={detailTranslations.canRetry}
          isUseful={useful}
          preferChinese={preferChinese}
          onToggleLang={toggleMode}
          onToggleBookmark={favorite.toggle}
          onToggleUseful={() => {
            setUseful((prev) => !prev);
            if (!useful) toast.success("已记录「有用」反馈");
          }}
          isDetailLoading={detailQuery.isFetching}
          isThreadLoading={threadQuery.isFetching}
          isTranslating={detailTranslationQuery.isFetching}
          onRequestTranslation={() => {
            if (!realId) return;
            if (!isAuthenticated) { openAuthPrompt("登录后生成译文"); return; }
            detailTranslations.retry();
            setManualTranslate(true);
            if (!preferChinese) toggleMode();
          }}
          commentTranslations={commentTranslations.map}
          commentLimit={commentLimit}
          onShowMoreComments={() => setCommentLimit(n => n + 20)}
          showTranslatedComments={showTranslatedComments}
          translatingComments={commentTranslations.isFetching}
          onToggleTranslateComments={() => setShowTranslatedComments((prev) => !prev)}
        />
  ) : null;
}
