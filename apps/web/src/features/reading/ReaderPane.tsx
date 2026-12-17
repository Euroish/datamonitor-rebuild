import {
  ArrowLeft,
  Bookmark,
  Compass,
  ExternalLink,
  Images,
  Languages,
  Link2,
  Loader2,
  MessageSquare,
  Sparkles,
  ThumbsUp,
} from "lucide-react";
import * as m from "motion/react-m";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { toast } from "sonner";
import type { ContentTranslationDto } from "@/api/contracts";
import { Badge } from "@/ui/Badge";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { ContentBodyTranslation } from "@/features/translation/ContentBodyTranslation";
import { ReadingNote } from "./ReadingNote";
import { Button } from "@/ui/Button";
import { ImageLightbox } from "@/ui/ImageLightbox";
import { EASE_EDITORIAL } from "@/ui/MotionShell";
import type { ReadingItem } from "./types";

interface ReaderPaneProps {
  article: ReadingItem;
  compact?: boolean;
  isBookmarked: boolean;
  savingBookmark?: boolean;
  translationMessage?: string | null;
  isUseful: boolean;
  preferChinese: boolean;
  onToggleLang: () => void;
  onToggleBookmark: () => void;
  onToggleUseful: () => void;
  isDetailLoading?: boolean;
  detailError?: string | null;
  onRetryDetail?: () => void;
  isThreadLoading?: boolean;
  isTranslating?: boolean;
  isSubmittingTranslation?: boolean;
  translationRetryable?: boolean;
  onRequestTranslation?: () => void;
  backBannerLabel?: string | null;
  onBackFromItem?: () => void;
  commentTranslations?: Readonly<Record<string, ContentTranslationDto>>;
  showTranslatedComments?: boolean;
  translatingComments?: boolean;
  onToggleTranslateComments?: () => void;
  commentLimit?: number;
  onShowMoreComments?: () => void;
}

/**
 * Warm paper editorial reader with GPU reading progress hairline, multi-image gallery + lightbox,
 * detail Chinese summary/keyPoints toggle, full cleaned body, and translatable discussion thread.
 */
export function ReaderPane({
  article,
  compact = false,
  isBookmarked,
  savingBookmark = false,
  translationMessage,
  isUseful,
  preferChinese,
  onToggleLang,
  onToggleBookmark,
  onToggleUseful,
  isDetailLoading = false,
  detailError,
  onRetryDetail,
  isThreadLoading = false,
  isTranslating = false,
  isSubmittingTranslation = false,
  translationRetryable = false,
  onRequestTranslation,
  backBannerLabel,
  onBackFromItem,
  commentTranslations,
  showTranslatedComments = false,
  translatingComments = false,
  onToggleTranslateComments,
  commentLimit = 20,
  onShowMoreComments,
}: ReaderPaneProps) {
  const navigate = useNavigate();
  const { isAuthenticated } = useAuthSession();
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [readProgress, setReadProgress] = useState(0);
  const [brokenUrls, setBrokenUrls] = useState<Record<string, boolean>>({});
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);

  useEffect(() => {
    setBrokenUrls({});
    setLightboxSrc(null);
    setReadProgress(0);
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = Number(sessionStorage.getItem(`read-offset:${article.id}`) ?? 0);
    }
  }, [article.id]);

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    if (el.clientHeight) sessionStorage.setItem(`read-offset:${article.id}`, String(el.scrollTop));
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll <= 0) {
      setReadProgress(0);
      return;
    }
    setReadProgress(Math.min(1, Math.max(0, el.scrollTop / maxScroll)));
  };

  const handleCopyLink = () => {
    if (article.url && article.url !== "#") {
      navigator.clipboard?.writeText(article.url).catch(() => {});
      toast.success("已复制原文链接");
    }
  };

  const validImages = useMemo(
    () => article.images.filter((img) => !brokenUrls[img.url]),
    [article.images, brokenUrls],
  );
  const primaryImage = validImages[0] ?? null;
  const extraImages = validImages.slice(1);

  const hasReadyTranslation =
    article.translationStatus === "ready" &&
    Boolean(article.originalHeadline || article.originalTldr || article.keyPoints.length > 0);
  const canRequestLiveTranslation =
    article.isLiveRecord &&
    !hasReadyTranslation &&
    article.translationStatus !== "not_needed" &&
    (article.translationStatus !== "unavailable" || translationRetryable) &&
    Boolean(onRequestTranslation);

  const displayHeadline =
    !preferChinese && article.originalHeadline ? article.originalHeadline : article.headline;
  const displayTldr =
    !preferChinese && article.originalTldr ? article.originalTldr : article.tldr;
  const firstBodyParagraph = article.body[0] ?? "";
  const tldrDuplicatesBody =
    !hasReadyTranslation &&
    Boolean(displayTldr) &&
    Boolean(firstBodyParagraph) &&
    firstBodyParagraph.startsWith(displayTldr.slice(0, Math.min(48, displayTldr.length)));
  const showSummaryBox =
    (Boolean(displayTldr) && !tldrDuplicatesBody) ||
    (preferChinese && article.keyPoints.length > 0);
  const authorInitial = article.authorHandle.replace(/^[@u/]+/, "").slice(0, 1).toUpperCase();
  const hasRealCommentsToTranslate = article.comments.some((c) => Boolean(c.id));

  return (
    <div className="relative flex h-full flex-col">
      {translationMessage ? <p role="alert" className="px-5 py-2 text-[12px] text-[var(--color-ink-secondary)]">{translationMessage}</p> : null}
      {backBannerLabel && onBackFromItem ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] bg-[var(--color-canvas)] px-5 py-2 text-[12.5px]">
          <button
            type="button"
            onClick={onBackFromItem}
            className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-[var(--color-ink)] transition-colors hover:text-[var(--color-accent)]"
          >
            <ArrowLeft className="size-3.5" />
            <span>{backBannerLabel}</span>
          </button>
          <span className="text-[11.5px] text-[var(--color-ink-muted)]">独立阅读</span>
        </div>
      ) : null}

      {!compact ? (
        <div className="relative flex h-13 shrink-0 items-center justify-between gap-3 bg-[var(--color-paper)]/90 px-7 backdrop-blur-md">
          <div className="flex min-w-0 items-center gap-2 text-[12.5px] text-[var(--color-ink-muted)]">
            <span
              className={`inline-flex size-5 shrink-0 items-center justify-center rounded-[6px] text-[9.5px] font-semibold ${article.sourceTone}`}
            >
              {article.sourceMono}
            </span>
            <span className="truncate font-medium text-[var(--color-ink)]">
              {article.sourceLabel}
            </span>
            {article.community ? (
              <Link className="truncate text-[var(--color-ink-muted)] hover:underline" to={"/communities/"+encodeURIComponent(article.community.replace(/^r\//i,""))}>/ {article.community}</Link>
            ) : null}
            <Badge variant="neutral">{article.completeness}</Badge>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {hasReadyTranslation ? (
              <Button
                variant="ghost"
                size="sm"
                active={preferChinese}
                onClick={onToggleLang}
                icon={<Languages className="size-3.5" />}
              >
                {preferChinese ? "对照原文" : "查看中文"}
              </Button>
            ) : canRequestLiveTranslation ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={isTranslating}
                onClick={onRequestTranslation}
                icon={
                  isTranslating ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Languages className="size-3.5" />
                  )
                }
              >
                {isSubmittingTranslation ? "正在提交…" : isTranslating ? "翻译中…" : isAuthenticated ? "翻译摘要" : "登录后生成译文"}
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              active={isUseful}
              onClick={onToggleUseful}
              icon={<ThumbsUp className="size-3.5" />}
            >
              有用
            </Button>
            <Button
              variant="ghost"
              size="sm"
              active={isBookmarked}
              disabled={savingBookmark}
              onClick={onToggleBookmark}
              icon={<Bookmark className={`size-3.5 ${isBookmarked ? "fill-current" : ""}`} />}
            >
              {isBookmarked ? "已存" : "稍后读"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                const seedTopic = (article.originalHeadline || article.headline || "").slice(0, 64).trim();
                const params = new URLSearchParams();
                if (seedTopic) params.set("q", seedTopic);
                if (article.community && article.community.startsWith("r/")) {
                  params.set("community", article.community);
                }
                void navigate(`/explore?${params.toString()}`);
              }}
              icon={<Compass className="size-3.5 text-[var(--color-accent)]" />}
            >
              深挖话题
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="复制原文链接"
              onClick={handleCopyLink}
              icon={<Link2 className="size-3.5" />}
            />
            {article.url && article.url !== "#" ? (
              <a
                href={article.url}
                target="_blank"
                rel="noopener noreferrer"
                className="tactile-press inline-flex h-7 items-center gap-1 rounded-[var(--radius-control)] px-2.5 text-[12px] font-medium text-[var(--color-ink-secondary)] transition-colors hover:bg-[var(--color-inset)] hover:text-[var(--color-ink)]"
              >
                原文
                <ExternalLink className="size-3" />
              </a>
            ) : null}
          </div>

          {/* GPU-accelerated reading progress hairline */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute right-0 bottom-0 left-0 h-[1.5px] bg-[var(--color-border-subtle)]"
          >
            <div
              className="h-full origin-left bg-[var(--color-accent)] transition-transform duration-75 ease-out"
              style={{ transform: `scaleX(${readProgress})` }}
            />
          </div>
        </div>
      ) : (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] pb-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="neutral">{article.completeness}</Badge>
            {hasReadyTranslation ? (
              <Button
                variant="secondary"
                size="sm"
                active={preferChinese}
                onClick={onToggleLang}
                icon={<Languages className="size-3.5" />}
              >
                {preferChinese ? "看原文" : "看中文"}
              </Button>
            ) : canRequestLiveTranslation ? (
              <Button
                variant="secondary"
                size="sm"
                disabled={isTranslating}
                onClick={onRequestTranslation}
                icon={
                  isTranslating ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Languages className="size-3.5" />
                  )
                }
              >
                {isSubmittingTranslation ? "正在提交…" : isTranslating ? "翻译中…" : isAuthenticated ? "翻译摘要" : "登录后生成译文"}
              </Button>
            ) : null}
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              variant="ghost"
              size="sm"
              active={isBookmarked}
              disabled={savingBookmark}
              onClick={onToggleBookmark}
              icon={<Bookmark className={`size-3.5 ${isBookmarked ? "fill-current" : ""}`} />}
            >
              {isBookmarked ? "已存" : "稍后读"}
            </Button>
            {article.url && article.url !== "#" ? (
              <a
                href={article.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-control)] bg-[var(--color-inset)] px-2.5 text-[12px] font-medium text-[var(--color-ink)] hover:bg-[var(--color-border-subtle)]"
              >
                查看原网页
                <ExternalLink className="size-3" />
              </a>
            ) : null}
          </div>
        </div>
      )}

      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className={`min-h-0 flex-1 overflow-y-auto ${compact ? "px-1 pb-6" : "px-7 pt-8 pb-16 sm:px-10"}`}
      >
        <m.article
          key={article.id}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2, ease: EASE_EDITORIAL }}
          className="mx-auto max-w-[680px] space-y-6"
        >
          {/* Editorial Headline & Author Metadata */}
          <header className="space-y-3">
            <h1 className="text-[22px] leading-[1.35] font-semibold tracking-[-0.024em] text-[var(--color-ink)] sm:text-[25px]">
              {displayHeadline}
            </h1>
            {preferChinese && article.originalHeadline && article.originalHeadline !== displayHeadline ? (
              <p className="text-[13px] leading-[1.5] text-[var(--color-ink-muted)]">
                {article.originalHeadline}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-[var(--color-ink-muted)] tabular-nums">
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-flex size-5 items-center justify-center rounded-full bg-[var(--color-inset)] text-[10px] font-semibold text-[var(--color-ink-secondary)]">
                  {authorInitial || "S"}
                </span>
                <span className="font-medium text-[var(--color-ink-secondary)]">
                  {["reddit","x"].includes(article.platform) && article.authorHandle ? <Link className="hover:underline" to={`/authors/${article.platform}/${encodeURIComponent(article.authorHandle.replace(/^(?:@|u\/)/i,""))}`}>{article.authorHandle}</Link> : article.authorHandle}
                </span>
              </span>
              <span aria-hidden="true" className="opacity-45">
                ·
              </span>
              <span className={article.isFetchedTimeOnly ? "text-[var(--color-caution)]" : ""}>
                {article.isFetchedTimeOnly
                  ? `发布时间未知（${article.publishedLabel}）`
                  : `发布于 ${article.publishedLabel}`}
              </span>
              {article.corroborationCount > 1 ? (
                <>
                  <span aria-hidden="true" className="opacity-45">
                    ·
                  </span>
                  <span>{article.corroborationCount} 处来源</span>
                </>
              ) : null}
            </div>
          </header>

          {/* Warm Paper Summary & Key Points (hidden when untranslated snippet duplicates body[0]) */}
          {showSummaryBox ? (
            <div
              data-slot="editorial-tldr"
              className="rounded-[var(--radius-panel)] bg-[var(--color-inset)] px-5 py-4"
            >
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--color-ink-secondary)]">
                  <Sparkles className="size-3.5 text-[var(--color-accent)]" />
                  <span>{preferChinese && article.keyPoints.length > 0 ? "中文要点与摘要" : "摘要"}</span>
                </span>
                {hasReadyTranslation ? (
                  <span className="text-[11px] text-[var(--color-ink-muted)]">
                    {preferChinese ? "已译为中文" : "原文摘要"}
                  </span>
                ) : null}
              </div>
              {displayTldr ? (
                <p className="text-[14.5px] leading-[1.76] text-[var(--color-ink-body)]">
                  {displayTldr}
                </p>
              ) : null}
              {preferChinese && article.keyPoints.length > 0 ? (
                <ul className="mt-2.5 space-y-1.5 border-t border-[var(--color-border-subtle)] pt-2.5 text-[13.5px] leading-[1.65] text-[var(--color-ink-body)]">
                  {article.keyPoints.map((pt, i) => (
                    <li key={i} className="flex items-start gap-2">
                      <span
                        aria-hidden="true"
                        className="mt-2 size-1.5 shrink-0 rounded-full bg-[var(--color-accent)]"
                      />
                      <span>{pt}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          {/* Primary Cover + Multi-Image Crawled RSS/Reddit Gallery */}
          {primaryImage ? (
            <div className="space-y-2.5">
              <button
                type="button"
                onClick={() => setLightboxSrc(primaryImage.url)}
                aria-label="点击放大查看封面图"
                className="group relative block w-full cursor-zoom-in overflow-hidden rounded-[var(--radius-panel)] bg-[var(--color-inset)] ring-1 ring-black/[0.05] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] focus-visible:outline-none"
              >
                <img
                  src={primaryImage.url}
                  alt={primaryImage.altText || displayHeadline}
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  onError={() =>
                    setBrokenUrls((prev) => ({ ...prev, [primaryImage.url]: true }))
                  }
                  className="max-h-[380px] w-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.015]"
                />
                <span className="pointer-events-none absolute right-3 bottom-3 inline-flex items-center gap-1 rounded-full bg-[#1C1917]/68 px-2.5 py-1 text-[11px] font-medium text-white opacity-0 backdrop-blur-xs transition-opacity group-hover:opacity-100">
                  <Images className="size-3" />
                  {validImages.length > 1 ? `查看大图（共 ${validImages.length} 张）` : "点击查看大图"}
                </span>
              </button>

              {extraImages.length > 0 ? (
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                  {extraImages.map((img, idx) => (
                    <button
                      key={img.url}
                      type="button"
                      onClick={() => setLightboxSrc(img.url)}
                      aria-label={`查看第 ${idx + 2} 张配图`}
                      className="group aspect-[4/3] cursor-zoom-in overflow-hidden rounded-[10px] bg-[var(--color-inset)] ring-1 ring-black/[0.05]"
                    >
                      <img
                        src={img.url}
                        alt={img.altText || `配图 ${idx + 2}`}
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        onError={() => setBrokenUrls((prev) => ({ ...prev, [img.url]: true }))}
                        className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.04]"
                      />
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {article.isLiveRecord && preferChinese ? (
            <ContentBodyTranslation key={article.id} contentId={article.id} enabled />
          ) : null}

          {article.isLiveRecord && isAuthenticated && <ReadingNote key={article.id} id={article.id}/>}
          {detailError && <p role="alert" className="text-sm text-[var(--color-danger)]">正文读取失败：{detailError} <Button size="sm" onClick={onRetryDetail}>重新读取</Button></p>}
          {article.completeness === 'RSS 摘要' && <p className="text-sm text-[var(--color-ink-muted)]">摘要 · <a className="underline" href={article.url} target="_blank" rel="noreferrer">前往原站阅读全文</a></p>}
          {/* Full Cleaned Body Text */}
          <div className="space-y-4 text-[15.5px] leading-[1.85] text-[var(--color-ink-body)]">
            {isDetailLoading && article.body.length <= 1 ? (
              <div className="space-y-3 py-2" aria-label="正在加载正文">
                <div className="h-4 w-11/12 animate-pulse rounded bg-[var(--color-inset)]" />
                <div className="h-4 w-full animate-pulse rounded bg-[var(--color-inset)]" />
                <div className="h-4 w-4/5 animate-pulse rounded bg-[var(--color-inset)]" />
              </div>
            ) : article.body.length > 0 ? (
              article.body.map((para, idx) => <p key={idx}>{para}</p>)
            ) : (
              <p className="text-[14px] text-[var(--color-ink-muted)]">
                该条目当前仅收录了标题或链接，可点击右上角「原文」直接阅读完整网页。
              </p>
            )}
          </div>

          {/* Real Discussion & Thread Comments */}
          <section
            aria-label="相关评论"
            className="border-t border-[var(--color-border-subtle)] pt-6"
          >
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <MessageSquare className="size-4 text-[var(--color-ink-muted)]" />
                <h2 className="text-[14px] font-semibold text-[var(--color-ink)]">相关评论</h2>
                {isThreadLoading ? (
                  <span className="inline-flex items-center gap-1 text-[12px] text-[var(--color-ink-muted)]">
                    <Loader2 className="size-3 animate-spin" />
                    加载评论…
                  </span>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                {hasRealCommentsToTranslate && onToggleTranslateComments ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    active={showTranslatedComments}
                    disabled={translatingComments}
                    onClick={onToggleTranslateComments}
                    icon={
                      translatingComments ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Languages className="size-3.5" />
                      )
                    }
                  >
                    {showTranslatedComments ? "看评论原文" : "翻译评论"}
                  </Button>
                ) : null}
                <span className="text-[12px] text-[var(--color-ink-muted)] tabular-nums">
                  已载入 {article.collectedComments} 条{article.reportedComments !== null && " · 平台报数 " + article.reportedComments + " 条"}
                </span>
              </div>
            </div>

            {isThreadLoading && !article.comments.length ? null : article.comments.length === 0 ? (
              <p className="rounded-[var(--radius-panel)] bg-[var(--color-canvas)] px-4 py-3 text-[13px] text-[var(--color-ink-muted)]">
                当前没有可读评论。
              </p>
            ) : (
              <div className="space-y-3">
                {article.comments.slice(0, commentLimit).map((comment, idx) => {
                  const tr = comment.id ? commentTranslations?.[comment.id] : undefined;
                  const translatedBody =
                    showTranslatedComments && tr?.variant === "body" && tr.fragments.length
                      ? tr.fragments.map(f => f.status === "ready" ? f.translation : f.text).join("") +
                        comment.text.slice(tr.fragments.at(-1)!.end)
                      : comment.text;
                  const indentPx = Math.min(comment.depth ?? 0, 3) * 16;

                  return (
                    <div
                      key={comment.id ?? `${comment.author}-${idx}`}
                      style={indentPx > 0 ? { marginLeft: `${indentPx}px` } : undefined}
                      className="rounded-[var(--radius-panel)] bg-[var(--color-canvas)] px-4 py-3.5"
                    >
                      <div className="mb-1.5 flex items-center justify-between gap-2 text-[12px] text-[var(--color-ink-muted)]">
                        <span className="flex items-center gap-1.5">
                          <span className="font-medium text-[var(--color-ink)]">
                            {comment.author}
                          </span>
                          {comment.isOp ? <Badge variant="accent">楼主</Badge> : null}
                          <span className="opacity-45">·</span>
                          <span>{comment.time}</span>
                        </span>
                        <span className="tabular-nums">赞 {comment.score}</span>
                      </div>
                      <p className="text-[14px] leading-[1.72] text-[var(--color-ink-body)]">
                        {translatedBody}
                      </p>
                      {showTranslatedComments &&
                      translatedBody !== comment.text ? (
                        <p className="mt-1.5 text-[12px] leading-[1.55] text-[var(--color-ink-muted)]">
                          原文：{comment.text}
                        </p>
                      ) : null}
                      {showTranslatedComments && tr?.nextCursor && comment.id ? (
                        <ContentBodyTranslation key={comment.id} contentId={comment.id} initialCursor={tr.nextCursor} enabled />
                      ) : null}
                    </div>
                  );
                })}
                {article.comments.length > commentLimit && onShowMoreComments ? (
                  <Button variant="ghost" size="sm" onClick={onShowMoreComments}>显示下一页评论</Button>
                ) : null}
              </div>
            )}
          </section>
        </m.article>
      </div>

      <ImageLightbox
        src={lightboxSrc}
        caption={displayHeadline}
        images={validImages.map((img) => ({
          url: img.url,
          alt: img.altText || displayHeadline,
        }))}
        onClose={() => setLightboxSrc(null)}
      />
    </div>
  );
}
