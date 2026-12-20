import { Type, type Static } from "@sinclair/typebox";
import type { Pool } from "pg";
import type { FastifyInstance } from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { Actor } from "../../../packages/contracts/src/access";
import { ParamsId, strictMerge } from "../../../packages/contracts/src/common";
import {
  Content,
  ContentFacets,
  ContentFacetsQuery,
  ContentTranslation,
  ContentTranslationBatchQuery,
  ContentTranslationBatchResponse,
  ContentTranslationQuery,
  SubmitContentTranslations,
  ListQuery,
  ResearchFilter,
} from "../../../packages/contracts/src/content";
import type { ContentTranslationRuntime } from "./translation-runtime";
import { readTranslationTask } from './translation-runtime';
import { fail } from "../../shared/errors";
import { exportRoutes, type ExportAdmission } from "./export";
import { createFacetReader } from "./facets";
import {
  compileContentFilter,
  contentColumns,
  contentSelect,
  contentSourceTables,
  contentTables,
  decodeCursor,
  filterSignature,
  matchedAnchors,
  pageObservations,
  type ContentScopeResolver,
  type ContentVisibilityResolver,
} from "./search";
import { contentFromRow } from "./sql";
import { readThread } from "./thread";
import {
  DEFAULT_TRANSLATION_TARGET_LANG,
  ensureTranslationsForItems,
  submitContentTranslations,
  translateVisibleContentBatch,
  translateVisibleContentById,
} from "./translations";

export { csvCell } from "./export";

const ListResponse = {
  200: Type.Object({
    items: Type.Array(Content),
    nextCursor: Type.Union([Type.String(), Type.Null()]),
    totalMatching: Type.Null(),
    resolvedFilter: Type.Any(),
    coverage: Type.Literal("stored_sample"),
  }),
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseTranslationIds(raw: string): string[] {
  const unique = [...new Set(raw.split(",").map((s) => s.trim()).filter(Boolean))];
  if (!unique.length || unique.length > 40) fail(422, "ids must contain between 1 and 40 UUIDs");
  for (const id of unique) {
    if (!UUID_RE.test(id)) fail(422, "Invalid UUID in ids");
  }
  return unique;
}

const RECENT_ORDER_BY = "c.created_at_source DESC NULLS LAST,c.id DESC";
const ENGAGEMENT_COMMENTS_SQL = "COALESCE(c.metric_comments,0)";
const ENGAGEMENT_LIKES_SQL = "COALESCE(c.metric_likes,c.metric_score,0)";
const ENGAGEMENT_TOTAL_SQL = `(${ENGAGEMENT_COMMENTS_SQL}+${ENGAGEMENT_LIKES_SQL})`;
const ENGAGEMENT_ORDER_BY = `${ENGAGEMENT_TOTAL_SQL} DESC,${ENGAGEMENT_COMMENTS_SQL} DESC,${ENGAGEMENT_LIKES_SQL} DESC,${RECENT_ORDER_BY}`;

function buildContentSeekClause(
  cursor: string | undefined,
  signature: string,
  feed: boolean,
  sort: "recent" | "engagement",
  values: unknown[],
): string {
  const base = feed ? " AND c.created_at_source IS NOT NULL" : "";
  if (!cursor) return base;
  const after = decodeCursor(cursor, signature);
  values.push(after.id);
  const id = `$${values.length}`;
  let timeTie: string;
  if (after.time === null) {
    timeTie = `c.created_at_source IS NULL AND c.id<${id}::uuid`;
  } else {
    values.push(after.time);
    const time = `$${values.length}`;
    timeTie = `((c.created_at_source,c.id)<(${time}::timestamptz,${id}::uuid) OR c.created_at_source IS NULL)`;
  }
  if (sort !== "engagement") {
    return `${base} AND ${timeTie}`;
  }
  if (after.eng === undefined || after.com === undefined || after.lik === undefined) {
    fail(422, "Invalid cursor");
  }
  values.push(after.eng, after.com, after.lik);
  const eng = `$${values.length - 2}`;
  const com = `$${values.length - 1}`;
  const lik = `$${values.length}`;
  const tuple = `(${ENGAGEMENT_TOTAL_SQL},${ENGAGEMENT_COMMENTS_SQL},${ENGAGEMENT_LIKES_SQL})`;
  const bound = `(${eng}::int,${com}::int,${lik}::int)`;
  return `${base} AND (${tuple}<${bound} OR (${tuple}=${bound} AND ${timeTie}))`;
}

async function listContent(
  pool: Pool,
  actor: Actor,
  query: Static<typeof ListQuery>,
  pathProjectId?: string,
  feed = false,
  resolveProjectScope?: ContentScopeResolver,
  resolveContentVisibility?: ContentVisibilityResolver,
) {
  const { limit = 50, cursor, sort = "recent", projectId: queryProjectId, ...filter } = query;
  const projectId = pathProjectId ?? queryProjectId;
  const project = projectId
    ? await (resolveProjectScope ?? (() => fail(500, "Project scope resolver is unavailable")))(pool, actor, projectId)
    : undefined;
  const compiled = compileContentFilter(
    actor,
    filter,
    project?.batchMembership ? undefined : project?.source_ids,
    project?.filter,
    feed,
    project?.batchMembership ?? resolveContentVisibility?.(actor),
  );
  const match = matchedAnchors(compiled, filter.threadAware ?? project?.thread_aware ?? false);
  const signature =
    filterSignature(actor, filter, project && { id: project.id, revision: project.revision }) +
    (feed ? ":feed" : "") +
    (sort === "engagement" ? ":engagement" : "");
  const seek = buildContentSeekClause(cursor, signature, feed, sort, compiled.values);
  const orderBy = sort === "engagement" ? ENGAGEMENT_ORDER_BY : RECENT_ORDER_BY;
  compiled.values.push(limit + 1);
  const tables = compiled.needsSearchDocument ? contentTables : contentSourceTables;
  const rows = (
    await pool.query(
      `${match.cte ? `${match.cte},` : "WITH"} page AS MATERIALIZED (
        SELECT ${contentColumns}${match.columns} FROM ${tables} ${match.joins} WHERE ${match.where}${seek}
        ORDER BY ${orderBy} LIMIT $${compiled.values.length}
      ) ${pageObservations(match.columns ? compiled.visible : compiled.discovery, orderBy)}`,
      compiled.values,
    )
  ).rows;
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const lastCom = Number(last?.metric_comments ?? 0);
  const lastLik = Number(last?.metric_likes ?? last?.metric_score ?? 0);
  return {
    items: page.map(contentFromRow),
    nextCursor:
      rows.length > limit && last
        ? Buffer.from(
            JSON.stringify(
              sort === "engagement"
                ? { signature, id: last.id, time: last.cursor_time, eng: lastCom + lastLik, com: lastCom, lik: lastLik }
                : { signature, id: last.id, time: last.cursor_time },
            ),
          ).toString("base64url")
        : null,
    totalMatching: null,
    resolvedFilter: { ...filter, projectId, ...(sort === "engagement" ? { sort } : {}) },
    coverage: "stored_sample" as const,
  };
}

export async function contentRoutes(
  app: FastifyInstance,
  pool: Pool,
  shutdown: AbortSignal,
  assertExportAllowed: ExportAdmission,
  resolveProjectScope?: ContentScopeResolver,
  resolveContentVisibility?: ContentVisibilityResolver,
  translator?: ContentTranslationRuntime,
) {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const readFacets = createFacetReader(pool, resolveProjectScope, resolveContentVisibility);
  const publicReadAuth = { auth: { access: "public_read" as const, machineScope: "read" as const } };
  const projectReadAuth = { auth: { access: "authenticated" as const, machineScope: "read" as const } };

  api.get(
    "/v1/content",
    { config: publicReadAuth, schema: { querystring: ListQuery, response: ListResponse } },
    (request) => listContent(pool, request.actor!, request.query, undefined, false, resolveProjectScope, resolveContentVisibility),
  );
  api.get(
    "/v1/content/facets",
    { config: publicReadAuth, schema: { querystring: ContentFacetsQuery, response: { 200: ContentFacets } } },
    (request) => readFacets(request.actor!, request.query),
  );
  api.get(
    "/v1/content/feed",
    {
      config: publicReadAuth,
      schema: { querystring: Type.Omit(ListQuery, ["projectId", "threadAware"]), response: ListResponse },
    },
    (request) => listContent(pool, request.actor!, request.query, undefined, true, resolveProjectScope, resolveContentVisibility),
  );
  api.get(
    "/v1/projects/:id/content",
    {
      config: projectReadAuth,
      schema: { params: ParamsId, querystring: Type.Omit(ListQuery, ["projectId"]), response: ListResponse },
    },
    (request) => listContent(pool, request.actor!, request.query, request.params.id, false, resolveProjectScope, resolveContentVisibility),
  );
  api.get(
    "/v1/content/translations",
    {
      config: {
        rateLimit: { max: 40, timeWindow: "1 minute" },
        auth: { access: "public_read", machineScope: "read" },
      },
      schema: {
        querystring: ContentTranslationBatchQuery,
        response: { 200: ContentTranslationBatchResponse },
      },
    },
    (request) =>
      translateVisibleContentBatch(
        pool,
        translator,
        request.actor!,
        parseTranslationIds(request.query.ids),
        {
          variant: request.query.variant ?? "card",
          targetLang: request.query.targetLang ?? DEFAULT_TRANSLATION_TARGET_LANG,

        },
        resolveContentVisibility,
      ),
  );
  api.get(
    "/v1/content/:id",
    { config: publicReadAuth, schema: { params: ParamsId } },
    async (request) => {
      const compiled = compileContentFilter(
        request.actor!,
        {},
        undefined,
        {},
        false,
        resolveContentVisibility?.(request.actor!),
      );
      compiled.values.push(request.params.id);
      const row = (
        await pool.query(
          `${contentSelect(compiled.discovery, "", compiled.needsSearchDocument)} WHERE ${compiled.text} AND c.id=$${compiled.values.length}`,
          compiled.values,
        )
      ).rows[0];
      if (!row) fail(404, "Content not found");
      let translation = null;
      if (row.availability !== "deleted") {
        const { translations } = await ensureTranslationsForItems(pool, translator,
          [{ id: row.id, title: row.title, text: row.body_text ?? row.clean_excerpt, language: row.language }], { variant: "detail" });
        translation = translations.get(row.id) ?? null;
      }
      return {
        content: contentFromRow(row),
        translation,
      };
    },
  );
  api.get(
    "/v1/content/:id/translation",
    {
      config: {
        rateLimit: { max: 40, timeWindow: "1 minute" },
        auth: { access: "public_read", machineScope: "read" },
      },
      schema: {
        params: ParamsId,
        querystring: ContentTranslationQuery,
        response: { 200: ContentTranslation },
      },
    },
    (request) =>
      translateVisibleContentById(
        pool,
        translator,
        request.actor!,
        request.params.id,
        {
          variant: request.query.variant ?? "detail",
          targetLang: request.query.targetLang ?? DEFAULT_TRANSLATION_TARGET_LANG,
          cursor: request.query.cursor,
          limit: request.query.limit,
        },
        resolveContentVisibility,
      ),
  );
  api.post("/v1/content/translations", {
    config: { auth: { access: "authenticated", browserOnly: true }, rateLimit: { max: 40, timeWindow: "1 minute" } },
    schema: { body: SubmitContentTranslations },
  }, async (request, reply) => {
    if (!translator) fail(503, "Translation is disabled");
    const controller = new AbortController();
    const abort = () => { if (!reply.raw.writableEnded) controller.abort(); };
    reply.raw.once("close", abort);
    try {
      const result = await submitContentTranslations(pool, translator, request.actor!, request.body.items,
        resolveContentVisibility, AbortSignal.any([shutdown, controller.signal, AbortSignal.timeout(30_000)]));
      return reply.code(result.accepted ? 202 : 200).send(result);
    } finally { reply.raw.off("close", abort); }
  });
  api.get('/v1/content/translation-tasks/:id', {
    config: {auth:{access:'authenticated',browserOnly:true}}, schema:{params:ParamsId},
  }, async request=>{
    if(!translator)fail(503,'Translation is disabled');
    return readTranslationTask(pool,translator,request.actor!,request.params.id);
  });
  api.get(
    "/v1/content/:id/thread",
    {
      config: publicReadAuth,
      schema: {
        params: ParamsId,
        querystring: strictMerge([
          ResearchFilter,
          Type.Object({
            view: Type.Optional(Type.Union([Type.Literal("top"), Type.Literal("matches"), Type.Literal("op")])),
          }),
        ]),
      },
    },
    (request) => {
      const { projectId, view = "top", ...filter } = request.query;
      return readThread(
        pool,
        request.actor!,
        request.params.id,
        projectId,
        filter,
        view,
        resolveProjectScope,
        resolveContentVisibility,
      );
    },
  );
  await exportRoutes(app, pool, shutdown, assertExportAllowed, resolveProjectScope, resolveContentVisibility);
}
