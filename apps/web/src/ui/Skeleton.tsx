/**
 * Soft lavender-tinted shimmer loading skeletons (never show bare text or dead spinners).
 */
export function SkeletonBlock({ className = "h-16 w-full" }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`shimmer-block rounded-[var(--radius-tile)] ${className}`}
    />
  );
}

export function FeedListSkeleton() {
  return (
    <div aria-busy="true" aria-label="正在加载内容流" className="space-y-2.5 px-2.5 py-2">
      {Array.from({ length: 5 }).map((_, idx) => (
        <div
          key={idx}
          className="surface-card p-3.5"
        >
          <div className="mb-2.5 flex items-center gap-2">
            <div className="shimmer-block size-4 rounded-[5px]" />
            <div className="shimmer-block h-3 w-28 rounded-full" />
          </div>
          <div className="space-y-1.5">
            <div className="shimmer-block h-4 w-11/12 rounded-md" />
            <div className="shimmer-block h-3.5 w-3/4 rounded-md" />
          </div>
          <div className="mt-3 flex items-center gap-3">
            <div className="shimmer-block h-3 w-12 rounded-full" />
            <div className="shimmer-block h-3 w-14 rounded-full" />
          </div>
        </div>
      ))}
    </div>
  );
}
