import { ArrowLeft, ArrowUpRight, Ban, ChevronLeft, ChevronRight } from "lucide-react";
import { lazy, Suspense } from "react";
import { Link } from "react-router";
import type { PostReaderDrawerSeed } from "@/features/reading/PostReaderDrawer";
import type { EvidenceRailItem } from "./EvidenceRailTypes";

const LazyReader = lazy(() =>
  import("@/features/reading/PostReaderDrawer").then((m) => ({ default: m.PostReader })),
);

export function EvidenceRailReader({
  item,
  index,
  total,
  isExcluded,
  onBack,
  onStep,
  onToggleExclude,
}: {
  item: EvidenceRailItem;
  index: number;
  total: number;
  isExcluded: boolean;
  onBack: () => void;
  onStep: (delta: number) => void;
  onToggleExclude?: (id: string, rootId?: string | null) => void;
}) {
  const seed: PostReaderDrawerSeed = {
    id: item.id,
    platform: item.platform,
    title: item.title || "原始讨论",
    snippet: item.snippet,
    url: item.url,
    publishedAt: item.publishedAt,
    community: item.community,
    authorHandle: item.authorHandle,
  };

  return (
    <div
      data-slot="evidence-rail-reader"
      className="flex h-full min-h-0 flex-col bg-[var(--color-paper)]"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--color-border-strong)] px-3 py-2 text-[12px]">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex cursor-pointer items-center gap-1 rounded px-2 py-1 font-medium hover:bg-[var(--color-inset)]"
        >
          <ArrowLeft className="size-3.5" />
          <span>
            返回 ({index + 1}/{total})
          </span>
        </button>
        <div className="flex items-center gap-1">
          {onToggleExclude ? (
            <button
              type="button"
              onClick={() => onToggleExclude(item.id, item.rootId)}
              aria-pressed={isExcluded}
              className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-[11.5px] font-medium ${
                isExcluded
                  ? "bg-[var(--color-caution-soft)] text-[var(--color-caution)]"
                  : "bg-[var(--color-inset)] text-[var(--color-ink-secondary)]"
              }`}
            >
              <Ban className="size-3" />
              <span>{isExcluded ? "已排除" : "排除重算"}</span>
            </button>
          ) : null}
          <button
            type="button"
            disabled={index <= 0}
            onClick={() => onStep(-1)}
            aria-label="上一条"
            className="rounded p-1 hover:bg-[var(--color-inset)] disabled:opacity-35"
          >
            <ChevronLeft className="size-4" />
          </button>
          <button
            type="button"
            disabled={index >= total - 1}
            onClick={() => onStep(1)}
            aria-label="下一条"
            className="rounded p-1 hover:bg-[var(--color-inset)] disabled:opacity-35"
          >
            <ChevronRight className="size-4" />
          </button>
          <Link
            to={`/read?item=${encodeURIComponent(item.id)}`}
            target="_blank"
            aria-label="新窗口阅读"
            className="rounded p-1 text-[var(--color-ink-muted)] hover:bg-[var(--color-inset)]"
          >
            <ArrowUpRight className="size-4" />
          </Link>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        <Suspense
          fallback={
            <p role="status" className="p-4 text-xs text-[var(--color-ink-muted)]">
              正在载入原文…
            </p>
          }
        >
          <LazyReader key={item.id} seed={seed} />
        </Suspense>
      </div>
    </div>
  );
}
