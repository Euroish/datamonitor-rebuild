import { ArrowUpRight, Flame, LogIn, Sparkles, TrendingUp, Zap } from "lucide-react";
import { Link } from "react-router";
import { Button } from "@/ui/Button";
import { ProvenanceBadge } from "@/ui/EvidenceRail";
import { SlidingPillTabs } from "@/ui/MotionPrimitives";
import { SkeletonBlock } from "@/ui/Skeleton";
import { MicroSparkline } from "@/viz/tv/MicroSparkline";
import { TvMultiPaneChart, type TvSeriesDefinition } from "@/viz/tv/TvMultiPaneChart";
import { buildCalendarDays } from "@/viz/models/chartModels";
import type { Range } from "./community";
import type { DirectoryItem, MarketSortKey } from "./useCommunityDirectory";

const MOVER_TABS: readonly { key: MarketSortKey; label: string; icon: typeof TrendingUp }[] = [
  { key: "rising", label: "正在升温", icon: TrendingUp },
  { key: "posts", label: "讨论最多", icon: Flame },
  { key: "consistent", label: "持续出现", icon: Zap },
  { key: "controversial", label: "出现分歧", icon: Sparkles },
];

export function MarketDiscoverHero({
  focusedName,
  verdictHeadline,
  verdictDetail,
  evidenceCount,
  heroSeries,
  days,
  onChangeDays,
  selectedBucket,
  onSelectBucket,
  moverTab,
  onMoverTabChange,
  moverItems,
  isLoading,
  isAuthenticated,
  onSignIn,
  range,
  onFocusCommunity,
  onOpenEvidence,
}: {
  focusedName: string;
  verdictHeadline: string;
  verdictDetail?: string | null;
  evidenceCount?: number | null;
  heroSeries: readonly TvSeriesDefinition[];
  days: number;
  onChangeDays: (days: number) => void;
  selectedBucket: string | null;
  onSelectBucket: (bucket: string) => void;
  moverTab: MarketSortKey;
  onMoverTabChange: (tab: MarketSortKey) => void;
  moverItems: readonly DirectoryItem[];
  isLoading?: boolean;
  isAuthenticated?: boolean;
  onSignIn?: () => void;
  range?: Range;
  onFocusCommunity: (sub: string) => void;
  onOpenEvidence: () => void;
}) {
  const calendarDays = range ? buildCalendarDays(range.from, range.to) : [];

  return (
    <div className="grid gap-3.5 xl:grid-cols-12">
      {/* Left 7/12: Verifiable Verdict Lead + Multi-Pane TradingView Market Chart */}
      <div className="space-y-2.5 xl:col-span-7">
        <div className="surface-card flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-[6px] bg-[var(--color-accent-soft)] px-2 py-0.5 text-[11.5px] font-semibold text-[var(--color-primary)]">
                {focusedName}
              </span>
              <h2 className="truncate text-[14.5px] font-semibold text-[var(--color-ink)]">
                {verdictHeadline}
              </h2>
            </div>
            <div className="mt-1">
              <ProvenanceBadge
                summary={verdictDetail}
                count={evidenceCount}
                onClick={onOpenEvidence}
              />
            </div>
          </div>

          {focusedName.startsWith("r/") ? (
            <Link
              to={`/communities/${encodeURIComponent(focusedName.slice(2))}?days=${days}`}
              className="tactile-press inline-flex shrink-0 items-center gap-1 rounded-[var(--radius-control)] bg-[var(--color-primary)] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--color-primary-hover)]"
            >
              <span>查看社区主页</span>
              <ArrowUpRight className="size-3.5" />
            </Link>
          ) : null}
        </div>

        <TvMultiPaneChart
          title={`${focusedName} · 每日讨论声量与互动`}
          seriesList={heroSeries}
          rangeOptions={[
            { id: "7", label: "7D" },
            { id: "30", label: "30D" },
            { id: "90", label: "90D" },
          ]}
          activeRangeId={String(days)}
          onRangeChange={(id) => onChangeDays(Number(id))}
          selectedBucket={selectedBucket}
          onSelectBucket={(b) => onSelectBucket(selectedBucket === b ? "" : b)}
          height={252}
        />
      </div>

      {/* Right 5/12: 4-Tab Community Watchboard */}
      <section
        aria-label="社区热度排行"
        className="surface-card flex flex-col p-4 xl:col-span-5"
      >
        <div className="flex items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] pb-2.5">
          <SlidingPillTabs
            groupId="discover-mover-tab"
            size="xs"
            ariaLabel="榜单维度"
            value={moverTab}
            onChange={onMoverTabChange}
            className="grid flex-1 grid-cols-4"
            options={MOVER_TABS.map(({ key, label }) => ({ value: key, label }))}
          />
        </div>

        <div className="mt-2.5 flex-1 divide-y divide-[var(--color-border-subtle)]/80 overflow-y-auto">
          {isLoading ? (
            <div className="space-y-2 py-1">
              {Array.from({ length: 6 }).map((_, idx) => <SkeletonBlock key={idx} className="h-12" />)}
            </div>
          ) : moverItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 py-10 text-center">
              <p className="text-[13px] font-medium text-[var(--color-ink-secondary)]">
                {isAuthenticated ? "当前时间窗暂无活跃社区样本" : "登录解锁全部社区趋势排行"}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {!isAuthenticated && onSignIn ? (
                  <Button size="sm" variant="primary" icon={<LogIn className="size-3.5" />} onClick={onSignIn}>
                    立即登录
                  </Button>
                ) : null}
                <Link
                  to="/feed?mode=trending"
                  className="inline-flex h-7.5 items-center gap-1 rounded-[10px] border border-[var(--color-border-strong)] bg-[var(--color-paper)] px-3 text-[12px] font-medium text-[var(--color-ink)] shadow-[var(--shadow-xs)] hover:border-[var(--color-accent)]/40"
                >
                  浏览全网实时热搜 <ArrowUpRight className="size-3.5" />
                </Link>
              </div>
            </div>
          ) : (
            moverItems.slice(0, 7).map((item) => {
              const s = item.summary;
              const isFocused = focusedName.toLowerCase() === `r/${item.subreddit.toLowerCase()}`;
              const byDay = s ? new Map(s.trend.map((t) => [t.day, t.postCount])) : null;
              const spark =
                byDay && calendarDays.length
                  ? calendarDays.map((d) => byDay.get(d) ?? null)
                  : [];
              const dPct = s?.deltaPct ?? null;
              return (
                <div
                  key={item.subreddit}
                  onMouseEnter={() => onFocusCommunity(item.subreddit)}
                  onClick={() => onFocusCommunity(item.subreddit)}
                  className={`flex cursor-pointer items-center justify-between gap-2.5 rounded-[8px] px-2.5 py-2 transition-colors ${
                    isFocused ? "bg-[var(--color-accent-soft)]/65" : "hover:bg-[var(--color-canvas)]"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <Link
                        to={`/communities/${encodeURIComponent(item.subreddit)}?days=${days}`}
                        onClick={(e) => e.stopPropagation()}
                        className="truncate text-[13px] font-semibold text-[var(--color-ink)] hover:text-[var(--color-primary)] hover:underline"
                      >
                        r/{item.subreddit}
                      </Link>
                      {s?.topDriver?.scoreSharePct != null && s.topDriver.scoreSharePct >= 60 ? (
                        <span className="rounded bg-[var(--color-caution-soft)] px-1.5 py-0.2 text-[10px] font-medium text-[var(--color-caution)]">
                          单帖 {Math.round(s.topDriver.scoreSharePct)}%
                        </span>
                      ) : null}
                    </div>
                    <p className="truncate text-[11.5px] text-[var(--color-ink-muted)]">
                      {s?.topDriver?.title ??
                        s?.representativePost?.title ??
                        (s ? `主帖 ${s.postCount} · 评论 ${s.commentCount}` : "公开收录社区")}
                    </p>
                  </div>

                  {spark.length > 0 ? (
                    <MicroSparkline
                      values={spark}
                      width={68}
                      height={22}
                      tone={(dPct ?? 0) >= 0 ? "up" : "down"}
                    />
                  ) : null}

                  <div className="w-20 shrink-0 text-right tabular-nums">
                    <div className="text-[12.5px] font-semibold text-[var(--color-ink)]" title={s ? `主帖 ${s.postCount} + 评论 ${s.commentCount}` : undefined}>
                      {s ? (s.postCount + s.commentCount).toLocaleString("zh-CN") : "—"}
                    </div>
                    {dPct !== null ? (
                      <div
                        className={`text-[10.5px] font-medium ${
                          dPct >= 0 ? "text-[var(--color-positive)]" : "text-[var(--color-danger)]"
                        }`}
                      >
                        {dPct >= 0 ? "+" : ""}
                        {dPct.toFixed(0)}%
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
