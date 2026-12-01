import type { FastifyInstance } from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { Pool } from "pg";
import { ParamsId } from "../../../packages/contracts/src/common";
import {
  AnalysisScopeInput,
  CreateResearchTaskInput,
  L2ComparisonInput,
  MentionMatrixInput,
  MentionMatrixResponse,
  MonitorMentionMatrixInput,
  MonitorMentionMatrixResponse,
  MonitorResearchDiscoveryInput,
  MonitorResearchDiscoveryResponse,
  ResearchDiscoveryInput,
  ResearchDiscoveryResponse,
  ResearchTaskEvidenceQuery,
  ResearchTaskParams,
} from "../../../packages/contracts/src/research";
import type { CpuExecutor } from "../../platform/cpu-executor";
import { runL2ResearchComparison } from "./comparison";
import { runMonitorResearchDiscovery, runResearchDiscovery } from "./discovery";
import { runMentionMatrix, runMonitorMentionMatrix } from "./mention-matrix";
import { runL1ResearchOverview } from "./overview";
import { getProjectResearchScopeTree } from "./scope";
import {
  cancelResearchTask,
  createResearchTask,
  type ResearchTaskRuntime,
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
  runtime: ResearchTaskRuntime,
) {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const readAuth = { auth: { access: "authenticated" as const, machineScope: "read" as const } };
  const browserAuth = { auth: { access: "authenticated" as const, browserOnly: true as const } };

  api.get("/v1/projects/:id/research/scope",
    { config: readAuth, schema: { params: ParamsId } },
    (request) => getProjectResearchScopeTree(pool, request.actor!, request.params.id));

  api.post("/v1/projects/:id/research/l1",
    { handlerTimeout: 25_000, config: browserAuth, schema: { params: ParamsId, body: AnalysisScopeInput } },
    (request) => runL1ResearchOverview(pool, request.actor!, request.params.id, request.body));

  api.post("/v1/projects/:id/research/l2",
    { handlerTimeout: 25_000, config: browserAuth, schema: { params: ParamsId, body: L2ComparisonInput } },
    (request) => runL2ResearchComparison(pool, request.actor!, request.params.id, request.body, cpuExecutor));

  api.post("/v1/projects/:id/research/discovery",
    { handlerTimeout: 25_000, config: browserAuth, schema: { params: ParamsId, body: ResearchDiscoveryInput, response: { 200: ResearchDiscoveryResponse } } },
    (request) => runResearchDiscovery(pool, request.actor!, request.params.id, request.body, cpuExecutor));

  api.post("/v1/intelligence/monitors/:id/research/discovery",
    { handlerTimeout: 25_000, config: browserAuth, schema: { params: ParamsId, body: MonitorResearchDiscoveryInput, response: { 200: MonitorResearchDiscoveryResponse } } },
    (request) => runMonitorResearchDiscovery(pool, request.actor!, request.params.id, request.body, cpuExecutor));

  api.post("/v1/projects/:id/research/mention-matrix",
    { handlerTimeout: 25_000, config: browserAuth, schema: { params: ParamsId, body: MentionMatrixInput, response: { 200: MentionMatrixResponse } } },
    (request) => runMentionMatrix(pool, request.actor!, request.params.id, request.body, cpuExecutor));

  api.post("/v1/intelligence/monitors/:id/research/mention-matrix",
    { handlerTimeout: 25_000, config: browserAuth, schema: { params: ParamsId, body: MonitorMentionMatrixInput, response: { 200: MonitorMentionMatrixResponse } } },
    (request) => runMonitorMentionMatrix(pool, request.actor!, request.params.id, request.body, cpuExecutor));

  api.get("/v1/projects/:id/research/tasks",
    { config: readAuth, schema: { params: ParamsId } },
    (request) => listResearchTasks(pool, request.actor!, request.params.id));

  api.post("/v1/projects/:id/research/tasks",
    { config: browserAuth, schema: { params: ParamsId, body: CreateResearchTaskInput } },
    async (request, reply) => reply.code(202).send({
      task: await createResearchTask(pool, request.actor!, request.params.id, request.body, cpuExecutor, runtime),
    }));

  api.get("/v1/projects/:id/research/tasks/:taskId",
    { config: readAuth, schema: { params: ResearchTaskParams } },
    async (request) => ({ task: await getResearchTask(pool, request.actor!, request.params.id, request.params.taskId) }));

  api.get("/v1/projects/:id/research/tasks/:taskId/result",
    { config: readAuth, schema: { params: ResearchTaskParams } },
    async (request) => ({ result: await getResearchTaskResult(pool, request.actor!, request.params.id, request.params.taskId) }));

  api.post("/v1/projects/:id/research/tasks/:taskId/cancel",
    { config: browserAuth, schema: { params: ResearchTaskParams } },
    async (request) => ({ task: await cancelResearchTask(pool, request.actor!, request.params.id, request.params.taskId, runtime) }));

  api.post("/v1/projects/:id/research/tasks/:taskId/retry",
    { config: browserAuth, schema: { params: ResearchTaskParams } },
    async (request) => ({
      task: await retryResearchTask(pool, request.actor!, request.params.id, request.params.taskId, cpuExecutor, runtime),
    }));

  api.delete("/v1/projects/:id/research/tasks/:taskId",
    { config: browserAuth, schema: { params: ResearchTaskParams } },
    (request) => deleteResearchTask(pool, request.actor!, request.params.id, request.params.taskId, runtime));

  api.get("/v1/projects/:id/research/tasks/:taskId/evidence",
    { config: readAuth, schema: { params: ResearchTaskParams, querystring: ResearchTaskEvidenceQuery } },
    (request) => getResearchTaskEvidence(pool, request.actor!, request.params.id, request.params.taskId, request.query));
}
