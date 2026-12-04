import { ArrowUpRight, Layers, MessageSquare, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import type { L3SentimentSummary, L3TopicSummary } from "@/api/contracts";
import { Badge } from "@/ui/Badge";
import { EChartView } from "@/viz/EChartView";
import { buildChartOption } from "@/viz/registry";
import { formatPlatformName } from "./exploreModel";

const SENTIMENT_META = {
  positive: { label: "正向表达", badge: "positive" as const, dot: "bg-[#2E7D5B]" },
  neutral: { label: "中性讨论", badge: "neutral" as const, dot: "bg-[#A8A29E]" },
  negative: { label: "负向抱怨", badge: "danger" as const, dot: "bg-[#C85A32]" },
  unclassified: { label: "未判定", badge: "outline" as const, dot: "bg-[#D6D3D1]" },
};

export function SentimentSummaryPanel({
  summary,
  onOpenContent,
}: {
  summary: L3SentimentSummary;
  onOpenContent: (contentId: string, fallbackTitle?: string) => void;
}) {
  const [filterPolarity, setFilterPolarity] = useState<"all" | "positive" | "neutral" | "negative">("all");

  const trendOption = useMemo(
    () => buildChartOption("sentiment-trend", { trend: summary.trend }),
    [summary.trend],
  );

  const visibleExemplars = useMemo(() => {
    if (filterPolarity === "all") return summary.exemplars;
    return summary.exemplars.filter((e) => e.label === filterPolarity);
  }, [summary.exemplars, filterPolarity]);

  return (
    <div data-slot="explore-sentiment-panel" className="space-y-5">
      {/* Executive Summary + Polarity Pills */}
      <section className="rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-5 shadow-[var(--shadow-sheet)] sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5">
            <h2 className="text-[17px] font-semibold tracking-tight text-[var(--color-ink)]">
              情绪极性分布与时间走势
            </h2>
            <p className="max-w-[70ch] text-[13.5px] leading-[1.65] text-[var(--color-ink-secondary)]">
              {summary.summaryText}
            </p>
          </div>
          <Badge variant="neutral">
            样本 {summary.sampleCount.toLocaleString("zh-CN")} 篇 · 已判定 {summary.classifiedCount.toLocaleString("zh-CN")} 篇
          </Badge>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {summary.counts.map((item) => {
            const meta = SENTIMENT_META[item.label];
            const clickable = item.label !== "unclassified";
            const active = filterPolarity === item.label;
            return (
              <button
                key={item.label}
                type="button"
                disabled={!clickable}
                onClick={() => {
                  if (item.label === "unclassified") return;
                  const nextLabel = item.label;
                  setFilterPolarity((prev) => (prev === nextLabel ? "all" : nextLabel));
                }}
                className={`flex flex-col items-start rounded-[var(--radius-tile)] border p-3.5 text-left transition-colors ${
                  active
                    ? "border-[var(--color-accent)] bg-[var(--color-accent-soft)]/55"
                    : "border-[var(--color-border-subtle)] bg-[var(--color-inset)]/45 hover:bg-[var(--color-inset)]/80"
                } ${clickable ? "cursor-pointer" : "cursor-default opacity-80"}`}
              >
                <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--color-ink-secondary)]">
                  <span className={`size-2 rounded-full ${meta.dot}`} />
                  {meta.label}
                </span>
                <div className="mt-1.5 flex items-baseline gap-2 tabular-nums">
                  <span className="text-[20px] font-semibold text-[var(--color-ink)]">
                    {item.sharePct.toFixed(1)}%
                  </span>
                  <span className="text-[12px] text-[var(--color-ink-muted)]">
                    {item.count.toLocaleString("zh-CN")} 篇
                  </span>
                </div>
              </button>
            );
          })}
        </div>

        {summary.trend.length > 0 ? (
          <div className="mt-5">
            <EChartView option={trendOption} height={260} ariaLabel="情绪极性时间走势图" />
          </div>
        ) : null}
      </section>

      {/* Platform Breakdown + Representative Exemplars */}
      <div className="grid gap-5 xl:grid-cols-12">
        <section className="rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-5 shadow-[var(--shadow-sheet)] xl:col-span-5">
          <h3 className="text-[15px] font-semibold text-[var(--color-ink)]">各平台情绪结构</h3>
          <p className="mt-0.5 text-[12px] text-[var(--color-ink-muted)]">
            按平台对比正向、中性与负向讨论占比
          </p>
          <div className="mt-4 space-y-3.5">
            {summary.byPlatform.length === 0 ? (
              <p className="text-[13px] text-[var(--color-ink-muted)]">暂无分平台数据</p>
            ) : (
              summary.byPlatform.map((row) => {
                const denom = Math.max(1, row.total);
                const posPct = (row.positive / denom) * 100;
                const neuPct = (row.neutral / denom) * 100;
                const negPct = (row.negative / denom) * 100;
                return (
                  <div key={row.platform} className="space-y-1.5">
                    <div className="flex items-center justify-between text-[12.5px]">
                      <span className="font-medium text-[var(--color-ink)]">
                        {formatPlatformName(row.platform)}
                      </span>
                      <span className="text-[11.5px] text-[var(--color-ink-muted)] tabular-nums">
                        正 {posPct.toFixed(0)}% · 中 {neuPct.toFixed(0)}% · 负 {negPct.toFixed(0)}% ({row.total})
                      </span>
                    </div>
                    <div className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--color-inset)]">
                      <div style={{ width: `${posPct}%` }} className="bg-[#2E7D5B]" />
                      <div style={{ width: `${neuPct}%` }} className="bg-[#A8A29E]" />
                      <div style={{ width: `${negPct}%` }} className="bg-[#C85A32]" />
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {summary.summaryBullets.length > 0 ? (
            <ul className="mt-5 space-y-1.5 border-t border-[var(--color-border-subtle)] pt-4 text-[12.5px] leading-[1.6] text-[var(--color-ink-secondary)]">
              {summary.summaryBullets.map((b, i) => (
                <li key={i} className="flex gap-2">
                  <span className="text-[var(--color-accent)]">•</span>
                  <span>{b}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <section className="rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-5 shadow-[var(--shadow-sheet)] xl:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[15px] font-semibold text-[var(--color-ink)]">代表原帖引文</h3>
              <p className="mt-0.5 text-[12px] text-[var(--color-ink-muted)]">
                点击卡片直接展开完整原帖与评论上下文
              </p>
            </div>
            {filterPolarity !== "all" ? (
              <button
                type="button"
                onClick={() => setFilterPolarity("all")}
                className="cursor-pointer text-[12px] text-[var(--color-accent)] hover:underline"
              >
                显示全部极性
              </button>
            ) : null}
          </div>

          <div className="mt-4 divide-y divide-[var(--color-border-subtle)]">
            {visibleExemplars.length === 0 ? (
              <p className="py-8 text-center text-[13px] text-[var(--color-ink-muted)]">
                当前筛选下暂无代表原帖
              </p>
            ) : (
              visibleExemplars.map((ex, idx) => {
                const meta = SENTIMENT_META[ex.label];
                return (
                  <article key={`${ex.contentId}-${idx}`} className="py-3.5 first:pt-0">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Badge variant={meta.badge}>{meta.label}</Badge>
                        <span className="text-[12px] text-[var(--color-ink-muted)]">
                          {formatPlatformName(ex.platform)} · 极性分 {ex.score.toFixed(2)}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenContent(ex.contentId, ex.title ?? ex.excerpt.slice(0, 48))}
                        className="inline-flex cursor-pointer items-center gap-1 text-[12px] font-medium text-[var(--color-accent)] hover:underline"
                      >
                        <span>看完整原帖</span>
                        <ArrowUpRight className="size-3.5" />
                      </button>
                    </div>
                    {ex.title ? (
                      <p className="mt-1.5 text-[13.5px] font-medium text-[var(--color-ink)]">
                        {ex.title}
                      </p>
                    ) : null}
                    <p className="mt-1 text-[13px] leading-[1.65] text-[var(--color-ink-secondary)]">
                      {ex.excerpt}
                    </p>
                  </article>
                );
              })
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

export function TopicSummaryPanel({
  summary,
  onOpenContent,
  onNextHopQuery,
}: {
  summary: L3TopicSummary;
  onOpenContent: (contentId: string, fallbackTitle?: string) => void;
  onNextHopQuery: (term: string) => void;
}) {
  const [selectedIndex, setSelectedIndex] = useState<number>(
    () => summary.topics[0]?.topicIndex ?? 0,
  );

  const activeTopic = useMemo(
    () => summary.topics.find((t) => t.topicIndex === selectedIndex) ?? summary.topics[0] ?? null,
    [summary.topics, selectedIndex],
  );

  const chartOption = useMemo(
    () =>
      buildChartOption("topic-clusters-bar", {
        topics: summary.topics,
        activeTopicIndex: activeTopic?.topicIndex ?? null,
      }),
    [summary.topics, activeTopic?.topicIndex],
  );

  const reversedTopics = useMemo(() => [...summary.topics].reverse(), [summary.topics]);

  return (
    <div data-slot="explore-topic-panel" className="space-y-5">
      <section className="rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-5 shadow-[var(--shadow-sheet)] sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5">
            <h2 className="flex items-center gap-2 text-[17px] font-semibold tracking-tight text-[var(--color-ink)]">
              <Layers className="size-4.5 text-[var(--color-accent)]" />
              <span>主题聚类图谱（{summary.topics.length} 个自然议题）</span>
            </h2>
            <p className="max-w-[70ch] text-[13.5px] leading-[1.65] text-[var(--color-ink-secondary)]">
              {summary.summaryText}
            </p>
          </div>
          <Badge variant="neutral">
            样本 {summary.sampleCount.toLocaleString("zh-CN")} 篇 · 词表 {summary.vocabularySize.toLocaleString("zh-CN")}
          </Badge>
        </div>

        <div className="mt-5 grid gap-5 xl:grid-cols-12">
          <div className="xl:col-span-6">
            <p className="mb-2 text-[12px] text-[var(--color-ink-muted)]">
              点任意主题柱条，右侧展开该主题的核心词权重与代表原帖
            </p>
            <EChartView
              option={chartOption}
              height={Math.max(240, summary.topics.length * 42 + 44)}
              ariaLabel="主题聚类占比图"
              onPointClick={(ev) => {
                const hit = reversedTopics[ev.dataIndex];
                if (hit) setSelectedIndex(hit.topicIndex);
              }}
            />
          </div>

          <div className="rounded-[var(--radius-tile)] bg-[var(--color-inset)]/45 p-4 xl:col-span-6">
            {activeTopic ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-[15px] font-semibold text-[var(--color-ink)]">
                      #{activeTopic.topicIndex + 1} {activeTopic.label}
                    </h3>
                    <p className="mt-0.5 text-[12px] text-[var(--color-ink-muted)] tabular-nums">
                      覆盖 {activeTopic.docCount} 篇（占 {activeTopic.sharePct.toFixed(1)}%）· 平均互动分 {activeTopic.avgScore.toFixed(1)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNextHopQuery(activeTopic.topTerms[0]?.term ?? activeTopic.label)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--color-paper)] px-2.5 py-1 text-[12px] font-medium text-[var(--color-accent)] ring-1 ring-[var(--color-border)] hover:bg-[var(--color-accent-soft)]"
                  >
                    <Sparkles className="size-3" />
                    <span>深挖此主题</span>
                  </button>
                </div>

                <div>
                  <p className="mb-2 text-[11.5px] font-medium text-[var(--color-ink-muted)]">
                    主题核心词（点击可直接发起下一跳深挖）
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {activeTopic.topTerms.map((t) => (
                      <button
                        key={t.term}
                        type="button"
                        onClick={() => onNextHopQuery(t.term)}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[var(--color-paper)] px-2.5 py-1 text-[12px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] transition-colors hover:border-[var(--color-accent)] hover:text-[var(--color-accent)]"
                      >
                        <span className="font-medium">{t.term}</span>
                        <span className="text-[10.5px] text-[var(--color-ink-muted)] tabular-nums">
                          {t.weight.toFixed(2)}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2.5 border-t border-[var(--color-border-subtle)] pt-3">
                  <p className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--color-ink-secondary)]">
                    <MessageSquare className="size-3.5" />
                    <span>代表原帖（{activeTopic.representativeExcerpts.length}）</span>
                  </p>
                  {activeTopic.representativeExcerpts.map((ex, idx) => (
                    <article
                      key={`${ex.contentId}-${idx}`}
                      className="rounded-[var(--radius-control)] bg-[var(--color-paper)] p-3 ring-1 ring-[var(--color-border-subtle)]"
                    >
                      <div className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--color-ink-muted)]">
                        <span>{formatPlatformName(ex.platform)}</span>
                        <button
                          type="button"
                          onClick={() =>
                            onOpenContent(ex.contentId, ex.title ?? ex.excerpt.slice(0, 48))
                          }
                          className="inline-flex cursor-pointer items-center gap-0.5 font-medium text-[var(--color-accent)] hover:underline"
                        >
                          <span>打开原帖</span>
                          <ArrowUpRight className="size-3" />
                        </button>
                      </div>
                      {ex.title ? (
                        <p className="mt-1 text-[13px] font-medium text-[var(--color-ink)]">
                          {ex.title}
                        </p>
                      ) : null}
                      <p className="mt-1 text-[12.5px] leading-[1.6] text-[var(--color-ink-secondary)]">
                        {ex.excerpt}
                      </p>
                    </article>
                  ))}
                </div>
              </div>
            ) : (
              <p className="py-8 text-center text-[13px] text-[var(--color-ink-muted)]">
                暂无可展示的主题聚类
              </p>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
