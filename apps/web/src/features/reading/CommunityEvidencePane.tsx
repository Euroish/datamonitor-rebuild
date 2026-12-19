import type { CommunityClock, CommunityPage } from "@contracts/community";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { ApiError, apiRequest } from "@/api/client";
import type { ContentListResponse } from "@/api/contracts";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { EvidenceRail, type EvidenceRailItem } from "@/ui/EvidenceRail";
import { DAY, type Published, type Report } from "./community";

const apiPath = (name: string) => `/intelligence/communities/${encodeURIComponent(name)}`;

export function CommunityEvidencePane({
  report,
  kind,
  day,
  tag,
  thread,
  term,
  excludedIds,
  onToggleExclude,
  onClearExclusions,
  onRefresh,
  onClose,
}: {
  report: Report;
  kind: "post" | "comment";
  day?: string;
  tag: string | null;
  thread?: string;
  term: string | null;
  excludedIds: ReadonlySet<string>;
  onToggleExclude: (id: string, rootId?: string | null) => void;
  onClearExclusions: () => void;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const { authGeneration } = useAuthSession();
  const isPublic = "public" in report;

  const storedQuery = useInfiniteQuery({
    queryKey: [
      "community-rail-originals",
      report.subreddit,
      report.window,
      report.version,
      kind,
      day,
      tag,
      thread,
      term,
      authGeneration,
    ],
    enabled: !isPublic,
    initialPageParam: { offset: 0, version: report.version },
    retry: false,
    queryFn: async ({ signal, pageParam }) =>
      (
        await apiRequest<CommunityPage>(apiPath(report.subreddit), {
          query: {
            from: report.window.from,
            to: report.window.to,
            timeBasis: report.window.timeBasis,
            evidenceKind: kind,
            day,
            thread,
            ...(tag ? { flair: tag } : {}),
            ...(term ? { evidenceQuery: term } : {}),
            ...pageParam,
          },
          authGeneration,
          signal,
        })
      ).data,
    getNextPageParam: (p) =>
      p.nextOffset === null ? undefined : { offset: p.nextOffset, version: p.version },
  });

  const publicItems: EvidenceRailItem[] = isPublic
    ? (report as Published).evidence.map((e) => ({
        id: e.id,
        platform: "reddit",
        community: report.subreddit,
        publishedAt: e.eventAt,
        title: e.title,
        snippet: e.excerpt,
        url: e.url,
      }))
    : [];

  const storedItems: EvidenceRailItem[] = !isPublic
    ? (storedQuery.data?.pages.flatMap((p) => p.items) ?? []).map((i) => ({
        id: i.id,
        rootId: thread ?? i.id,
        platform: "reddit",
        community: report.subreddit,
        authorHandle: i.handle,
        publishedAt: i.publishedAt,
        title: i.title,
        snippet: i.text ?? i.title,
        score: i.metricScore,
        comments: i.metricComments,
      }))
    : [];

  const stale409 = storedQuery.error instanceof ApiError && storedQuery.error.status === 409;

  return (
    <EvidenceRail
      title={`r/${report.subreddit}`}
      subtitle={
        [day && `日期 ${day}`, tag && `标签 ${tag}`, term && `词项 “${term}”`, thread && "指定讨论串"]
          .filter(Boolean)
          .join(" · ") || (kind === "comment" ? "可读评论样本" : "收录帖子样本")
      }
      items={isPublic ? publicItems : storedItems}
      totalCount={
        isPublic ? publicItems.length : (storedQuery.data?.pages[0]?.total ?? storedItems.length)
      }
      isLoading={!isPublic && storedQuery.isPending}
      errorMessage={
        stale409
          ? "可见快照已更新，请重试同步最新曲线与原文"
          : storedQuery.isError
            ? "读取原文失败"
            : null
      }
      onRetry={() => (stale409 ? onRefresh() : void storedQuery.refetch())}
      hasMore={!isPublic && Boolean(storedQuery.hasNextPage)}
      isFetchingMore={!isPublic && storedQuery.isFetchingNextPage}
      onLoadMore={() => void storedQuery.fetchNextPage()}
      excludedIds={excludedIds}
      onToggleExclude={isPublic ? undefined : onToggleExclude}
      onClearExclusions={onClearExclusions}
      onClose={onClose}
    />
  );
}

export function EarlierCommunityJump({
  name,
  kind,
  before,
  timeBasis,
}: {
  name: string;
  kind: "post" | "comment";
  before: string;
  timeBasis: CommunityClock;
}) {
  const { authGeneration } = useAuthSession();
  const q = useQuery({
    queryKey: ["earlier-community-content", authGeneration, name, kind, before, timeBasis],
    retry: false,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<ContentListResponse>("/content", {
          query: {
            platform: "reddit",
            community: name,
            kind,
            to: before,
            availableOnly: true,
            timeBasis,
            sort: "recent",
            limit: 1,
          },
          authGeneration,
          signal,
        })
      ).data.items[0] ?? null,
  });
  const item = q.data;
  const targetDay =
    item && new Date(item.publishedAt ?? item.firstFetchedAt).toISOString().slice(0, 10);
  if (!targetDay) return null;
  return (
    <p className="text-xs text-[var(--color-ink-secondary)]">
      当前窗口暂无记录，可{" "}
      <Link
        className="font-medium text-[var(--color-accent)] underline"
        to={{
          pathname: `/communities/${encodeURIComponent(name)}`,
          search: new URLSearchParams({
            from: targetDay,
            at: String(Date.parse(targetDay) + DAY),
            kind,
            timeBasis,
          }).toString(),
        }}
      >
        回看最近有记录的一天（{targetDay} UTC）↗
      </Link>
    </p>
  );
}
