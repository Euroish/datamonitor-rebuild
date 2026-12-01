import { Bookmark, ExternalLink, Languages, Link2, Sparkles, ThumbsUp } from "lucide-react";
import * as m from "motion/react-m";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { ImageLightbox } from "@/ui/ImageLightbox";
import { EASE_EDITORIAL } from "@/ui/MotionShell";
import type { ReadingItem } from "./types";

interface ReaderPaneProps {
  article: ReadingItem;
  compact?: boolean;
  isBookmarked: boolean;
  isUseful: boolean;
  showOriginalLang: boolean;
  onToggleLang: () => void;
  onToggleBookmark: () => void;
  onToggleUseful: () => void;
}

/**
 * Warm paper editorial reader with GPU reading progress hairline, click-to-zoom lightbox,
 * bilingual summary toggle, and smooth crossfade transitions.
 */
export function ReaderPane({
  article,
  compact = false,
  isBookmarked,
  isUseful,
  showOriginalLang,
  onToggleLang,
  onToggleBookmark,
  onToggleUseful,
}: ReaderPaneProps) {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [readProgress, setReadProgress] = useState(0);
  const [coverBroken, setCoverBroken] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  useEffect(() => {
    setCoverBroken(false);
    setReadProgress(0);
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [article.id]);

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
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

  const hasBilingual = Boolean(article.originalHeadline || article.originalTldr);
  const displayHeadline =
    showOriginalLang && article.originalHeadline ? article.originalHeadline : article.headline;
  const displayTldr =
    showOriginalLang && article.originalTldr ? article.originalTldr : article.tldr;
  const authorInitial = article.authorHandle.replace(/^[@u/]+/, "").slice(0, 1).toUpperCase();

  return (
    <div className="relative flex h-full flex-col">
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
              <span className="truncate text-[var(--color-ink-muted)]">/ {article.community}</span>
            ) : null}
            <Badge variant="neutral">{article.completeness}</Badge>
          </div>

          <div className="flex items-center gap-1">
            {hasBilingual ? (
              <Button
                variant="ghost"
                size="sm"
                active={showOriginalLang}
                onClick={onToggleLang}
                icon={<Languages className="size-3.5" />}
              >
                {showOriginalLang ? "查看中文" : "对照原文"}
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
              onClick={onToggleBookmark}
              icon={
                <Bookmark
                  className={`size-3.5 ${
                    isBookmarked ? "fill-[var(--color-accent)] text-[var(--color-accent)]" : ""
                  }`}
                />
              }
            >
              {isBookmarked ? "已收藏" : "收藏"}
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="复制原文链接"
              onClick={handleCopyLink}
              icon={<Link2 className="size-3.5" />}
            />
            <Button
              variant="secondary"
              size="sm"
              render={<a href={article.url} target="_blank" rel="noreferrer" />}
              icon={<ExternalLink className="size-3.5" />}
            >
              原文
            </Button>
          </div>

          {/* 2px GPU-composited reading scroll progress hairline */}
          <div
            aria-hidden="true"
            style={{ transform: `scaleX(${readProgress})` }}
            className="pointer-events-none absolute right-0 bottom-0 left-0 h-[2px] origin-left bg-[var(--color-accent)]/65 transition-transform duration-100 ease-out"
          />
        </div>
      ) : null}

      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className={compact ? "space-y-6" : "flex-1 overflow-y-auto px-8 pt-6 pb-20 xl:px-14"}
      >
        <m.div
          key={article.id}
          initial={{ opacity: 0.72, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.18, ease: EASE_EDITORIAL }}
          className={compact ? "space-y-6" : "mx-auto max-w-[660px] space-y-7"}
        >
          <header className="space-y-4">
            <h1 className="text-[23px] leading-[1.38] font-semibold tracking-[-0.025em] text-balance text-[var(--color-ink)] sm:text-[27px]">
              {displayHeadline}
            </h1>

            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[12.5px] text-[var(--color-ink-muted)] tabular-nums">
              <span className="inline-flex items-center gap-2">
                <span className="inline-flex size-6 items-center justify-center rounded-full bg-[var(--color-inset)] text-[11px] font-semibold text-[var(--color-ink-secondary)]">
                  {authorInitial}
                </span>
                <span className="font-medium text-[var(--color-ink-body)]">
                  {article.authorHandle}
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
              <span aria-hidden="true" className="opacity-45">
                ·
              </span>
              <span>{article.corroborationCount} 源印证</span>
            </div>
          </header>

          {/* Borderless Warm Paper TL;DR Inset */}
          <div
            data-slot="editorial-tldr"
            className="rounded-[var(--radius-panel)] bg-[var(--color-inset)] px-5 py-4"
          >
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--color-ink-secondary)]">
                <Sparkles className="size-3.5 text-[var(--color-accent)]" />
                <span>核心要点</span>
              </span>
              {hasBilingual ? (
                <span className="text-[11px] text-[var(--color-ink-muted)]">
                  {showOriginalLang ? "英文原文摘要" : "中文摘要"}
                </span>
              ) : null}
            </div>
            <p className="text-[14.5px] leading-[1.78] text-[var(--color-ink-body)]">
              {displayTldr}
            </p>
          </div>

          {/* Click-to-zoom Soft Editorial Cover */}
          {article.coverUrl && !coverBroken ? (
            <figure>
              <button
                type="button"
                onClick={() => setLightboxOpen(true)}
                aria-label="点击放大查看封面插图"
                className="group block w-full cursor-zoom-in overflow-hidden rounded-[var(--radius-panel)] bg-[var(--color-inset)] ring-1 ring-[var(--color-border-subtle)] outline-none"
              >
                <img
                  src={article.coverUrl}
                  alt={article.headline}
                  referrerPolicy="no-referrer"
                  onError={() => setCoverBroken(true)}
                  className="aspect-[16/9] w-full object-cover transition-transform duration-300 ease-[var(--sift-ease-out)] group-hover:scale-[1.015]"
                />
              </button>
            </figure>
          ) : null}

          <div className="space-y-5 text-[16px] leading-[1.88] text-[var(--color-ink-body)]">
            {article.body.map((paragraph, idx) => (
              <p key={idx}>{paragraph}</p>
            ))}
          </div>

          <section className="space-y-4 border-t border-[var(--color-border-subtle)] pt-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[14.5px] font-semibold tracking-[-0.015em] text-[var(--color-ink)]">
                社区讨论与上下文
              </h2>
              <span className="text-[12px] text-[var(--color-ink-muted)] tabular-nums">
                已收录 {article.collectedComments} 条 / 平台报告 {article.reportedComments} 条
              </span>
            </div>

            {article.comments.length > 0 ? (
              <div className="divide-y divide-[var(--color-border-subtle)]">
                {article.comments.map((comment, idx) => (
                  <div key={idx} className="py-3.5 first:pt-1 last:pb-0">
                    <div className="mb-1.5 flex items-center justify-between text-[12px] text-[var(--color-ink-muted)] tabular-nums">
                      <span className="font-medium text-[var(--color-ink-body)]">
                        {comment.author}
                      </span>
                      <span>
                        {comment.time} · 赞同 {comment.score}
                      </span>
                    </div>
                    <p className="text-[14px] leading-[1.72] text-[var(--color-ink-secondary)]">
                      {comment.text}
                    </p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="rounded-[var(--radius-tile)] bg-[var(--color-canvas)] px-4 py-3 text-[13px] text-[var(--color-ink-muted)]">
                该条目当前仅保留主帖与基础互动计数，点击右上角「原文」可前往源站点查看完整讨论串。
              </p>
            )}
          </section>
        </m.div>
      </div>

      <ImageLightbox
        src={lightboxOpen ? article.coverUrl : null}
        caption={article.headline}
        onClose={() => setLightboxOpen(false)}
      />
    </div>
  );
}
