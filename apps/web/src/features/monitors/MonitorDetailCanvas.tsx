import type { MonitorEstimate } from "@contracts/intelligence";
import type { Static } from "@sinclair/typebox";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, CheckCheck, Pause, Play } from "lucide-react";
import { Link } from "react-router";
import { apiRequest } from "@/api/client";
import type { IntelMonitorDto, MonitorOverviewDto } from "@/api/contracts";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { AnalysisStream } from "@/features/explore/AnalysisStream";
import { Button } from "@/ui/Button";
import type { AnalyticsEvidenceRef, EvidenceRailItem } from "@/ui/EvidenceRail";
import { MonitorPulse } from "./MonitorPulse";
import { MonitorSupply } from "./MonitorSupply";
import { MonitorTrend } from "./MonitorTrend";
import { SyncStrip } from "./Tracking";

export interface MonitorDrillFilter {
  day?: string | null;
  platform?: string | null;
  intent?: string | null;
  community?: string | null;
  author?: string | null;
  domain?: string | null;
}

export function MonitorDetailCanvas({
  monitor,
  days,
  sources,
  drill,
  isToggling,
  onToggleEnabled,
  onMarkRead,
  onOpenCompare,
  onChangeDrill,
  onSelectAnalyticsEvidence,
}: {
  monitor: IntelMonitorDto;
  days: number;
  sources: Static<typeof MonitorEstimate>["sources"];
  drill: MonitorDrillFilter;
  isToggling: boolean;
  onToggleEnabled: () => void;
  onMarkRead: () => void;
  onOpenCompare: () => void;
  onChangeDrill: (patch: Partial<MonitorDrillFilter>, openEvidence?: boolean) => void;
  onSelectAnalyticsEvidence: (payload: {
    ref?: AnalyticsEvidenceRef;
    directItems?: EvidenceRailItem[];
    title: string;
    subtitle?: string;
  }) => void;
}) {
  const { authGeneration } = useAuthSession();

  const overviewQuery = useQuery({
    queryKey: ["monitor", "trend-sheet", monitor.id, days, authGeneration],
    staleTime: 120_000,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<MonitorOverviewDto>(`/intelligence/monitors/${monitor.id}/overview`, {
          query: { days, bucket: "1d" },
          authGeneration,
          heavy: true,
          signal,
        })
      ).data,
  });

  const ov = overviewQuery.data;
  const unread = monitor.unreadDelta?.insertedPosts ?? 0;
  const revised = monitor.unreadDelta?.revisedItems ?? 0;

  return (
    <div className="space-y-3.5 p-3.5">
      <div className="space-y-2.5 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] p-3.5 text-[12.5px]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-[var(--color-ink)]">自上次查看以来：</span>
            {unread > 0 || revised > 0 ? (
              <span className="text-teal-800">
                新增 <strong className="tabular-nums">+{unread}</strong> 篇记录 · 刷新{" "}
                <strong className="tabular-nums">{revised}</strong> 处互动快照
              </span>
            ) : (
              <span className="text-[var(--color-ink-secondary)]">暂无未读新增记录</span>
            )}
            {monitor.lastReadAt && (
              <span className="text-[11px] text-[var(--color-ink-tertiary)]">
                (上次已读 {monitor.lastReadAt.slice(5, 16).replace("T", " ")} UTC)
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(unread > 0 || revised > 0) && (
              <Button size="sm" variant="secondary" onClick={onMarkRead}>
                <CheckCheck className="mr-1 h-3.5 w-3.5" /> 标记已读
              </Button>
            )}
            <Button size="sm" variant="secondary" disabled={isToggling} onClick={onToggleEnabled}>
              {monitor.enabled ? (
                <>
                  <Pause className="mr-1 h-3.5 w-3.5" /> 暂停调度
                </>
              ) : (
                <>
                  <Play className="mr-1 h-3.5 w-3.5" /> 恢复调度
                </>
              )}
            </Button>
            {sources.length > 0 && (
              <Link
                to="/collect"
                state={{ sourceIds: sources.map((s) => s.sourceId), days }}
                className="rounded-md border border-[var(--color-border)] px-2.5 py-1 text-[12px] font-medium hover:border-[var(--color-accent)]"
              >
                立即补采一轮
              </Link>
            )}
            <Button size="sm" variant="secondary" onClick={onOpenCompare}>
              对象对照
            </Button>
            <Link
              to={`/explore?monitorId=${monitor.id}&days=${days}`}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--color-border)] bg-[var(--color-canvas)] px-2.5 py-1 text-[12px] font-medium text-[var(--color-accent)] hover:border-[var(--color-accent)]"
            >
              研究台深挖 <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>

        <SyncStrip selected monitor={monitor} kaix={sources.some((s) => s.provider === "kaix")} />
      </div>

      {overviewQuery.isPending ? (
        <div className="space-y-3 rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] p-5 shadow-[var(--shadow-xs)]" role="status">
          <div className="flex items-center justify-between text-[13px]">
            <span className="font-medium text-[var(--color-ink)]">正在汇总「{monitor.name}」近 {days} 天趋势与讨论结构…</span>
            <span className="text-[11.5px] text-[var(--color-ink-muted)]">{sources.length} 个来源</span>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="h-16 animate-pulse rounded-[var(--radius-tile)] bg-[var(--color-inset)]" />
            <div className="h-16 animate-pulse rounded-[var(--radius-tile)] bg-[var(--color-inset)]" />
            <div className="h-16 animate-pulse rounded-[var(--radius-tile)] bg-[var(--color-inset)]" />
          </div>
          <div className="h-44 animate-pulse rounded-[var(--radius-tile)] bg-[var(--color-inset)]" />
        </div>
      ) : overviewQuery.isError ? (
        <div className="flex items-center justify-between rounded-xl border border-[var(--color-danger)]/30 bg-[var(--color-surface-elevated)] p-4 text-sm">
          <span>监测概览读取失败。</span>
          <Button size="sm" onClick={() => void overviewQuery.refetch()}>重试</Button>
        </div>
      ) : ov ? (
        <>
          <MonitorTrend monitor={monitor} overview={ov} drill={drill} onChangeDrill={onChangeDrill} />
          <MonitorPulse overview={ov} drill={drill} onChangeDrill={onChangeDrill} />
        </>
      ) : null}

      <AnalysisStream
        label={`${monitor.name} · 主题与痛点自动归因`}
        scope={{
          window: ov?.window ?? {
            from: new Date(Date.now() - days * 86_400_000).toISOString(),
            to: new Date().toISOString(),
          },
          timeBasis: "published_at_or_first_seen",
          monitorIds: [monitor.id],
        }}
        onSelectEvidence={onSelectAnalyticsEvidence}
      />

      {sources.length > 0 && (
        <MonitorSupply
          sources={sources}
          enabled={monitor.enabled}
          days={days}
          communityBundle={monitor.kind === "community_bundle" && Boolean(monitor.config.bindingMode)}
        />
      )}
    </div>
  );
}
