import { AlertCircle, Check, Clock, Copy, Inbox, ShieldAlert } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "./Button";

type NoticeKind = "pending" | "empty" | "conflict" | "rate_limited" | "error";

interface StateNoticeProps {
  kind: NoticeKind;
  title: string;
  description: string;
  requestId?: string | null;
  action?: ReactNode;
}

const ICON_MAP: Record<NoticeKind, ReactNode> = {
  pending: <Clock className="h-4 w-4 text-[var(--color-series-blue)]" />,
  empty: <Inbox className="h-4 w-4 text-[var(--color-ink-muted)]" />,
  conflict: <ShieldAlert className="h-4 w-4 text-[var(--color-caution)]" />,
  rate_limited: <Clock className="h-4 w-4 text-[var(--color-caution)]" />,
  error: <AlertCircle className="h-4 w-4 text-[var(--color-danger)]" />,
};

/**
 * Coss-grade neutral in-place status notice (no loud pastel walls).
 */
export function StateNotice({ kind, title, description, requestId, action }: StateNoticeProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    if (!requestId) return;
    navigator.clipboard?.writeText(requestId).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div
      role={kind === "error" || kind === "conflict" ? "alert" : "status"}
      data-slot="state-notice"
      className="rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4 shadow-[var(--shadow-xs)]"
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] bg-[var(--color-surface-muted)]">
          {ICON_MAP[kind]}
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-[13.5px] font-semibold text-[var(--color-ink)]">{title}</p>
          <p className="text-[13px] leading-relaxed text-[var(--color-ink-secondary)]">
            {description}
          </p>
          {(action || requestId) ? (
            <div className="flex flex-wrap items-center gap-2 pt-2">
              {action}
              {requestId ? (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={handleCopy}
                  icon={copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                >
                  {copied ? "已复制诊断号" : `诊断号 ${requestId}`}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
