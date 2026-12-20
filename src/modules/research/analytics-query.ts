import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { Pool } from "pg";
import { AnalyticsQuery } from "../../../packages/contracts/src/analytics-scope";
import { compileAnalyticsScope } from "../content/index";
import { resolveAnalyticsScopeAccess } from "./scope";
import { analyticsRunRoutes, submitAnalyticsRun } from "./analytics-runs";
import { computeExactTrendsSql } from "./trends-sql";
import { canonical } from "../../shared/canonical";
import { transaction } from "../../storage/db";

const dimensions = { platform: "platform", community: "community_name", kind: "kind", language: "language", author: "author_handle", domain: "external_domain" } as const;

export async function analyticsRoutes(app: FastifyInstance, pool: Pool) {
  await analyticsRunRoutes(app, pool);
  app.withTypeProvider<TypeBoxTypeProvider>().post("/v1/analytics/query", {
    config: { auth: { access: "authenticated", browserOnly: true } },
    schema: { body: AnalyticsQuery },
  }, async (request, reply) => {
    if (request.body.execution === "async" || (request.body.execution !== "instant" && (request.body.scope.filters?.sentiment || request.body.scope.filters?.intents))) {
      return reply.code(202).send(await submitAnalyticsRun(pool, request.actor!, {
        scope: request.body.scope,
        modules: [
          { id: "facets", parameters: { dimensions: request.body.dimensions?.length ? request.body.dimensions : ["kind"], limit: request.body.limit } },
          ...(request.body.includeTimeline ? [{ id: "trends" as const, parameters: {} }] : []),
        ],
        coverage: "sampled",
      }, String(request.headers["idempotency-key"] ?? randomUUID())));
    }
    return transaction(pool, async (db) => {
      await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await db.query("SET LOCAL statement_timeout='5000'");
      const actor = request.actor!;
      const scope = await compileAnalyticsScope(db, actor, request.body.scope, resolveAnalyticsScopeAccess);
      const { cteSql, compiled } = scope;
      // Each facet reads the same authorized materialization, not another content scan.
      const requested = request.body.dimensions ?? [];
      const facets = requested.map(dimension => {
        const column = dimensions[dimension];
        return `(SELECT jsonb_agg(f ORDER BY f.count DESC, f.value ASC NULLS LAST) FROM (
          SELECT ${column} AS value, COUNT(*)::int AS count FROM scoped_content
          GROUP BY ${column} ORDER BY count DESC, ${column} ASC NULLS LAST LIMIT ${request.body.limit ?? 20}
        ) f) AS "${dimension}"`;
      });
      type Totals = { total: number; posts: number; comments: number; articles: number; authors: number };
      type Facets = Partial<Record<keyof typeof dimensions, { value: string | null; count: number }[] | null>>;
      const { rows: [totals] } = await db.query<Totals & Facets>(
        `${cteSql} SELECT COUNT(*)::int AS total, COUNT(*) FILTER(WHERE kind='post')::int AS posts,
         COUNT(*) FILTER(WHERE kind='comment')::int AS comments, COUNT(*) FILTER(WHERE kind='article')::int AS articles,
         COUNT(DISTINCT (platform, author_handle)) FILTER(WHERE author_handle IS NOT NULL)::int AS authors
         ${facets.length ? ", " + facets.join(", ") : ""} FROM scoped_content`,
        compiled.values,
      );
      const data: Record<string, unknown> = {};
      for (const dimension of requested) {
        const items = totals[dimension] ?? [];
        data[dimension] = { items, otherCount: totals.total - items.reduce((sum, r) => sum + r.count, 0) };
      }

      let timeline: Record<string, unknown> | undefined;
      if (request.body.includeTimeline || request.body.includeUniverseDenominator) {
        const spanMs = Date.parse(scope.resolvedWindow.to) - Date.parse(scope.resolvedWindow.from);
        const defaultBucket = spanMs <= 2 * 86_400_000 ? "1h" : spanMs <= 8 * 86_400_000 ? "6h" : "1d";
        timeline = await computeExactTrendsSql(db, actor, scope, { granularity: defaultBucket }, {
          includeUniverseDenominator: Boolean(request.body.includeUniverseDenominator),
        });
      }

      let universeEligiblePosts: number | null = null;
      if (request.body.includeUniverseDenominator && scope.scope.query) {
        const denomScope = await compileAnalyticsScope(db, actor, { ...scope.scope, query: undefined }, resolveAnalyticsScopeAccess, new Date(scope.snapshotAt));
        universeEligiblePosts = Number((await db.query(`${denomScope.cteSql} SELECT COUNT(*) FILTER(WHERE kind<>'comment')::int AS n FROM scoped_content`, denomScope.compiled.values)).rows[0]?.n ?? 0);
      }

      const { rows: revisions } = await db.query(`SELECT id, evidence_revision FROM collection_source
        WHERE ($1::uuid[] IS NULL OR id=ANY($1)) AND ($2::uuid[] IS NULL OR id=ANY($2))
          AND ($3::uuid[] IS NULL OR id=ANY($3)) ORDER BY id`,
        [actor.allowedSourceIds, scope.access.sourceIds ?? null, scope.scope.sourceIds ?? null]);
      const hash = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
      return {
        schemaVersion: "analytics-v3",
        scopeKey: scope.scopeKey,
        resolvedScope: scope.scope,
        snapshotAt: scope.snapshotAt,
        window: scope.resolvedWindow,
        aclRevision: hash([actor.userId, actor.role, actor.allowedSourceIds, scope.access.revision]),
        dataRevision: hash(revisions),
        execution: { layer: "instant", parameters: request.body, coverage: "all" },
        scopeCoverage: {
          state: "ready",
          totalScopedCount: totals.total,
          storedPosts: totals.posts,
          storedComments: totals.comments,
          storedArticles: totals.articles,
          uniqueAuthors: totals.authors,
          ...(universeEligiblePosts !== null
            ? {
                eligibleUniversePosts: universeEligiblePosts,
                per1000Posts: universeEligiblePosts > 0 ? Number(((totals.posts / universeEligiblePosts) * 1000).toFixed(2)) : null,
              }
            : {}),
        },
        data,
        ...(timeline ? { timeline } : {}),
      };
    });
  });
}
