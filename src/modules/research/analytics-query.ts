import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { Pool } from "pg";
import { AnalyticsQuery } from "../../../packages/contracts/src/analytics-scope";
import { compileAnalyticsScope } from "../content/index";
import { resolveAnalyticsScopeAccess } from "./scope";
import { analyticsRunRoutes, submitAnalyticsRun } from "./analytics-runs";
import { canonical } from "../../shared/canonical";
import { transaction } from "../../storage/db";

const dimensions = { platform: "platform", community: "community_name", kind: "kind", language: "language", author: "author_handle", domain: "external_domain" } as const;
export async function analyticsRoutes(app: FastifyInstance, pool: Pool) {
  await analyticsRunRoutes(app,pool);
  app.withTypeProvider<TypeBoxTypeProvider>().post("/v1/analytics/query", {
    config: { auth: { access: "authenticated", browserOnly: true } },
    schema: { body: AnalyticsQuery },
  }, async (request,reply) => {
    if(request.body.execution==="async" || (request.body.execution!=="instant" && (request.body.scope.filters?.sentiment || request.body.scope.filters?.intents))) {
      return reply.code(202).send(await submitAnalyticsRun(pool,request.actor!,{scope:request.body.scope,modules:[{id:"facets",parameters:{dimensions:request.body.dimensions?.length?request.body.dimensions:["kind"],limit:request.body.limit}}],coverage:"sampled"},String(request.headers["idempotency-key"]??randomUUID())));
    }
    return transaction(pool, async db => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await db.query("SET LOCAL statement_timeout='3000'");
    const actor = request.actor!;
    const scope = await compileAnalyticsScope(db, actor, request.body.scope, resolveAnalyticsScopeAccess);
    const { cteSql, compiled } = scope;
    const { rows: [totals] } = await db.query<{ total: number; posts: number; comments: number; articles: number }>(
      `${cteSql} SELECT COUNT(*)::int AS total,COUNT(*) FILTER(WHERE kind='post')::int AS posts,
       COUNT(*) FILTER(WHERE kind='comment')::int AS comments,COUNT(*) FILTER(WHERE kind='article')::int AS articles FROM scoped_content`, compiled.values);
    const data: Record<string, unknown> = {};
    for (const dimension of request.body.dimensions ?? []) {
      const column = dimensions[dimension];
      const { rows } = await db.query(`${cteSql} SELECT ${column} AS value,COUNT(*)::int AS count FROM scoped_content
        GROUP BY ${column} ORDER BY count DESC,${column} ASC NULLS LAST LIMIT ${request.body.limit ?? 20}`, compiled.values);
      data[dimension] = { items: rows, otherCount: totals.total - rows.reduce((sum, r) => sum + r.count, 0) };
    }
    const { rows: revisions } = await db.query(`SELECT id,evidence_revision FROM collection_source
      WHERE ($1::uuid[] IS NULL OR id=ANY($1)) AND ($2::uuid[] IS NULL OR id=ANY($2))
        AND ($3::uuid[] IS NULL OR id=ANY($3)) ORDER BY id`,
      [actor.allowedSourceIds, scope.access.sourceIds ?? null, scope.scope.sourceIds ?? null]);
    const hash = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
    return {
      schemaVersion: "analytics-v3", scopeKey: scope.scopeKey, resolvedScope: scope.scope,
      snapshotAt: scope.snapshotAt, window: scope.resolvedWindow,
      aclRevision: hash([actor.userId, actor.role, actor.allowedSourceIds, scope.access.revision]),
      dataRevision: hash(revisions),
      execution: { layer: "instant", parameters: request.body, coverage: "all" },
      scopeCoverage: { state: "ready", totalScopedCount: totals.total, storedPosts: totals.posts, storedComments: totals.comments, storedArticles: totals.articles },
      data,
    };
  });
  });
}
