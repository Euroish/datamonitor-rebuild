import { afterEach, expect, it, vi } from "vitest";
import { batchExploreLink, publicationWindow } from "./collectionModel";
import { allResearchJobs, batchPage, jobPage, nextHistoryPage, resolveBatchHistory } from "./researchHistory";

afterEach(() => vi.unstubAllGlobals());

it("loads all personal research groups past 12 and 100, deduplicating overlapping pages", async () => {
  vi.stubGlobal("fetch", async (url: string) => {
    const params = new URL(url, "https://fixture.test").searchParams;
    expect(Object.fromEntries(params)).toMatchObject({ mine: "true", groupResearch: "true", purpose: "research" });
    const offset = Number(params.get("offset"));
    const jobs = Array.from({ length: offset ? 2 : 100 }, (_, i) => ({
      id: `${offset}-${i}`, researchId: String(offset ? 99 + i : i),
    }));
    return Response.json({ jobs, nextOffset: offset ? null : 100 });
  });
  const jobs = await allResearchJobs(0, new AbortController().signal);
  expect(jobs).toHaveLength(101);
  expect(jobs.at(-1)?.researchId).toBe("100");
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
