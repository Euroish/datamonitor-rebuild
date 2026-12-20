import { ArrowUpRight, Flame, Sparkles, TrendingUp, Zap } from "lucide-react";
import { Link } from "react-router";
import { ProvenanceBadge } from "@/ui/EvidenceRail";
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
  range?: Range;
  onFocusCommunity: (sub: string) => void;
  onOpenEvidence: () => void;
}) {
  const calendarDays = range ? buildCalendarDays(range.from, range.to) : [];

  return (
    <div className="grid gap-3.5 xl:grid-cols-12">
      {/* Left 7/12: Verifiable Verdict Lead + Multi-Pane TradingView Market Chart */}
      <div className="space-y-2.5 xl:col-span-7">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] px-4 py-2.5 shadow-[var(--shadow-xs)]">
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
        className="flex flex-col rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] p-3.5 shadow-[var(--shadow-xs)] xl:col-span-5"
      >
        <div className="flex items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] pb-2">
          <div
            role="tablist"
            aria-label="榜单维度"
            className="grid flex-1 grid-cols-4 gap-1 rounded-[var(--radius-control)] bg-[var(--color-inset)] p-0.5 text-[11.5px]"
          >
            {MOVER_TABS.map(({ key, label }) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={moverTab === key}
                onClick={() => onMoverTabChange(key)}
                className={`cursor-pointer rounded-[6px] py-1 font-medium transition-colors ${
                  moverTab === key
                    ? "bg-[var(--color-paper)] text-[var(--color-ink)] shadow-[var(--shadow-xs)]"
                    : "text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-2 flex-1 divide-y divide-[var(--color-border-subtle)] overflow-y-auto">
          {moverItems.length === 0 ? (
            <p className="py-10 text-center text-[12.5px] text-[var(--color-ink-muted)]">
              正在加载热门社区…
            </p>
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
