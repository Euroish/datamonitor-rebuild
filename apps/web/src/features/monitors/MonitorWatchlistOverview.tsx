import { Activity, CheckCheck, Plus, Radar, Sparkles } from "lucide-react";
import type { IntelMonitorDto } from "@/api/contracts";
import { Button } from "@/ui/Button";
import { AnimatedNumber, LivePulseDot, MotionReveal } from "@/ui/MotionPrimitives";
import { MicroSparkline } from "@/viz/tv/MicroSparkline";

/**
 * Deterministic Watchlist selection priority (fixing `monitors[0]` auto-override):
 * 1. Explicit `?m=all` -> null (Watchlist Overview Board)
 * 2. Explicit `?m=` or `?id=` -> matching monitor
 * 3. Explicit `?community=` -> matching subreddit monitor
 * 4. Saved `sessionStorage` selection
 * 5. First monitor with unread delta (`insertedPosts > 0`)
 * 6. `null` -> Watchlist Overview Board
 */
export function resolveSelectedMonitorId(
  monitors: readonly IntelMonitorDto[],
  params: URLSearchParams,
  savedId: string | null,
): string | null {
  const explicit = params.get("m") ?? params.get("id");
  if (explicit === "all") return null;
  if (explicit) {
    return monitors.find((m) => m.id === explicit)?.id ?? null;
  }
  const community = params.get("community")?.toLowerCase();
  if (community) {
    const matching = monitors.filter((m) =>
      m.config.subreddits?.some((s) => s.toLowerCase() === community),
    );
    const exact = matching.find((m) => m.config.subreddits?.length === 1) ?? matching[0];
    return exact?.id ?? null;
  }
  if (savedId && savedId !== "all") {
    const found = monitors.find((m) => m.id === savedId);
    if (found) return found.id;
  }
  const firstUnread = monitors.find((m) => (m.unreadDelta?.insertedPosts ?? 0) > 0);
  return firstUnread?.id ?? null;
}

export function MonitorWatchlistOverview({
  monitors,
  communityNotFound,
  onSelectMonitor,
  onMarkRead,
  onOpenWizard,
}: {
  monitors: readonly IntelMonitorDto[];
  communityNotFound?: string | null;
  onSelectMonitor: (id: string) => void;
  onMarkRead: (id: string) => void;
  onOpenWizard: () => void;
}) {
  const enabledCount = monitors.filter((m) => m.enabled).length;
  const totalUnread = monitors.reduce((s, m) => s + (m.unreadDelta?.insertedPosts ?? 0), 0);
  const totalRevised = monitors.reduce((s, m) => s + (m.unreadDelta?.revisedItems ?? 0), 0);

  return (
    <div className="space-y-4 p-3.5">
      {communityNotFound && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300/60 bg-amber-50/70 px-4 py-3 text-[13px]">
          <span>社区 r/{communityNotFound} 尚未关联持续跟踪计划。</span>
          <Button size="sm" onClick={onOpenWizard}>
            <Plus className="mr-1 h-3.5 w-3.5" /> 为 r/{communityNotFound} 创建跟踪
          </Button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <MotionReveal index={0} className="surface-card-interactive p-4">
          <div className="flex items-center justify-between text-[11.5px] font-medium text-[var(--color-ink-tertiary)]">
            <span>自选跟踪总数</span>
            <span className="inline-flex size-7 items-center justify-center rounded-[9px] bg-[var(--color-accent-soft)] text-[var(--color-accent)]"><Radar className="size-3.5" /></span>
          </div>
          <div className="mt-1.5 text-[24px] font-bold tracking-tight text-[var(--color-ink)]"><AnimatedNumber value={monitors.length} /></div>
          <div className="mt-1 flex items-center gap-1.5 text-[11.5px] text-[var(--color-ink-secondary)]">
            {enabledCount > 0 ? <LivePulseDot tone="positive" /> : null}
            <span>启用中 {enabledCount} 个</span>
          </div>
        </MotionReveal>
        <MotionReveal index={1} className="surface-card-interactive p-4">
          <div className="flex items-center justify-between text-[11.5px] font-medium text-[var(--color-ink-tertiary)]">
            <span>自上次查看新增</span>
            <span className="inline-flex size-7 items-center justify-center rounded-[9px] bg-[var(--color-positive-soft)] text-[var(--color-positive)]"><Sparkles className="size-3.5" /></span>
          </div>
          <div className="mt-1.5 text-[24px] font-bold tracking-tight text-[var(--color-positive)]">
            +<AnimatedNumber value={totalUnread} />
          </div>
          <div className="mt-1 text-[11.5px] text-[var(--color-ink-secondary)]">新入库主帖与讨论</div>
        </MotionReveal>
        <MotionReveal index={2} className="surface-card-interactive p-4">
          <div className="flex items-center justify-between text-[11.5px] font-medium text-[var(--color-ink-tertiary)]">
            <span>指标与评论修订</span>
            <span className="inline-flex size-7 items-center justify-center rounded-[9px] bg-[var(--color-inset)] text-[var(--color-series-blue)]"><Activity className="size-3.5" /></span>
          </div>
          <div className="mt-1.5 text-[24px] font-bold tracking-tight text-[var(--color-ink)]"><AnimatedNumber value={totalRevised} /></div>
          <div className="mt-1 text-[11.5px] text-[var(--color-ink-secondary)]">跨轮次互动刷新</div>
        </MotionReveal>
        <MotionReveal index={3} className="surface-card-interactive flex flex-col justify-between p-4">
          <div className="text-[11.5px] font-medium text-[var(--color-ink-tertiary)]">快速新增自选</div>
          <Button size="sm" variant="primary" onClick={onOpenWizard} className="mt-3 w-full">
            <Plus className="mr-1 h-3.5 w-3.5" /> 新建监测主题
          </Button>
        </MotionReveal>
      </div>

      {monitors.length === 0 ? (
        <div className="surface-card p-8 text-center text-[13px] text-[var(--color-ink-secondary)]">
          暂无持续跟踪计划。点击上方「新建监测主题」即可按周期自动收录 Reddit 社区、账号或关键词变化。
        </div>
      ) : (
        <div className="surface-card overflow-x-auto">
          <table className="w-full border-collapse text-left text-[12.5px] tabular-nums">
            <thead>
              <tr className="border-b border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] text-[11px] text-[var(--color-ink-tertiary)]">
                <th className="px-3.5 py-2.5">监测对象</th>
                <th className="px-3 py-2.5">调度状态</th>
                <th className="px-3 py-2.5">近期走势</th>
                <th className="px-3 py-2.5 text-right">未读新增</th>
                <th className="px-3 py-2.5 text-right">较前窗 Δ%</th>
                <th className="px-3.5 py-2.5 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-border-subtle)]">
              {monitors.map((m) => {
                const unread = m.unreadDelta?.insertedPosts ?? 0;
                const delta = m.unreadDelta?.deltaPct ?? null;
                const spark = m.unreadDelta?.sparkline ?? [];
                return (
                  <tr
                    key={m.id}
                    onClick={() => onSelectMonitor(m.id)}
                    className="cursor-pointer transition-colors hover:bg-[var(--color-surface-hover)]"
                  >
                    <td className="px-3.5 py-2.5 font-medium text-[var(--color-ink)]">
                      <span className="inline-flex items-center gap-1.5">
                        {unread > 0 && <i className="h-2 w-2 rounded-full bg-teal-600" />}
                        {m.name}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-[11.5px] text-[var(--color-ink-secondary)]">
                      {m.enabled ? `启用 · 每 ${m.scheduleIntervalHours}h` : "已暂停"} · {m.sourceCount} 源
                    </td>
                    <td className="px-3 py-2.5">
                      {spark.length > 1 ? (
                        <MicroSparkline values={spark} width={76} height={20} />
                      ) : (
                        <span className="text-[var(--color-ink-tertiary)]">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono">
                      {unread > 0 ? <strong className="text-teal-700">+{unread}</strong> : "0"}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono">
                      {delta !== null ? (
                        <span className={delta >= 0 ? "text-emerald-700" : "text-rose-700"}>
                          {delta >= 0 ? `+${delta.toFixed(1)}%` : `${delta.toFixed(1)}%`}
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="px-3.5 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                      {unread > 0 && (
                        <button
                          type="button"
                          onClick={() => onMarkRead(m.id)}
                          className="mr-2 inline-flex items-center gap-0.5 rounded border border-[var(--color-border)] px-2 py-0.5 text-[11px] text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
                        >
                          <CheckCheck className="h-3 w-3" /> 已读
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onSelectMonitor(m.id)}
                        className="text-[11.5px] font-medium text-[var(--color-accent)] hover:underline"
                      >
                        查看详情 →
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
