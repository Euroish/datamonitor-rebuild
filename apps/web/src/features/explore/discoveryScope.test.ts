import { expect, it } from "vitest";
import {
  cleanResearchLabel,
  dailyCounts,
  discoveryScope,
  groupResearch,
  livePlan,
  historyScope,
  historyWindow,
  normalizeResearchKey,
  sumRows,
} from "./discoveryScope";

it("quotes upstream searches without hardcoded queryHints and scopes results to the paid batch", () => {
  const now = Date.parse("2026-12-17T10:00:00Z");
  const plan = livePlan("graph databases", "reddit", 7, 1000, true, now);
  expect(plan).toMatchObject({
    targetType: "search",
    targetValue: "graph databases",
    includeComments: true,
  });
  expect(plan.queryHints).toBeUndefined();
  expect(livePlan("r/books", "reddit", 7, 1000, false, now)).not.toHaveProperty("queryHints");
  expect(livePlan("r/books", "reddit", 7, 1000, false, now).targetType).toBe("community");
  expect(livePlan("books", "x", 7, 100, true, now)).not.toHaveProperty("includeComments");
  const scope = historyScope({ batchIds: ["batch"] }, { from: plan.from!, to: plan.to! },
    new URLSearchParams({ kind: "post", day: "2026-12-17" }));
  expect(scope.filters).toMatchObject({ batchIds: ["batch"], query: undefined });
  expect(scope.report).toMatchObject({
    batchIds: ["batch"],
    window: { from: "2026-12-17T00:00:00.000Z", to: plan.to },
  });
});

it("defaults discovery window to 30 days and respects explicit 7/30/90 day params", () => {
  const now = Date.parse("2026-12-17T03:30:00Z");
  const defaultScope = discoveryScope(new URLSearchParams({ q: "ecoflow" }), now);
  expect(defaultScope.days).toBe(30);
  expect(discoveryScope(new URLSearchParams({ q: "ecoflow", days: "7" }), now).days).toBe(7);
  expect(discoveryScope(new URLSearchParams({ q: "ecoflow", days: "90" }), now).days).toBe(90);
});

it("keeps the community, kind and partial last UTC day aligned across evidence and reports", () => {
  const params = new URLSearchParams({
    q: "https://www.reddit.com/r/ClaudeAI/",
    kind: "comment",
    day: "2026-12-17",
  });
  const scope = discoveryScope(params, Date.parse("2026-12-17T03:30:00Z"));
  expect(scope.days).toBe(30);
  expect(scope.filters).toMatchObject({
    community: "claudeai",
    kind: "comment",
    platform: "reddit",
    query: undefined,
  });
  expect(scope.evidence).toEqual({
    from: "2026-12-17T00:00:00.000Z",
    to: "2026-12-17T03:30:00.000Z",
  });
  expect(scope.report).toMatchObject({
    communities: ["claudeai"],
    filters: { kinds: ["comment"] },
    window: scope.evidence,
  });
});

it("uses the complete research membership and platform filter for both facets and analytics", () => {
  const window = { from: "2024-12-01T12:00:00.000Z", to: "2026-12-08T12:00:00.000Z" };
  const params = new URLSearchParams({ channel: "reddit", kind: "comment", q: "ignored" });
  const scope = historyScope({ researchId: "group" }, window, params);
  expect(scope.filters).toMatchObject({ researchId: "group", kind: "comment", platform: "reddit", query: undefined });
  expect(scope.report).toMatchObject({ researchId: "group", platforms: ["reddit"], window, filters: { kinds: ["comment"] } });
  expect(scope.filters).not.toHaveProperty("batchIds");
  expect(scope.report).not.toHaveProperty("batchIds");
  const now = Date.parse("2027-02-10T00:00:00Z");
  expect(historyWindow(params, window, now)).toEqual(window);
  expect(historyWindow(new URLSearchParams({ days: "7" }), window, now)?.from).toBe("2027-02-03T00:00:00.000Z");
  expect(historyWindow(new URLSearchParams({ from: "2026-01-01", to: "2026-01-10" }), window, now)).toEqual({
    from: "2026-01-01T00:00:00.000Z", to: "2026-01-10T00:00:00.000Z",
  });
});

it("preserves the separate all-posts inventory view for a standalone community", () => {
  const scope = historyScope({ community: "books" },
    { from: "2026-12-01T12:00:00Z", to: "2026-12-08T12:00:00Z" }, new URLSearchParams({ kind: "comment" }));
  expect(scope.filters).toMatchObject({ community: "books", kind: "post", platform: "reddit" });
  expect(scope.filters).not.toHaveProperty("batchIds");
  expect(scope.report).not.toHaveProperty("batchIds");
  expect(scope.report.communities).toEqual(["books"]);
  expect(scope.report.filters.kinds).toEqual(["post"]);
});

it("keeps early days of a year-long batch selectable and merges the split UTC date", () => {
  const scope = historyScope({ batchIds: ["old"] },
    { from: "2025-12-17T14:00:00Z", to: "2026-12-17T14:00:00Z" }, new URLSearchParams({ day: "2025-12-17" }));
  expect(scope.evidence.to).toBe("2025-12-18T00:00:00.000Z");
  expect(
    sumRows([
      { key: "2026-09-18", count: 6 },
      { key: "2026-09-18", count: 17 },
    ]),
  ).toEqual([{ key: "2026-09-18", count: 23 }]);
});

it("preserves dates without matches between observed days and excludes midnight at the right edge", () => {
  const counts = dailyCounts({ from: "2026-12-10T12:00:00Z", to: "2026-12-13T00:00:00Z" }, [
    { bucket: "2026-12-10T00:00:00Z", count: 2 },
    { bucket: "2026-12-12T00:00:00Z", count: 5 },
  ]);
  expect(counts.map((x) => x.value)).toEqual([2, 0, 5]);
});

it("cleans provider prefixes and normalizes research keys across search, community, and researchId", () => {
  expect(cleanResearchLabel("KW Reddit: ecoflow")).toBe("ecoflow");
  expect(cleanResearchLabel("KW X:   ecoflow  delta ")).toBe("ecoflow delta");
  expect(cleanResearchLabel("Twitter: EcoFlow")).toBe("EcoFlow");
  expect(cleanResearchLabel("Subreddit: r/Books")).toBe("r/Books");
  expect(cleanResearchLabel("Reddit · r/EcoFlow")).toBe("r/EcoFlow");

  expect(
    normalizeResearchKey({ id: "j1", researchId: "abc123", sourceLabel: "KW Reddit: ecoflow" }),
  ).toBe("rid:abc123");
  expect(normalizeResearchKey({ id: "j2", sourceLabel: "Reddit · r/EcoFlow" })).toBe(
    "community:ecoflow",
  );
  expect(normalizeResearchKey({ id: "j3", sourceLabel: "KW X: EcoFlow" })).toBe("search:ecoflow");
  expect(normalizeResearchKey({ id: "j4" })).toBe("job:j4");
});

it("combines multi-run and scheduled keyword evidence across providers without grouping unrelated targets", () => {
  const groups = groupResearch([
    { id: "a", researchKeyword: " Camera " },
    { id: "b" },
    { id: "c", researchKeyword: "camera" },
    { id: "d" },
    { id: "e", sourceLabel: "KW Reddit: EcoFlow" },
    { id: "f", sourceLabel: "KW X: ecoflow" },
    { id: "g", researchId: "rid-1", sourceLabel: "Reddit · r/ecoflow" },
    { id: "h", researchId: "rid-1", sourceLabel: "Subreddit: r/ecoflow" },
    { id: "i", researchId: null, sourceLabel: "KW Reddit: EcoFlow" },
  ]);
  expect(groups.map((group) => group.map((j) => j.id))).toEqual([
    ["a", "c"],
    ["b"],
    ["d"],
    ["e", "f"],
    ["g", "h"],
    ["i"],
  ]);
  const scope = historyScope({ batchIds: ["a", "c"] },
    { from: "2026-12-01T00:00:00Z", to: "2026-12-08T00:00:00Z" }, new URLSearchParams());
  expect(scope.report).toMatchObject({ batchIds: ["a", "c"] });
  expect(scope.filters).toMatchObject({ batchIds: ["a", "c"] });
});
