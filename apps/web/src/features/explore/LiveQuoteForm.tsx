import { collectionBatchLimit, KAIX_MAX_POSTS } from "@contracts/collection-budget";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Globe2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { ApiError } from "@/api/client";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Button } from "@/ui/Button";
import { canExplore, pricePlan, QuoteChanged, startExploration } from "./CollectionQuote";
import { collectionMessage, dateLabel } from "./collectionModel";
import { livePlan } from "./discoveryScope";

export function LiveQuoteForm({
  initialQuery = "",
  onStarted,
}: {
  initialQuery?: string;
  onStarted?: (jobId: string, unconfirmedPlatform?: string) => void;
}) {
  const { user, isAuthenticated, authGeneration, openAuthPrompt } = useAuthSession();
  const [text, setText] = useState(initialQuery);
  const [site, setSite] = useState<"reddit" | "x" | "both">("reddit");
  const [days, setDays] = useState(30);
  const privileged = user?.role === "owner" || user?.role === "admin";
  const [redditLimit, setRedditLimit] = useState(privileged ? KAIX_MAX_POSTS : 2500);
  const [xLimit, setXLimit] = useState(1000);
  const [comments, setComments] = useState(false);

  const platforms = site === "both" ? (["reddit", "x"] as const) : ([site] as const);
  const limits = { reddit: redditLimit, x: xLimit };
  const inputKey = JSON.stringify([text.trim(), site, days, redditLimit, xLimit, comments]);
  const [draft, setDraft] = useState<{ key: string; at: number } | null>(null);

  useEffect(() => {
    if (!text.trim() || !isAuthenticated) return;
    const t = setTimeout(() => setDraft({ key: inputKey, at: Date.now() }), 400);
    return () => clearTimeout(t);
  }, [inputKey, isAuthenticated, text]);

  const dualCommunityConflict =
    site === "both" && livePlan(text, "reddit", days, redditLimit, false, 0).targetType === "community";
  const enabled = !dualCommunityConflict && isAuthenticated && Boolean(text.trim()) && draft?.key === inputKey;

  const quote = useQuery({
    queryKey: ["live-quote", authGeneration, inputKey, draft?.at],
    enabled,
    retry: false,
    gcTime: 0,
    queryFn: () =>
      Promise.all(
        platforms.map((p) =>
          pricePlan(livePlan(text, p, days, limits[p], comments, draft!.at), authGeneration),
        ),
      ),
  });

  const plans = enabled ? quote.data : undefined;
  const start = useMutation({
    mutationFn: async (priced: NonNullable<typeof plans>) => {
      const res = await Promise.allSettled(priced.map((p) => startExploration(p, authGeneration)));
      const ids = res.flatMap((r) => (r.status === "fulfilled" ? [r.value.jobId] : []));
      if (!ids.length) {
        const errs = res.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
        throw errs.find((e) => !(e instanceof QuoteChanged || (e instanceof ApiError && e.status === 409))) ?? errs[0];
      }
      return { ids, failed: platforms.filter((_, i) => res[i]?.status === "rejected") };
    },
    onSuccess: ({ ids, failed }) => onStarted?.(ids[0]!, failed[0]),
  });

  const executable = Boolean(plans?.every(canExplore));

  return (
    <form
      className="space-y-3.5 text-[13px]"
      onSubmit={(e) => {
        e.preventDefault();
        if (!isAuthenticated) return openAuthPrompt("登录后发起实时平台采集");
        if (!plans || !executable || start.isPending) return;
        start.mutate(plans);
      }}
    >
      <div className="space-y-1.5">
        <label className="block text-[12px] font-medium text-[var(--color-ink-secondary)]">
          关键词或 Reddit 社区 (r/name)
        </label>
        <input
          type="search"
          required
          maxLength={200}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="例如: water bottle 或 r/books"
          className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-3 py-2 text-[13px]"
        />
      </div>

      <div className="flex flex-wrap gap-1.5">
        {(["reddit", "x", "both"] as const).map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={site === s}
            onClick={() => setSite(s)}
            className={`rounded-md border px-2.5 py-1 text-[12px] ${
              site === s
                ? "border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent-ink)]"
                : "border-[var(--color-border)]"
            }`}
          >
            {s === "both" ? "Reddit + X 双平台" : s === "x" ? "X" : "Reddit"}
          </button>
        ))}
        <select
          aria-label="采集窗口"
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
          className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 py-1 text-[12px]"
        >
          {[7, 30, 90, 365].map((d) => (
            <option key={d} value={d}>{d === 365 ? "过去一年" : `近 ${d} 天`}</option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        {platforms.map((p) => (
          <label key={p} className="space-y-1 text-[12px]">
            <span className="text-[var(--color-ink-secondary)]">{p === "x" ? "X" : "Reddit"} 条数上限</span>
            <select
              value={limits[p]}
              onChange={(e) => (p === "x" ? setXLimit : setRedditLimit)(Number(e.target.value))}
              className="w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2 py-1.5"
            >
              {[100, 500, 1000, 2500, 5000, 10000, ...(privileged ? [p === "x" ? collectionBatchLimit("twitterapis") : KAIX_MAX_POSTS] : [])].map((n) => (
                <option key={n} value={n}>{n.toLocaleString()} 帖</option>
              ))}
            </select>
          </label>
        ))}
      </div>

      {site !== "x" && (
        <label className="flex items-center gap-2 text-[12px] text-[var(--color-ink-secondary)]">
          <input type="checkbox" checked={comments} onChange={(e) => setComments(e.target.checked)} />
          附带抽样 Reddit 热门串评论（25 串 × 30 条）
        </label>
      )}

      {dualCommunityConflict && (
        <p className="text-xs text-amber-800">双平台模式仅支持关键词检索；采集特定 r/社区请切换至 Reddit。</p>
      )}

      {plans && (
        <div className="space-y-2 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] p-3 text-[12px]">
          {plans.map((p, i) => {
            const plat = platforms[i]!;
            const ok = canExplore(p);
            return (
              <div key={plat} className="flex flex-wrap items-center justify-between gap-2">
                <strong>{plat === "x" ? "X" : "Reddit"} · {p.body.limit.toLocaleString()} 帖</strong>
                <span className="tabular-nums text-[var(--color-ink-secondary)]">
                  预计 {p.data.estimate.requests} 次请求
                  {p.data.purchase ? ` · 最高 ${Number(p.data.purchase.maximum)} ${p.data.purchase.unit}` : ""}
                </span>
                {!ok && (
                  <span className="w-full text-[11.5px] text-[var(--color-danger)]">
                    {p.data.blockers.map(collectionMessage).join(" · ") || "当前配额或渠道受限"}
                  </span>
                )}
              </div>
            );
          })}
          <div className="text-[11px] text-[var(--color-ink-tertiary)]">
            覆盖窗口：{dateLabel(plans[0]!.body.from!)} 至 {dateLabel(plans[0]!.body.to!)}
          </div>
        </div>
      )}

      <div className="flex items-center justify-between pt-1">
        <Link to="/collect" className="text-[12px] text-[var(--color-accent)] hover:underline">
          前往全量采集与调度中心 ↗
        </Link>
        <Button type="submit" disabled={!text.trim() || dualCommunityConflict || (isAuthenticated && !executable) || start.isPending}>
          <Globe2 className="mr-1.5 h-3.5 w-3.5" />
          {start.isPending ? "提交中…" : !isAuthenticated ? "登录并发起" : quote.isFetching ? "核价中…" : "确认实时采集"}
        </Button>
      </div>
    </form>
  );
}
