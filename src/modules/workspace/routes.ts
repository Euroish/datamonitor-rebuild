import { Type } from "@sinclair/typebox";
import type { Pool } from "pg";
import type { FastifyInstance } from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { ParamsId } from "../../../packages/contracts/src/common";
import { ResearchFilter } from "../../../packages/contracts/src/content";
import { OpenTopicSavedQuery } from "../../../packages/contracts/src/open-topics";
import { fail } from "../../shared/errors";
import { compileContentFilter, normalizePublicSearchText, type ContentVisibilityResolver } from "../content/index";
import { listAnnotations, listSavedQueries, saveQuery, updateAnnotation } from "./sql";

export async function workspaceRoutes(
  app: FastifyInstance,
  pool: Pool,
  resolveContentVisibility?: ContentVisibilityResolver,
) {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const readAuth = { auth: { access: "authenticated" as const } };
  const writeAuth = { auth: { access: "viewer_write" as const } };

  api.get("/v1/workspace/queries", { config: readAuth }, async (request) => ({
    queries: await listSavedQueries(pool, request.actor!),
  }));

  api.post(
    "/v1/workspace/queries",
    {
      config: writeAuth,
      schema: {
        body: Type.Union([
          Type.Object({ name: Type.String({ minLength: 1, maxLength: 100 }), filter: ResearchFilter }, { additionalProperties: false }),
          Type.Object({ name: Type.String({ minLength: 1, maxLength: 100 }), openTopic: OpenTopicSavedQuery }, { additionalProperties: false }),
        ]),
      },
    },
    async (request) => {
      const { name } = request.body;
      if ("filter" in request.body) {
        compileContentFilter(request.actor!, request.body.filter);
        return saveQuery(pool, request.actor!, name, request.body.filter);
      }
      const topic = request.body.openTopic;
      const from = Date.parse(topic.from), to = Date.parse(topic.to);
      if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to || to - from > 90 * 86_400_000) {
        fail(422, "Expected from before to and a window no longer than 90 days");
      }
      const query = topic.query === undefined ? undefined : normalizePublicSearchText(topic.query);
      const community = topic.community === undefined ? undefined : topic.community.trim().replace(/^r\//i, "").toLowerCase();
      if (query === "" || community === "") fail(422, "Invalid topic filter");
      return saveQuery(pool, request.actor!, name, { kind: "open_topic", slug: topic.slug,
        from: new Date(from).toISOString(), to: new Date(to).toISOString(),
        ...(query === undefined ? {} : { query }), ...(community === undefined ? {} : { community }) });
    },
  );

  api.delete(
    "/v1/workspace/queries/:id",
    { config: writeAuth, schema: { params: ParamsId } },
    async (request) => {
      await pool.query("DELETE FROM content_saved_query WHERE id=$1 AND user_id=$2", [
        request.params.id,
        request.actor!.userId,
      ]);
      return { deleted: true };
    },
  );

  api.get("/v1/workspace/annotations", { config: readAuth }, async (request) => ({
    annotations: await listAnnotations(pool, request.actor!, resolveContentVisibility),
  }));

  api.get(
    "/v1/workspace/annotations/:id",
    { config: readAuth, schema: { params: ParamsId } },
    async (request) => ({
      annotation:
        (
          await pool.query(
            "SELECT favorite,note,revision FROM content_annotation WHERE user_id=$1 AND content_id=$2",
            [request.actor!.userId, request.params.id],
          )
        ).rows[0] ?? null,
    }),
  );

  api.put(
    "/v1/workspace/annotations/:id",
    {
      config: writeAuth,
      schema: {
        params: ParamsId,
        body: Type.Object(
          {
            favorite: Type.Boolean(),
            note: Type.String({ maxLength: 2000 }),
            revision: Type.Integer({ minimum: 0 }),
          },
          { additionalProperties: false },
        ),
      },
    },
    async (request) =>
      updateAnnotation(
        pool,
        request.actor!,
        request.params.id,
        request.body.favorite,
        request.body.note,
        request.body.revision,
        resolveContentVisibility,
      ),
  );
}
