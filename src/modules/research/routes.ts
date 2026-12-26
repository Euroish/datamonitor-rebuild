import { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { Pool } from "pg";
import { Type } from "@sinclair/typebox";
import type { Actor } from "../../../packages/contracts/src/access";
import type { ContentTranslationRuntime } from "../content/index";
import type { ResearchSampleSource } from "./sample-snapshot";
import { readResearchTranslations, submitResearchTranslations } from "./translations";
import { exportResearchEvidence } from "./evidence-export";
import { IdempotencyHeaders, ParamsId } from "../../../packages/contracts/src/common";
import {
  CreateResearchTaskInput,
  CreateMonitorResearchTaskInput,
  CreateAdhocResearchTaskInput,
  AdhocDiscoveryPreviewInput,
  MonitorDiscoveryPreviewInput,
  ProjectDiscoveryPreviewInput,
  ResearchTaskIdParams,
  MentionMatrixInput,
  MentionMatrixResponse,
  MonitorMentionMatrixInput,
  MonitorMentionMatrixResponse,
  MonitorResearchDiscoveryInput,
  MonitorResearchDiscoveryResponse,
  ResearchDiscoveryInput,
  ResearchDiscoveryResponse,
  ResearchTaskEvidenceQuery,
  ResearchEvidenceExportQuery,
  ResearchTaskParams,
  ResearchTranslationQuery,
  ResearchTranslations,
  SubmitResearchTranslations,
} from "../../../packages/contracts/src/research";
import type { CpuExecutor } from "../../platform/cpu-executor";
import { AppError } from "../../shared/errors";
import { runMonitorResearchDiscovery, runResearchDiscovery } from "./discovery";
import { runMentionMatrix, runMonitorMentionMatrix } from "./mention-matrix";
import { getProjectResearchScopeTree } from "./scope";
import { previewDeepDiscovery } from "./findings-preview";
import {
  cancelResearchTask,
  createResearchTask,
  type LocalTaskSignals,
  deleteResearchTask,
  getResearchTask,
  getResearchTaskEvidence,
  getResearchTaskResult,
  listResearchTasks,
  retryResearchTask,
} from "./tasks";

export async function researchRoutes(
  app: FastifyInstance,
  pool: Pool,
  cpuExecutor: CpuExecutor,
  runtime: LocalTaskSignals | undefined,
  translations: ContentTranslationRuntime,
) {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const readAuth = { auth: { access: "authenticated" as const, machineScope: "read" as const } };
  const browserAuth = { auth: { access: "authenticated" as const, browserOnly: true as const } };
  // The response close, unlike IncomingMessage close, distinguishes disconnect from a fully received request body.
  const signals = new WeakMap<FastifyRequest, AbortSignal>();
  const startDeadline = (request: FastifyRequest, reply: FastifyReply, done: () => void) => {
    const controller = new AbortController();
    signals.set(request, controller.signal);
    const timer = setTimeout(() => {
      controller.abort();
      if (!reply.sent) reply.send(new AppError(503, "Research request timed out"));
    }, 25_000);
    const close = () => {
      clearTimeout(timer);
      if (!reply.raw.writableEnded) controller.abort();
    };
    reply.raw.once("close", close);
    reply.raw.once("finish", () => { clearTimeout(timer); reply.raw.off("close", close); });
    done();
  };

  const taskRoutes = [
    { prefix: "/v1/projects/:id/research/tasks", parent: ParamsId, params: ResearchTaskParams, body: CreateResearchTaskInput,
      source: (_actor: Actor, id?: string): ResearchSampleSource => id! },
    { prefix: "/v1/intelligence/monitors/:id/research/tasks", parent: ParamsId, params: ResearchTaskParams, body: CreateMonitorResearchTaskInput,
      source: (_actor: Actor, id?: string): ResearchSampleSource => ({ monitorId: id! }) },
    { prefix: "/v1/research/tasks", parent: undefined, params: ResearchTaskIdParams, body: CreateAdhocResearchTaskInput,
      source: (actor: Actor): ResearchSampleSource => ({ adhocOwnerId: actor.userId }) },
  ];
  for (const entry of taskRoutes) {
    const source = (request: FastifyRequest) => entry.source(request.actor!, (request.params as { id?: string }).id);
    api.get(entry.prefix, {
      onRequest: startDeadline, config: readAuth, schema: entry.parent ? { params: entry.parent } : {},
    }, request => listResearchTasks(pool, request.actor!, source(request), signals.get(request)));

    api.post(entry.prefix, {
      config: browserAuth, schema: { ...(entry.parent && { params: entry.parent }), headers: IdempotencyHeaders, body: entry.body },
    }, async (request, reply) => reply.code(202).send({
      task: await createResearchTask(pool, request.actor!, source(request), request.body, request.headers["idempotency-key"], runtime),
    }));

    const taskPath = `${entry.prefix}/:taskId`;
    const read = { onRequest: startDeadline, config: readAuth, schema: { params: entry.params } };
    const write = { config: browserAuth, schema: { params: entry.params } };
    api.get(taskPath, read, async request => ({
      task: await getResearchTask(pool, request.actor!, source(request), request.params.taskId, signals.get(request)),
    }));
    api.get(`${taskPath}/result`, read, async request => ({
      result: await getResearchTaskResult(pool, request.actor!, source(request), request.params.taskId, signals.get(request)),
    }));
    api.get(`${taskPath}/evidence`, {
      ...read, schema: { params: entry.params, querystring: ResearchTaskEvidenceQuery },
    }, request => getResearchTaskEvidence(pool, request.actor!, source(request), request.params.taskId, request.query, signals.get(request)));
    api.post(`${taskPath}/cancel`, write, async request => ({
      task: await cancelResearchTask(pool, request.actor!, source(request), request.params.taskId, runtime),
    }));
    api.post(`${taskPath}/retry`, write, async request => ({
      task: await retryResearchTask(pool, request.actor!, source(request), request.params.taskId, runtime),
    }));
    api.delete(taskPath, write, request => deleteResearchTask(pool, request.actor!, source(request), request.params.taskId, runtime));

    api.get(`${entry.prefix}/:taskId/export`, {
      onRequest: startDeadline,
      config: { auth: { access: "authenticated", machineScope: "export" } },
      schema: { params: entry.params, querystring: ResearchEvidenceExportQuery },
    }, async (request, reply) => {
      await exportResearchEvidence(pool, request.actor!, source(request),
        request.params.taskId, request.query, async (chunks, signal) => {
          const markdown = request.query.format === "markdown";
          const stream = Readable.from(chunks);
          reply.header("Content-Disposition", `attachment; filename="pain-evidence-${request.params.taskId}.${markdown ? "md" : "json"}"`)
            .type(markdown ? "text/markdown; charset=utf-8" : "application/json; charset=utf-8").send(stream);
          try {
            await finished(stream, { cleanup: true, signal });
          } finally {
            stream.destroy();
          }
        }, signals.get(request));
      return reply;
    });
  }

  const translationParams = Type.Object({
    taskId: ResearchTaskIdParams.properties.taskId,
    id: Type.Optional(ParamsId.properties.id),
  });
  for (const entry of [
    ...taskRoutes.map(entry => ({ ...entry, result: false })),
    { prefix: "/v1/projects/:id/research/results", source: (_actor: Actor, id?: string): ResearchSampleSource => id!, result: true },
    { prefix: "/v1/intelligence/monitors/:id/research/results", source: (_actor: Actor, id?: string): ResearchSampleSource => ({ monitorId: id! }), result: true },
  ]) {
    api.get(`${entry.prefix}/:taskId/translations`, {
      onRequest: startDeadline, config: readAuth,
      schema: { params: translationParams, querystring: ResearchTranslationQuery, response: { 200: ResearchTranslations } },
    }, request => readResearchTranslations(pool, translations, request.actor!, {
      source: entry.source(request.actor!, request.params.id), id: request.params.taskId, result: entry.result,
    }, request.query, signals.get(request)));
    api.post(`${entry.prefix}/:taskId/translations`, {
      onRequest: startDeadline, config: { ...browserAuth, rateLimit: { max: 40, timeWindow: "1 minute" } },
      schema: { params: translationParams, body: SubmitResearchTranslations },
    }, async (request, reply) => {
      const result = await submitResearchTranslations(pool, translations, request.actor!, {
        source: entry.source(request.actor!, request.params.id), id: request.params.taskId, result: entry.result,
      }, request.body, signals.get(request));
      return reply.code(result.accepted ? 202 : 200).send(result);
    });
  }

  api.get("/v1/projects/:id/research/scope",
    { onRequest: startDeadline, config: readAuth, schema: { params: ParamsId } },
    (request) => getProjectResearchScopeTree(pool, request.actor!, request.params.id, signals.get(request)));

  api.post("/v1/projects/:id/research/discovery",
    { onRequest: startDeadline, config: browserAuth, schema: { params: ParamsId, body: ResearchDiscoveryInput, response: { 200: ResearchDiscoveryResponse } } },
    (request) => runResearchDiscovery(pool, request.actor!, request.params.id, request.body, cpuExecutor, signals.get(request)));

  api.post("/v1/intelligence/monitors/:id/research/discovery",
    { onRequest: startDeadline, config: browserAuth, schema: { params: ParamsId, body: MonitorResearchDiscoveryInput, response: { 200: MonitorResearchDiscoveryResponse } } },
    (request) => runMonitorResearchDiscovery(pool, request.actor!, request.params.id, request.body, cpuExecutor, signals.get(request)));

  api.post("/v1/projects/:id/research/mention-matrix",
    { onRequest: startDeadline, config: browserAuth, schema: { params: ParamsId, body: MentionMatrixInput, response: { 200: MentionMatrixResponse } } },
    (request) => runMentionMatrix(pool, request.actor!, request.params.id, request.body, cpuExecutor, signals.get(request)));

  api.post("/v1/intelligence/monitors/:id/research/mention-matrix",
    { onRequest: startDeadline, config: browserAuth, schema: { params: ParamsId, body: MonitorMentionMatrixInput, response: { 200: MonitorMentionMatrixResponse } } },
    (request) => runMonitorMentionMatrix(pool, request.actor!, request.params.id, request.body, cpuExecutor, signals.get(request)));

  api.post("/v1/research/discovery/preview",
    { onRequest: startDeadline, config: browserAuth, schema: { body: AdhocDiscoveryPreviewInput } },
    request => previewDeepDiscovery(pool, request.actor!, { adhocOwnerId: request.actor!.userId }, request.body.scope, signals.get(request)));
  api.post("/v1/intelligence/monitors/:id/research/discovery/preview",
    { onRequest: startDeadline, config: browserAuth, schema: { params: ParamsId, body: MonitorDiscoveryPreviewInput } },
    request => previewDeepDiscovery(pool, request.actor!, { monitorId: request.params.id }, request.body.scope, signals.get(request)));
  api.post("/v1/projects/:id/research/discovery/preview",
    { onRequest: startDeadline, config: browserAuth, schema: { params: ParamsId, body: ProjectDiscoveryPreviewInput } },
    request => previewDeepDiscovery(pool, request.actor!, request.params.id, request.body.scope, signals.get(request)));
}
