import { InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Actor } from "@/api/contracts";
import { batchExploreLink, publicationWindow, type Job } from "./collectionModel";
import {
  batchPage, historyAccessDenied, jobPage, nextHistoryPage,
  researchHistoryOptions, researchHistoryRows, resolveBatchHistory,
} from "./researchHistory";

afterEach(() => vi.unstubAllGlobals());

const user: Actor = {
  userId: "viewer", email: "viewer@example.test", role: "viewer", clientKind: "browser",
  sessionId: "session", scopes: ["read"], allowedSourceIds: null,
};

it("loads one page on entry, retains it after a bounded retry and resumes at the failed offset", async () => {
  const offsets: number[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const params = new URL(url, "https://fixture.test").searchParams;
    expect(Object.fromEntries(params)).toMatchObject({ mine: "true", groupResearch: "true", purpose: "research", limit: "20" });
    const offset = Number(params.get("offset"));
    offsets.push(offset);
    if (offset && offsets.length < 4) return Response.json({}, { status: 503 });
    const jobs = Array.from({ length: offset ? 2 : 20 }, (_, i) => ({
      id: `${offset}-${i}`, researchId: String(offset ? 19 + i : i),
    }));
    return Response.json({ jobs, nextOffset: offset ? null : 20 });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  const observer = new InfiniteQueryObserver(client, researchHistoryOptions(0, user));
  await observer.refetch();
  expect(offsets).toEqual([0]);
  const failed = await observer.fetchNextPage();
  expect(failed.isFetchNextPageError).toBe(true);
  expect(offsets).toEqual([0, 20, 20]);
  const pinned = { id: "selected", researchId: "20" } as Job;
  const rows = researchHistoryRows(failed.data!.pages, pinned);
  expect(rows).toHaveLength(21);
  expect(rows[0]).toBe(pinned);
  const result = await observer.fetchNextPage();
  expect(offsets).toEqual([0, 20, 20, 20]);
  expect(result.hasNextPage).toBe(false);
  const jobs = researchHistoryRows(result.data!.pages, pinned);
  expect(jobs).toHaveLength(21);
  expect(jobs.at(-1)).toBe(pinned);
  client.clear();
});

it.each([401, 403])("stops reading cached pages on %i and isolates changed source grants", async (status) => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ jobs: [{ id: "private" }], nextOffset: 20 }))
    .mockImplementation(async () => Response.json({}, { status }));
  vi.stubGlobal("fetch", fetch);
  const client = new QueryClient();
  const observer = new InfiniteQueryObserver(client, researchHistoryOptions(0, user));
  await observer.refetch();
  const denied = await observer.fetchNextPage();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(historyAccessDenied(denied.error)).toBe(true);
  expect(denied.isEnabled).toBe(false);
  observer.setOptions(researchHistoryOptions(0, { ...user, allowedSourceIds: [] }));
  expect(observer.getCurrentResult().data).toBeUndefined();
  client.clear();
});

it("follows nextOffset for all research runs and batches, independently of the 50-run preview", async () => {
  const researchId = "a".repeat(64);
  const signal = new AbortController().signal;
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const { pathname, searchParams } = new URL(url, "https://fixture.test");
    const offset = Number(searchParams.get("offset"));
    requests.push(`${pathname}:${searchParams.get("researchId")}:${offset}`);
    const key = pathname.endsWith("batches") ? "batches" : "jobs";
    return Response.json({ [key]: [{ id: String(offset) }], nextOffset: offset === 0 ? 100 : null });
  });
  for (const read of [jobPage, batchPage]) {
    const first = await read(0, signal, { researchId, mine: true }, 0);
    const second = await read(0, signal, { researchId, mine: true }, nextHistoryPage(first)!);
    expect(nextHistoryPage(second)).toBeUndefined();
  }
  expect(requests).toEqual(["source-jobs/recent", "batches"].flatMap((path) =>
    [0, 100].map((offset) => `/api/v1/${path}:${researchId}:${offset}`)));
});

it("resolves old batch links across pages and carries inclusive publication bounds into new links", async () => {
  const publishedFrom = "2022-01-01T00:00:00.000Z";
  const publishedTo = "2026-12-31T23:59:59.999Z";
  vi.stubGlobal("fetch", async (url: string) => {
    const old = new URL(url, "https://fixture.test").searchParams.get("offset") === "100";
    return Response.json({ batches: [old
      ? { id: "old", publishedFrom, publishedTo: publishedFrom }
      : { id: "new", publishedFrom: publishedTo, publishedTo }], nextOffset: old ? null : 100 });
  });
  const batches = await resolveBatchHistory(["old", "new"], 0, new AbortController().signal);
  const range = { from: publishedFrom, to: "2027-01-01T00:00:00.000Z" };
  expect(publicationWindow(batches)).toEqual(range);
  const link = new URL(batchExploreLink(batches), "https://fixture.test");
  expect(Object.fromEntries(link.searchParams)).toEqual({ batchIds: "new,old", ...range });
});
