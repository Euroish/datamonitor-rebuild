import { expect, it } from "vitest";
import { dailyCounts, discoveryScope } from "./discoveryScope";

it("keeps the community, kind and partial last UTC day aligned across evidence and reports", () => {
  const params = new URLSearchParams({ q: "https://www.reddit.com/r/ClaudeAI/", kind: "comment", day: "2026-12-17" });
  const scope = discoveryScope(params, Date.parse("2026-12-17T03:30:00Z"));
  expect(scope.filters).toMatchObject({ community: "claudeai", kind: "comment", platform: "reddit", query: undefined });
  expect(scope.evidence).toEqual({ from: "2026-12-17T00:00:00.000Z", to: "2026-12-17T03:30:00.000Z" });
  expect(scope.report).toMatchObject({ communities: ["claudeai"], filters: { kinds: ["comment"] }, window: scope.evidence });
});

it("preserves dates without matches between observed days and excludes midnight at the right edge", () => {
  const counts = dailyCounts({ from: "2026-12-10T12:00:00Z", to: "2026-12-13T00:00:00Z" }, [
    { bucket: "2026-12-10T00:00:00Z", count: 2 },
    { bucket: "2026-12-12T00:00:00Z", count: 5 },
  ]);
  expect(counts.map(x => x.value)).toEqual([2, 0, 5]);
});
