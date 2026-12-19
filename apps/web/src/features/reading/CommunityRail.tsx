import { ArrowUpRight, Clock3, Search, Star } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { communityName } from "./community";
import { useCommunityDirectory, useCommunityShortcuts } from "./useCommunityDirectory";

export function CommunityRail({ name }: { name: string }) {
  const { recent, following } = useCommunityShortcuts(name);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [term, setTerm] = useState("");
  const directory = useCommunityDirectory("direct", "");

  const scope = new URLSearchParams();
  for (const key of ["at", "from", "days", "timeBasis", "kind", "day", "follow"]) {
    const value = params.get(key);
    if (value) scope.set(key, value);
  }
  const qs = scope.toString();
  const url = (sub: string) =>
    `/communities/${encodeURIComponent(sub)}${qs ? `?${qs}` : ""}`;
  const query = term.trim().replace(/^r\//i, "").toLowerCase();

  const names = Array.from(
    new Set([
      name,
      ...following.keys(),
      ...recent,
      ...(directory.data?.pages.flatMap((p) => p.items.map((i) => i.subreddit)) ?? []),
    ]),
  ).filter((n) => n.includes(query));

  return (
    <nav className="flex h-full flex-col bg-[var(--color-surface-muted)] text-[13px]" aria-label="切换社区">
      <div className="flex items-center justify-between border-b border-[var(--color-border-subtle)] px-3 py-2.5">
        <span className="text-[11px] font-semibold tracking-wider text-[var(--color-ink-tertiary)] uppercase">
          社区标的
        </span>
        <Link
          to="/read"
          className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[var(--color-accent)] hover:underline"
        >
          行情筛查 <ArrowUpRight className="h-3 w-3" />
        </Link>
      </div>

      <form
        className="border-b border-[var(--color-border-subtle)] p-2"
        onSubmit={(e) => {
          e.preventDefault();
          const target = communityName(term);
          if (target) navigate(url(target));
          else if (term.trim()) navigate(`/read?q=${encodeURIComponent(term.trim())}`);
        }}
      >
        <div className="flex items-center gap-1.5 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 py-1">
          <Search className="h-3.5 w-3.5 shrink-0 text-[var(--color-ink-tertiary)]" />
          <input
            type="search"
            aria-label="查找或打开社区"
            placeholder="输入 r/社区名 回车…"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            className="min-w-0 flex-1 bg-transparent text-[12px] text-[var(--color-ink)] outline-none placeholder:text-[var(--color-ink-tertiary)]"
          />
        </div>
      </form>

      <div className="flex-1 overflow-y-auto p-1.5">
        {names.map((n) => {
          const active = n === name;
          const starred = following.has(n);
          const isRecent = !active && !starred && recent.includes(n);
          return (
            <Link
              key={n}
              to={url(n)}
              aria-current={active ? "page" : undefined}
              title={`r/${n}`}
              className={`flex items-center justify-between rounded-md px-2.5 py-1.5 text-[12.5px] transition-colors ${
                active
                  ? "bg-[var(--color-accent-soft)] font-semibold text-[var(--color-accent-ink)]"
                  : "text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-ink)]"
              }`}
            >
              <span className="truncate">
                <span className="text-[var(--color-ink-tertiary)]">r/</span>
                {n}
              </span>
              {starred ? (
                <Star className="h-3 w-3 shrink-0 text-amber-600" aria-label="已关注" />
              ) : isRecent ? (
                <Clock3 className="h-3 w-3 shrink-0 text-[var(--color-ink-tertiary)]" aria-label="最近浏览" />
              ) : null}
            </Link>
          );
        })}

        {query && (
          <Link
            to={`/read?q=${encodeURIComponent(query)}`}
            className="mt-1 block rounded-md px-2.5 py-1.5 text-[12px] text-[var(--color-accent)] hover:underline"
          >
            在行情台搜索 “{query}” ↗
          </Link>
        )}

        {directory.isError ? (
          <button
            type="button"
            onClick={() => void directory.refetch()}
            className="mt-1 w-full rounded-md px-2.5 py-1.5 text-left text-[12px] text-[var(--color-danger)] hover:underline"
          >
            重读目录
          </button>
        ) : directory.hasNextPage ? (
          <button
            type="button"
            disabled={directory.isFetchingNextPage}
            onClick={() => void directory.fetchNextPage()}
            className="mt-1 w-full rounded-md px-2.5 py-1.5 text-left text-[12px] text-[var(--color-ink-tertiary)] hover:text-[var(--color-ink)]"
          >
            {directory.isFetchingNextPage ? "加载中…" : "加载更多社区…"}
          </button>
        ) : null}
      </div>
    </nav>
  );
}
