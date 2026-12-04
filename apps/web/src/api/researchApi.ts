import { queryOptions } from "@tanstack/react-query";
import { ApiError, apiRequest } from "./client";
import type {
  AdhocDiscoveryPreviewRequest,
  CreateAdhocResearchTaskRequest,
  CreateMonitorResearchTaskRequest,
  DeepDiscoveryPreviewResponse,
  MonitorDiscoveryPreviewRequest,
  ResearchDiscoveryEvidenceResponse,
  ResearchEvidenceExportFormat,
  ResearchTaskEnvelope,
  ResearchTaskEvidenceQueryValue,
  ResearchTaskListResponse,
  ResearchTaskResultEnvelope,
} from "./contracts";

export type ResearchTaskScopeTarget =
  | { kind: "adhoc" }
  | { kind: "monitor"; monitorId: string };

export function researchTasksBasePath(target: ResearchTaskScopeTarget): string {
  return target.kind === "monitor"
    ? `/intelligence/monitors/${target.monitorId}/research/tasks`
    : "/research/tasks";
}

function researchScopeTargetKey(target: ResearchTaskScopeTarget): string {
  return target.kind === "monitor" ? `monitor:${target.monitorId}` : "adhoc";
}

/** Lightweight zero-side-effect preview of stock coverage & reusable R6.1 discovery task. */
export async function previewAdhocDiscovery(
  body: AdhocDiscoveryPreviewRequest,
  authGeneration: number,
  signal?: AbortSignal,
): Promise<DeepDiscoveryPreviewResponse> {
  const res = await apiRequest<DeepDiscoveryPreviewResponse>("/research/discovery/preview", {
    method: "POST",
    body,
    signal,
    authGeneration,
  });
  return res.data;
}

export async function previewMonitorDiscovery(
  monitorId: string,
  body: MonitorDiscoveryPreviewRequest,
  authGeneration: number,
  signal?: AbortSignal,
): Promise<DeepDiscoveryPreviewResponse> {
  const res = await apiRequest<DeepDiscoveryPreviewResponse>(
    `/intelligence/monitors/${monitorId}/research/discovery/preview`,
    {
      method: "POST",
      body,
      signal,
      authGeneration,
    },
  );
  return res.data;
}

/** List recent durable R6.1 research tasks (adhoc or monitor-scoped). */
export function researchTasksListQueryOptions(
  target: ResearchTaskScopeTarget,
  authGeneration: number,
  enabled: boolean,
) {
  const basePath = researchTasksBasePath(target);
  return queryOptions({
    queryKey: ["research", "tasks", researchScopeTargetKey(target), authGeneration] as const,
    queryFn: async ({ signal }): Promise<ResearchTaskListResponse> => {
      const res = await apiRequest<ResearchTaskListResponse>(basePath, {
        signal,
        authGeneration,
      });
      return res.data;
    },
    enabled,
    staleTime: 15_000,
    retry: false,
  });
}

/** Submit an async R6.1 discovery / sentiment / topic_modeling task (202 Accepted). */
export async function submitResearchTask(
  target: ResearchTaskScopeTarget,
  body: CreateAdhocResearchTaskRequest | CreateMonitorResearchTaskRequest,
  idempotencyKey: string,
  authGeneration: number,
): Promise<ResearchTaskEnvelope> {
  const basePath = researchTasksBasePath(target);
  const res = await apiRequest<ResearchTaskEnvelope>(basePath, {
    method: "POST",
    body,
    idempotencyKey,
    heavy: true,
    authGeneration,
  });
  return res.data;
}

/** Poll single R6.1 task status; pauses automatically when tab is hidden or task is terminal. */
export function researchTaskStatusQueryOptions(
  target: ResearchTaskScopeTarget,
  taskId: string | null,
  authGeneration: number,
  enabled: boolean,
) {
  const basePath = researchTasksBasePath(target);
  return queryOptions({
    queryKey: ["research", "task", researchScopeTargetKey(target), taskId, authGeneration] as const,
    queryFn: async ({ signal }): Promise<ResearchTaskEnvelope> => {
      const res = await apiRequest<ResearchTaskEnvelope>(`${basePath}/${taskId}`, {
        signal,
        authGeneration,
      });
      return res.data;
    },
    enabled: enabled && Boolean(taskId),
    staleTime: 2_000,
    retry: false,
    refetchInterval: (query) => {
      if (typeof document !== "undefined" && document.hidden) return false;
      const status = query.state.data?.task.status;
      if (status === "queued" || status === "running") return 1800;
      return false;
    },
  });
}

/** Fetch completed R6.1 task result (`DeepDiscoverySummary` / sentiment / topic_modeling). */
export function researchTaskResultQueryOptions(
  target: ResearchTaskScopeTarget,
  taskId: string | null,
  authGeneration: number,
  enabled: boolean,
) {
  const basePath = researchTasksBasePath(target);
  return queryOptions({
    queryKey: [
      "research",
      "task-result",
      researchScopeTargetKey(target),
      taskId,
      authGeneration,
    ] as const,
    queryFn: async ({ signal }): Promise<ResearchTaskResultEnvelope> => {
      const res = await apiRequest<ResearchTaskResultEnvelope>(`${basePath}/${taskId}/result`, {
        signal,
        authGeneration,
      });
      return res.data;
    },
    enabled: enabled && Boolean(taskId),
    staleTime: 60_000,
    retry: false,
  });
}

/** Fetch paginated R6.1 discovery evidence filtered by needBucket + deduplicated flag. */
export function researchDiscoveryEvidenceQueryOptions(
  target: ResearchTaskScopeTarget,
  taskId: string | null,
  query: Pick<ResearchTaskEvidenceQueryValue, "needBucket" | "deduplicated" | "limit" | "offset">,
  authGeneration: number,
  enabled: boolean,
) {
  const basePath = researchTasksBasePath(target);
  return queryOptions({
    queryKey: [
      "research",
      "task-evidence",
      researchScopeTargetKey(target),
      taskId,
      query.needBucket ?? "all",
      query.deduplicated ?? true,
      query.offset ?? 0,
      query.limit ?? 30,
      authGeneration,
    ] as const,
    queryFn: async ({ signal }): Promise<ResearchDiscoveryEvidenceResponse> => {
      const params = new URLSearchParams();
      if (query.needBucket) params.set("needBucket", query.needBucket);
      if (query.deduplicated !== undefined) params.set("deduplicated", String(query.deduplicated));
      params.set("limit", String(query.limit ?? 30));
      params.set("offset", String(query.offset ?? 0));
      const res = await apiRequest<ResearchDiscoveryEvidenceResponse>(
        `${basePath}/${taskId}/evidence?${params.toString()}`,
        { signal, authGeneration },
      );
      return res.data;
    },
    enabled: enabled && Boolean(taskId),
    staleTime: 30_000,
    retry: false,
  });
}

export async function cancelResearchTask(
  target: ResearchTaskScopeTarget,
  taskId: string,
  authGeneration: number,
): Promise<ResearchTaskEnvelope> {
  const res = await apiRequest<ResearchTaskEnvelope>(
    `${researchTasksBasePath(target)}/${taskId}/cancel`,
    { method: "POST", authGeneration },
  );
  return res.data;
}

export async function retryResearchTask(
  target: ResearchTaskScopeTarget,
  taskId: string,
  authGeneration: number,
): Promise<ResearchTaskEnvelope> {
  const res = await apiRequest<ResearchTaskEnvelope>(
    `${researchTasksBasePath(target)}/${taskId}/retry`,
    { method: "POST", authGeneration },
  );
  return res.data;
}

/**
 * R6.2 streaming pain-evidence pack download (`markdown` or `json`).
 * Preserves browser cookie auth, extracts server Content-Disposition filename,
 * and surfaces exact 401/403/409/410/422 errors via ApiError.
 */
export async function downloadResearchEvidenceExport(
  target: ResearchTaskScopeTarget,
  taskId: string,
  format: ResearchEvidenceExportFormat,
): Promise<{ filename: string; bytes: number }> {
  const basePath = researchTasksBasePath(target);
  const url = `/api/v1${basePath}/${taskId}/export?format=${encodeURIComponent(format)}`;
  const response = await fetch(url, {
    method: "GET",
    credentials: "include",
    headers: {
      Accept: format === "markdown" ? "text/markdown, text/plain" : "application/json",
    },
  });

  if (!response.ok) {
    let message = `导出失败 (${response.status})`;
    let code = `http_${response.status}`;
    let requestId: string | null = response.headers.get("x-request-id");
    try {
      const payload = (await response.json()) as {
        error?: { code?: string; message?: string; requestId?: string };
      };
      if (payload.error?.message) message = payload.error.message;
      if (payload.error?.code) code = payload.error.code;
      if (payload.error?.requestId) requestId = payload.error.requestId;
    } catch {
      // keep default HTTP status message
    }
    throw new ApiError({ status: response.status, code, message, requestId });
  }

  const disposition = response.headers.get("content-disposition") ?? "";
  const match = disposition.match(/filename="([^"]+)"/i);
  const ext = format === "markdown" ? "md" : "json";
  const filename = match?.[1] ?? `pain-evidence-${taskId}.${ext}`;
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
  return { filename, bytes: blob.size };
}
