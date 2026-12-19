import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useSearchParams } from "react-router";
import { apiRequest } from "@/api/client";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { pending, type Job } from "./collectionModel";
import { groupResearch, liveScope } from "./discoveryScope";

function isJobActive(j: Job) {
  return pending(j.status) && !j.paused && j.phase !== "unknown";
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

export function useLiveResearchJobs(jobId: string | null) {
  const { authGeneration, isAuthenticated } = useAuthSession();
  const [params] = useSearchParams();
  const client = useQueryClient();

  const history = useQuery({
    queryKey: ["live-jobs", authGeneration, null],
    enabled: isAuthenticated,
    staleTime: 60_000,
    retry: false,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<{ jobs: Job[] }>("/source-jobs/recent", {
          query: { mine: true, limit: 100 },
          signal,
          authGeneration,
        })
      ).data.jobs,
    refetchInterval: (q) => (q.state.data?.some(isJobActive) ? 3500 : 60_000),
  });

  const detail = useQuery({
    queryKey: ["live-jobs", authGeneration, jobId, "selected"],
    enabled: Boolean(jobId) && isAuthenticated,
    retry: false,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<{ jobs: Job[] }>("/source-jobs/recent", {
          query: { jobId: jobId!, mine: true, limit: 1 },
          signal,
          authGeneration,
        })
      ).data.jobs,
    refetchInterval: (q) => (q.state.data?.some(isJobActive) ? 3500 : false),
  });

  const rows = (history.data ?? [])
    .map((j) => (j.id === jobId ? (detail.data?.[0] ?? j) : j))
    .filter(
      (j) => ["reddit", "x"].includes(j.platform) && ["collect", "scheduled"].includes(j.purpose),
    );
  const selected = jobId ? detail.data?.[0] : undefined;
  if (selected && !rows.some((j) => j.id === jobId)) rows.unshift(selected);

  const recentGroups = groupResearch(rows);
  const currentGroup = jobId ? (recentGroups.find((g) => g.some((j) => j.id === jobId)) ?? []) : [];
  const researchId = currentGroup[0]?.researchId;

  const related = useQuery({
    queryKey: ["live-jobs", authGeneration, "research", researchId],
    enabled: Boolean(researchId) && isAuthenticated,
    retry: false,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<{ jobs: Job[] }>("/source-jobs/recent", {
          query: { researchId, mine: true, limit: 100 },
          signal,
          authGeneration,
        })
      ).data.jobs,
    refetchInterval: (q) => (q.state.data?.some(isJobActive) ? 3500 : 60_000),
  });

  const group = researchId ? (related.data ?? []) : currentGroup;
  const activeJob = group[0] ?? selected;
  const running = group.some(isJobActive);
  const channel = ["reddit", "x"].includes(params.get("channel") ?? "")
    ? params.get("channel")!
    : "";
  const visible = channel ? group.filter((j) => j.platform === channel) : group;
  const evidenceJobs = visible
    .filter(
      (j) => j.batchId && j.from && j.to && (j.recordsProcessed > 0 || j.status === "succeeded"),
    )
    .slice(0, 100);
  const batches = evidenceJobs.map((j) => j.batchId!).sort();
  const community =
    activeJob?.status === "succeeded" && params.get("scope") !== "batch"
      ? (activeJob.communityScope ?? undefined)
      : undefined;

  const resolvedLiveScope = evidenceJobs.length
    ? liveScope(
        batches.length === 1 ? batches[0]! : batches,
        new Date(Math.min(...evidenceJobs.map((j) => Date.parse(j.from!)))).toISOString(),
        new Date(Math.max(...evidenceJobs.map((j) => Date.parse(j.to!)))).toISOString(),
        params.get("kind") ?? "",
        params.get("day") ?? "",
        community,
      )
    : null;

  const revision = group
    .map((j) => [j.id, j.status, j.recordsProcessed, j.pagesCommitted].join(":"))
    .join(",");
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
    recentGroups,
    group,
    activeJob,
    running,
    batches,
    resolvedLiveScope,
    isError: history.isError || detail.isError,
    refetch: () => {
      void history.refetch();
      void detail.refetch();
    },
  };
}
