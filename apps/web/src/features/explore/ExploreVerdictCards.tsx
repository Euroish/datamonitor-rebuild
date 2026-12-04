import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Compass,
  Globe,
  MessageSquareQuote,
  ShieldCheck,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import { useMemo } from "react";
import type { DeepDiscoverySummary, TextReference } from "@/api/contracts";
import { Badge } from "@/ui/Badge";
import { EChartView } from "@/viz/EChartView";
import { buildChartOption } from "@/viz/registry";
import { formatPlatformName } from "./exploreModel";

interface ExploreVerdictCardsProps {
  summary: DeepDiscoverySummary;
  preferChinese: boolean;
  glosses: Map<string, string>;
  quotes: Map<string, string>;
  onNextHopQuery: (nextQuery: string, community?: string) => void;
  onOpenContent: (contentId: string, fallbackTitle?: string) => void;
}

function translateQuote(
  ref: TextReference,
  preferChinese: boolean,
  quotes: Map<string, string>,
): string | null {
  if (!preferChinese) return null;
  return quotes.get(`${ref.contentId}:${ref.projectionSha256}:${ref.text}`) ?? null;
}

function formatDateShort(iso: string | null): string {
  if (!iso) return "未知";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

export function ExploreVerdictCards({
  summary,
  preferChinese,
  glosses,
  quotes,
  onNextHopQuery,
  onOpenContent,
}: ExploreVerdictCardsProps) {
  const { exploration, drift, termTrends, caveats } = summary;

  const trendOption = useMemo(
    () =>
      termTrends.series.length > 0 && termTrends.buckets.length > 1
        ? buildChartOption("term-trends-line", {
            termTrends,
            termGlosses: preferChinese ? glosses : undefined,
          })
        : null,
    [termTrends, preferChinese, glosses],
  );

  const totalPlatformCount = exploration.confidence.platforms.reduce((acc, p) => acc + p.count, 0);

  return (
    <div data-slot="explore-verdict-cards" className="space-y-6">
      {/* Block 1: What happened & Term Drift (Hero Full-Width Sheet) */}
      <section className="rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-5 shadow-[var(--shadow-sheet)] sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-[17px] font-semibold tracking-tight text-[var(--color-ink)]">
              <TrendingUp className="size-4 text-[var(--color-accent)]" />
              <span>发生了什么与话题转向</span>
            </h2>
            <p className="mt-1 text-[13px] text-[var(--color-ink-secondary)]">
              可见时间窗 {formatDateShort(exploration.what.earliestVisibleAt)} –{" "}
              {formatDateShort(exploration.what.latestVisibleAt)} · 按平台分面对比前后半期，不混加跨平台互动分值
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--color-ink-muted)] tabular-nums">
            <Badge variant="neutral">范围 {summary.totalScopedCount.toLocaleString("zh-CN")} 条</Badge>
            <Badge variant="neutral">抽样 {summary.selectedCount.toLocaleString("zh-CN")} 条</Badge>
            <Badge variant="neutral">独立作者 {summary.uniqueAuthorCount.toLocaleString("zh-CN")} 位</Badge>
          </div>
        </div>

        {/* Per-platform before/after comparison strip */}
        {exploration.what.windows.length > 0 ? (
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {exploration.what.windows.map((win) => {
              const deltaText =
                win.deltaPct === null
                  ? "基线不可比"
                  : `${win.deltaPct > 0 ? "+" : ""}${win.deltaPct.toFixed(1)}%`;
              const isUp = (win.deltaPct ?? 0) > 0;
              return (
                <div
                  key={win.platform}
                  className="rounded-[var(--radius-tile)] bg-[var(--color-inset)] px-4 py-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-semibold text-[var(--color-ink)]">
                      {formatPlatformName(win.platform)}
                    </span>
                    <span
                      className={`inline-flex items-center gap-0.5 text-[12px] font-semibold tabular-nums ${
                        win.deltaPct === null
                          ? "text-[var(--color-ink-muted)]"
                          : isUp
                            ? "text-[var(--color-accent)]"
                            : "text-[var(--color-positive)]"
                      }`}
                    >
                      {win.deltaPct !== null ? (
                        isUp ? (
                          <ArrowUpRight className="size-3.5" />
                        ) : (
                          <ArrowDownRight className="size-3.5" />
                        )
                      ) : null}
                      {deltaText}
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-baseline gap-2 text-[13px] text-[var(--color-ink-secondary)] tabular-nums">
                    <span>前半期 {win.beforeCount.toLocaleString("zh-CN")}</span>
                    <span className="text-[var(--color-ink-subtle)]">→</span>
                    <span className="font-semibold text-[var(--color-ink)]">
                      后半期 {win.afterCount.toLocaleString("zh-CN")}
                    </span>
                  </div>
                  {win.afterAvgEngagement !== null ? (
                    <div className="mt-1 text-[11.5px] text-[var(--color-ink-muted)] tabular-nums">
                      均互动：{win.beforeAvgEngagement?.toFixed(1) ?? "—"} →{" "}
                      {win.afterAvgEngagement.toFixed(1)}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}

        {/* ECharts Multi-term trend */}
        {trendOption ? (
          <div className="mt-5">
            <EChartView
              option={trendOption}
              height={220}
              ariaLabel="高频关键词分桶趋势折线图"
            />
          </div>
        ) : null}

        {/* Rising & Falling term pills — clickable for next-hop curiosity exploration */}
        {drift.rising.length > 0 || drift.falling.length > 0 ? (
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[var(--color-border)] pt-4">
            <span className="text-[12px] font-medium text-[var(--color-ink-muted)]">
              点击任意漂移词继续深挖：
            </span>
            {drift.rising.slice(0, 6).map((item) => {
              const zh = preferChinese ? glosses.get(item.term) : undefined;
              return (
                <button
                  key={`up-${item.term}`}
                  type="button"
                  onClick={() => onNextHopQuery(item.term)}
                  className="tactile-press inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--color-accent-soft)] px-2.5 py-1 text-[12px] font-medium text-[var(--color-accent)] transition-colors hover:bg-[var(--color-accent)] hover:text-white"
                >
                  <ArrowUpRight className="size-3" />
                  <span>{zh ? `${zh} · ${item.term}` : item.term}</span>
                  <span className="tabular-nums opacity-80">
                    +{item.deltaPctPoints.toFixed(1)}pp
                  </span>
                </button>
              );
            })}
            {drift.falling.slice(0, 4).map((item) => {
              const zh = preferChinese ? glosses.get(item.term) : undefined;
              return (
                <button
                  key={`down-${item.term}`}
                  type="button"
                  onClick={() => onNextHopQuery(item.term)}
                  className="tactile-press inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--color-inset)] px-2.5 py-1 text-[12px] text-[var(--color-ink-secondary)] transition-colors hover:bg-[var(--color-surface-hover)]"
                >
                  <ArrowDownRight className="size-3 text-[var(--color-ink-muted)]" />
                  <span>{zh ? `${zh} · ${item.term}` : item.term}</span>
                  <span className="tabular-nums opacity-75">
                    {item.deltaPctPoints.toFixed(1)}pp
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}
      </section>

      {/* Block 2 + Block 3: Asymmetric 12-col editorial spread (Voices + Adjacent Discovery) */}
      <div className="grid gap-6 xl:grid-cols-12">
        {/* Voices: High Resonance vs Controversy / Negative */}
        <section className="rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-5 shadow-[var(--shadow-sheet)] sm:p-6 xl:col-span-7">
          <h2 className="flex items-center gap-2 text-[16px] font-semibold text-[var(--color-ink)]">
            <MessageSquareQuote className="size-4 text-[var(--color-series-blue)]" />
            <span>共鸣与争议原声</span>
          </h2>
          <p className="mt-1 text-[12.5px] text-[var(--color-ink-muted)]">
            展示高共鸣与高争议/负向表达原声（不自动贴反方立场标签），点击任意引文查看完整上下文
          </p>

          {exploration.voices.length === 0 ? (
            <p className="mt-4 rounded-[var(--radius-tile)] bg-[var(--color-inset)] p-4 text-[13px] text-[var(--color-ink-muted)]">
              当前样本未提取到足够代表性原声引文。
            </p>
          ) : (
            <div className="mt-4 space-y-5">
              {exploration.voices.map((group) => (
                <div key={group.platform} className="space-y-3">
                  <div className="text-[12px] font-semibold text-[var(--color-ink-secondary)]">
                    {formatPlatformName(group.platform)}
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-2">
                      <div className="text-[11.5px] font-medium text-[var(--color-positive)]">
                        高共鸣声音 ({group.highResonance.length})
                      </div>
                      {group.highResonance.slice(0, 3).map((ref, idx) => {
                        const zh = translateQuote(ref, preferChinese, quotes);
                        return (
                          <button
                            key={`${ref.contentId}-res-${idx}`}
                            type="button"
                            onClick={() => onOpenContent(ref.contentId, ref.text.slice(0, 60))}
                            className="block w-full cursor-pointer rounded-[var(--radius-tile)] bg-[var(--color-inset)] p-3 text-left transition-colors hover:bg-[var(--color-surface-hover)]"
                          >
                            <p className="line-clamp-4 text-[13px] leading-[1.6] text-[var(--color-ink-body)]">
                              “{zh ?? ref.text}”
                            </p>
                            {zh ? (
                              <p className="mt-1.5 line-clamp-2 text-[11.5px] text-[var(--color-ink-muted)]">
                                {ref.text}
                              </p>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>

                    <div className="space-y-2">
                      <div className="text-[11.5px] font-medium text-[var(--color-caution)]">
                        争议与负向线索 ({group.controversyOrNegative.length})
                      </div>
                      {group.controversyOrNegative.slice(0, 3).map((ref, idx) => {
                        const zh = translateQuote(ref, preferChinese, quotes);
                        return (
                          <button
                            key={`${ref.contentId}-con-${idx}`}
                            type="button"
                            onClick={() => onOpenContent(ref.contentId, ref.text.slice(0, 60))}
                            className="block w-full cursor-pointer rounded-[var(--radius-tile)] bg-[var(--color-inset)] p-3 text-left transition-colors hover:bg-[var(--color-surface-hover)]"
                          >
                            <p className="line-clamp-4 text-[13px] leading-[1.6] text-[var(--color-ink-body)]">
                              “{zh ?? ref.text}”
                            </p>
                            {zh ? (
                              <p className="mt-1.5 line-clamp-2 text-[11.5px] text-[var(--color-ink-muted)]">
                                {ref.text}
                              </p>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Adjacent Discovery: Monroe terms, communities, external alternative domains */}
        <section className="rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-5 shadow-[var(--shadow-sheet)] sm:p-6 xl:col-span-5">
          <h2 className="flex items-center gap-2 text-[16px] font-semibold text-[var(--color-ink)]">
            <Compass className="size-4 text-[var(--color-accent)]" />
            <span>顺藤摸瓜 · 关联延伸</span>
          </h2>
          <p className="mt-1 text-[12.5px] text-[var(--color-ink-muted)]">
            由 Monroe Log-Odds、社区共现与评论区外链提炼，点选任意线索直接开启下一跳探索
          </p>

          {/* Monroe Distinctive Terms */}
          <div className="mt-4">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--color-ink-secondary)]">
              <Sparkles className="size-3.5 text-[var(--color-accent)]" />
              <span>特征关联词（越靠前越独特）</span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {exploration.adjacent.terms.slice(0, 12).map((t) => {
                const zh = preferChinese ? glosses.get(t.term) : undefined;
                return (
                  <button
                    key={t.term}
                    type="button"
                    onClick={() => onNextHopQuery(t.term)}
                    title={`前景 ${t.foregroundCount} · 背景 ${t.backgroundCount} · z=${t.zScore.toFixed(2)}`}
                    className="tactile-press inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[var(--color-inset)] px-2.5 py-1 text-[12px] font-medium text-[var(--color-ink)] transition-colors hover:bg-[var(--color-primary)] hover:text-[var(--color-primary-foreground)]"
                  >
                    <span>{zh ? `${zh} · ${t.term}` : t.term}</span>
                    <span className="text-[11px] tabular-nums opacity-65">
                      {t.foregroundCount}
                    </span>
                  </button>
                );
              })}
              {exploration.adjacent.terms.length === 0 ? (
                <span className="text-[12.5px] text-[var(--color-ink-muted)]">暂无显著特征词</span>
              ) : null}
            </div>
          </div>

          {/* Communities */}
          {exploration.adjacent.communities.length > 0 ? (
            <div className="mt-5">
              <div className="text-[12px] font-semibold text-[var(--color-ink-secondary)]">
                高频讨论社区
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {exploration.adjacent.communities.slice(0, 8).map((c) => (
                  <button
                    key={c.name}
                    type="button"
                    onClick={() => onNextHopQuery(c.name, c.name)}
                    className="tactile-press inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] bg-[var(--color-inset)] px-2.5 py-1 text-[12px] text-[var(--color-ink-secondary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-ink)]"
                  >
                    <span>{c.name}</span>
                    <span className="tabular-nums text-[var(--color-ink-muted)]">
                      {c.contentCount}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {/* External alternative domains */}
          {exploration.adjacent.domains.length > 0 ? (
            <div className="mt-5">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--color-ink-secondary)]">
                <Globe className="size-3.5 text-[var(--color-series-teal)]" />
                <span>被提及的外部站点 / 替代品域名</span>
              </div>
              <div className="mt-2 space-y-1.5">
                {exploration.adjacent.domains.slice(0, 6).map((d) => (
                  <button
                    key={d.domain}
                    type="button"
                    onClick={() => onNextHopQuery(d.domain)}
                    className="flex w-full cursor-pointer items-center justify-between rounded-[var(--radius-control)] bg-[var(--color-inset)] px-3 py-2 text-left text-[12.5px] transition-colors hover:bg-[var(--color-surface-hover)]"
                  >
                    <span className="font-medium text-[var(--color-ink)]">{d.domain}</span>
                    <span className="text-[11.5px] text-[var(--color-ink-muted)] tabular-nums">
                      {d.uniqueAuthorCount} 位作者 · {d.communityCount} 个社区 · {d.contentCount} 次
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </section>
      </div>

      {/* Block 4: Confidence & Honest Caveats */}
      <section className="rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-5 shadow-[var(--shadow-sheet)] sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold text-[var(--color-ink)]">
            <ShieldCheck className="size-4 text-[var(--color-positive)]" />
            <span>样本可信度与口径提醒</span>
          </h2>
          <span className="text-[11.5px] text-[var(--color-ink-muted)]">
            样本份额不代表全网总体 · 仅限当前授权存量
          </span>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-[var(--radius-tile)] bg-[var(--color-inset)] px-3.5 py-2.5">
            <div className="text-[11.5px] text-[var(--color-ink-muted)]">头部单作者占比</div>
            <div className="mt-0.5 text-[16px] font-semibold text-[var(--color-ink)] tabular-nums">
              {exploration.confidence.largestAuthorSharePct !== null
                ? `${exploration.confidence.largestAuthorSharePct.toFixed(1)}%`
                : "未知"}
            </div>
          </div>
          <div className="rounded-[var(--radius-tile)] bg-[var(--color-inset)] px-3.5 py-2.5">
            <div className="text-[11.5px] text-[var(--color-ink-muted)]">未知作者内容</div>
            <div className="mt-0.5 text-[16px] font-semibold text-[var(--color-ink)] tabular-nums">
              {exploration.confidence.unknownAuthorCount.toLocaleString("zh-CN")} 条
            </div>
          </div>
          <div className="rounded-[var(--radius-tile)] bg-[var(--color-inset)] px-3.5 py-2.5">
            <div className="text-[11.5px] text-[var(--color-ink-muted)]">新账号发布占比</div>
            <div className="mt-0.5 text-[16px] font-semibold text-[var(--color-ink)] tabular-nums">
              {exploration.confidence.newAccountContentCount.toLocaleString("zh-CN")} 条
            </div>
          </div>
          <div className="rounded-[var(--radius-tile)] bg-[var(--color-inset)] px-3.5 py-2.5">
            <div className="text-[11.5px] text-[var(--color-ink-muted)]">缺少父帖上下文</div>
            <div className="mt-0.5 text-[16px] font-semibold text-[var(--color-ink)] tabular-nums">
              {exploration.confidence.contextMissingCount.toLocaleString("zh-CN")} 条
            </div>
          </div>
        </div>

        {/* Platform distribution bar */}
        {totalPlatformCount > 0 ? (
          <div className="mt-4">
            <div className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--color-inset)]">
              {exploration.confidence.platforms.map((p, idx) => {
                const colors = ["#2557D6", "#C85A32", "#0F766E", "#6D4AFF"];
                const pct = (p.count / totalPlatformCount) * 100;
                return (
                  <div
                    key={p.platform}
                    style={{ width: `${pct}%`, backgroundColor: colors[idx % colors.length] }}
                    title={`${formatPlatformName(p.platform)}: ${p.count} (${pct.toFixed(1)}%)`}
                  />
                );
              })}
            </div>
            <div className="mt-1.5 flex flex-wrap gap-3 text-[11.5px] text-[var(--color-ink-muted)] tabular-nums">
              {exploration.confidence.platforms.map((p) => (
                <span key={p.platform}>
                  {formatPlatformName(p.platform)} {p.count.toLocaleString("zh-CN")} (
                  {((p.count / totalPlatformCount) * 100).toFixed(1)}%)
                </span>
              ))}
            </div>
          </div>
        ) : null}

        {caveats.length > 0 ? (
          <ul className="mt-4 space-y-1.5 border-t border-[var(--color-border)] pt-3">
            {caveats.map((note, idx) => (
              <li
                key={idx}
                className="flex items-start gap-2 text-[12.5px] text-[var(--color-ink-secondary)]"
              >
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-[var(--color-caution)]" />
                <span>{note}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  );
}
