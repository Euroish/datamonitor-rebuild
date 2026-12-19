import { createHash } from "node:crypto";
import type { Scope, QueryExpression } from "../../packages/contracts/src/analytics-scope";
import { canonical } from "./canonical";
import { fail } from "./errors";

export const BASELINE30 = "askhistorians books buyitforlife cooking diy economics education environment fitness frugal futurology gaming gardening health homeimprovement jobs movies music nutrition parenting personalfinance relationships science smallbusiness soccer space sports technology travel worldnews".split(" ");
export const REDDIT_FOUNDED_AT='2005-06-23T00:00:00.000Z';
const sorted = (values: string[]) => [...new Set(values)].sort();
export function normalizeScope(input: Scope, principal: string, snapshotAt = new Date(), execution: 'instant'|'async_all' = 'instant') {
  let leaves = 0;
  const expression = (node: QueryExpression, depth = 1): QueryExpression => {
    if (depth > 8) fail(422, "Query expression exceeds 8 levels");
    if (node.op === "not") return { op: "not", arg: expression(node.arg, depth + 1) };
    if ("args" in node) {
      return { op: node.op, args: node.args.map(n => expression(n, depth + 1)).sort((a, b) => canonical(a).localeCompare(canonical(b))) };
    }
    if (++leaves > 64) fail(422, "Query expression exceeds 64 leaves");
    const value = node.value.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
    if (!value || /[\u0000-\u001f]/u.test(node.value)) fail(422, "Invalid query expression term");
    return { op: node.op, value, ...(node.fields ? { fields: sorted(node.fields) as ("title" | "body")[] } : {}) };
  };
  const scope: Scope = { ...input, filters: input.filters ? { ...input.filters } : undefined };
  for (const key of ["sourceIds", "batchIds", "monitorIds", "platforms"] as const) {
    if (input[key]) (scope as Record<string, unknown>)[key] = sorted(input[key]);
  }
  if (input.communities) scope.communities = sorted(input.communities.map(c => c.trim().replace(/^r\//i, "").toLowerCase()));
  if (scope.filters) {
    for (const key of ["kinds", "languages", "domains", "sentiment", "intents"] as const) {
      const values = scope.filters[key];
      if (values) (scope.filters as Record<string, unknown>)[key] = sorted(values.map(v => v.toLowerCase()));
    }
    if (scope.filters.excludeContentIds) {
      scope.filters.excludeContentIds = sorted(scope.filters.excludeContentIds);
    }
    if (scope.filters.excludeThreadRoots) {
      scope.filters.excludeThreadRoots = sorted(scope.filters.excludeThreadRoots.map(v => v.trim()).filter(Boolean));
    }
    if (scope.filters.excludeAuthors) {
      scope.filters.excludeAuthors = sorted(
        scope.filters.excludeAuthors.map(v => v.trim().replace(/^(?:@|u\/)/i, "").toLowerCase()).filter(Boolean),
      );
    }
  }
  if (input.authors) scope.authors = input.authors.map(author => {
    if (!author.id && !author.handle) fail(422, "Author requires id or handle");
    return { ...author, ...(author.handle ? { handle: author.handle.replace(/^(?:@|u\/)/i, "").toLowerCase() } : {}) };
  }).sort((a, b) => canonical(a).localeCompare(canonical(b)));
  if (input.query) scope.query = expression(input.query);
  const to = "preset" in input.window ? snapshotAt : new Date(input.window.to);
  const from = "preset" in input.window ? new Date(to.getTime() - Number(input.window.preset.slice(0, -1)) * 86_400_000) : new Date(input.window.from);
  const span = to.getTime() - from.getTime();
  if (!Number.isFinite(span) || span <= 0) fail(422,'Scope window must be positive');
  if(execution==='instant' && span>90*86_400_000)fail(422,'Instant and sampled scope windows are at most 90 days');
  if(span>90*86_400_000) {
    if(!(input.batchIds?.length||input.sourceIds?.length||input.monitorIds?.length||input.projectId||input.communities?.length))
      fail(422,'Long all-coverage windows require an explicit batch, source, monitor, project or community scope');
    if(from.getTime()<Date.parse(REDDIT_FOUNDED_AT))fail(422,'Long all-coverage windows start on or after 2005-06-23');
  }
  if (!("preset" in input.window)) scope.window = { from: from.toISOString(), to: to.toISOString() };
  return {
    scope,
    scopeKey: createHash("sha256").update(canonical([principal, scope])).digest("hex"),
    snapshotAt: snapshotAt.toISOString(),
    resolvedWindow: { from: from.toISOString(), to: to.toISOString(), timezone: "UTC" as const, timeBasis: scope.timeBasis },
  };
}
