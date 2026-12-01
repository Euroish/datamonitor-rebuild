/**
 * Warm stone loading skeletons (never replace content regions with centered spinners).
 */
export function SkeletonBlock({ className = "h-16 w-full" }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`animate-pulse rounded-[var(--radius-tile)] bg-[var(--color-inset)] ${className}`}
    />
  );
}

export function FeedListSkeleton() {
  return (
    <div aria-busy="true" aria-label="正在加载内容流" className="space-y-2 px-2.5 py-2">
      {Array.from({ length: 5 }).map((_, idx) => (
        <div
          key={idx}
          className="animate-pulse rounded-[var(--radius-tile)] bg-[var(--color-surface)]/70 p-3.5"
        >
          <div className="mb-2 flex items-center gap-2">
            <div className="size-4 rounded-[5px] bg-[var(--color-inset)]" />
            <div className="h-3 w-28 rounded-full bg-[var(--color-inset)]" />
          </div>
          <div className="space-y-1.5">
            <div className="h-4 w-11/12 rounded-md bg-[var(--color-inset)]" />
            <div className="h-3.5 w-3/4 rounded-md bg-[var(--color-inset)]" />
          </div>
          <div className="mt-3 flex items-center gap-3">
            <div className="h-3 w-12 rounded-full bg-[var(--color-inset)]" />
            <div className="h-3 w-14 rounded-full bg-[var(--color-inset)]" />
          </div>
        </div>
      ))}
    </div>
  );
}
