import { queryOptions } from "@tanstack/react-query";
import { apiRequest } from "@/api/client";
import type { Run } from "./reportModel";

export function isReportRunning(status?: string) {
  return status === "queued" || status === "running";
}

export function reportQueryOptions(id: string | null, authGeneration: number) {
  return queryOptions({
    queryKey: ["report", id, authGeneration],
    enabled: Boolean(id),
    retry: false,
    queryFn: async ({ signal }) =>
      (await apiRequest<Run>(`/analytics/runs/${id}`, { authGeneration, signal })).data,
    refetchInterval: (q) => isReportRunning(q.state.data?.status) ? 2200 : false,
  });
}
