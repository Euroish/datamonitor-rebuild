import { expect, it } from "vitest";
import { groupResearch, sumRows, dailyCounts, discoveryScope, livePlan, liveScope } from "./discoveryScope";

it("quotes upstream searches and scopes results to the paid batch even for related terms", () => {
  const now = Date.parse("2026-12-17T10:00:00Z");
  const plan = livePlan("graph databases","reddit",7,1000,true,now);
  expect(plan).toMatchObject({targetType:"search",targetValue:"graph databases",includeComments:true});
  expect(livePlan("r/books","reddit",7,1000,false,now).targetType).toBe("community");
  expect(livePlan("books","x",7,100,true,now)).not.toHaveProperty("includeComments");
  const scope = liveScope("batch",plan.from!,plan.to!,"post","2026-12-17");
  expect(scope.filters).toMatchObject({batchIds:"batch",query:undefined});
  expect(scope.report).toMatchObject({batchIds:["batch"],window:{from:"2026-12-17T00:00:00.000Z",to:plan.to}});
});

it("keeps the community, kind and partial last UTC day aligned across evidence and reports", () => {
  const params = new URLSearchParams({ q: "https://www.reddit.com/r/ClaudeAI/", kind: "comment", day: "2026-12-17" });
  const scope = discoveryScope(params, Date.parse("2026-12-17T03:30:00Z"));
  expect(scope.filters).toMatchObject({ community: "claudeai", kind: "comment", platform: "reddit", query: undefined });
  expect(scope.evidence).toEqual({ from: "2026-12-17T00:00:00.000Z", to: "2026-12-17T03:30:00.000Z" });
  expect(scope.report).toMatchObject({ communities: ["claudeai"], filters: { kinds: ["comment"] }, window: scope.evidence });
});

it("uses all matching community posts across sources and preserves the separate batch view", () => {
  const scope = liveScope("batch","2026-12-01T12:00:00Z","2026-12-08T12:00:00Z","comment","","books");
  expect(scope.filters).toMatchObject({community:"books",kind:"post",platform:"reddit"});
  expect(scope.filters.batchIds).toBeUndefined();
  expect(scope.report.batchIds).toBeUndefined();
  expect(scope.report.communities).toEqual(["books"]);
  expect(scope.report.filters.kinds).toEqual(["post"]);
});

it("keeps early days of a year-long batch selectable and merges the split UTC date", () => {
  const scope = liveScope("old","2025-12-17T14:00:00Z","2026-12-17T14:00:00Z","","2025-12-17");
  expect(scope.evidence.to).toBe("2025-12-18T00:00:00.000Z");
  expect(sumRows([{key:"2026-09-18",count:6},{key:"2026-09-18",count:17}]))
    .toEqual([{key:"2026-09-18",count:23}]);
});

it("preserves dates without matches between observed days and excludes midnight at the right edge", () => {
  const counts = dailyCounts({ from: "2026-12-10T12:00:00Z", to: "2026-12-13T00:00:00Z" }, [
    { bucket: "2026-12-10T00:00:00Z", count: 2 },
    { bucket: "2026-12-12T00:00:00Z", count: 5 },
  ]);
  expect(counts.map(x => x.value)).toEqual([2, 0, 5]);
});

it("combines keyword evidence across providers without grouping unrelated targets",()=>{
  const groups = groupResearch([{id:"a",researchKeyword:" Camera "},{id:"b"},{id:"c",researchKeyword:"camera"},{id:"d"}]);
  expect(groups.map(group=>group.map(j=>j.id))).toEqual([["a","c"],["b"],["d"]]);
  const scope=liveScope(["a","c"],"2026-12-01T00:00:00Z","2026-12-08T00:00:00Z","","");
  expect(scope.report.batchIds).toEqual(["a","c"]);
  expect(scope.filters.batchIds).toEqual(scope.report.batchIds);
});
