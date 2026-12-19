import { Bookmark, Image as ImageIcon, Layers, MessageSquare } from "lucide-react";
import * as m from "motion/react-m";
import { useState } from "react";
import { SPRING_SNAPPY } from "@/ui/MotionShell";
import type { ReadingItem } from "./types";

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
    <div className="relative mt-2 overflow-hidden rounded-[10px] bg-[var(--color-inset)] ring-1 ring-black/[0.05]">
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
    <div className="relative h-[70px] w-[98px] shrink-0 overflow-hidden rounded-[10px] bg-[var(--color-inset)] ring-1 ring-black/[0.05]">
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

export function FeedCardTile({
  article,
  index,
  isSelected,
  isSaved,
  preferChinese,
  onSelect,
}: {
  article: ReadingItem;
  index: number;
  isSelected: boolean;
  isSaved: boolean;
  preferChinese: boolean;
  onSelect: () => void;
}) {
  const isHeroVisual =
    Boolean(article.coverUrl) && (article.cardLayout === "hero_media" || index === 0);
  const displayHeadline =
    !preferChinese && article.originalHeadline ? article.originalHeadline : article.headline;
  const displayTldr =
    !preferChinese && article.originalTldr ? article.originalTldr : article.tldr;
  const isTranslated =
    preferChinese &&
    article.translationStatus === "ready" &&
    Boolean(article.originalHeadline || article.originalTldr);

  return (
    <button
      type="button"
      data-slot="folo-feed-item"
      data-content-id={article.id}
      aria-pressed={isSelected}
      onClick={onSelect}
      className={`group relative w-full cursor-pointer rounded-[var(--radius-tile)] px-3.5 py-3 text-left transition-colors ${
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
        <div className="mb-1.5 flex items-center justify-between gap-2 text-[11.5px] text-[var(--color-ink-muted)]">
          <span className="flex min-w-0 items-center gap-1.5">
            {isSelected ? (
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-[var(--color-accent)]" />
            ) : null}
            <span className={`inline-flex size-4.5 shrink-0 items-center justify-center rounded-[5px] text-[9px] font-semibold ${article.sourceTone}`}>
              {article.sourceMono}
            </span>
            <span className="truncate font-medium text-[var(--color-ink-secondary)]">
              {article.community ?? article.sourceLabel}
            </span>
            <span aria-hidden="true" className="opacity-45">·</span>
            <span className={`shrink-0 tabular-nums ${article.isFetchedTimeOnly ? "text-[var(--color-caution)]" : ""}`}>
              {article.publishedLabel}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            {isTranslated ? (
              <span className="rounded-[4px] bg-[var(--color-accent-soft)] px-1 py-0.5 text-[10px] font-medium text-[var(--color-accent)]">译</span>
            ) : article.translationStatus === "pending" && preferChinese ? (
              <span className="text-[10px] text-[var(--color-ink-muted)]">译中…</span>
            ) : null}
            {isSaved ? <Bookmark className="size-3.5 shrink-0 fill-[var(--color-accent)] text-[var(--color-accent)]" /> : null}
          </span>
        </div>

        {isHeroVisual && article.coverUrl ? (
          <div className="space-y-1">
            <h2 className="line-clamp-2 text-[14.5px] leading-[1.45] font-semibold tracking-[-0.012em] text-[var(--color-ink)]">
              {displayHeadline}
            </h2>
            {displayTldr ? (
              <p className="line-clamp-2 text-[12.5px] leading-[1.55] text-[var(--color-ink-secondary)]">{displayTldr}</p>
            ) : null}
            <HeroFeedCover src={article.coverUrl} alt={displayHeadline} imageCount={article.images.length} />
          </div>
        ) : (
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="line-clamp-2 text-[14px] leading-[1.46] font-semibold tracking-[-0.012em] text-[var(--color-ink)]">
                {displayHeadline}
              </h2>
              {displayTldr ? (
                <p className="line-clamp-2 text-[12.5px] leading-[1.55] text-[var(--color-ink-secondary)]">{displayTldr}</p>
              ) : null}
            </div>
            {article.coverUrl ? <SafeThumb src={article.coverUrl} imageCount={article.images.length} /> : null}
          </div>
        )}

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
  );
}
