import { X } from "lucide-react";
import type { Stored } from "./community";

const fmt = (n: number | null | undefined) =>
  n === null || n === undefined ? "—" : n.toLocaleString();

export function CommunityKpiStrip({
  report,
  kind,
  selectedDay,
  selectedTag,
  selectedThread,
  selectedTerm,
  excludedCount,
  onSelectKind,
  onClearFilters,
  onOpenEvidence,
}: {
  report: Stored;
  kind: "post" | "comment";
  selectedDay?: string;
  selectedTag: string | null;
  selectedThread?: string | null;
  selectedTerm: string | null;
  excludedCount: number;
  onSelectKind: (k: "post" | "comment") => void;
  onClearFilters: () => void;
  onOpenEvidence: () => void;
}) {
  const s = report.summary;
  const postDelta =
    s.previousPosts > 0
      ? Math.round(((s.postCount - s.previousPosts) / s.previousPosts) * 100)
      : null;
  const topReplies = report.activity.top.reduce((acc, t) => acc + t.replies, 0);
  const totalReplies = topReplies + report.activity.otherReplies + report.activity.ungrouped;
  const top1Share =
    totalReplies > 0 && report.activity.top[0]
      ? Math.round((report.activity.top[0].replies / totalReplies) * 100)
      : null;

  const hasFilters = Boolean(
    selectedDay || selectedTag || selectedThread || selectedTerm || excludedCount > 0,
  );

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] px-3.5 py-2.5 text-[12.5px]">
        <div className="flex flex-wrap items-center gap-2 text-[var(--color-ink-secondary)]">
          <span className="font-semibold text-[var(--color-ink)]">趋势解读：</span>
          <span>
            收录 <strong className="tabular-nums text-[var(--color-ink)]">{fmt(s.postCount)}</strong> 帖
            {postDelta !== null && (
              <span
                className={`ml-1 font-medium tabular-nums ${
                  postDelta >= 0 ? "text-emerald-700" : "text-rose-700"
                }`}
              >
                ({postDelta >= 0 ? `+${postDelta}%` : `${postDelta}%`} vs 前窗 {fmt(s.previousPosts)})
              </span>
            )}
          </span>
          {top1Share !== null && (
            <span>
              · 首串占可读回复 <strong className="tabular-nums text-[var(--color-ink)]">{top1Share}%</strong>
            </span>
          )}
          {s.scopeReconciliation && (
            <span className="rounded bg-[var(--color-surface-muted)] px-1.5 py-0.5 text-[11px] tabular-nums">
              跟踪交集 {s.scopeReconciliation.intersectionPosts} 帖
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {selectedDay && (
            <span className="rounded bg-[var(--color-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-accent-ink)]">
              日期: {selectedDay}
            </span>
          )}
          {selectedTag && (
            <span className="rounded bg-[var(--color-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-accent-ink)]">
              标签: {selectedTag}
            </span>
          )}
          {selectedTerm && (
            <span className="rounded bg-[var(--color-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-accent-ink)]">
              词项: {selectedTerm}
            </span>
          )}
          {excludedCount > 0 && (
            <span className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900">
              已排除 {excludedCount} 个头部串重算
            </span>
          )}
          {hasFilters && (
            <button
              type="button"
              onClick={onClearFilters}
              className="inline-flex items-center gap-0.5 rounded border border-[var(--color-border)] px-2 py-0.5 text-[11px] text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
            >
              <X className="h-3 w-3" /> 清除筛选
            </button>
          )}
          <button
            type="button"
            onClick={onOpenEvidence}
            className="text-[11.5px] font-medium text-[var(--color-accent)] hover:underline"
          >
            定位选区原文 →
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <button
          type="button"
          aria-pressed={kind === "post"}
          onClick={() => onSelectKind("post")}
          className={`rounded-xl border p-3 text-left transition-colors ${
            kind === "post"
              ? "border-[var(--color-accent)] bg-[var(--color-surface-elevated)]"
              : "border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] hover:border-[var(--color-border)]"
          }`}
        >
          <div className="text-[11px] text-[var(--color-ink-tertiary)]">收录帖子</div>
          <div className="mt-0.5 text-[20px] font-semibold tabular-nums text-[var(--color-ink)]">
            {fmt(s.postCount)}
          </div>
          <div className="mt-0.5 text-[11px] tabular-nums text-[var(--color-ink-secondary)]">
            {report.supply.posts.observedDays} 天有观测 · 前窗 {fmt(s.previousPosts)}
          </div>
        </button>

        <button
          type="button"
          aria-pressed={kind === "comment"}
          onClick={() => onSelectKind("comment")}
          className={`rounded-xl border p-3 text-left transition-colors ${
            kind === "comment"
              ? "border-[var(--color-accent)] bg-[var(--color-surface-elevated)]"
              : "border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] hover:border-[var(--color-border)]"
          }`}
        >
          <div className="text-[11px] text-[var(--color-ink-tertiary)]">可读评论</div>
          <div className="mt-0.5 text-[20px] font-semibold tabular-nums text-[var(--color-ink)]">
            {fmt(s.commentCount)}
          </div>
          <div className="mt-0.5 text-[11px] tabular-nums text-[var(--color-ink-secondary)]">
            平台报数 {fmt(s.totalComments)} · {fmt(s.postsWithReplies)} 帖含回复
          </div>
        </button>

        <div className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] p-3">
          <div className="text-[11px] text-[var(--color-ink-tertiary)]">独立发帖 / 回复账号</div>
          <div className="mt-0.5 text-[20px] font-semibold tabular-nums text-[var(--color-ink)]">
            {fmt(s.uniqueAuthors)}{" "}
            <span className="text-[13px] font-normal text-[var(--color-ink-tertiary)]">
              / {fmt(s.replyAuthors)}
            </span>
          </div>
          <div className="mt-0.5 text-[11px] tabular-nums text-[var(--color-ink-secondary)]">
            {s.returningAuthors !== undefined ? `跨窗活跃 ${fmt(s.returningAuthors)} 人` : "去重账号"}
          </div>
        </div>

        <div className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] p-3">
          <div className="text-[11px] text-[var(--color-ink-tertiary)]">评分中位数 / P90 · 讨论串</div>
          <div className="mt-0.5 text-[20px] font-semibold tabular-nums text-[var(--color-ink)]">
            {s.medianScore != null ? fmt(Math.round(s.medianScore)) : fmt(report.activity.threadCount)}
            {s.p90Score != null && (
              <span className="ml-1 text-[13px] font-normal text-[var(--color-ink-tertiary)]">
                / P90 {fmt(Math.round(s.p90Score))}
              </span>
            )}
          </div>
          <div className="mt-0.5 text-[11px] tabular-nums text-[var(--color-ink-secondary)]">
            活跃讨论串 {fmt(report.activity.threadCount)} 个
          </div>
        </div>
      </div>
    </div>
  );
}
