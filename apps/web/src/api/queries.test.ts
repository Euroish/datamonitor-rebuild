import { InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "./client";
import type { FeedStreamResponseDto } from "./contracts";
import { feedStreamQueryOptions } from "./queries";

vi.mock("./client", () => ({ apiRequest: vi.fn() }));
const request = vi.mocked(apiRequest);
afterEach(() => request.mockReset());

describe("bounded feed rounds", () => {
  it("keeps all exclusions through 20→36→120, then stops", async () => {
    const urls: URL[] = [];
    let offset = 0;
    request.mockImplementation(async (path) => {
      const url = new URL(String(path), "https://fixture.test"); urls.push(url);
      const count = Number(url.searchParams.get("limit"));
      const items = Array.from({ length: count }, () => ({ id: `item-${offset++}` }));
      return { kind: "ok", status: 200, data: { items }, requestId: "fixture" } as Awaited<ReturnType<typeof apiRequest>>;
    });
    const client = new QueryClient();
    const observer = new InfiniteQueryObserver(client, feedStreamQueryOptions("hot", 1, "social"));
    await observer.refetch();
    while (observer.getCurrentResult().hasNextPage) await observer.fetchNextPage({ cancelRefetch: false });
    expect(offset).toBe(120);
    expect(urls.map(url => url.searchParams.get("limit"))).toEqual(["20", "16", "16", "16", "16", "16", "16", "4"]);
    for (const [index, url] of urls.entries()) {
      const excluded = url.searchParams.get("excludeIds")?.split(",") ?? [];
      expect(excluded.length).toBe(index ? 20 + (index - 1) * 16 : 0);
      expect(excluded).toEqual(Array.from({ length: excluded.length }, (_, i) => `item-${i}`));
      expect(url.searchParams.get("includeNews")).toBe("false");
      expect(url.searchParams.get("channelScope")).toBe("social");
    }
    client.clear();
  });

  it("short pages continue; an empty page or no new IDs ends only this round", () => {
    const options = feedStreamQueryOptions("foryou", 1);
    type Page = FeedStreamResponseDto;
    const page = { items: [{ id: "a" }] } as Page;
    const next = options.getNextPageParam!;
    expect(next(page, [page], [], [[]])).toEqual(["a"]);
    expect(next({ items: [] } as unknown as Page, [page], ["a"], [[], ["a"]])).toBeUndefined();
    expect(next(page, [page, page], ["a"], [[], ["a"]])).toBeUndefined();
    expect(feedStreamQueryOptions("following", 1, "info").queryKey)
      .not.toEqual(feedStreamQueryOptions("following", 2, "social").queryKey);
  });
});
