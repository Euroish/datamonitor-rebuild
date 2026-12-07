import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { Scope } from "../../../packages/contracts/src/analytics-scope";
import type { Filter } from "../../../packages/contracts/src/content";
import { BASELINE30, normalizeScope } from "../../shared/analytics-scope";
import { fail } from "../../shared/errors";
import { compileContentFilter, contentSourceTables, contentTables, type BatchMembership } from "./search";

export type AnalyticsScopeAccess = {
  sourceIds?: string[];
  filter?: Filter;
  visibility: BatchMembership;
  pullOnly?: boolean;
  revision: unknown;
};
export type AnalyticsScopeResolver = (db: Pool | PoolClient, actor: Actor, scope: Scope) => Promise<AnalyticsScopeAccess>;

export async function compileAnalyticsScope(db: Pool | PoolClient, actor: Actor, input: Scope, resolve: AnalyticsScopeResolver, snapshotAt = new Date()) {
  const normalized = normalizeScope(input, actor.userId, snapshotAt);
  const { scope, resolvedWindow } = normalized;
  if (scope.filters?.sentiment || scope.filters?.intents) {
    if (!scope.filters.classificationVersion) fail(422, "classificationVersion is required for derived filters");
    fail(409, "feature_pending");
  }
  const access = await resolve(db, actor, scope);
  let communities = scope.communities;
  if (scope.universe === "baseline30") communities = communities === undefined ? BASELINE30 : communities.filter(c => BASELINE30.includes(c));
  const filter: Filter = {
    from: resolvedWindow.from, to: resolvedWindow.to, timeBasis: scope.timeBasis,
    sourceIds: scope.sourceIds, batchIds: scope.batchIds, communities, platforms: scope.platforms,
    expression: scope.query, authors: scope.authors,
    kinds: scope.filters?.kinds, languages: scope.filters?.languages, domains: scope.filters?.domains,
    minScore: scope.filters?.minScore, minLikes: scope.filters?.minLikes,
    minNativeComments: scope.filters?.minNativeComments, metricMissing: scope.filters?.metricMissing,
  };
  const compiled = compileContentFilter(actor, filter, access.sourceIds, access.filter, access.pullOnly, access.visibility);
  return { ...normalized, access, filter, compiled,
    cteSql: `WITH scoped_content AS MATERIALIZED (
      SELECT c.id,p.code AS platform,c.kind,c.community_name,c.author_handle,c.source_id,c.external_domain,c.language
      FROM ${compiled.needsSearchDocument ? contentTables : contentSourceTables}
      WHERE c.availability='available' AND ${compiled.text}
    )` };
}
