import { infiniteQueryOptions } from "@tanstack/react-query";
import { ApiError, apiRequest, StaleGenerationError } from "@/api/client";
import type { Actor } from "@/api/contracts";
import type { Batch, Job } from "./collectionModel";

const limit = 100;

type Page = { nextOffset: number | null };
type Filters = { mine: boolean; jobId?: string; researchId?: string };

export function nextHistoryPage(page: Page) {
  return page.nextOffset ?? undefined;
}

export async function jobPage(
  authGeneration: number,
  signal: AbortSignal,
  filters: Filters & { groupResearch?: boolean; purpose?: "research" },
  offset: number,
  pageSize = limit,
) {
  return (await apiRequest<Page & { jobs: Job[] }>("/source-jobs/recent", {
    authGeneration, signal, query: { ...filters, limit: pageSize, offset },
  })).data;
}

export function historyAccessKey(user: Actor | null) {
  return [user?.sessionId, user?.role, user?.scopes, user?.allowedSourceIds];
}

export function historyAccessDenied(error: unknown) {
  return error instanceof StaleGenerationError || (error instanceof ApiError && (error.isAuthError || error.isForbidden));
}

export function retryHistoryRead(failures: number, error: Error) {
  return failures < 1 && (error instanceof TypeError || (error instanceof ApiError && error.isTransient));
}

export function researchHistoryOptions(authGeneration: number, user: Actor | null) {
  return infiniteQueryOptions({
    queryKey: ["live-jobs", authGeneration, historyAccessKey(user), "grouped-research"],
    staleTime: 60_000,
    retry: retryHistoryRead,
    initialPageParam: 0,
    queryFn: ({ signal, pageParam }) => jobPage(authGeneration, signal, {
      mine: true, groupResearch: true, purpose: "research",
    }, pageParam, 20),
    getNextPageParam: (page) => nextHistoryPage(page),
    enabled: (q) => Boolean(user) && !historyAccessDenied(q.state.error),
  });
}

export function researchHistoryRows(pages: { jobs: Job[] }[], aggregate?: Job) {
  const groups = new Map<string, Job>();
  for (const page of pages) {
    for (const job of page.jobs) {
      const key = job.researchId ?? job.id;
      if (!groups.has(key)) groups.set(key, job);
    }
  }
  // A deep link can address a group outside the pages loaded so far.
  if (aggregate) {
    const key = aggregate.researchId ?? aggregate.id;
    if (!groups.has(key)) return [aggregate, ...groups.values()];
    groups.set(key, aggregate);
  }
  return [...groups.values()];
}

export async function batchPage(
  authGeneration: number,
  signal: AbortSignal,
  filters: Filters & { sourceId?: string },
  offset: number,
) {
  return (await apiRequest<Page & { batches: Batch[] }>("/batches", {
    authGeneration, signal, query: { ...filters, limit, offset },
  })).data;
}

// Older shared links have IDs only. Never infer their publication window from today's date.
export async function resolveBatchHistory(ids: string[], authGeneration: number, signal: AbortSignal, jobId?: string) {
  const missing = new Set(ids);
  const found: Batch[] = [];
  let offset: number | undefined = 0;
  while (missing.size && offset !== undefined) {
    const page = await batchPage(authGeneration, signal, { mine: false, jobId }, offset);
    for (const batch of page.batches) {
      if (missing.delete(batch.id)) found.push(batch);
    }
    offset = nextHistoryPage(page);
  }
  if (missing.size) throw new Error("部分批次不存在或不可见");
  return found;
}
