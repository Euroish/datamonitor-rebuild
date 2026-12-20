import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { pending, type Job } from "./collectionModel";
import { groupResearch } from "./discoveryScope";
import { jobPage, nextHistoryPage } from "./researchHistory";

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
  const { authGeneration, isAuthenticated } = useAuthSession();
  const client = useQueryClient();
  const history = useQuery({
    queryKey: ["live-jobs", authGeneration, "grouped-research"],
    enabled: isAuthenticated,
    staleTime: 60_000,
    retry: false,
    queryFn: async ({ signal }) => (await jobPage(authGeneration, signal, {
      mine: true, groupResearch: true, purpose: "research",
    }, 0, 12)).jobs,
    refetchInterval: (q) => q.state.data?.some(isJobActive) ? 3500 : 60_000,
  });

  const detail = useQuery({
    queryKey: ["live-jobs", authGeneration, "job", jobId],
    enabled: Boolean(jobId) && isAuthenticated,
    retry: false,
    queryFn: async ({ signal }) => (await jobPage(authGeneration, signal, {
      jobId: jobId!, mine: true, groupResearch: true,
    }, 0, 1)).jobs,
    refetchInterval: (q) => q.state.data?.some(isJobActive) ? 3500 : false,
  });
  const selected = detail.data?.[0];
  const researchId = researchIdParam || selected?.researchId || null;
  const summary = useQuery({
    queryKey: ["live-jobs", authGeneration, "summary", researchId],
    enabled: Boolean(researchId) && isAuthenticated,
    retry: false,
    queryFn: async ({ signal }) => (await jobPage(authGeneration, signal, {
      researchId: researchId!, mine: true, groupResearch: true,
    }, 0, 1)).jobs,
    refetchInterval: (q) => q.state.data?.some(isJobActive) ? 3500 : 60_000,
  });
  const aggregate = researchId ? summary.data?.[0] : selected;
  const activeJob = selected ?? aggregate;
  const running = Boolean((aggregate && isJobActive(aggregate)) || (selected && isJobActive(selected)));
  const related = useInfiniteQuery({
    queryKey: ["live-jobs", authGeneration, "research", researchId],
    enabled: Boolean(researchId) && isAuthenticated && (aggregate?.researchJobCount ?? 0) > 1,
    retry: false,
    initialPageParam: 0,
    getNextPageParam: nextHistoryPage,
    queryFn: ({ signal, pageParam }) => jobPage(authGeneration, signal, {
      researchId: researchId!, mine: true,
    }, pageParam),
    refetchInterval: running ? 3500 : 60_000,
  });
  const rows = [...(history.data ?? [])];
  if (aggregate) {
    const index = rows.findIndex((row) => researchId ? row.researchId === researchId : row.id === aggregate.id);
    if (index < 0) rows.unshift(aggregate);
    else rows[index] = aggregate;
  }

  const revision = aggregate && [aggregate.id, aggregate.status, aggregate.researchActiveCount,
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
    recentGroups: groupResearch(rows),
    aggregate,
    related,
    activeJob,
    activeResearchId: researchId,
    running,
    loading: Boolean(jobId && detail.isPending) || Boolean(researchId && summary.isPending),
    error: detail.error ?? summary.error,
  };
}
