import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/api/client";
import type { IntelMonitorDto } from "@/api/contracts";
import { useAuthSession } from "@/app/AuthSessionProvider";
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
    community?: string | null;
    authorHandle?: string | null;
    publishedAt?: string | null;
    title: string | null;
    cleanExcerpt: string | null;
    score?: number | null;
    comments?: number | null;
  }>;
}

export function MonitorEvidencePane({
  monitor,
  days,
  drill,
  analyticsSel,
  onClearAnalyticsSel,
  onClose,
}: {
  monitor: IntelMonitorDto;
  days: number;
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

  const from = drill.day ? `${drill.day}T00:00:00.000Z` : undefined;
  const to = drill.day
    ? new Date(Date.parse(`${drill.day}T00:00:00.000Z`) + 86_400_000).toISOString()
    : undefined;

  const postsQuery = useQuery({
    queryKey: ["monitor-rail-posts", monitor.id, days, drill, authGeneration],
    enabled: !analyticsSel?.ref && !analyticsSel?.directItems,
    retry: false,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<MonitorPostsResponse>(`/intelligence/monitors/${monitor.id}/posts`, {
          query: {
            ...(from && to ? { from, to } : { days }),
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
    community: p.community ? `r/${p.community.replace(/^r\//i, "")}` : null,
    authorHandle: p.authorHandle ?? null,
    publishedAt: p.publishedAt ?? null,
    title: p.title,
    snippet: p.cleanExcerpt ?? p.title,
    score: p.score ?? null,
    comments: p.comments ?? null,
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
      isLoading={postsQuery.isPending}
      errorMessage={postsQuery.isError ? "读取监测原帖失败" : null}
      onRetry={() => void postsQuery.refetch()}
      onClose={onClose}
    />
  );
}
