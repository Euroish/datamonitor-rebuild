import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { EditorialDialog } from "./Dialog";

interface LightboxImageItem {
  url: string;
  alt?: string;
}

interface ImageLightboxProps {
  src: string | null;
  caption: string;
  images?: readonly LightboxImageItem[];
  initialIndex?: number;
  onClose: () => void;
}

/**
 * Click-to-zoom editorial image viewer built on the shared accessible Dialog primitive.
 * Supports both single-image zoom and multi-image gallery navigation (← / →).
 */
export function ImageLightbox({
  src,
  caption,
  images,
  initialIndex = 0,
  onClose,
}: ImageLightboxProps) {
  const gallery: readonly LightboxImageItem[] =
    images && images.length > 0 ? images : src ? [{ url: src, alt: caption }] : [];
  const isOpen = src !== null && gallery.length > 0;
  const [activeIndex, setActiveIndex] = useState(initialIndex);

  useEffect(() => {
    if (!isOpen) return;
    if (images && images.length > 0 && src) {
      const found = images.findIndex((item) => item.url === src);
      setActiveIndex(found >= 0 ? found : Math.min(initialIndex, images.length - 1));
    } else {
      setActiveIndex(0);
    }
  }, [isOpen, src, images, initialIndex]);

  const canNavigate = gallery.length > 1;
  const current = gallery[activeIndex] ?? gallery[0] ?? null;

  useEffect(() => {
    if (!isOpen || !canNavigate) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setActiveIndex((idx) => (idx - 1 + gallery.length) % gallery.length);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setActiveIndex((idx) => (idx + 1) % gallery.length);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, canNavigate, gallery.length]);

  return (
    <EditorialDialog
      open={isOpen}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={canNavigate ? `原图预览（${activeIndex + 1} / ${gallery.length}）` : "原图预览"}
      description={current?.alt || caption}
      maxWidthClass="max-w-[920px]"
    >
      {current ? (
        <div className="relative overflow-hidden rounded-[var(--radius-panel)] bg-[var(--color-inset)] ring-1 ring-[var(--color-border-subtle)]">
          <img
            src={current.url}
            alt={current.alt || caption}
            referrerPolicy="no-referrer"
            className="max-h-[72dvh] w-full object-contain"
          />

          {canNavigate ? (
            <>
              <button
                type="button"
                aria-label="上一张图片"
                onClick={() => setActiveIndex((idx) => (idx - 1 + gallery.length) % gallery.length)}
                className="tactile-press absolute top-1/2 left-3 inline-flex size-9 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-[var(--color-paper)]/92 text-[var(--color-ink)] shadow-[var(--shadow-float)] ring-1 ring-[var(--color-border)] hover:bg-white"
              >
                <ChevronLeft className="size-4.5" />
              </button>
              <button
                type="button"
                aria-label="下一张图片"
                onClick={() => setActiveIndex((idx) => (idx + 1) % gallery.length)}
                className="tactile-press absolute top-1/2 right-3 inline-flex size-9 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-[var(--color-paper)]/92 text-[var(--color-ink)] shadow-[var(--shadow-float)] ring-1 ring-[var(--color-border)] hover:bg-white"
              >
                <ChevronRight className="size-4.5" />
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </EditorialDialog>
  );
}
