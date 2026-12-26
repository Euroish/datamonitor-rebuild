import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/api/client";
import type { IntelMonitorDto } from "@/api/contracts";
import { useAuthSession } from "@/app/AuthSessionProvider";
import type { Range } from "@contracts/community";
import { withinDay } from "../community";
import {
  EvidenceRail,
  type AnalyticsEvidenceRef,
  type EvidenceRailItem,
} from "@/ui/EvidenceRail";
import type { MonitorDrillFilter } from "./MonitorDetailCanvas";

interface MonitorPostsResponse {
  totalCount: number;
  items: Array<{
    id: string;
    platform?: string;
    communityName?: string | null;
    authorHandle?: string | null;
    publishedAt?: string | null;
    title: string | null;
    cleanExcerpt: string | null;
    metricScore?: number | null;
    metricComments?: number | null;
  }>;
}

export function MonitorEvidencePane({
  monitor,
  days,
  range,
  pending,
  drill,
  analyticsSel,
  onClearAnalyticsSel,
  onClose,
}: {
  monitor: IntelMonitorDto;
  days: number;
  range?: Range;
  pending: boolean;
  drill: MonitorDrillFilter;
  analyticsSel: {
    ref?: AnalyticsEvidenceRef;
    directItems?: EvidenceRailItem[];
    title: string;
    subtitle?: string;
  } | null;
  onClearAnalyticsSel: () => void;
  onClose: () => void;
}) {
  const { authGeneration } = useAuthSession();

  const selection = range && drill.day ? withinDay(range, drill.day) : range;
  const outsideWindow = selection && selection.from >= selection.to;

  const postsQuery = useQuery({
    queryKey: ["monitor-rail-posts", monitor.id, days, selection, drill, authGeneration],
    enabled: !pending && !outsideWindow && !analyticsSel?.ref && !analyticsSel?.directItems,
    retry: false,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<MonitorPostsResponse>(`/intelligence/monitors/${monitor.id}/posts`, {
          query: {
            ...(selection ?? { days }),
            ...(drill.platform ? { platform: drill.platform } : {}),
            ...(drill.intent ? { intent: drill.intent } : {}),
            ...(drill.community ? { community: drill.community } : {}),
            ...(drill.author ? { author: drill.author } : {}),
            ...(drill.domain ? { domain: drill.domain } : {}),
            sort: "heat",
            limit: 40,
          },
          authGeneration,
          heavy: true,
          signal,
        })
      ).data,
  });

  if (analyticsSel?.ref) {
    return (
      <EvidenceRail
        title={analyticsSel.title}
        subtitle={analyticsSel.subtitle}
        analyticsRef={analyticsSel.ref}
        onClose={() => {
          onClearAnalyticsSel();
          onClose();
        }}
      />
    );
  }

  if (analyticsSel?.directItems) {
    return (
      <EvidenceRail
        title={analyticsSel.title}
        subtitle={analyticsSel.subtitle}
        items={analyticsSel.directItems}
        totalCount={analyticsSel.directItems.length}
        onClose={() => {
          onClearAnalyticsSel();
          onClose();
        }}
      />
    );
  }

  const items: EvidenceRailItem[] = (postsQuery.data?.items ?? []).map((p) => ({
    id: p.id,
    platform: p.platform ?? "reddit",
    community: p.communityName ? `r/${p.communityName.replace(/^r\//i, "")}` : null,
    authorHandle: p.authorHandle ?? null,
    publishedAt: p.publishedAt ?? null,
    title: p.title,
    snippet: p.cleanExcerpt ?? p.title,
    score: p.metricScore ?? null,
    comments: p.metricComments ?? null,
  }));

  const filterDesc = [
    drill.day && `日期 ${drill.day}`,
    drill.platform && drill.platform.toUpperCase(),
    drill.intent && `意图 ${drill.intent}`,
    drill.community && `r/${drill.community}`,
    drill.domain && drill.domain,
    drill.author && `@${drill.author}`,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <EvidenceRail
      title={`${monitor.name} · 监测样本`}
      subtitle={filterDesc || `近 ${days} 天高热收录内容`}
      items={items}
      totalCount={postsQuery.data?.totalCount ?? items.length}
      isLoading={!outsideWindow && postsQuery.isPending}
      errorMessage={outsideWindow ? "所选日期已不在当前窗口，请重新选择。" : postsQuery.isError ? "读取监测原帖失败" : null}
      onRetry={outsideWindow ? undefined : () => void postsQuery.refetch()}
      onClose={onClose}
    />
  );
}
