import { apiRequest } from "@/api/client";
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

export async function allResearchJobs(authGeneration: number, signal: AbortSignal) {
  const groups = new Map<string, Job>();
  let offset: number | undefined = 0;
  while (offset !== undefined) {
    const page = await jobPage(authGeneration, signal, {
      mine: true, groupResearch: true, purpose: "research",
    }, offset);
    for (const job of page.jobs) {
      const key = job.researchId ?? job.id;
      if (!groups.has(key)) groups.set(key, job);
    }
    offset = nextHistoryPage(page);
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
