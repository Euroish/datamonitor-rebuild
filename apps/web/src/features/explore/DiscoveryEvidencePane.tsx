import { useInfiniteQuery } from "@tanstack/react-query";
import { apiRequest } from "@/api/client";
import type { ContentListResponse } from "@/api/contracts";
import { useAuthSession } from "@/app/AuthSessionProvider";
import {
  EvidenceRail,
  type AnalyticsEvidenceRef,
  type EvidenceRailItem,
} from "@/ui/EvidenceRail";
import type { discoveryScope } from "./discoveryScope";

type ResolvedScope = ReturnType<typeof discoveryScope>;

export interface ActiveEvidenceSelection {
  ref?: AnalyticsEvidenceRef;
  directItems?: EvidenceRailItem[];
  title: string;
  subtitle?: string;
}

export function DiscoveryEvidencePane({
  scope,
  title,
  selection,
  excludedIds,
  onToggleExclude,
  onClearExclusions,
  onResetSelection,
  onClose,
}: {
  scope: ResolvedScope;
  title: string;
  selection: ActiveEvidenceSelection | null;
  excludedIds: ReadonlySet<string>;
  onToggleExclude: (id: string) => void;
  onClearExclusions: () => void;
  onResetSelection: () => void;
  onClose: () => void;
}) {
  const { authGeneration } = useAuthSession();

  const inventoryQuery = useInfiniteQuery({
    queryKey: ["discover-originals", authGeneration, scope.filters, scope.evidence],
    enabled: !selection?.ref && !selection?.directItems,
    initialPageParam: null as string | null,
    retry: false,
    queryFn: async ({ signal, pageParam }) =>
      (
        await apiRequest<ContentListResponse>("/content", {
          authGeneration,
          signal,
          query: {
            ...scope.filters,
            ...scope.evidence,
            sort: "engagement",
            limit: 30,
            ...(pageParam ? { cursor: pageParam } : {}),
          },
        })
      ).data,
    getNextPageParam: (p) => p.nextCursor ?? undefined,
  });

  const tier1Items: EvidenceRailItem[] = (
    inventoryQuery.data?.pages.flatMap((p) => p.items) ?? []
  ).map((i) => {
    const m = i.observations.at(-1)?.metrics;
    return {
      id: i.id,
      platform: i.platform,
      community:
        i.platformDetails.platform === "reddit"
          ? `r/${i.platformDetails.community.replace(/^r\//i, "")}`
          : null,
      authorHandle: i.author?.handle ?? null,
      publishedAt: i.publishedAt,
      title: i.title,
      snippet: i.text,
      score: m?.score ?? m?.likes ?? null,
      comments: m?.comments ?? m?.num_comments ?? null,
      url: i.url,
    };
  });

  if (selection?.ref) {
    return (
      <EvidenceRail
        title={selection.title}
        subtitle={selection.subtitle}
        scopeLabel="点击返回全部库存原文"
        analyticsRef={selection.ref}
        excludedIds={excludedIds}
        onToggleExclude={(id) => onToggleExclude(id)}
        onClearExclusions={onClearExclusions}
        onClose={() => {
          onResetSelection();
          onClose();
        }}
      />
    );
  }

  if (selection?.directItems) {
    return (
      <EvidenceRail
        title={selection.title}
        subtitle={selection.subtitle}
        items={selection.directItems}
        totalCount={selection.directItems.length}
        excludedIds={excludedIds}
        onToggleExclude={(id) => onToggleExclude(id)}
        onClearExclusions={onClearExclusions}
        onClose={() => {
          onResetSelection();
          onClose();
        }}
      />
    );
  }

  return (
    <EvidenceRail
      title={`${title} · 库存原文`}
      subtitle={scope.selected ? `锁定日期 ${scope.selected} UTC` : `近 ${scope.days} 天高互动样本`}
      items={tier1Items}
      totalCount={tier1Items.length}
      isLoading={inventoryQuery.isPending}
      errorMessage={inventoryQuery.isError ? "读取库存原文失败" : null}
      onRetry={() => void inventoryQuery.refetch()}
      hasMore={Boolean(inventoryQuery.hasNextPage)}
      isFetchingMore={inventoryQuery.isFetchingNextPage}
      onLoadMore={() => void inventoryQuery.fetchNextPage()}
      excludedIds={excludedIds}
      onToggleExclude={(id) => onToggleExclude(id)}
      onClearExclusions={onClearExclusions}
      onClose={onClose}
    />
  );
}
