import {
  Activity,
  ArrowUpRight,
  ChevronRight,
  CornerDownRight,
  Flame,
  Layers,
  Sparkles,
} from "lucide-react";
import { useMemo } from "react";
import type { DeepDiscoverySummary, NeedBucket, NeedFinding } from "@/api/contracts";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { EChartView } from "@/viz/EChartView";
import { buildChartOption } from "@/viz/registry";
import { formatPlatformName, getNeedBucketMeta, NEED_BUCKET_META } from "./exploreModel";

interface ExplorePainPointsViewProps {
  summary: DeepDiscoverySummary;
  activeBucket: NeedBucket | null;
  preferChinese: boolean;
  glosses: Map<string, string>;
  quotes: Map<string, string>;
  onSelectBucket: (bucket: NeedBucket) => void;
  onOpenEvidenceDrawer: (bucket: NeedBucket) => void;
  onNextHopQuery: (term: string) => void;
  onOpenContent: (contentId: string, fallbackTitle?: string) => void;
}

function FindingContextCard({
  finding,
  preferChinese,
  quotes,
  onOpenContent,
}: {
  finding: NeedFinding;
  preferChinese: boolean;
  quotes: Map<string, string>;
  onOpenContent: (contentId: string, fallbackTitle?: string) => void;
}) {
  const translated = preferChinese
    ? quotes.get(
        `${finding.excerpt.contentId}:${finding.excerpt.projectionSha256}:${finding.excerpt.text}`,
      )
    : undefined;

  return (
    <div className="rounded-[var(--radius-tile)] bg-[var(--color-inset)] p-4">
      {/* Parent Post / Parent Comment Context */}
      {finding.context.post?.title ? (
        <div className="mb-2 flex items-start gap-1.5 text-[12px] text-[var(--color-ink-muted)]">
          <Layers className="mt-0.5 size-3.5 shrink-0" />
          <span className="line-clamp-1 font-medium text-[var(--color-ink-secondary)]">
            主帖：{finding.context.post.title}
          </span>
        </div>
      ) : null}
      {finding.context.parent?.body ? (
        <div className="mb-2 flex items-start gap-1.5 rounded-[8px] bg-black/[0.03] px-2.5 py-1.5 text-[11.5px] text-[var(--color-ink-muted)]">
          <CornerDownRight className="mt-0.5 size-3 shrink-0" />
          <span className="line-clamp-2">
            父评 {finding.context.parent.authorHandle ? `@${finding.context.parent.authorHandle}` : ""}：
            {finding.context.parent.body}
          </span>
        </div>
      ) : null}

      {/* Excerpt + optional Chinese translation */}
      <p className="text-[13.5px] leading-[1.65] text-[var(--color-ink-body)]">
        {translated ?? finding.excerpt.text}
      </p>
      {translated ? (
        <p className="mt-1.5 text-[12px] leading-[1.55] text-[var(--color-ink-muted)]">
          {finding.excerpt.text}
        </p>
      ) : null}

      {/* Match cue & Footer metadata */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--color-ink-muted)]">
        <div className="flex flex-wrap items-center gap-2">
          <span>{formatPlatformName(finding.platform)}</span>
          {finding.community ? <span>· {finding.community}</span> : null}
          {finding.authorHandle ? <span>· @{finding.authorHandle}</span> : null}
          <Badge variant="accent">线索：{finding.match.text}</Badge>
          {finding.duplicateOf ? <Badge variant="neutral">模板相似已折叠</Badge> : null}
        </div>
        <button
          type="button"
          onClick={() => onOpenContent(finding.contentId, finding.context.post?.title ?? undefined)}
          className="inline-flex cursor-pointer items-center gap-1 font-medium text-[var(--color-ink)] hover:text-[var(--color-accent)]"
        >
          <span>读原文与讨论</span>
          <ArrowUpRight className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

export function ExplorePainPointsView({
  summary,
  activeBucket,
  preferChinese,
  glosses,
  quotes,
  onSelectBucket,
  onOpenEvidenceDrawer,
  onNextHopQuery,
  onOpenContent,
}: ExplorePainPointsViewProps) {
  const { needs, radar } = summary;

  const orderedBuckets = useMemo(() => {
    const byKey = new Map(needs.buckets.map((b) => [b.bucket, b]));
    return NEED_BUCKET_META.map((meta) => {
      const data = byKey.get(meta.bucket);
      return {
        ...meta,
        contentCount: data?.contentCount ?? 0,
        rawContentCount: data?.rawContentCount ?? 0,
        uniqueAuthorCount: data?.uniqueAuthorCount ?? 0,
        communityCount: data?.communityCount ?? 0,
        distinctiveTerms: data?.distinctiveTerms ?? [],
        examples: data?.examples ?? [],
      };
    }).sort((a, b) => b.contentCount - a.contentCount);
  }, [needs.buckets]);

  const selectedBucket = activeBucket ?? orderedBuckets[0]?.bucket ?? "switching";
  const currentBucketData =
    orderedBuckets.find((b) => b.bucket === selectedBucket) ?? orderedBuckets[0]!;

  const bucketChartOption = useMemo(
    () =>
      buildChartOption("need-buckets-bar", {
        buckets: orderedBuckets.map((b) => ({
          bucket: b.bucket,
          label: b.shortLabel,
          contentCount: b.contentCount,
          uniqueAuthorCount: b.uniqueAuthorCount,
          colorHex: b.colorHex,
        })),
        activeBucket: selectedBucket,
      }),
    [orderedBuckets, selectedBucket],
  );

  const reversedForChartClick = useMemo(() => [...orderedBuckets].reverse(), [orderedBuckets]);

  return (
    <div data-slot="explore-pain-points" className="space-y-6">
      {/* Top Split: 5-Bucket Interactive Chart + Bucket Selector */}
      <section className="rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-5 shadow-[var(--shadow-sheet)] sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-[17px] font-semibold tracking-tight text-[var(--color-ink)]">
              <Flame className="size-4 text-[var(--color-accent)]" />
              <span>五大商业需求与痛点分桶</span>
            </h2>
            <p className="mt-1 text-[13px] text-[var(--color-ink-secondary)]">
              从真实讨论与评论上下文中零幻觉提取，已按相似模板去重（去重后{" "}
              <strong className="font-semibold text-[var(--color-ink)] tabular-nums">
                {needs.deduplicatedMatchedCount.toLocaleString("zh-CN")}
              </strong>{" "}
              条 · 原始 {needs.rawMatchedCount.toLocaleString("zh-CN")} 条 · 折叠重复{" "}
              {needs.duplicateCount.toLocaleString("zh-CN")} 条）
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onOpenEvidenceDrawer(selectedBucket)}
          >
            <span>查看「{getNeedBucketMeta(selectedBucket).shortLabel}」全部证据</span>
            <ChevronRight className="size-3.5" />
          </Button>
        </div>

        {/* Chart + Bucket pills */}
        <div className="mt-5 grid gap-5 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <EChartView
              option={bucketChartOption}
              height={224}
              ariaLabel="五大商业需求痛点分桶柱状图"
              onPointClick={(evt) => {
                const hit = reversedForChartClick[evt.dataIndex];
                if (hit) onSelectBucket(hit.bucket);
              }}
            />
          </div>

          <div className="flex flex-col justify-center gap-2 lg:col-span-5">
            {orderedBuckets.map((item) => {
              const isSelected = item.bucket === selectedBucket;
              return (
                <button
                  key={item.bucket}
                  type="button"
                  onClick={() => onSelectBucket(item.bucket)}
                  className={`tactile-press flex w-full cursor-pointer items-center justify-between rounded-[var(--radius-tile)] px-3.5 py-2.5 text-left transition-all ${
                    isSelected
                      ? "bg-[var(--color-surface)] shadow-[var(--shadow-tile)] ring-1 ring-[var(--color-border-strong)]"
                      : "bg-[var(--color-inset)]/70 hover:bg-[var(--color-inset)]"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: item.colorHex }}
                      />
                      <span className="text-[13px] font-semibold text-[var(--color-ink)]">
                        {item.label}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-[11.5px] text-[var(--color-ink-muted)]">
                      {item.description}
                    </p>
                  </div>
                  <div className="ml-3 shrink-0 text-right tabular-nums">
                    <div className="text-[14px] font-semibold text-[var(--color-ink)]">
                      {item.contentCount}
                    </div>
                    <div className="text-[11px] text-[var(--color-ink-muted)]">
                      {item.uniqueAuthorCount} 人 · {item.communityCount} 社区
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Active Bucket Deep Dive: Monroe Pain Terms + Threaded Evidence */}
      <section className="rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-5 shadow-[var(--shadow-sheet)] sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-[16px] font-semibold text-[var(--color-ink)]">
              <span
                className="size-2.5 rounded-full"
                style={{ backgroundColor: currentBucketData.colorHex }}
              />
              <span>{currentBucketData.label}</span>
              <span className="text-[13px] font-normal text-[var(--color-ink-muted)] tabular-nums">
                {currentBucketData.contentCount} 条去重信号 · {currentBucketData.uniqueAuthorCount} 位独立作者
              </span>
            </h3>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onOpenEvidenceDrawer(currentBucketData.bucket)}
          >
            <span>打开完整证据抽屉</span>
            <ChevronRight className="size-3.5" />
          </Button>
        </div>

        {/* Monroe Distinctive Pain Terms inside this bucket */}
        {currentBucketData.distinctiveTerms.length > 0 ? (
          <div className="mt-4 flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--color-ink-muted)]">
              <Sparkles className="size-3.5 text-[var(--color-accent)]" />
              <span>该痛点独有高频词：</span>
            </span>
            {currentBucketData.distinctiveTerms.slice(0, 10).map((t) => {
              const zh = preferChinese ? glosses.get(t.term) : undefined;
              return (
                <button
                  key={t.term}
                  type="button"
                  onClick={() => onNextHopQuery(t.term)}
                  className="tactile-press inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--color-inset)] px-2.5 py-1 text-[12px] font-medium text-[var(--color-ink)] transition-colors hover:bg-[var(--color-primary)] hover:text-[var(--color-primary-foreground)]"
                >
                  <span>{zh ? `${zh} · ${t.term}` : t.term}</span>
                  <span className="tabular-nums opacity-65">{t.foregroundCount}</span>
                </button>
              );
            })}
          </div>
        ) : null}

        {/* Sample Threaded Context Findings */}
        <div className="mt-4 space-y-3">
          {currentBucketData.examples.length > 0 ? (
            currentBucketData.examples.slice(0, 5).map((finding, idx) => (
              <FindingContextCard
                key={`${finding.contentId}-${idx}`}
                finding={finding}
                preferChinese={preferChinese}
                quotes={quotes}
                onOpenContent={onOpenContent}
              />
            ))
          ) : (
            <div className="rounded-[var(--radius-tile)] bg-[var(--color-inset)] p-4 text-[13px] text-[var(--color-ink-muted)]">
              该分桶在摘要快照中暂未附带样例摘录，点击右上角「打开完整证据抽屉」按桶分页加载全部原文。
            </div>
          )}
        </div>
      </section>

      {/* Behavioral Demand Radar (Controversy / Bookmark Ratio / Observation Growth) */}
      {radar.length > 0 ? (
        <section className="rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-5 shadow-[var(--shadow-sheet)] sm:p-6">
          <h3 className="flex items-center gap-2 text-[15.5px] font-semibold text-[var(--color-ink)]">
            <Activity className="size-4 text-[var(--color-series-violet)]" />
            <span>行为需求雷达（高争议 / 高收藏 / 快速升温）</span>
          </h3>
          <p className="mt-1 text-[12.5px] text-[var(--color-ink-muted)]">
            基于多时点观测增量、收藏比与互动争议度识别正在发酵的高价值讨论，点击直接阅读原帖
          </p>

          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {radar.slice(0, 6).map((item) => {
              const topGrowth = item.growth[0];
              return (
                <button
                  key={item.contentId}
                  type="button"
                  onClick={() => onOpenContent(item.contentId)}
                  className="tactile-press flex cursor-pointer flex-col justify-between rounded-[var(--radius-tile)] bg-[var(--color-inset)] p-3.5 text-left transition-colors hover:bg-[var(--color-surface-hover)]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <Badge variant="neutral">{formatPlatformName(item.platform)}</Badge>
                    <ArrowUpRight className="size-3.5 text-[var(--color-ink-muted)]" />
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 text-[12px] tabular-nums">
                    <div>
                      <div className="text-[11px] text-[var(--color-ink-muted)]">争议度</div>
                      <div className="font-semibold text-[var(--color-ink)]">
                        {item.controversy !== null ? `${Math.round(item.controversy * 100)}%` : "—"}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[var(--color-ink-muted)]">收藏占比</div>
                      <div className="font-semibold text-[var(--color-ink)]">
                        {item.bookmarkRatio !== null
                          ? `${Math.round(item.bookmarkRatio * 100)}%`
                          : "—"}
                      </div>
                    </div>
                  </div>
                  {topGrowth ? (
                    <div className="mt-2.5 border-t border-[var(--color-border)] pt-2 text-[11.5px] text-[var(--color-accent)] tabular-nums">
                      {topGrowth.metric} +{topGrowth.delta} ({topGrowth.perHour.toFixed(1)}/h
                      {topGrowth.growthPct !== null ? ` · +${topGrowth.growthPct.toFixed(0)}%` : ""})
                    </div>
                  ) : null}
                </button>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}
