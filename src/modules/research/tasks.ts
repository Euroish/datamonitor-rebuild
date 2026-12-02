import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type {
  CreateResearchTaskRequest,
  ResearchTaskResultRecord,
  ResearchTaskStatusRecord,
  L3SentimentSummary,
  L3TopicSummary,
  NormalizedAnalysisScope,
  ResearchTaskStatusValue,
  ResearchTaskTypeValue,
} from "../../../packages/contracts/src/research";
import { fail } from "../../shared/errors";
import { CpuExecutorBusyError, type CpuExecutor } from "../../platform/cpu-executor";
import { transaction } from "../../storage/db";
import { contentVisibility } from "../collection/index";
import { loadProjectAccess } from "../projects/index";
import { buildScopedSql, loadResearchDataVersion, resolveResearchContext } from "./scope";
import {
  SENTIMENT_ALGO_VERSION,
  TOPIC_ALGO_VERSION,
  type L3ItemAssignment,
  type L3SourceDocument,
} from "./algorithms";

interface QueuedResearchTask {
  taskId: string;
  retryCount: number;
  pool: Pool;
  actor: Actor;
  projectId: string;
  cpuExecutor: CpuExecutor;
}

export interface ResearchTaskRuntime {
  enqueue(entry: QueuedResearchTask): void;
  cancel(taskId: string, retryCount?: number): void;
  removeQueued(taskId: string): void;
  stop(): Promise<void>;
}

export function createResearchTaskRuntime(): ResearchTaskRuntime {
  const maxConcurrent = Math.max(1, Number(process.env.RESEARCH_MAX_CONCURRENT_TASKS ?? "2") || 2);
  const activeControllers = new Map<string, { retryCount: number; controller: AbortController }>();
  const pendingQueue: QueuedResearchTask[] = [];
  const activeRuns = new Set<Promise<void>>();
  let runningCount = 0;
  let stopping = false;

  const pump = () => {
    while (!stopping && runningCount < maxConcurrent && pendingQueue.length > 0) {
      const index = pendingQueue.findIndex((entry) => !activeControllers.has(entry.taskId));
      if (index < 0) break;
      const [next] = pendingQueue.splice(index, 1);
      runningCount++;
      const run = executeQueuedTask(next, activeControllers).finally(() => {
        activeRuns.delete(run);
        runningCount = Math.max(0, runningCount - 1);
        setImmediate(pump);
      });
      activeRuns.add(run);
    }
  };

  return {
    enqueue(entry) {
      if (stopping) fail(503, "Research task runtime is stopping");
      pendingQueue.push(entry);
      setImmediate(pump);
    },
    cancel(taskId, retryCount) {
      const active = activeControllers.get(taskId);
      if (active && (retryCount === undefined || active.retryCount === retryCount)) active.controller.abort();
      for (let i = pendingQueue.length - 1; i >= 0; i--) {
        if (pendingQueue[i].taskId === taskId && (retryCount === undefined || pendingQueue[i].retryCount === retryCount)) pendingQueue.splice(i, 1);
      }
    },
    removeQueued(taskId) {
      for (let i = pendingQueue.length - 1; i >= 0; i--) {
        if (pendingQueue[i].taskId === taskId) pendingQueue.splice(i, 1);
      }
    },
    async stop() {
      if (stopping) return;
      stopping = true;
      const queued = pendingQueue.splice(0);
      for (const { controller } of activeControllers.values()) controller.abort();
      await Promise.all(queued.map(({ pool, taskId, retryCount }) => pool.query(
        `UPDATE intel_research_task
         SET status = 'cancelled', progress_stage = 'cancelled', finished_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND status = 'queued' AND retry_count = $2`,
        [taskId, retryCount],
      ).catch(() => undefined)));
      await Promise.all([...activeRuns]);
    },
  };
}

interface TaskRow {
  id: string;
  project_id: string;
  created_by_user_id: string | null;
  task_type: ResearchTaskTypeValue;
  status: ResearchTaskStatusValue;
  scope_hash: string;
  scope_json: NormalizedAnalysisScope;
  config_json: Record<string, unknown>;
  data_version: string;
  algorithm_version: string;
  sample_limit: number;
  sample_count: number;
  progress_pct: number;
  progress_stage: string;
  summary_json: L3SentimentSummary | L3TopicSummary | null;
  error_message: string | null;
  retry_count: number;
  started_at: Date | null;
  finished_at: Date | null;
  created_at: Date;
}

type TaskStatusRow = Pick<TaskRow,
  "id" | "project_id" | "task_type" | "status" | "data_version" | "algorithm_version" |
  "sample_limit" | "sample_count" | "progress_pct" | "progress_stage" | "error_message" |
  "retry_count" | "started_at" | "finished_at" | "created_at"
>;

const TASK_STATUS_COLUMNS = `id, project_id, task_type, status, data_version, algorithm_version,
  sample_limit, sample_count, progress_pct, progress_stage, error_message, retry_count,
  started_at, finished_at, created_at`;

function rowToTaskStatus(row: TaskStatusRow, currentDataVersion: string): ResearchTaskStatusRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    taskType: row.task_type,
    status: row.status,
    dataVersion: row.data_version,
    isStale: row.data_version !== currentDataVersion,
    algorithmVersion: row.algorithm_version,
    sampleLimit: row.sample_limit,
    sampleCount: row.sample_count,
    progressPct: row.progress_pct,
    progressStage: row.progress_stage,
    resultAvailable: row.status === "succeeded",
    errorMessage: row.error_message,
    retryCount: row.retry_count,
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at ? row.started_at.toISOString() : null,
    finishedAt: row.finished_at ? row.finished_at.toISOString() : null,
  };
}

async function executeQueuedTask(
  entry: QueuedResearchTask,
  activeControllers: Map<string, { retryCount: number; controller: AbortController }>,
) {
  const { taskId, retryCount, pool, actor, projectId, cpuExecutor } = entry;
  const controller = new AbortController();
  activeControllers.set(taskId, { retryCount, controller });

  try {
    // Claim queued row (if cancelled in queue, skip execution)
    const { rows: [claimed] } = await pool.query<TaskRow>(
      `UPDATE intel_research_task
       SET status = 'running',
           progress_pct = 10,
           progress_stage = 'loading_samples',
           started_at = COALESCE(started_at, NOW()),
           updated_at = NOW()
       WHERE id = $1 AND project_id = $2 AND status = 'queued' AND retry_count = $3
       RETURNING *`,
      [taskId, projectId, retryCount],
    );
    if (!claimed) return;

    const scopeInput = {
      ...(claimed.scope_json.selectedBatchIds.length
        ? { batchIds: claimed.scope_json.selectedBatchIds }
        : claimed.scope_json.selectedSourceIds.length
          ? { sourceIds: claimed.scope_json.selectedSourceIds }
          : {}),
      ...(claimed.scope_json.from ? { from: claimed.scope_json.from } : {}),
      ...(claimed.scope_json.to ? { to: claimed.scope_json.to } : {}),
      timeBasis: claimed.scope_json.timeBasis,
      ...(claimed.scope_json.platforms.length ? { platforms: claimed.scope_json.platforms } : {}),
      ...(claimed.scope_json.kinds.length ? { kinds: claimed.scope_json.kinds } : {}),
      ...(claimed.scope_json.communities.length ? { communities: claimed.scope_json.communities } : {}),
      ...(claimed.scope_json.languages.length ? { languages: claimed.scope_json.languages } : {}),
      ...(claimed.scope_json.signal ? { signal: claimed.scope_json.signal } : {}),
      threadAware: claimed.scope_json.threadAware,
      includeUndated: claimed.scope_json.includeUndated,
      lang: (claimed.config_json?.lang as "zh" | "en") ?? "zh",
    };

    const ctx = await resolveResearchContext(pool, actor, projectId, scopeInput);
    if (ctx.scope.emptySelection) {
      await pool.query(
        `UPDATE intel_research_task
         SET status = 'failed', error_message = 'Selected scope contains 0 targets or batches', finished_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND status = 'running' AND retry_count = $2`,
        [taskId, retryCount],
      );
      return;
    }

    const { cteSql, values } = buildScopedSql(actor, ctx);
    const tsExpr = ctx.scope.timeBasis === "collected" ? "dc.first_seen_at" : "dc.created_at_source";

    let sampleCount = 0;
    let byteBudgetReached = false;
    const loadJob = async () => {
      const docsRes = await pool.query<{
        id: string;
        platform: "reddit" | "x" | "bluesky" | "web";
        title: string | null;
        body_text: string | null;
        ts_utc: Date | null;
        engagement_score: number;
        target_pairs: Array<{ key: string; label: string }>;
        byte_budget_reached: boolean;
      }>(
        `${cteSql},
         ranked AS MATERIALIZED (
           SELECT dc.id, dc.platform, ${tsExpr} AS ts_utc, dc.engagement_score,
                  COALESCE(dc.created_at_source, dc.first_seen_at) AS rank_time
           FROM dedup_content dc
           ORDER BY dc.engagement_score DESC, rank_time DESC, dc.id
           LIMIT $${values.length + 1}
         ), doc_targets AS (
           SELECT m.content_id,
                  JSONB_AGG(DISTINCT JSONB_BUILD_OBJECT('key', m.target_key, 'label', m.target_label)) AS target_pairs
           FROM ranked r JOIN scoped_memberships m ON m.content_id = r.id
           GROUP BY m.content_id
         ), projected AS (
           SELECT r.*, LEFT(c.title, 512) AS title, LEFT(COALESCE(NULLIF(c.body_text, ''), c.clean_excerpt), 4000) AS body_text,
                  COALESCE(dt.target_pairs, '[]'::jsonb) AS target_pairs
           FROM ranked r JOIN content c ON c.id = r.id
           LEFT JOIN doc_targets dt ON dt.content_id = r.id
         ), budgeted AS MATERIALIZED (
           SELECT p.*, SUM(COALESCE(octet_length(title), 0) + COALESCE(octet_length(body_text), 0)
                    + octet_length(target_pairs::text) + 128) OVER (ORDER BY engagement_score DESC, rank_time DESC, id) AS input_bytes
           FROM projected p
         )
         SELECT *, EXISTS (SELECT 1 FROM budgeted WHERE input_bytes > 8388608) AS byte_budget_reached
         FROM budgeted WHERE input_bytes <= 8388608
         ORDER BY engagement_score DESC, rank_time DESC, id`,
        [...values, claimed.sample_limit],
      );

      if (controller.signal.aborted) {
        throw new Error("Task cancelled");
      }

      const docs: L3SourceDocument[] = docsRes.rows.map((r) => ({
        id: r.id,
        platform: r.platform,
        title: r.title,
        text: r.body_text ?? "",
        bucket: r.ts_utc ? r.ts_utc.toISOString().slice(0, 10) : null,
        targetKeys: Array.isArray(r.target_pairs) ? r.target_pairs : [],
        engagementScore: Number(r.engagement_score ?? 0),
      }));

      const lang = (claimed.config_json?.lang as "zh" | "en") ?? "zh";
      await pool.query(
        `UPDATE intel_research_task
         SET progress_pct = 20, progress_stage = 'analyzing', updated_at = NOW()
         WHERE id = $1 AND status = 'running' AND retry_count = $2`,
        [taskId, retryCount],
      );
      sampleCount = docs.length;
      byteBudgetReached = docsRes.rows[0]?.byte_budget_reached ?? false;
      return {
        sourceEntry: "src/modules/research/worker.ts",
        compiledEntry: "dist/src/modules/research/worker.js",
        workerData: {
          taskType: claimed.task_type,
          docs,
          lang,
          numTopics: Number(claimed.config_json?.numTopics ?? 5) || 5,
          maxVocab: Number(claimed.config_json?.maxVocab ?? 400) || 400,
        },
        timeoutMs: 120_000,
        memoryMb: 384,
        signal: controller.signal,
      };
    };
    let result: { summary: L3SentimentSummary | L3TopicSummary; items: L3ItemAssignment[] };
    for (;;) {
      try {
        result = await cpuExecutor.run(loadJob);
        break;
      } catch (error) {
        // This task already has a bounded runtime slot; a full shared CPU queue
        // means it has not started, rather than that the accepted task failed.
        if (!(error instanceof CpuExecutorBusyError)) throw error;
        await sleep(100, undefined, { signal: controller.signal });
      }
    }

    if (controller.signal.aborted) {
      throw new Error("Task cancelled");
    }

    // Persist items and summary atomically
    await transaction(pool, async (client) => {
      const { rows: [curRow] } = await client.query<{ status: string; retry_count: number }>(
        `SELECT status, retry_count FROM intel_research_task WHERE id = $1 FOR UPDATE`,
        [taskId],
      );
      if (!curRow || curRow.status !== "running" || curRow.retry_count !== retryCount || controller.signal.aborted) {
        return;
      }

      await client.query(`DELETE FROM intel_research_task_item WHERE task_id = $1`, [taskId]);

      if (result.items.length > 0) {
        const contentIds = result.items.map((it) => it.contentId);
        const sentLabels = result.items.map((it) => it.sentimentLabel ?? null);
        const sentScores = result.items.map((it) => it.sentimentScore ?? null);
        const topicIdx = result.items.map((it) => it.topicIndex ?? null);
        const topicScores = result.items.map((it) => it.topicScore ?? null);
        await client.query(
          `INSERT INTO intel_research_task_item(
             task_id, content_id, sentiment_label, sentiment_score, topic_index, topic_score
           )
           SELECT $1, cid, sl, ss, ti, ts
           FROM UNNEST($2::uuid[], $3::text[], $4::double precision[], $5::int[], $6::double precision[])
             AS t(cid, sl, ss, ti, ts)
           ON CONFLICT (task_id, content_id) DO UPDATE SET
             sentiment_label = EXCLUDED.sentiment_label,
             sentiment_score = EXCLUDED.sentiment_score,
             topic_index = EXCLUDED.topic_index,
             topic_score = EXCLUDED.topic_score`,
          [taskId, contentIds, sentLabels, sentScores, topicIdx, topicScores],
        );
      }

      if (controller.signal.aborted) throw new Error("Task cancelled");
      await client.query(
        `UPDATE intel_research_task
         SET status = 'succeeded',
             progress_pct = 100,
             progress_stage = 'completed',
             sample_count = $2,
             summary_json = $3::jsonb,
             finished_at = NOW(),
             updated_at = NOW()
         WHERE id = $1 AND status = 'running' AND retry_count = $4`,
        [taskId, sampleCount, JSON.stringify({ ...result.summary, inputLimits: { byteBudgetReached, maxTitleChars: 512, maxBodyChars: 4000 } }), retryCount],
      );
    });
  } catch (err) {
    const isCancel = controller.signal.aborted || (err instanceof Error && err.message === "Task cancelled");
    if (isCancel) {
      await pool.query(
        `UPDATE intel_research_task
         SET status = 'cancelled', progress_stage = 'cancelled', finished_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND status IN ('queued', 'running') AND retry_count = $2`,
        [taskId, retryCount],
      ).catch(() => undefined);
    } else {
      const msg = err instanceof Error ? err.message : "Unknown task execution failure";
      await pool.query(
        `UPDATE intel_research_task
         SET status = 'failed', progress_stage = 'failed', error_message = $2, finished_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND status IN ('queued', 'running') AND retry_count = $3`,
        [taskId, msg.slice(0, 400), retryCount],
      ).catch(() => undefined);
    }
  } finally {
    if (activeControllers.get(taskId)?.controller === controller) activeControllers.delete(taskId);
  }
}

export async function listResearchTasks(
  pool: Pool,
  actor: Actor,
  projectId: string,
): Promise<{ dataVersion: string; tasks: ResearchTaskStatusRecord[] }> {
  const { dataVersion } = await loadResearchDataVersion(pool, actor, projectId);
  const { rows } = await pool.query<TaskStatusRow>(
    `SELECT ${TASK_STATUS_COLUMNS} FROM intel_research_task
     WHERE project_id = $1
     ORDER BY created_at DESC
     LIMIT 30`,
    [projectId],
  );
  return {
    dataVersion,
    tasks: rows.map((r) => rowToTaskStatus(r, dataVersion)),
  };
}

export async function getResearchTask(
  pool: Pool,
  actor: Actor,
  projectId: string,
  taskId: string,
): Promise<ResearchTaskStatusRecord> {
  const { dataVersion } = await loadResearchDataVersion(pool, actor, projectId);
  const { rows: [row] } = await pool.query<TaskStatusRow>(
    `SELECT ${TASK_STATUS_COLUMNS} FROM intel_research_task WHERE id = $1 AND project_id = $2`,
    [taskId, projectId],
  );
  if (!row) fail(404, "Research task not found");
  return rowToTaskStatus(row, dataVersion);
}

export async function getResearchTaskResult(
  pool: Pool,
  actor: Actor,
  projectId: string,
  taskId: string,
): Promise<ResearchTaskResultRecord> {
  const { dataVersion } = await loadResearchDataVersion(pool, actor, projectId);
  const { rows: [row] } = await pool.query<TaskRow>(
    `SELECT ${TASK_STATUS_COLUMNS}, scope_json, config_json, summary_json
     FROM intel_research_task WHERE id = $1 AND project_id = $2`,
    [taskId, projectId],
  );
  if (!row) fail(404, "Research task not found");
  if (row.status !== "succeeded" || !row.summary_json) fail(409, "Research task result is not available");
  return {
    task: rowToTaskStatus(row, dataVersion),
    scope: row.scope_json,
    config: row.config_json ?? {},
    summary: row.summary_json,
  };
}

async function lockTaskProject(client: PoolClient, actor: Actor, projectId: string) {
  const locked = await client.query("SELECT id FROM monitor_project WHERE id=$1 FOR UPDATE", [projectId]);
  if (!locked.rowCount) fail(404, "Project not found");
  return loadProjectAccess(client, actor, projectId);
}

async function requireTaskCapacity(client: PoolClient, projectId: string) {
  const { rows: [activeCnt] } = await client.query<{ cnt: number }>(
    `SELECT COUNT(*)::int AS cnt FROM intel_research_task
     WHERE project_id = $1 AND status IN ('queued', 'running')`,
    [projectId],
  );
  if ((activeCnt?.cnt ?? 0) >= 5) {
    fail(429, "当前项目同时排队的深入分析任务较多，请等待部分完成后再发起新任务。");
  }
}

export async function createResearchTask(
  pool: Pool,
  actor: Actor,
  projectId: string,
  input: CreateResearchTaskRequest,
  cpuExecutor: CpuExecutor,
  runtime: ResearchTaskRuntime,
): Promise<ResearchTaskStatusRecord> {
  const ctx = await resolveResearchContext(pool, actor, projectId, input.scope);
  if (ctx.scope.emptySelection) {
    fail(422, "请至少选择一个关键词或数据批次后再启动深入分析任务。");
  }

  const taskId = randomUUID();
  const sampleLimit = Math.max(20, Math.min(50_000, input.config?.sampleLimit ?? 3000));
  const algorithmVersion = input.taskType === "sentiment" ? SENTIMENT_ALGO_VERSION : TOPIC_ALGO_VERSION;
  const configJson = {
    ...(input.config ?? {}),
    lang: input.scope.lang ?? "zh",
  };
  const scopeHash = createHash("sha256")
    .update(JSON.stringify([ctx.scope, input.taskType, configJson]))
    .digest("hex")
    .slice(0, 32);

  const inserted = await transaction(pool, async (client) => {
    const currentProject = await lockTaskProject(client, actor, projectId);
    if (currentProject.revision !== ctx.revision) fail(409, "Project changed during task admission; retry");
    await requireTaskCapacity(client, projectId);
    const { rows: [row] } = await client.query<TaskStatusRow>(
      `INSERT INTO intel_research_task(
         id, project_id, created_by_user_id, task_type, status, scope_hash, scope_json,
         config_json, data_version, algorithm_version, sample_limit, progress_pct, progress_stage
       ) VALUES ($1, $2, $3, $4, 'queued', $5, $6::jsonb, $7::jsonb, $8, $9, $10, 0, 'queued')
       RETURNING ${TASK_STATUS_COLUMNS}`,
      [taskId, projectId, actor.userId ?? null, input.taskType, scopeHash, JSON.stringify(ctx.scope),
        JSON.stringify(configJson), ctx.dataVersion, algorithmVersion, sampleLimit],
    );
    return row;
  });

  runtime.enqueue({ taskId, retryCount: inserted.retry_count, pool, actor, projectId, cpuExecutor });

  return rowToTaskStatus(inserted, ctx.dataVersion);
}

export async function cancelResearchTask(
  pool: Pool,
  actor: Actor,
  projectId: string,
  taskId: string,
  runtime: ResearchTaskRuntime,
): Promise<ResearchTaskStatusRecord> {
  const { dataVersion } = await loadResearchDataVersion(pool, actor, projectId);

  const updated = await transaction(pool, async (client) => {
    await lockTaskProject(client, actor, projectId);
    const { rows: [existing] } = await client.query<{ status: ResearchTaskStatusValue; retry_count: number }>(
      "SELECT status,retry_count FROM intel_research_task WHERE id=$1 AND project_id=$2 FOR UPDATE", [taskId, projectId],
    );
    if (!existing) fail(404, "Research task not found");
    const { rows: [row] } = await client.query<TaskStatusRow>(
      `UPDATE intel_research_task
       SET status = CASE WHEN status IN ('queued', 'running') THEN 'cancelled' ELSE status END,
           progress_stage = CASE WHEN status IN ('queued', 'running') THEN 'cancelled' ELSE progress_stage END,
           finished_at = CASE WHEN status IN ('queued', 'running') THEN NOW() ELSE finished_at END,
           updated_at = NOW()
       WHERE id = $1 AND project_id = $2
       RETURNING ${TASK_STATUS_COLUMNS}`,
      [taskId, projectId],
    );
    if (!row) fail(404, "Research task not found");
    return { row, cancelledGeneration: existing.status === "queued" || existing.status === "running" ? existing.retry_count : null };
  });
  if (updated.cancelledGeneration !== null) runtime.cancel(taskId, updated.cancelledGeneration);
  return rowToTaskStatus(updated.row, dataVersion);
}

export async function retryResearchTask(
  pool: Pool,
  actor: Actor,
  projectId: string,
  taskId: string,
  cpuExecutor: CpuExecutor,
  runtime: ResearchTaskRuntime,
): Promise<ResearchTaskStatusRecord> {
  const ctx = await loadResearchDataVersion(pool, actor, projectId);
  const result = await transaction(pool, async (client) => {
    const currentProject = await lockTaskProject(client, actor, projectId);
    if (currentProject.revision !== ctx.project.revision) fail(409, "Project changed during task admission; retry");
    const { rows: [existing] } = await client.query<TaskStatusRow>(
      `SELECT ${TASK_STATUS_COLUMNS} FROM intel_research_task WHERE id = $1 AND project_id = $2 FOR UPDATE`,
      [taskId, projectId],
    );
    if (!existing) fail(404, "Research task not found");
    if (existing.status === "queued" || existing.status === "running") return { row: existing, enqueue: false };
    await requireTaskCapacity(client, projectId);
    const { rows: [row] } = await client.query<TaskStatusRow>(
      `UPDATE intel_research_task
       SET status = 'queued', progress_pct = 0, progress_stage = 'queued', error_message = NULL,
           summary_json = NULL, data_version = $3, retry_count = retry_count + 1,
           started_at = NULL, finished_at = NULL, updated_at = NOW()
       WHERE id = $1 AND project_id = $2
       RETURNING ${TASK_STATUS_COLUMNS}`,
      [taskId, projectId, ctx.dataVersion],
    );
    return { row, enqueue: true };
  });
  if (result.enqueue) runtime.enqueue({ taskId, retryCount: result.row.retry_count, pool, actor, projectId, cpuExecutor });
  return rowToTaskStatus(result.row, ctx.dataVersion);
}

export async function deleteResearchTask(
  pool: Pool,
  actor: Actor,
  projectId: string,
  taskId: string,
  runtime: ResearchTaskRuntime,
): Promise<{ deleted: true; taskId: string }> {
  await loadProjectAccess(pool, actor, projectId);
  await transaction(pool, async (client) => {
    await lockTaskProject(client, actor, projectId);
    const { rowCount } = await client.query(
      `DELETE FROM intel_research_task WHERE id = $1 AND project_id = $2`,
      [taskId, projectId],
    );
    if (!rowCount) fail(404, "Research task not found");
  });
  runtime.cancel(taskId);
  return { deleted: true, taskId };
}

export async function getResearchTaskEvidence(
  pool: Pool,
  actor: Actor,
  projectId: string,
  taskId: string,
  query: {
    sentiment?: "positive" | "neutral" | "negative" | "unclassified";
    topicIndex?: number;
    limit?: number;
    offset?: number;
  },
) {
  const task = await getResearchTask(pool, actor, projectId, taskId);
  const limit = Math.max(1, Math.min(100, query.limit ?? 30));
  const offset = Math.max(0, query.offset ?? 0);

  const conds = ["ti.task_id = $1", "c.availability = 'available'"];
  const values: unknown[] = [taskId];
  if (query.sentiment) {
    values.push(query.sentiment);
    conds.push(`ti.sentiment_label = $${values.length}`);
  }
  if (query.topicIndex !== undefined) {
    values.push(query.topicIndex);
    conds.push(`ti.topic_index = $${values.length}`);
  }
  const visClause = contentVisibility(actor).contains(
    (v) => `$${values.push(v)}`,
    "c.id",
  );
  conds.push(visClause);
  const whereSql = conds.join(" AND ");

  const [rowsRes, countRes] = await Promise.all([
    pool.query<{
      content_id: string;
      platform: string;
      kind: string;
      external_id: string;
      title: string | null;
      clean_excerpt: string | null;
      url: string | null;
      author_handle: string | null;
      community_name: string | null;
      created_at_source: Date | null;
      metric_score: number | null;
      metric_likes: number | null;
      metric_comments: number | null;
      engagement_score: number;
      sentiment_label: string | null;
      sentiment_score: number | null;
      topic_index: number | null;
      topic_score: number | null;
    }>(
      `SELECT
         c.id AS content_id,
         s.code AS platform,
         c.kind,
         c.external_id,
         c.title,
         COALESCE(c.clean_excerpt, LEFT(c.body_text, 280)) AS clean_excerpt,
         COALESCE(c.permalink, c.url) AS url,
         c.author_handle,
         c.community_name,
         c.created_at_source,
         c.metric_score,
         c.metric_likes,
         c.metric_comments,
         c.engagement_score,
         ti.sentiment_label,
         ti.sentiment_score,
         ti.topic_index,
         ti.topic_score
       FROM intel_research_task_item ti
       JOIN content c ON c.id = ti.content_id
       JOIN source s ON s.id = c.source_id
       WHERE ${whereSql}
       ORDER BY c.engagement_score DESC, COALESCE(c.created_at_source, c.first_seen_at) DESC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, limit, offset],
    ),
    pool.query<{ total: number }>(
      `SELECT COUNT(*)::int AS total
       FROM intel_research_task_item ti
       JOIN content c ON c.id = ti.content_id
       WHERE ${whereSql}`,
      values,
    ),
  ]);

  return {
    task: {
      id: task.id,
      taskType: task.taskType,
      status: task.status,
      isStale: task.isStale,
      sampleCount: task.sampleCount,
    },
    total: countRes.rows[0]?.total ?? 0,
    limit,
    offset,
    items: rowsRes.rows.map((r) => ({
      id: r.content_id,
      platform: r.platform,
      kind: r.kind,
      externalId: r.external_id,
      title: r.title,
      text: r.clean_excerpt,
      url: r.url,
      authorHandle: r.author_handle,
      communityName: r.community_name,
      publishedAt: r.created_at_source ? r.created_at_source.toISOString() : null,
      metricScore: r.metric_score,
      metricLikes: r.metric_likes,
      metricComments: r.metric_comments,
      engagementScore: Number(r.engagement_score ?? 0),
      sentimentLabel: r.sentiment_label,
      sentimentScore: r.sentiment_score,
      topicIndex: r.topic_index,
      topicScore: r.topic_score,
    })),
  };
}
