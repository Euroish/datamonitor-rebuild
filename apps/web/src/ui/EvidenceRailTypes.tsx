import { FileText } from "lucide-react";

export type EvidenceTabKey = "all" | "pro" | "counter" | "first";

export interface EvidenceRailItem {
  id: string;
  rootId?: string | null;
  platform: string;
  community?: string | null;
  authorHandle?: string | null;
  publishedAt?: string | null;
  title?: string | null;
  snippet?: string | null;
  highlight?: { start: number; end: number; text: string } | null;
  reasonLabel?: string | null;
  polarity?: "pro" | "counter" | "mixed" | "neutral";
  role?: "first" | "measured" | "counter";
  score?: number | null;
  comments?: number | null;
  url?: string | null;
}

export interface AnalyticsEvidenceRef {
  runId?: string;
  snapshotId?: string;
  resultId: string;
  moduleId: string;
  nodeId: string;
}

export interface EvidenceRailProps {
  title: string;
  subtitle?: string | null;
  scopeLabel?: string | null;
  items?: readonly EvidenceRailItem[];
  totalCount?: number | null;
  isLoading?: boolean;
  errorMessage?: string | null;
  onRetry?: () => void;
  hasMore?: boolean;
  isFetchingMore?: boolean;
  onLoadMore?: () => void;
  analyticsRef?: AnalyticsEvidenceRef | null;
  excludedIds?: ReadonlySet<string>;
  onToggleExclude?: (id: string, rootId?: string | null) => void;
  onClearExclusions?: () => void;
  onClose?: () => void;
  emptyHint?: string;
}

export function renderEvidenceSnippet(
  text: string,
  hl: EvidenceRailItem["highlight"],
  query: string,
) {
  if (hl && hl.start >= 0 && hl.end > hl.start && text.slice(hl.start, hl.end) === hl.text) {
    const s = Math.max(0, hl.start - 50);
    const e = Math.min(text.length, hl.end + 70);
    return (
      <>
        {s > 0 ? "…" : ""}
        {text.slice(s, hl.start)}
        <mark className="rounded-[3px] bg-[var(--color-accent-soft)] px-0.5 text-[var(--color-ink)]">
          {hl.text}
        </mark>
        {text.slice(hl.end, e)}
        {e < text.length ? "…" : ""}
      </>
    );
  }
  const q = query.trim();
  if (q.length >= 2) {
    const idx = text.toLowerCase().indexOf(q.toLowerCase());
    if (idx >= 0) {
      const s = Math.max(0, idx - 42);
      const e = Math.min(text.length, idx + q.length + 62);
      return (
        <>
          {s > 0 ? "…" : ""}
          {text.slice(s, idx)}
          <mark className="rounded-[3px] bg-[var(--color-accent-soft)] px-0.5 text-[var(--color-ink)]">
            {text.slice(idx, idx + q.length)}
          </mark>
          {text.slice(idx + q.length, e)}
          {e < text.length ? "…" : ""}
        </>
      );
    }
  }
  return text.length > 165 ? `${text.slice(0, 165)}…` : text;
}

export function ProvenanceBadge({
  summary,
  count,
  active = false,
  onClick,
}: {
  summary?: string | null;
  count?: number | null;
  active?: boolean;
  onClick?: () => void;
}) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--color-ink-muted)] tabular-nums">
      {summary ? <span>{summary}</span> : null}
      {onClick ? (
        <button
          type="button"
          onClick={onClick}
          aria-pressed={active}
          className={`tactile-press inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium transition-colors ${
            active
              ? "bg-[var(--color-primary)] text-white"
              : "bg-[var(--color-inset)] text-[var(--color-primary)] hover:bg-[var(--color-accent-soft)]"
          }`}
        >
          <FileText className="size-3" />
          <span>
            {typeof count === "number"
              ? `核对 ${count.toLocaleString("zh-CN")} 条证据`
              : "查看证据"}
          </span>
        </button>
      ) : null}
    </span>
  );
}
