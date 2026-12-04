import {
  AlertTriangle,
  BookOpen,
  Check,
  Flame,
  HelpCircle,
  Languages,
  Loader2,
  XCircle,
} from "lucide-react";
import { useState } from "react";
import type {
  MonitorMentionMatrixResponse,
  MonitorResearchDiscoveryResponse,
} from "@/api/contracts";
import { PostReaderDrawer, type PostReaderDrawerSeed } from "@/features/reading/PostReaderDrawer";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { Drawer } from "@/ui/Drawer";
import { CossTabs } from "@/ui/Tabs";
import { buildEvidenceVerdictKey, sliceMentionExcerpt } from "./r6Utils";

export type VerdictValue = "supports" | "contradicts" | "uncertain" | "irrelevant";
export type EvidencePopulation = "co_mentions" | "need_expressions";
export type MatrixCellRecord = MonitorMentionMatrixResponse["cells"][number];
export type MatrixEvidenceRecord = MatrixCellRecord["evidence"][number];

const VERDICT_META: Array<{
  value: VerdictValue;
  label: string;
  activeClass: string;
}> = [
  {
    value: "supports",
    label: "符合判断",
    activeClass: "bg-[var(--color-positive)] text-white border-transparent",
  },
  {
    value: "contradicts",
    label: "相反案例",
    activeClass: "bg-[var(--color-danger)] text-white border-transparent",
  },
  {
    value: "uncertain",
    label: "不好判断",
    activeClass: "bg-[var(--color-caution)] text-white border-transparent",
  },
  {
    value: "irrelevant",
    label: "不相关",
    activeClass: "bg-[var(--color-primary)] text-[var(--color-primary-foreground)] border-transparent",
  },
];

function platformText(platform: string): string {
  if (platform === "reddit") return "Reddit";
  if (platform === "x") return "X";
  if (platform === "rss" || platform === "web") return "博客/网页";
  return platform;
}

function HighlightedExcerpt({ evidence }: { evidence: MatrixEvidenceRecord }) {
  const segments = sliceMentionExcerpt({
    excerpt: evidence.excerpt,
    excerptStart: evidence.excerptStart,
    objectMatch: evidence.objectMatch,
    attributeMatch: evidence.attributeMatch,
  });

  return (
    <p className="text-[13.5px] leading-[1.7] text-[var(--color-ink-body)]">
      {segments.map((seg, idx) => {
        if (seg.kind === "object") {
          return (
            <mark
              key={idx}
              className="rounded-[4px] bg-[#C85A32]/16 px-1 py-0.5 font-semibold text-[#9A3412]"
            >
              {seg.text}
            </mark>
          );
        }
        if (seg.kind === "attribute") {
          return (
            <mark
              key={idx}
              className="rounded-[4px] bg-[#2557D6]/14 px-1 py-0.5 font-semibold text-[#1E40AF]"
            >
              {seg.text}
            </mark>
          );
        }
        if (seg.kind === "overlap") {
          return (
            <mark
              key={idx}
              className="rounded-[4px] bg-[#6D4AFF]/16 px-1 py-0.5 font-semibold text-[#5B21B6]"
            >
              {seg.text}
            </mark>
          );
        }
        return <span key={idx}>{seg.text}</span>;
      })}
    </p>
  );
}

interface R6EvidenceDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isDemoMode: boolean;
  activeCell: MatrixCellRecord | null;
  activeDiscoveryKeyword: MonitorResearchDiscoveryResponse["keywords"][number] | null;
  activeDiscoveryPhrase: MonitorResearchDiscoveryResponse["phrases"][number] | null;
  population: EvidencePopulation;
  onPopulationChange: (next: EvidencePopulation) => void;
  preferChinese: boolean;
  onToggleChinese: () => void;
  evidenceTranslations: {
    quotes: Map<string, string>;
    pending: boolean;
    error: Error | null;
  };
  claimText: string;
  onClaimTextChange: (next: string) => void;
  pendingVerdicts: Record<string, VerdictValue>;
  onSelectVerdict: (cell: MatrixCellRecord, ev: MatrixEvidenceRecord, verdict: VerdictValue) => void;
  pendingCount: number;
  submittingReview: boolean;
  onSubmitReview: () => void;
  loadingMoreEvidence: boolean;
  onLoadMoreEvidence: () => void;
}

export function R6EvidenceDrawer({
  open,
  onOpenChange,
  isDemoMode,
  activeCell,
  activeDiscoveryKeyword,
  activeDiscoveryPhrase,
  population,
  onPopulationChange,
  preferChinese,
  onToggleChinese,
  evidenceTranslations,
  claimText,
  onClaimTextChange,
  pendingVerdicts,
  onSelectVerdict,
  pendingCount,
  submittingReview,
  onSubmitReview,
  loadingMoreEvidence,
  onLoadMoreEvidence,
}: R6EvidenceDrawerProps) {
  const [readerSeed, setReaderSeed] = useState<PostReaderDrawerSeed | null>(null);

  const hasNeedCandidates = Boolean(activeCell?.needExpressionCandidates);
  const effectivePopulation: EvidencePopulation =
    population === "need_expressions" && hasNeedCandidates ? "need_expressions" : "co_mentions";
  const displayedEvidence =
    activeCell && effectivePopulation === "need_expressions" && activeCell.needExpressionCandidates
      ? activeCell.needExpressionCandidates.evidence
      : activeCell?.evidence ?? [];
  const displayedTruncated =
    activeCell && effectivePopulation === "need_expressions" && activeCell.needExpressionCandidates
      ? activeCell.needExpressionCandidates.evidenceTruncated
      : activeCell?.evidenceTruncated ?? false;

  const openFullPost = (contentId: string, platform: string, fallbackTitle: string) => {
    if (isDemoMode || contentId.startsWith("demo-")) return;
    setReaderSeed({ id: contentId, platform, title: fallbackTitle });
  };

  return (
    <>
      <Drawer
        open={open}
        onOpenChange={onOpenChange}
        size="wide"
        title={
          activeCell
            ? `${activeCell.objectLabel} × ${activeCell.attributeLabel}`
            : activeDiscoveryKeyword
              ? `热词「${activeDiscoveryKeyword.term}」相关原帖`
              : activeDiscoveryPhrase
                ? `常见搭配「${activeDiscoveryPhrase.phrase}」相关原帖`
                : "原帖核对"
        }
        description={
          activeCell
            ? "高亮显示同句共现与需求痛点信号，可一键查看完整原帖或打上核对标签。"
            : "以下是系统在当前样本里找到的原句片段。"
        }
        headerMeta={
          activeCell ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="accent">{activeCell.contentCount} 篇共现</Badge>
              {activeCell.needExpressionCandidates ? (
                <Badge variant="caution">
                  需求/痛点 {activeCell.needExpressionCandidates.contentCount} 篇
                </Badge>
              ) : null}
              {activeCell.shareOfObjectMentionsPct !== null ? (
                <Badge variant="neutral">
                  占「{activeCell.objectLabel}」讨论 {activeCell.shareOfObjectMentionsPct.toFixed(1)}%
                </Badge>
              ) : null}
              <Badge variant="neutral">{activeCell.distinctPlatformHandles} 位作者</Badge>
              {activeCell.largestAuthorContentCount >= 4 ? (
                <Badge variant="caution">单人最多 {activeCell.largestAuthorContentCount} 篇</Badge>
              ) : null}
              <button
                type="button"
                onClick={onToggleChinese}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--color-inset)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
              >
                <Languages className="size-3" />
                {preferChinese ? "中文对照" : "仅看原文"}
              </button>
            </div>
          ) : null
        }
        footer={
          activeCell ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-[12px] text-[var(--color-ink-muted)] tabular-nums">
                已标记 <strong className="text-[var(--color-ink)]">{pendingCount}</strong> 篇（当前范围：
                {effectivePopulation === "need_expressions" ? "需求痛点候选" : "全部同句共现"}）
              </span>
              <Button
                size="sm"
                variant="primary"
                disabled={submittingReview || pendingCount === 0}
                onClick={onSubmitReview}
                icon={
                  submittingReview ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Check className="size-3.5" />
                  )
                }
              >
                {submittingReview ? "汇总中…" : "汇总我的标记"}
              </Button>
            </div>
          ) : undefined
        }
      >
        {preferChinese && (evidenceTranslations.pending || evidenceTranslations.error) ? (
          <p role="status" className="mb-3 text-[12px] text-[var(--color-ink-muted)]">
            {evidenceTranslations.error
              ? "译文暂不可用，分析结果与原文不受影响。"
              : "正在翻译本页引文，分析已完成。"}
          </p>
        ) : null}

        {activeCell ? (
          <div className="space-y-4">
            {hasNeedCandidates && activeCell.needExpressionCandidates ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-tile)] bg-[var(--color-inset)]/60 px-3.5 py-2.5">
                <span className="text-[12px] font-medium text-[var(--color-ink-secondary)]">
                  证据池切换
                </span>
                <CossTabs
                  ariaLabel="证据池切换"
                  value={effectivePopulation}
                  onChange={onPopulationChange}
                  options={[
                    { value: "co_mentions", label: `全部共现 (${activeCell.contentCount})` },
                    {
                      value: "need_expressions",
                      label: `需求/痛点 (${activeCell.needExpressionCandidates.contentCount})`,
                      icon: <Flame className="size-3.5" />,
                    },
                  ]}
                />
              </div>
            ) : null}

            <div className="rounded-[var(--radius-tile)] bg-[var(--color-inset)]/60 p-3.5">
              <label className="block space-y-1.5">
                <span className="text-[12px] font-medium text-[var(--color-ink-secondary)]">
                  本次核对想验证的判断（选填）
                </span>
                <input
                  type="text"
                  value={claimText}
                  onChange={(e) => onClaimTextChange(e.target.value)}
                  placeholder={`例如：「${activeCell.objectLabel}」在「${activeCell.attributeLabel}」上存在真实付费迁移痛点`}
                  className="h-8.5 w-full rounded-[var(--radius-control)] bg-[var(--color-paper)] px-3 text-[13px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] placeholder:text-[var(--color-ink-muted)] focus:ring-[var(--color-border-strong)] focus:outline-none"
                />
              </label>
            </div>

            {displayedEvidence.length === 0 ? (
              <p className="py-10 text-center text-[13px] text-[var(--color-ink-muted)]">
                {effectivePopulation === "need_expressions"
                  ? "该组合在当前样本下暂无命中明确需求/痛点句式的帖子。"
                  : "这个组合在当前样本里还没有同时提到的原帖。"}
              </p>
            ) : (
              <div className="divide-y divide-[var(--color-border-subtle)]">
                {displayedEvidence.map((ev, index) => {
                  const key = buildEvidenceVerdictKey(
                    activeCell.objectLabel,
                    activeCell.attributeLabel,
                    ev,
                  );
                  const selected = pendingVerdicts[key];
                  const translatedQuote = evidenceTranslations.quotes.get(
                    `${ev.contentId}:${ev.projectionSha256}:${ev.excerpt}`,
                  );

                  return (
                    <article key={`${key}-${index}`} className="space-y-2.5 py-4 first:pt-0">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--color-ink-muted)]">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-[var(--color-ink-secondary)]">
                            {platformText(ev.platform)} · {ev.field === "title" ? "标题" : "正文"}
                          </span>
                          {ev.needExpressionMatch ? (
                            <Badge variant="caution">
                              需求词：{ev.needExpressionMatch.text}
                            </Badge>
                          ) : null}
                          {ev.objectMatch.ambiguous || ev.attributeMatch.ambiguous ? (
                            <span className="inline-flex items-center gap-1 text-[var(--color-caution)]">
                              <AlertTriangle className="size-3" />
                              短词可能多义
                            </span>
                          ) : null}
                        </div>
                        <div className="flex items-center gap-2">
                          {!isDemoMode && !ev.contentId.startsWith("demo-") ? (
                            <button
                              type="button"
                              onClick={() =>
                                openFullPost(
                                  ev.contentId,
                                  ev.platform,
                                  `${activeCell.objectLabel} × ${activeCell.attributeLabel}`,
                                )
                              }
                              className="inline-flex cursor-pointer items-center gap-1 text-[11.5px] font-medium text-[var(--color-accent)] hover:underline"
                            >
                              <BookOpen className="size-3" />
                              原帖与讨论树
                            </button>
                          ) : null}
                          <span className="font-mono text-[11px] opacity-75">
                            #{ev.contentId.slice(-6)}
                          </span>
                        </div>
                      </div>

                      <div className="rounded-[var(--radius-tile)] bg-[var(--color-inset)]/65 px-3.5 py-3">
                        <HighlightedExcerpt evidence={ev} />
                        {ev.needExpressionContext ? (
                          <p className="mt-2 rounded-[6px] bg-[var(--color-caution-soft)]/70 px-2.5 py-1.5 text-[12.5px] leading-[1.6] text-[var(--color-ink)]">
                            <span className="mr-1.5 font-semibold text-[var(--color-caution)]">
                              需求上下文：
                            </span>
                            {ev.needExpressionContext.text}
                          </p>
                        ) : null}
                        {preferChinese && translatedQuote ? (
                          <p className="mt-2 border-t border-[var(--color-border-subtle)] pt-2 text-[12.5px] leading-[1.6] text-[var(--color-ink-secondary)]">
                            <span className="mr-1.5 rounded-[4px] bg-[var(--color-accent-soft)] px-1 py-0.5 text-[10.5px] font-medium text-[var(--color-accent)]">
                              中文对照
                            </span>
                            {translatedQuote}
                          </p>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {VERDICT_META.map((item) => {
                          const isSelected = selected === item.value;
                          return (
                            <button
                              key={item.value}
                              type="button"
                              onClick={() => onSelectVerdict(activeCell, ev, item.value)}
                              aria-pressed={isSelected}
                              className={`tactile-press inline-flex h-7.5 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-[12px] font-medium transition-all ${
                                isSelected
                                  ? item.activeClass
                                  : "border-[var(--color-border)] bg-[var(--color-paper)] text-[var(--color-ink-secondary)] hover:bg-[var(--color-inset)] hover:text-[var(--color-ink)]"
                              }`}
                            >
                              {item.value === "supports" ? (
                                <Check className="size-3" />
                              ) : item.value === "contradicts" ? (
                                <XCircle className="size-3" />
                              ) : item.value === "uncertain" ? (
                                <HelpCircle className="size-3" />
                              ) : null}
                              <span>{item.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {displayedTruncated ? (
              <div className="pt-1 text-center">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={loadingMoreEvidence}
                  onClick={onLoadMoreEvidence}
                >
                  {loadingMoreEvidence ? "加载中…" : "加载更多原帖"}
                </Button>
              </div>
            ) : null}
          </div>
        ) : activeDiscoveryKeyword || activeDiscoveryPhrase ? (
          <div className="divide-y divide-[var(--color-border-subtle)]">
            {(activeDiscoveryKeyword?.evidence ?? activeDiscoveryPhrase?.evidence ?? []).map(
              (ev, i) => {
                const translated = evidenceTranslations.quotes.get(
                  `${ev.contentId}:${ev.projectionSha256}:${ev.excerpt}`,
                );
                return (
                  <article key={`${ev.contentId}-${i}`} className="space-y-2 py-4 first:pt-0">
                    <div className="flex items-center justify-between text-[12px] text-[var(--color-ink-muted)]">
                      <span className="font-medium text-[var(--color-ink-secondary)]">
                        {platformText(ev.platform)} · {ev.field === "title" ? "标题" : "正文"}
                      </span>
                      <div className="flex items-center gap-2">
                        {!isDemoMode && !ev.contentId.startsWith("demo-") ? (
                          <button
                            type="button"
                            onClick={() =>
                              openFullPost(
                                ev.contentId,
                                ev.platform,
                                activeDiscoveryKeyword?.term ?? activeDiscoveryPhrase?.phrase ?? "原帖",
                              )
                            }
                            className="inline-flex cursor-pointer items-center gap-1 text-[11.5px] font-medium text-[var(--color-accent)] hover:underline"
                          >
                            <BookOpen className="size-3" />
                            原帖详情
                          </button>
                        ) : null}
                        <span className="font-mono text-[11px] opacity-75">
                          #{ev.contentId.slice(-6)}
                        </span>
                      </div>
                    </div>
                    <p className="rounded-[var(--radius-tile)] bg-[var(--color-inset)]/65 px-3.5 py-3 text-[13.5px] leading-[1.7] text-[var(--color-ink-body)]">
                      {ev.excerpt}
                    </p>
                    {preferChinese && translated ? (
                      <p lang="zh-CN" className="px-3.5 text-[13.5px] leading-[1.7] text-[var(--color-ink-secondary)]">
                        {translated}
                      </p>
                    ) : null}
                  </article>
                );
              },
            )}
          </div>
        ) : null}
      </Drawer>

      <PostReaderDrawer
        seed={readerSeed}
        onClose={() => setReaderSeed(null)}
      />
    </>
  );
}
