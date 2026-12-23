import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { pending, type Job } from "./collectionModel";
import { groupResearch } from "./discoveryScope";
import {
  historyAccessDenied, historyAccessKey, jobPage, nextHistoryPage,
  researchHistoryOptions, researchHistoryRows, retryHistoryRead,
} from "./researchHistory";

export function isJobActive(j: Job) {
  return (j.researchActiveCount ?? 0) > 0 || (pending(j.status) && !j.paused && j.phase !== "unknown");
}

export function jobStatusText(j: Job) {
  return j.paused
    ? "暂停"
    : j.phase === "unknown"
      ? "待对账"
      : pending(j.status)
        ? "采集中"
        : j.status === "succeeded"
          ? "已收录"
          : "已停止";
}

export function useLiveResearchJobs(jobId: string | null, researchIdParam: string | null) {
  const { authGeneration, user, status } = useAuthSession();
  const client = useQueryClient();
  const actor = status === "ready" ? user : null;
  const key = ["live-jobs", authGeneration, historyAccessKey(actor)];
  const history = useInfiniteQuery({
    ...researchHistoryOptions(authGeneration, actor),
    refetchInterval: (q) => q.state.data?.pages.some((page) => page.jobs.some(isJobActive)) ? 30_000 : 60_000,
  });

  const detail = useQuery({
    queryKey: [...key, "job", jobId],
    retry: retryHistoryRead,
    queryFn: async ({ signal }) => (await jobPage(authGeneration, signal, {
      jobId: jobId!, mine: true, groupResearch: true,
    }, 0, 1)).jobs,
    enabled: (q) => Boolean(jobId && actor) && !historyAccessDenied(q.state.error),
    refetchInterval: (q) => q.state.data?.some(isJobActive) ? 3500 : false,
  });
  const selected = detail.data?.[0];
  const researchId = researchIdParam || selected?.researchId || null;
  const summary = useQuery({
    queryKey: [...key, "summary", researchId],
    retry: retryHistoryRead,
    queryFn: async ({ signal }) => (await jobPage(authGeneration, signal, {
      researchId: researchId!, mine: true, groupResearch: true,
    }, 0, 1)).jobs,
    enabled: (q) => Boolean(researchId && actor) && !historyAccessDenied(q.state.error),
    refetchInterval: (q) => q.state.data?.some(isJobActive) ? 3500 : 60_000,
  });
  const aggregate = researchId ? summary.data?.[0] : selected;
  const running = Boolean((aggregate && isJobActive(aggregate)) || (selected && isJobActive(selected)));
  const related = useInfiniteQuery({
    queryKey: [...key, "research", researchId],
    retry: retryHistoryRead,
    initialPageParam: 0,
    queryFn: ({ signal, pageParam }) => jobPage(authGeneration, signal, {
      researchId: researchId!, mine: true,
    }, pageParam),
    getNextPageParam: (page) => nextHistoryPage(page),
    enabled: (q) => Boolean(researchId && actor) && (aggregate?.researchJobCount ?? 0) > 1 && !historyAccessDenied(q.state.error),
    refetchInterval: running ? 3500 : 60_000,
  });
  // Infinite queries retain their previous pages on error. Never render those
  // pages, the pinned deep link or its receipts after access is denied.
  const denied = [history.error, detail.error, summary.error, related.error].find(historyAccessDenied);
  const readable = actor && !denied;
  const rows = readable ? researchHistoryRows(history.data?.pages ?? [], aggregate) : [];
  const resetHistory = () => client.resetQueries({ queryKey: key });

  const revision = readable && aggregate && [aggregate.id, aggregate.status, aggregate.researchActiveCount,
    aggregate.researchTotalItems, aggregate.pagesCommitted].join(":");
  useEffect(() => {
    if (!revision) return;
    for (const key of ["discover-counts", "discover-originals"]) {
      void client.invalidateQueries(
        { queryKey: [key, authGeneration], type: "active" },
        { cancelRefetch: false },
      );
    }
  }, [authGeneration, client, revision]);

  return {
    researchGroups: groupResearch(rows),
    history: {
      isPending: history.isPending,
      isFetching: history.isFetching,
      isError: Boolean(denied) || history.isError,
      accessDenied: Boolean(denied),
      refetch: denied ? resetHistory : history.refetch,
      hasNextPage: readable && history.hasNextPage,
      isFetchingNextPage: history.isFetchingNextPage,
      isFetchNextPageError: !denied && history.isFetchNextPageError,
      fetchNextPage: history.fetchNextPage,
    },
    aggregate: readable ? aggregate : undefined,
    related,
    activeJob: readable ? selected ?? aggregate : undefined,
    activeResearchId: researchId,
    running: Boolean(readable && running),
    loading: Boolean(readable && ((jobId && detail.isPending) || (researchId && summary.isPending))),
    error: denied ?? detail.error ?? summary.error,
    retrySelection: denied ? resetHistory : detail.error ? detail.refetch : summary.refetch,
  };
}
