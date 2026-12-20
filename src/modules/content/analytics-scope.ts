import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { Scope } from "../../../packages/contracts/src/analytics-scope";
import type { Filter } from "../../../packages/contracts/src/content";
import { textFeatureProjectionSql } from "./text-features";
import { BASELINE30, normalizeScope } from "../../shared/analytics-scope";
import { fail } from "../../shared/errors";
import { compileContentFilter, contentSourceTables, contentTables, contentCandidateTables, type BatchMembership, type ScopedFilterInput } from "./search";

export type AnalyticsScopeAccess = {
  sourceIds?: string[];
  filter?: Filter;
  visibility: BatchMembership;
  pullOnly?: boolean;
  revision: unknown;
};
export type AnalyticsScopeResolver = (db: Pool | PoolClient, actor: Actor, scope: Scope) => Promise<AnalyticsScopeAccess>;

export async function compileAnalyticsScope(db: Pool | PoolClient, actor: Actor, input: Scope, resolve: AnalyticsScopeResolver, snapshotAt = new Date(), options: { prepareFeatures?: boolean; projection?: string; checkFeatureCoverage?: boolean; coverageAll?: boolean } = {}) {
  const normalized = normalizeScope(input, actor.userId, snapshotAt, options.coverageAll?'async_all':'instant');
  const { scope, resolvedWindow } = normalized;
  if (scope.filters?.sentiment || scope.filters?.intents) {
    if (!scope.filters.classificationVersion) fail(422, "classificationVersion is required for derived filters");
  }
  const access = await resolve(db, actor, scope);
  let communities = scope.communities;
  if (scope.universe === "baseline30") communities = communities === undefined ? BASELINE30 : communities.filter(c => BASELINE30.includes(c));
  const filter: ScopedFilterInput = {
    from: resolvedWindow.from, to: resolvedWindow.to, timeBasis: scope.timeBasis,
    sourceIds: scope.sourceIds, batchIds: scope.batchIds, researchId: scope.researchId, communities, platforms: scope.platforms,
    expression: scope.query, authors: scope.authors,
    kinds: scope.filters?.kinds, languages: scope.filters?.languages, domains: scope.filters?.domains,
    minScore: scope.filters?.minScore, minLikes: scope.filters?.minLikes,
    minNativeComments: scope.filters?.minNativeComments, metricMissing: scope.filters?.metricMissing,
    excludeContentIds: scope.filters?.excludeContentIds,
    excludeThreadRoots: scope.filters?.excludeThreadRoots,
    excludeAuthors: scope.filters?.excludeAuthors,
    propagationMode: scope.filters?.propagationMode,
  };
  const compiled = compileContentFilter(actor, filter, access.sourceIds, access.filter, access.pullOnly, access.visibility, options.coverageAll);
  const batchIds = options.coverageAll && scope.batchIds?.length
    ? `$${compiled.values.indexOf(scope.batchIds)+1}::uuid[]` : compiled.researchBatchIds;
  const candidates = batchIds
    ? `batch_candidates AS MATERIALIZED (SELECT DISTINCT content_id AS id FROM collection_batch_item WHERE batch_id=ANY(${batchIds})), ` : '';
  const tables=candidates?contentCandidateTables('batch_candidates',compiled.needsSearchDocument):compiled.needsSearchDocument?contentTables:contentSourceTables;
  const baseCte = `WITH ${candidates}scoped_content AS MATERIALIZED (
    SELECT c.id FROM ${tables}
    WHERE c.availability='available' AND ${compiled.text})`;
  const feature = scope.filters;
  if ((feature?.sentiment || feature?.intents) && !options.prepareFeatures) {
    const version = `$${compiled.values.push(feature.classificationVersion)}`;
    const valid = `f.method_version=${version} AND f.projection_sha256=${textFeatureProjectionSql}`;
    if (options.checkFeatureCoverage !== false) {
      const { rows: [coverage] } = await db.query<{ missing: number }>(`${baseCte}
        SELECT COUNT(*)::int AS missing FROM scoped_content s JOIN content c ON c.id=s.id
        LEFT JOIN content_text_feature f ON f.content_id=c.id WHERE f.content_id IS NULL OR NOT (${valid})`, compiled.values);
      if (coverage.missing) fail(409, `feature_pending: ${coverage.missing} records require ${feature.classificationVersion}`);
    }
    const predicates = [valid];
    if (feature.sentiment) predicates.push(`f.sentiment_label=ANY($${compiled.values.push(feature.sentiment)}::text[])`);
    if (feature.intents) predicates.push(`f.intents && $${compiled.values.push(feature.intents)}::text[]`);
    compiled.text += ` AND EXISTS(SELECT 1 FROM content_text_feature f WHERE f.content_id=c.id AND ${predicates.join(" AND ")})`;
  }
  return { ...normalized, access, filter, compiled, baseCte, coverageAll:options.coverageAll??false,
    cteSql: `WITH ${candidates}scoped_content AS MATERIALIZED (
      SELECT ${options.projection ?? `c.id,p.code AS platform,c.kind,c.community_name,c.author_handle,c.source_id,c.external_domain,c.language,${compiled.timeExpression} AS ts,c.engagement_score,c.metric_score,c.metric_likes,c.metric_comments` }
      FROM ${tables}
      WHERE c.availability='available' AND ${compiled.text}
    )` };
}
