import type { Pool, PoolClient } from "pg";
import type { CollectionQuote, ResearchPlanPreviewRequest } from "../../../packages/contracts/src/collection";
import { kaixCollectionBudget } from "../../../packages/contracts/src/collection-budget";
import { canonical } from "../../shared/canonical";
import { getGlobalSocialBudget, socialResourcesReservedToday } from "./automatic-hydration";
import type { SpendWindow } from "./purchase-budget";

export type SignQuote = (value: string) => string;

export function quoteId(sign: SignQuote, userId: string, sourceId: string, revision: number,
  request: Pick<ResearchPlanPreviewRequest, "from" | "to" | "limit" | "queryHints" | "includeComments" | "maxCommentPosts" | "maxCommentsPerPost">,
  maximum: string, starts: number, expiry: number, tariff: Pick<SpendWindow, "fixed" | "resource" | "unit">, actorCap?: string) {
  const { from, to, limit, queryHints, includeComments, maxCommentPosts, maxCommentsPerPost } = request;
  return `${expiry}.${sign(canonical({ userId, sourceId, revision, from, to, limit, queryHints, includeComments,
    maxCommentPosts, maxCommentsPerPost, maximum, starts, expiry, fixed: tariff.fixed, resource: tariff.resource, unit: tariff.unit, actorCap }))}`;
}

export async function kaixCapacity(db: Pool | PoolClient) {
  const { rows: [channel] } = await db.query<{ requests: number | null; resources: number | null }>(
    `WITH clock AS (SELECT (now() AT TIME ZONE 'UTC')::date AS today)
     SELECT LEAST(b.daily_requests-u.dr,b.monthly_requests-u.mr)::float8 AS requests,
       LEAST(b.daily_resources-u.ds,b.monthly_resources-u.ms)::float8 AS resources
     FROM source_provider_budget b CROSS JOIN clock CROSS JOIN LATERAL (
       SELECT COALESCE(sum(requests) FILTER (WHERE day=today),0) AS dr, COALESCE(sum(requests),0) AS mr,
         COALESCE(sum(resources_reserved) FILTER (WHERE day=today),0) AS ds, COALESCE(sum(resources_reserved),0) AS ms
       FROM source_provider_usage WHERE provider=b.provider AND day BETWEEN date_trunc('month',today)::date AND today
     ) u WHERE b.provider='kaix'`);
  const { dailySocialItemCeiling } = await getGlobalSocialBudget(db);
  const social = dailySocialItemCeiling === null ? null : dailySocialItemCeiling - await socialResourcesReservedToday(db);
  const resources = social === null ? channel.resources : Math.min(channel.resources ?? Infinity, social);
  return { requests: channel.requests === null ? null : Math.max(0,channel.requests),
    resources: resources === null ? null : Math.max(0,resources) };
}

// Monetary amounts use the same six decimal places as the billing tables.
function micros(value: string) {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, "0"));
}

export function affordableSelections(target: string, body: ResearchPlanPreviewRequest, spend: SpendWindow,
  capacity: Awaited<ReturnType<typeof kaixCapacity>>, personal: number | null, postCap: number, depthCap: number,
  targetMeta?: { pinnedSort?: boolean; hasCommunityQuery?: boolean }) {
  const alternatives: CollectionQuote["alternatives"] = [];
  const depth = Math.min(body.maxCommentsPerPost ?? 15, depthCap);
  function fit(threads: boolean, upper: number) {
    let low = 1, best: (typeof alternatives)[number] | undefined;
    while (low <= upper) {
      const n = Math.floor((low + upper) / 2);
      const selection = threads ? { limit: body.limit, includeComments: true, maxCommentPosts: n, maxCommentsPerPost: depth }
        : { limit: n, includeComments: false };
      const { requests, systemResources, personalResources } = kaixCollectionBudget(target, selection.limit, {
        from: body.from, to: body.to, queryHints: body.queryHints, ...targetMeta, ...selection,
      });
      const cost = micros(spend.fixed) * BigInt(requests) + micros(spend.resource) * BigInt(systemResources);
      if (requests > (capacity.requests ?? Infinity) || systemResources > (capacity.resources ?? Infinity) ||
          personalResources > (personal ?? Infinity) || cost > micros(spend.accountRemaining)) {
        upper = n - 1;
      } else {
        best = { ...selection, requests, personalResources, unit: spend.unit,
          maximum: `${cost / 1000000n}.${String(cost % 1000000n).padStart(6, "0")}` };
        low = n + 1;
      }
    }
    if (best) alternatives.push(best);
  }
  if (body.includeComments && body.limit <= postCap && depth > 0) fit(true, Math.min(body.limit, body.maxCommentPosts ?? 50));
  fit(false, Math.min(postCap, body.limit));
  return alternatives;
}
