import type { IntelMonitorDto, MonitorTrendDto } from "@contracts/intelligence";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/api/client";
import type { MonitorOverviewDto } from "@/api/contracts";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Button } from "@/ui/Button";
import { DumbbellChart } from "@/viz/charts/DumbbellChart";
import { HorizontalRankBar } from "@/viz/charts/HorizontalRankBar";
import type { MonitorDrillFilter } from "./MonitorDetailCanvas";

export function MonitorPulse({
  monitor,
  trend,
  drill,
  onChangeDrill,
}: {
  monitor: IntelMonitorDto;
  trend: MonitorTrendDto;
  drill: MonitorDrillFilter;
  onChangeDrill: (patch: Partial<MonitorDrillFilter>, openEvidence?: boolean) => void;
}) {
  const { authGeneration } = useAuthSession();
  const details = useQuery({
    queryKey: ["monitor", "pulse", monitor.id, monitor.revision, trend.window, authGeneration],
    enabled: false,
    retry: false,
    queryFn: async ({ signal }) =>
      (await apiRequest<MonitorOverviewDto>(`/intelligence/monitors/${monitor.id}/overview`, {
        query: { ...trend.window, bucket: "1d" },
        authGeneration,
        heavy: true,
        signal,
      })).data,
  });
  const overview = details.data;
  const communities: Array<{ subreddit: string; postCount: number; p90Engagement?: number }> =
    overview?.communities ?? (monitor.kind === "community_bundle" ? trend.communities : []);
  return (
    <div className="grid gap-3.5 xl:grid-cols-2">
      {!overview && (
        <div className="flex flex-wrap items-center gap-2 xl:col-span-2">
          <Button size="sm" variant="secondary" disabled={details.isFetching} onClick={() => void details.refetch()}>
            {details.isFetching ? "正在汇总讨论结构…" : details.isError ? "重试加载排行" : "加载讨论结构与完整排行"}
          </Button>
          {details.isError && <span role="status" className="text-xs">详细排行暂时不可用，不影响趋势与原帖。</span>}
        </div>
      )}
      {overview && overview.shareOfVoice.length > 0 && (
        <DumbbellChart
          title="关键词 / 目标声量份额 (Share of Voice)"
          subtitle={overview.shareOfVoiceNote}
          leftLabel="条数占比 %"
          rightLabel="互动加权 %"
          unit="%"
          rows={overview.shareOfVoice.slice(0, 8).map((s) => ({
            key: s.label,
            label: s.label,
            leftValue: Number((s.volumeShare * 100).toFixed(1)),
            rightValue: Number((s.weightedShare * 100).toFixed(1)),
          }))}
        />
      )}

      {overview && overview.intentDistribution.length > 0 && (
        <HorizontalRankBar
          title="讨论意图分布"
          subtitle="点击意图条筛选右侧证据栏"
          unit="篇"
          denominator={overview.coverage.sampleSize || null}
          selectedKey={drill.intent ?? null}
          items={overview.intentDistribution.map((i) => ({
            key: i.intent,
            label: i.intent,
            value: i.count,
          }))}
          onSelect={(intent) =>
            onChangeDrill({ intent: drill.intent === intent ? null : intent }, true)
          }
        />
      )}

      {communities.length > 0 && (
        <HorizontalRankBar
          title="活跃社区声量排行"
          subtitle="点击社区筛选右侧证据栏"
          unit="篇"
          selectedKey={drill.community ?? null}
          items={communities.slice(0, 10).map((c) => ({
            key: c.subreddit,
            label: `r/${c.subreddit}`,
            value: c.postCount,
            badgeText: c.p90Engagement !== undefined ? `P90互动 ${Math.round(c.p90Engagement)}` : undefined,
          }))}
          onSelect={(sub) =>
            onChangeDrill({ community: drill.community === sub ? null : sub }, true)
          }
        />
      )}

      {overview && (overview.geoCitedDomains.length > 0 || overview.topAuthors.length > 0) && (
        <HorizontalRankBar
          title={overview.geoCitedDomains.length > 0 ? "外链与引用域名排行 (GEO)" : "高频发帖作者排行"}
          unit="次"
          selectedKey={drill.domain ?? drill.author ?? null}
          items={
            overview.geoCitedDomains.length > 0
              ? overview.geoCitedDomains.slice(0, 10).map((d) => ({
                  key: d.domain,
                  label: d.domain,
                  value: d.count,
                }))
              : overview.topAuthors.slice(0, 10).map((a) => ({
                  key: a.handle,
                  label: `@${a.handle}`,
                  value: a.postCount,
                }))
          }
          onSelect={(val) =>
            overview.geoCitedDomains.length > 0
              ? onChangeDrill({ domain: drill.domain === val ? null : val }, true)
              : onChangeDrill({ author: drill.author === val ? null : val }, true)
          }
        />
      )}
    </div>
  );
}
