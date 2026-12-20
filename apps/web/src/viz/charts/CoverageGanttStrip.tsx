export interface CoverageGanttRow {
  sourceId: string;
  label: string;
  statusLabel: string;
  isHealthy?: boolean;
  days: readonly {
    day: string;
    posts: number;
    comments: number;
    articles?: number;
  }[];
}

interface CoverageGanttStripProps {
  title: string;
  subtitle?: string | null;
  calendarDays: readonly string[];
  rows: readonly CoverageGanttRow[];
  onSelectGap?: (payload: { sourceId: string; label: string; day: string }) => void;
  onSelectSource?: (sourceId: string) => void;
}

/**
 * Interactive Source × UTC Day Coverage Partition Matrix (`/collect` & `/monitors`):
 * Shows daily ingested posts/comments vs unobserved gaps. Clicking any gap cell
 * prefills a targeted collection quote (`PlanForm` / `ScopeCollection`).
 */
export function CoverageGanttStrip({
  title,
  subtitle,
  calendarDays,
  rows,
  onSelectGap,
  onSelectSource,
}: CoverageGanttStripProps) {
  if (!rows.length || !calendarDays.length) return null;

  return (
    <section
      aria-label={title}
      data-slot="coverage-gantt-strip"
      className="rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] p-3.5 shadow-[var(--shadow-xs)] tabular-nums sm:p-4"
    >
      <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h3 className="text-[14px] font-semibold tracking-[-0.015em] text-[var(--color-ink)]">
            {title}
          </h3>
          {subtitle ? (
            <p className="mt-0.5 text-[11.5px] text-[var(--color-ink-muted)]">{subtitle}</p>
          ) : null}
        </div>
        <div className="flex items-center gap-3 text-[11px] text-[var(--color-ink-muted)]">
          <span className="inline-flex items-center gap-1">
            <i className="inline-block size-2.5 rounded-[2px] bg-[var(--color-series-blue)]" />
            帖+评齐全
          </span>
          <span className="inline-flex items-center gap-1">
            <i className="inline-block size-2.5 rounded-[2px] bg-[var(--color-series-blue)]/45" />
            仅主帖
          </span>
          <span className="inline-flex items-center gap-1">
            <i className="inline-block size-2.5 rounded-[2px] border border-dashed border-[var(--color-border-strong)] bg-[var(--color-canvas)]" />
            缺口（可点选补采）
          </span>
        </div>
      </div>

      <div className="overflow-x-auto">
        <div className="min-w-[540px] space-y-1.5">
          <div className="grid grid-cols-[176px_1fr_92px] items-center gap-2 text-[11px] text-[var(--color-ink-muted)]">
            <span>来源 / 目标</span>
            <span className="flex justify-between px-0.5">
              <span>{calendarDays[0]?.slice(5)}</span>
              <span>{calendarDays[Math.floor(calendarDays.length / 2)]?.slice(5)}</span>
              <span>{calendarDays.at(-1)?.slice(5)} UTC</span>
            </span>
            <span className="text-right">调度状态</span>
          </div>

          {rows.map((row) => {
            const byDay = new Map(row.days.map((d) => [d.day, d]));
            return (
              <div
                key={row.sourceId}
                className="grid grid-cols-[176px_1fr_92px] items-center gap-2 rounded-[var(--radius-control)] bg-[var(--color-canvas)]/65 px-2 py-1.5 text-[12px]"
              >
                <button
                  type="button"
                  onClick={() => onSelectSource?.(row.sourceId)}
                  className="truncate text-left font-medium text-[var(--color-ink)] hover:text-[var(--color-primary)] hover:underline"
                  title={row.label}
                >
                  {row.label}
                </button>

                <div className="flex h-4.5 items-stretch gap-[3px]">
                  {calendarDays.map((day) => {
                    const hit = byDay.get(day);
                    const total = (hit?.posts ?? 0) + (hit?.comments ?? 0) + (hit?.articles ?? 0);
                    const hasComments = (hit?.comments ?? 0) > 0;
                    if (total > 0) {
                      return (
                        <span
                          key={day}
                          title={`${row.label} · ${day} UTC：${hit?.posts ?? 0} 帖 / ${hit?.comments ?? 0} 评`}
                          className={`flex-1 rounded-[4px] transition-transform duration-150 hover:scale-y-125 ${
                            hasComments
                              ? "bg-gradient-to-b from-[#6351cc] to-[#4f3eb3] shadow-[0_1px_3px_rgba(91,72,194,0.3)]"
                              : "bg-gradient-to-b from-[#8f82e6]/70 to-[#6d5dd3]/65"
                          }`}
                        />
                      );
                    }
                    return (
                      <button
                        key={day}
                        type="button"
                        onClick={() =>
                          onSelectGap?.({ sourceId: row.sourceId, label: row.label, day })
                        }
                        title={`${row.label} · ${day} UTC 无可见内容（点击按此缺口核价补采）`}
                        className="flex-1 cursor-pointer rounded-[4px] border border-dashed border-[var(--color-border-strong)] bg-white/80 transition-all hover:scale-y-125 hover:border-[var(--color-primary)] hover:bg-[var(--color-accent-soft)]"
                      />
                    );
                  })}
                </div>

                <span
                  className={`truncate text-right text-[11px] font-medium ${
                    row.isHealthy ? "text-[var(--color-positive)]" : "text-[var(--color-ink-muted)]"
                  }`}
                >
                  {row.statusLabel}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
