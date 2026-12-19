import type { CommunityClock } from "@contracts/community";
import { ArrowUpRight, Database, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { supplyLabel, type Stored } from "./community";

export function CommunityTerminalHeader({
  name,
  report,
  live,
  days,
  timeBasis,
  incoming,
  isFetching,
  isAuthenticated,
  hasJob,
  followingNode,
  onSelectDays,
  onToggleTimeBasis,
  onRefresh,
  onOpenUpdate,
}: {
  name: string;
  report?: Stored | null;
  live: boolean;
  days: number;
  timeBasis: CommunityClock;
  incoming: boolean;
  isFetching: boolean;
  isAuthenticated: boolean;
  hasJob: boolean;
  followingNode: ReactNode;
  onSelectDays: (days: string) => void;
  onToggleTimeBasis: (next: CommunityClock) => void;
  onRefresh: () => void;
  onOpenUpdate: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[12.5px]">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-[15px] font-semibold tracking-tight text-[var(--color-ink)]">
          <span className="text-[var(--color-ink-tertiary)]">r/</span>
          {name}
        </h1>
        {report && (
          <Link
            to={`/monitors?community=${encodeURIComponent(name)}`}
            className="rounded-full border border-[var(--color-border)] bg-[var(--color-surface-muted)] px-2 py-0.5 text-[11px] text-[var(--color-ink-secondary)] hover:border-[var(--color-accent)] hover:text-[var(--color-ink)]"
          >
            {supplyLabel[report.collectionState]} ↗
          </Link>
        )}
        <div
          className="inline-flex items-center rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] p-0.5"
          role="group"
          aria-label="统计窗口"
        >
          {[7, 30, 90].map((n) => {
            const active = live && days === n;
            return (
              <button
                key={n}
                type="button"
                aria-pressed={active}
                onClick={() => onSelectDays(String(n))}
                className={`rounded px-2 py-0.5 text-[11.5px] font-medium tabular-nums transition-colors ${
                  active
                    ? "bg-[var(--color-surface-elevated)] text-[var(--color-ink)] shadow-xs"
                    : "text-[var(--color-ink-tertiary)] hover:text-[var(--color-ink)]"
                }`}
              >
                {n}D
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() =>
            onToggleTimeBasis(
              timeBasis === "published" ? "published_at_or_first_seen" : "published",
            )
          }
          className="rounded-md border border-[var(--color-border-subtle)] px-2 py-0.5 text-[11px] text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface-hover)]"
        >
          {timeBasis === "published" ? "口径: 发布时间" : "口径: 发布/首次收录"}
        </button>

        {incoming && (
          <button
            type="button"
            onClick={() => onSelectDays(String(days))}
            className="rounded-full bg-[var(--color-accent-soft)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--color-accent-ink)]"
          >
            有新数据 · 刷新
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Link
          to={`/explore?community=${encodeURIComponent(name)}`}
          className="inline-flex items-center gap-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2.5 py-1 text-[12px] font-medium text-[var(--color-ink)] hover:border-[var(--color-accent)]"
        >
          研究台深挖 <ArrowUpRight className="h-3.5 w-3.5" />
        </Link>
        {isAuthenticated && (
          <>
            <button
              type="button"
              onClick={onOpenUpdate}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-muted)] px-2.5 py-1 text-[12px] text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
            >
              <Database className="h-3.5 w-3.5" />
              {hasJob ? "采集进度" : "联网补采"}
            </button>
            {followingNode}
          </>
        )}
        <button
          type="button"
          aria-label="刷新可见库存"
          disabled={isFetching}
          onClick={onRefresh}
          className="rounded-md border border-[var(--color-border-subtle)] p-1.5 text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface-hover)]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
        </button>
      </div>
    </div>
  );
}
