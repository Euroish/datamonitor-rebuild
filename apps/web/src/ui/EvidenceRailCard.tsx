import { Link } from "react-router";
import { Badge } from "./Badge";
import { renderEvidenceSnippet, type EvidenceRailItem } from "./EvidenceRailTypes";

export function EvidenceRailCard({
  item,
  search,
  isExcluded,
  onOpen,
  onToggleExclude,
}: {
  item: EvidenceRailItem;
  search: string;
  isExcluded: boolean;
  onOpen: () => void;
  onToggleExclude?: (id: string, rootId?: string | null) => void;
}) {
  return (
    <article
      className={`rounded-[var(--radius-tile)] border px-3 py-2 transition-colors ${
        isExcluded
          ? "border-[var(--color-caution)]/30 bg-[var(--color-caution-soft)]/45 opacity-70"
          : "border-[var(--color-border)] bg-[var(--color-canvas)]/65 hover:border-[var(--color-border-strong)] hover:bg-[var(--color-surface)]"
      }`}
    >
      <div className="flex items-center justify-between gap-1 text-[11px] text-[var(--color-ink-muted)] tabular-nums">
        <span className="truncate font-semibold text-[var(--color-ink-secondary)]">
          {item.community || item.platform.toUpperCase()}
          {item.authorHandle ? ` · ${item.authorHandle}` : ""} ·{" "}
          {item.publishedAt ? item.publishedAt.slice(5, 16).replace("T", " ") : "未标时间"}
        </span>
        <span className="flex shrink-0 items-center gap-1">
          {item.reasonLabel ? (
            <Badge variant={item.polarity === "counter" ? "caution" : "accent"}>
              {item.reasonLabel}
            </Badge>
          ) : null}
          {item.score != null ? (
            <span className="font-medium text-[var(--color-ink-secondary)]">
              {item.score.toLocaleString("zh-CN")}分
            </span>
          ) : null}
        </span>
      </div>

      <button type="button" onClick={onOpen} className="mt-1 block w-full cursor-pointer text-left">
        {item.title && item.snippet && item.title !== item.snippet ? (
          <h3 className="line-clamp-1 text-[12.5px] font-semibold text-[var(--color-ink)]">
            {item.title}
          </h3>
        ) : null}
        <p className="mt-0.5 line-clamp-2 text-[12px] leading-[1.5] text-[var(--color-ink-body)]">
          {renderEvidenceSnippet(item.snippet || item.title || "查看完整讨论", item.highlight, search)}
        </p>
      </button>

      <div className="mt-1.5 flex items-center justify-between text-[11px]">
        <button
          type="button"
          onClick={onOpen}
          className="cursor-pointer font-medium text-[var(--color-primary)] hover:underline"
        >
          展开上下文 →
        </button>
        <div className="flex items-center gap-2">
          {onToggleExclude ? (
            <button
              type="button"
              onClick={() => onToggleExclude(item.id, item.rootId)}
              className="cursor-pointer text-[var(--color-ink-muted)] hover:text-[var(--color-caution)]"
            >
              {isExcluded ? "恢复样本" : "排除重算"}
            </button>
          ) : null}
          <Link
            to={`/read?item=${encodeURIComponent(item.id)}`}
            target="_blank"
            className="text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]"
          >
            独立页 ↗
          </Link>
        </div>
      </div>
    </article>
  );
}
