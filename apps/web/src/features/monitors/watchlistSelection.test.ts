import { describe, expect, it } from "vitest";
import type { IntelMonitorDto } from "@/api/contracts";
import { parseComparisonGroups } from "@/features/explore/discoveryScope";
import { resolveSelectedMonitorId } from "./MonitorWatchlistOverview";

function makeMonitor(
  id: string,
  subreddits?: string[],
  insertedPosts = 0,
): IntelMonitorDto {
  return {
    id,
    kind: "community_bundle",
    name: `Monitor ${id}`,
    config: { platforms: ["reddit"], subreddits },
    scheduleIntervalHours: 8,
    dailyItemBudget: null,
    enabled: true,
    revision: 1,
    sourceCount: 1,
    targetCount: 1,
    lastSuccessAt: "2026-12-18T00:00:00.000Z",
    unreadDelta: {
      insertedPosts,
      revisedItems: 0,
      deltaPct: insertedPosts > 0 ? 25 : 0,
      sparkline: [1, 2, 3],
    },
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-18T00:00:00.000Z",
  };
}

describe("resolveSelectedMonitorId & parseComparisonGroups", () => {
  const list = [
    makeMonitor("m1", ["gadgets"], 0),
    makeMonitor("m2", ["books"], 12),
  ];

  it("prioritizes explicit ?m=all to show Watchlist Overview instead of forcing monitors[0]", () => {
    expect(resolveSelectedMonitorId(list, new URLSearchParams("m=all"), "m1")).toBeNull();
  });

  it("matches ?community=, saved session ID, then first monitor with unreadDelta > 0, else null", () => {
    expect(resolveSelectedMonitorId(list, new URLSearchParams("community=Books"), null)).toBe("m2");
    expect(resolveSelectedMonitorId(list, new URLSearchParams(), "m1")).toBe("m1");
    expect(resolveSelectedMonitorId(list, new URLSearchParams(), null)).toBe("m2");
    const allRead = [makeMonitor("m1", ["gadgets"], 0), makeMonitor("m2", ["books"], 0)];
    expect(resolveSelectedMonitorId(allRead, new URLSearchParams(), null)).toBeNull();
  });

  it("parses A vs B comparison queries into structured comparison groups", () => {
    expect(parseComparisonGroups("Astra vs Opus")).toEqual([
      { id: "g0", label: "Astra", aliases: ["astra"] },
      { id: "g1", label: "Opus", aliases: ["opus"] },
    ]);
    expect(parseComparisonGroups("water bottle")).toBeUndefined();
  });
});
