import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type {
  AnalysisScopeRequest,
  CreateResearchTaskRequest,
  ResearchTaskResultRecord,
  ResearchTaskStatusRecord,
  L3SentimentSummary,
  L3TopicSummary,
  NormalizedAnalysisScope,
  ResearchTaskStatusValue,
  ResearchTaskTypeValue,
} from "../../../packages/contracts/src/research";
import { canonical } from "../../shared/canonical";
import { fail } from "../../shared/errors";
import { CpuExecutorBusyError, type CpuExecutor } from "../../platform/cpu-executor";
import { transaction } from "../../storage/db";
import { withResearchRead } from "./read-gate";
import { createPgNotifier, notifyChannel } from "../../platform/pg-notify";
import { refreshBrowserActor, refreshMachineReadActor } from "../access/index";
import { contentVisibility } from "../collection/index";
import { loadProjectAccess } from "../projects/index";
import { buildScopedSql, loadResearchDataVersion, resolveResearchContext, type ResolvedResearchContext } from "./scope";
import {
  SENTIMENT_ALGO_VERSION,
  TOPIC_ALGO_VERSION,
  type L3ItemAssignment,
  type L3SourceDocument,
} from "./algorithms";

export interface ResearchTaskRuntime {
  start(): void;
  wake(): void;
  cancel(taskId: string, retryCount?: number): void;
  stop(): Promise<void>;
}

export function createResearchTaskRuntime(pool: Pool, cpuExecutor: CpuExecutor, onError: (error: unknown) => void = () => {}): ResearchTaskRuntime {
  const maxConcurrent = Math.max(1, Math.min(2, Number(process.env.RESEARCH_MAX_CONCURRENT_TASKS ?? "2") || 2));
  const activeControllers = new Map<string, { retryCount: number; controller: AbortController }>();
  const activeRuns = new Set<Promise<void>>();
  let runningCount = 0;
  let stopping = false;
  let started = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let polling: Promise<void> | undefined;
  let stopPromise: Promise<void> | undefined;
  let notifier: ReturnType<typeof createPgNotifier> | undefined;
  let wakeRequested = false;

  const wake = () => {
    if (!started || stopping) return;
    if (polling) { wakeRequested = true; return; }
    wakeRequested = false;
    polling = (async () => {
      while (!stopping && runningCount < maxConcurrent) {
        const token = randomUUID();
        const { rows: [claimed] } = await pool.query<TaskRow>(
          `WITH candidate AS (
             SELECT id FROM intel_research_task
             WHERE status IN ('queued','running')
               AND (status='queued' OR lease_until IS NULL OR lease_until <= clock_timestamp())
               AND NOT (id = ANY($2::uuid[]))
             ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
           )
           UPDATE intel_research_task task
           SET status='running', progress_pct=10, progress_stage='loading_samples',
               started_at=COALESCE(started_at, clock_timestamp()), updated_at=clock_timestamp(),
               lease_token=$1, lease_until=clock_timestamp()+interval '30 seconds'
           FROM candidate WHERE task.id=candidate.id RETURNING task.*`,
          [token, [...activeControllers.keys()]],
        );
        if (!claimed) break;
        if (stopping) {
          await pool.query(`UPDATE intel_research_task SET status='queued', progress_pct=0, progress_stage='queued',
            lease_token=NULL, lease_until=NULL, updated_at=clock_timestamp() WHERE id=$1 AND lease_token=$2`, [claimed.id, token]);
          break;
        }
        runningCount++;
        const run = executeClaimedTask(pool, cpuExecutor, claimed, token, activeControllers, () => stopping).finally(() => {
          activeRuns.delete(run);
          runningCount--;
          setImmediate(wake);
        });
        activeRuns.add(run);
      }
    })().catch(onError).finally(() => {
      polling = undefined;
      if (wakeRequested) setImmediate(wake);
    });
  };

  return {
    start() {
      if (started || stopping) return;
      started = true;
      notifier = createPgNotifier((pool as { options?: { connectionString?: string } }).options?.connectionString, "research_tasks_ready", wake, onError);
      timer = setInterval(wake, 30_000);
      timer.unref();
      wake();
    },
    wake,
    cancel(taskId, retryCount) {
      const active = activeControllers.get(taskId);
      if (active && (retryCount === undefined || active.retryCount === retryCount)) active.controller.abort();
    },
    stop() {
      if (stopPromise) return stopPromise;
      stopping = true;
      clearInterval(timer);
      stopPromise = (async () => {
        await notifier?.close();
        await polling;
        for (const { controller } of activeControllers.values()) controller.abort();
        await Promise.all([...activeRuns]);
      })();
      return stopPromise;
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
  input_fingerprint: string | null;
  execution_user_id: string | null;
  execution_session_id: string | null;
  execution_role: Actor["role"] | null;
  request_hash: string | null;
  lease_token: string | null;
  expires_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  created_at: Date;
}

type TaskStatusRow = Pick<TaskRow,
  "id" | "project_id" | "task_type" | "status" | "data_version" | "algorithm_version" |
  "sample_limit" | "sample_count" | "progress_pct" | "progress_stage" | "error_message" |
  "retry_count" | "started_at" | "finished_at" | "created_at" | "input_fingerprint" | "expires_at" | "scope_json"
>;

const TASK_STATUS_COLUMNS = `id, project_id, task_type, status, data_version, algorithm_version,
  sample_limit, sample_count, progress_pct, progress_stage, error_message, retry_count,
  started_at, finished_at, created_at, input_fingerprint, expires_at, scope_json`;

function rowToTaskStatus(row: TaskStatusRow, currentDataVersion: string, resultAvailable = false): ResearchTaskStatusRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    taskType: row.task_type,
    status: row.status,
    dataVersion: row.data_version,
    isStale: row.data_version !== currentDataVersion,
    algorithmVersion: row.algorithm_version,
    sampleLimit: row.sample_limit,
    sampleCount: resultAvailable ? row.sample_count : null,
    progressPct: row.progress_pct,
    progressStage: row.progress_stage,
    resultAvailable,
    errorMessage: row.error_message,
    retryCount: row.retry_count,
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at ? row.started_at.toISOString() : null,
    finishedAt: row.finished_at ? row.finished_at.toISOString() : null,
  };
}

function scopeInputForTask(scope: NormalizedAnalysisScope): AnalysisScopeRequest {
  if (!Array.isArray(scope?.selectedBatchIds) || !Array.isArray(scope?.selectedSourceIds) ||
      !Array.isArray(scope?.selectedTargetKeys)) fail(409, "Research task input cannot be verified; retry the task");
  return {
    ...(scope.selectedBatchIds.length ? { batchIds: scope.selectedBatchIds } : { sourceIds: scope.selectedSourceIds }),
    ...(scope.from ? { from: scope.from } : {}), ...(scope.to ? { to: scope.to } : {}),
    timeBasis: scope.timeBasis, platforms: scope.platforms, kinds: scope.kinds,
    communities: scope.communities, languages: scope.languages,
    ...(scope.signal ? { signal: scope.signal } : {}),
    threadAware: scope.threadAware, bucket: scope.bucket, includeUndated: scope.includeUndated,
  };
}

function scopeIdentity(scope: NormalizedAnalysisScope): string {
  return JSON.stringify([scope.emptySelection, scope.selectedTargetKeys, scope.selectedSourceIds, scope.selectedBatchIds,
    scope.from, scope.to, scope.timeBasis, scope.platforms, scope.kinds, scope.communities, scope.languages,
    scope.signal, scope.threadAware, scope.bucket, scope.includeUndated]);
}

function taskInputFingerprint(ctx: ResolvedResearchContext, docs: L3SourceDocument[]): string {
  const mappings = ctx.useBatchMappings ? ctx.effectiveBatchMappings : ctx.effectiveSourceMappings;
  const normalizedDocs = docs.map(doc => ({ ...doc,
    targetKeys: [...doc.targetKeys].sort((a, b) => a.key.localeCompare(b.key) || a.label.localeCompare(b.label)),
  })).sort((a, b) => a.id.localeCompare(b.id));
  return createHash("sha256").update(JSON.stringify([
    scopeIdentity(ctx.scope), ctx.dataset, mappings.map(mapping => JSON.stringify(mapping)).sort(), normalizedDocs,
  ])).digest("hex");
}

type TaskDocumentRow = {
  id: string; platform: L3SourceDocument["platform"]; title: string | null; body_text: string | null;
  ts_utc: Date | null; engagement_score: number; target_pairs: Array<{ key: string; label: string }>;
};

function taskDocument(row: TaskDocumentRow): L3SourceDocument {
  return { id: row.id, platform: row.platform, title: row.title, text: row.body_text ?? "",
    bucket: row.ts_utc ? row.ts_utc.toISOString().slice(0, 10) : null,
    targetKeys: Array.isArray(row.target_pairs) ? row.target_pairs : [], engagementScore: Number(row.engagement_score ?? 0) };
}

async function verifyTaskInputs(
  db: Pool | PoolClient, actor: Actor, projectId: string, scope: NormalizedAnalysisScope,
  expected: string | null, contentIds: string[],
): Promise<void> {
  if (!expected) fail(409, "Research task input cannot be verified; retry the task");
  const currentActor = actor.clientKind === "browser"
    ? await refreshBrowserActor(db, actor)
    : await refreshMachineReadActor(db, actor);
  const ctx = await resolveResearchContext(db, currentActor, projectId, scopeInputForTask(scope));
  if (scopeIdentity(ctx.scope) !== scopeIdentity(scope)) fail(409, "Research task scope changed; retry the task");
  const { cteSql, values } = buildScopedSql(currentActor, ctx, { contentIds });
  const tsExpr = ctx.scope.timeBasis === "collected" ? "dc.first_seen_at" : "dc.created_at_source";
  const { rows } = await db.query<TaskDocumentRow>(
    `${cteSql}, selected AS MATERIALIZED (
       SELECT dc.id, dc.platform, ${tsExpr} AS ts_utc, dc.engagement_score
       FROM dedup_content dc
     ), doc_targets AS (
       SELECT m.content_id, JSONB_AGG(DISTINCT JSONB_BUILD_OBJECT('key', m.target_key, 'label', m.target_label)) AS target_pairs
       FROM selected s JOIN scoped_memberships m ON m.content_id=s.id GROUP BY m.content_id
     )
     SELECT s.*, LEFT(c.title,512) AS title, LEFT(COALESCE(NULLIF(c.body_text,''),c.clean_excerpt),4000) AS body_text,
            COALESCE(dt.target_pairs,'[]'::jsonb) AS target_pairs
     FROM selected s JOIN content c ON c.id=s.id LEFT JOIN doc_targets dt ON dt.content_id=s.id`,
    values,
  );
  if (rows.length !== contentIds.length || taskInputFingerprint(ctx, rows.map(taskDocument)) !== expected) {
    fail(409, "Research task input changed or is no longer authorized; retry the task");
  }
}

async function taskResultAvailable(db: Pool | PoolClient, actor: Actor, row: TaskStatusRow): Promise<boolean> {
  if (row.status !== "succeeded" || !row.input_fingerprint || row.expires_at.getTime() <= Date.now()) return false;
  const { rows } = await db.query<{ content_id: string }>("SELECT content_id FROM intel_research_task_item WHERE task_id=$1", [row.id]);
  if (rows.length !== row.sample_count) return false;
  try {
    await verifyTaskInputs(db, actor, row.project_id, row.scope_json, row.input_fingerprint, rows.map(item => item.content_id));
    return true;
  } catch (error) {
    if (typeof error === "object" && error !== null && "statusCode" in error &&
        [403, 404, 409, 410, 422].includes(Number(error.statusCode))) return false;
    throw error;
  }
}

async function executeClaimedTask(
  pool: Pool, cpuExecutor: CpuExecutor, claimed: TaskRow, token: string,
  activeControllers: Map<string, { retryCount: number; controller: AbortController }>,
  isStopping: () => boolean,
) {
  const taskId = claimed.id, projectId = claimed.project_id, retryCount = claimed.retry_count;
  const controller = new AbortController();
  activeControllers.set(taskId, { retryCount, controller });
  let renewal: Promise<void> | undefined;
  const heartbeat = setInterval(() => {
    if (renewal) return;
    renewal = pool.query(
      `UPDATE intel_research_task SET lease_until=clock_timestamp()+interval '30 seconds'
       WHERE id=$1 AND status='running' AND retry_count=$2 AND lease_token=$3 AND lease_until>clock_timestamp()`,
      [taskId, retryCount, token],
    ).then(result => { if (!result.rowCount) controller.abort(); }, () => { controller.abort(); })
      .finally(() => { renewal = undefined; });
  }, 5000);
  heartbeat.unref();

  try {
    if (!claimed.execution_user_id || !claimed.execution_session_id || !claimed.execution_role) {
      fail(409, "Research task has no verifiable execution session; retry the task");
    }
    const actor: Actor = { userId: claimed.execution_user_id, sessionId: claimed.execution_session_id,
      role: claimed.execution_role, clientKind: "browser", email: "", scopes: [], allowedSourceIds: null };
    const { currentActor, ctx } = await transaction(pool, async (client) => {
      await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const currentActor = await refreshBrowserActor(client, actor);
      const ctx = await resolveResearchContext(client, currentActor, projectId, scopeInputForTask(claimed.scope_json));
      return { currentActor, ctx };
    }, controller.signal);
    if (scopeIdentity(ctx.scope) !== scopeIdentity(claimed.scope_json)) fail(409, "Research task scope changed; retry the task");
    if (ctx.scope.emptySelection) {
      await pool.query(
        `UPDATE intel_research_task
         SET status = 'failed', error_message = 'Selected scope contains 0 targets or batches', finished_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND status = 'running' AND retry_count = $2 AND lease_token=$3 AND lease_until>clock_timestamp()`,
        [taskId, retryCount, token],
      );
      return;
    }

    const { cteSql, values } = buildScopedSql(currentActor, ctx);
    const tsExpr = ctx.scope.timeBasis === "collected" ? "dc.first_seen_at" : "dc.created_at_source";

    let sampleCount = 0;
    let byteBudgetReached = false;
    let inputFingerprint: string | null = null;
    let sampledIds: string[] = [];
    const loadJob = async (readSignal: AbortSignal) => {
      const docsRes = await transaction(pool, async (client) => {
        await client.query("SET LOCAL statement_timeout = '8000'");
        return client.query<{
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
      }, readSignal);

      if (controller.signal.aborted) {
        throw new Error("Task cancelled");
      }

      const docs = docsRes.rows.map(taskDocument);
      sampledIds = docs.map(doc => doc.id);
      inputFingerprint = taskInputFingerprint(ctx, docs);

      const lang = (claimed.config_json?.lang as "zh" | "en") ?? "zh";
      const progress = await pool.query(
        `UPDATE intel_research_task
         SET progress_pct = 20, progress_stage = 'analyzing', updated_at = NOW()
         WHERE id = $1 AND status = 'running' AND retry_count = $2 AND lease_token=$3 AND lease_until>clock_timestamp()`,
        [taskId, retryCount, token],
      );
      if (!progress.rowCount) throw new Error("Task lease lost");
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
        lane: "background" as const,
        signal: controller.signal,
      };
    };
    const job = await withResearchRead(loadJob, controller.signal);
    let result: { summary: L3SentimentSummary | L3TopicSummary; items: L3ItemAssignment[] };
    for (;;) {
      try {
        result = await cpuExecutor.run(job, controller.signal);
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
      const { rows: [curRow] } = await client.query<{ status: string; retry_count: number; lease_token: string; lease_valid: boolean }>(
        `SELECT status, retry_count, lease_token, lease_until>clock_timestamp() AS lease_valid
         FROM intel_research_task WHERE id = $1 FOR UPDATE`,
        [taskId],
      );
      if (!curRow || curRow.status !== "running" || curRow.retry_count !== retryCount ||
          curRow.lease_token !== token || !curRow.lease_valid || controller.signal.aborted) {
        return;
      }

      const sampledIdSet = new Set(sampledIds);
      if (!inputFingerprint || result.items.length !== sampledIds.length ||
          new Set(result.items.map(item => item.contentId)).size !== sampledIds.length ||
          result.items.some(item => !sampledIdSet.has(item.contentId))) {
        fail(409, "Research task output does not match its input");
      }
      await verifyTaskInputs(client, actor, projectId, claimed.scope_json, inputFingerprint, sampledIds);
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
      const published = await client.query(
        `UPDATE intel_research_task
         SET status = 'succeeded',
             progress_pct = 100,
             progress_stage = 'completed',
             sample_count = $2,
             summary_json = $3::jsonb,
             input_fingerprint = $5,
             lease_token = NULL, lease_until = NULL,
             finished_at = NOW(),
             updated_at = NOW()
         WHERE id = $1 AND status = 'running' AND retry_count = $4 AND lease_token=$6 AND lease_until>clock_timestamp()`,
        [taskId, sampleCount, JSON.stringify({ ...result.summary, inputLimits: { byteBudgetReached, maxTitleChars: 512, maxBodyChars: 4000 } }), retryCount, inputFingerprint, token],
      );
      if (!published.rowCount) throw new Error("Task lease lost before publication");
    }, controller.signal);
  } catch (err) {
    if (isStopping()) {
      await pool.query(
        `UPDATE intel_research_task SET status='queued', progress_pct=0, progress_stage='queued',
           lease_token=NULL, lease_until=NULL, updated_at=clock_timestamp()
         WHERE id=$1 AND status='running' AND retry_count=$2 AND lease_token=$3`,
        [taskId, retryCount, token],
      ).catch(() => undefined);
    } else if (!controller.signal.aborted) {
      const msg = err instanceof Error ? err.message : "Unknown task execution failure";
      await pool.query(
        `UPDATE intel_research_task
         SET status='failed', progress_stage='failed', error_message=$2, finished_at=NOW(), updated_at=NOW(),
             lease_token=NULL, lease_until=NULL
         WHERE id=$1 AND status='running' AND retry_count=$3 AND lease_token=$4 AND lease_until>clock_timestamp()`,
        [taskId, msg.slice(0, 400), retryCount, token],
      ).catch(() => undefined);
    }
  } finally {
    clearInterval(heartbeat);
    await renewal;
    if (activeControllers.get(taskId)?.controller === controller) activeControllers.delete(taskId);
  }
}

export async function pruneResearchArtifacts(pool: Pool): Promise<{ tasks: number; analyses: number }> {
  const tasks = await pool.query(
    `WITH expired AS (
       SELECT id FROM intel_research_task
       WHERE status IN ('succeeded','failed','cancelled') AND expires_at <= NOW()
       ORDER BY expires_at, id LIMIT 100 FOR UPDATE SKIP LOCKED
     )
     DELETE FROM intel_research_task task USING expired WHERE task.id=expired.id`,
  );
  const analyses = await pool.query(
    `WITH expired AS MATERIALIZED (
       SELECT id FROM intel_research_analysis_result
       WHERE expires_at<=NOW() AND response_json IS NOT NULL
       ORDER BY expires_at,id LIMIT 100 FOR UPDATE SKIP LOCKED
     ), removed AS (
       DELETE FROM intel_research_analysis_evidence WHERE result_id IN (SELECT id FROM expired)
     )
     UPDATE intel_research_analysis_result result SET response_json=NULL,dependencies_json=NULL,scope_json='{}'::jsonb,stored_bytes=0,slot=NULL
     FROM expired WHERE result.id=expired.id`,
  );
  await pool.query(
    `WITH expired AS (
       SELECT id FROM intel_research_analysis_result WHERE expires_at<=NOW()-interval '1 day'
       ORDER BY expires_at,id LIMIT 100 FOR UPDATE SKIP LOCKED
     ) DELETE FROM intel_research_analysis_result result USING expired WHERE result.id=expired.id`,
  );
  return { tasks: tasks.rowCount ?? 0, analyses: analyses.rowCount ?? 0 };
}

async function configureTaskRead(client: PoolClient) {
  await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await client.query("SET LOCAL statement_timeout = '8000'");
}

export async function listResearchTasks(
  pool: Pool,
  actor: Actor,
  projectId: string,
  signal?: AbortSignal,
): Promise<{ dataVersion: string; tasks: ResearchTaskStatusRecord[] }> {
  return transaction(pool, async (client) => {
    await configureTaskRead(client);
    const { dataVersion } = await loadResearchDataVersion(client, actor, projectId);
    const { rows } = await client.query<TaskStatusRow>(
      `SELECT ${TASK_STATUS_COLUMNS} FROM intel_research_task
       WHERE project_id = $1
       ORDER BY created_at DESC
       LIMIT 30`,
      [projectId],
    );
    const tasks: ResearchTaskStatusRecord[] = [];
    for (const row of rows) {
      tasks.push(rowToTaskStatus(row, dataVersion, await taskResultAvailable(client, actor, row)));
    }
    return { dataVersion, tasks };
  }, signal);
}

export async function getResearchTask(
  pool: Pool,
  actor: Actor,
  projectId: string,
  taskId: string,
  signal?: AbortSignal,
): Promise<ResearchTaskStatusRecord> {
  return transaction(pool, async (client) => {
    await configureTaskRead(client);
    const { dataVersion } = await loadResearchDataVersion(client, actor, projectId);
    const { rows: [row] } = await client.query<TaskStatusRow>(
      `SELECT ${TASK_STATUS_COLUMNS} FROM intel_research_task WHERE id = $1 AND project_id = $2`,
      [taskId, projectId],
    );
    if (!row) fail(404, "Research task not found");
    return rowToTaskStatus(row, dataVersion, await taskResultAvailable(client, actor, row));
  }, signal);
}

async function readResearchTaskResult(
  db: PoolClient,
  actor: Actor,
  projectId: string,
  taskId: string,
): Promise<ResearchTaskResultRecord> {
  const { dataVersion } = await loadResearchDataVersion(db, actor, projectId);
  const { rows: [row] } = await db.query<TaskRow>(
    `SELECT ${TASK_STATUS_COLUMNS}, config_json, summary_json
     FROM intel_research_task WHERE id = $1 AND project_id = $2`,
    [taskId, projectId],
  );
  if (!row) fail(404, "Research task not found");
  if (row.status !== "succeeded" || !row.summary_json) fail(409, "Research task result is not available");
  if (row.expires_at.getTime() <= Date.now()) fail(410, "Research task result has expired; retry the task");
  if (!(await taskResultAvailable(db, actor, row))) fail(409, "Research task input changed or is no longer authorized; retry the task");
  return {
    task: rowToTaskStatus(row, dataVersion, true),
    scope: row.scope_json,
    config: row.config_json ?? {},
    summary: row.summary_json,
  };
}

export async function getResearchTaskResult(
  pool: Pool, actor: Actor, projectId: string, taskId: string, signal?: AbortSignal,
): Promise<ResearchTaskResultRecord> {
  return transaction(pool, async (client) => {
    await configureTaskRead(client);
    return readResearchTaskResult(client, actor, projectId, taskId);
  }, signal);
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
  requestKey: string,
  runtime: ResearchTaskRuntime,
): Promise<ResearchTaskStatusRecord> {
  const requestHash = createHash("sha256").update(canonical(input)).digest("hex");
  await loadProjectAccess(pool, actor, projectId);
  const { rows: [previous] } = await pool.query<TaskStatusRow & { request_hash: string }>(
    `SELECT ${TASK_STATUS_COLUMNS}, request_hash FROM intel_research_task
     WHERE project_id=$1 AND created_by_user_id=$2 AND idempotency_key=$3`, [projectId, actor.userId, requestKey],
  );
  if (previous) {
    if (previous.request_hash !== requestHash) fail(409, "Idempotency key was already used for a different research request");
    const { dataVersion } = await loadResearchDataVersion(pool, actor, projectId);
    return rowToTaskStatus(previous, dataVersion, await taskResultAvailable(pool, actor, previous));
  }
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
    const { rows: [replayed] } = await client.query<TaskStatusRow & { request_hash: string }>(
      `SELECT ${TASK_STATUS_COLUMNS}, request_hash FROM intel_research_task
       WHERE project_id=$1 AND created_by_user_id=$2 AND idempotency_key=$3`, [projectId, actor.userId, requestKey],
    );
    if (replayed) {
      if (replayed.request_hash !== requestHash) fail(409, "Idempotency key was already used for a different research request");
      return { row: replayed, inserted: false };
    }
    if (currentProject.revision !== ctx.revision) fail(409, "Project changed during task admission; retry");
    await requireTaskCapacity(client, projectId);
    const { rows: [row] } = await client.query<TaskStatusRow>(
      `INSERT INTO intel_research_task(
         id, project_id, created_by_user_id, task_type, status, scope_hash, scope_json,
         config_json, data_version, algorithm_version, sample_limit, progress_pct, progress_stage,
         execution_user_id, execution_session_id, execution_role, idempotency_key, request_hash
       ) VALUES ($1, $2, $3, $4, 'queued', $5, $6::jsonb, $7::jsonb, $8, $9, $10, 0, 'queued', $3, $11, $12, $13, $14)
       RETURNING ${TASK_STATUS_COLUMNS}`,
      [taskId, projectId, actor.userId, input.taskType, scopeHash, JSON.stringify(ctx.scope),
        JSON.stringify(configJson), ctx.dataVersion, algorithmVersion, sampleLimit, actor.sessionId, actor.role, requestKey, requestHash],
    );
    return { row, inserted: true };
  });

  if (inserted.inserted) { await notifyChannel(pool, "research_tasks_ready"); runtime.wake(); }
  return rowToTaskStatus(inserted.row, ctx.dataVersion,
    inserted.inserted ? false : await taskResultAvailable(pool, actor, inserted.row));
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
           lease_token = NULL, lease_until = NULL, updated_at = NOW()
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
           summary_json = NULL, input_fingerprint = NULL, data_version = $3, retry_count = retry_count + 1,
           started_at = NULL, finished_at = NULL, expires_at = NOW() + interval '30 days', updated_at = NOW(),
           execution_user_id=$4, execution_session_id=$5, execution_role=$6, lease_token=NULL, lease_until=NULL
       WHERE id = $1 AND project_id = $2
       RETURNING ${TASK_STATUS_COLUMNS}`,
      [taskId, projectId, ctx.dataVersion, actor.userId, actor.sessionId, actor.role],
    );
    return { row, enqueue: true };
  });
  if (result.enqueue) { await notifyChannel(pool, "research_tasks_ready"); runtime.wake(); }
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
  signal?: AbortSignal,
) {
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

  const loaded = await transaction(pool, async (client) => {
    await configureTaskRead(client);
    const { task } = await readResearchTaskResult(client, actor, projectId, taskId);
    const rowsRes = await client.query<{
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
      );
    const countRes = await client.query<{ total: number }>(
        `SELECT COUNT(*)::int AS total
         FROM intel_research_task_item ti
         JOIN content c ON c.id = ti.content_id
         WHERE ${whereSql}`,
        values,
      );
    return { task, rows: rowsRes.rows, total: countRes.rows[0]?.total ?? 0 };
  }, signal);
  const { task } = await getResearchTaskResult(pool, actor, projectId, taskId, signal);
  if (task.retryCount !== loaded.task.retryCount) fail(409, "Research task changed during evidence read; retry");

  return {
    task: {
      id: task.id,
      taskType: task.taskType,
      status: task.status,
      isStale: task.isStale,
      sampleCount: task.sampleCount,
    },
    total: loaded.total,
    limit,
    offset,
    items: loaded.rows.map((r) => ({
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
