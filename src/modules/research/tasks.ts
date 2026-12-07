import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type {
  CreateResearchTaskRequest,
  CreateMonitorResearchTaskRequest,
  CreateAdhocResearchTaskRequest,
  ResearchTaskResultRecord,
  ResearchTaskStatusRecord,
  L3SentimentSummary,
  L3TopicSummary,
  NormalizedMonitorResearchScope,
  ResearchTaskStatusValue,
  ResearchTaskTypeValue,
} from "../../../packages/contracts/src/research";
import { canonical } from "../../shared/canonical";
import { fail } from "../../shared/errors";
import { CpuExecutorBusyError, type CpuExecutor } from "../../platform/cpu-executor";
import { transaction } from "../../storage/db";
import { withResearchRead } from "./read-gate";
import { createPgNotifier, notifyChannel } from "../../platform/pg-notify";
import { refreshBrowserActor, refreshMachineActor } from "../access/index";
import { contentVisibility } from "../collection/index";
import { loadProjectAccess } from "../projects/index";
import { buildScopedSql, loadResearchDataVersion, type ScopedResearchContext } from "./scope";
import { loadResearchSample, researchSampleDependencies, validateResearchSample, resolveResearchSampleContext,
  type ResearchSampleDependencies, type ResearchSampleSource } from "./sample-snapshot";
import { FINDINGS_METHOD } from "./findings-analysis";
import { loadFindingsInput, findingsFingerprint } from "./findings-input";
import type { DeepDiscoverySummary, NeedFinding, NeedBucket } from "../../../packages/contracts/src/research-findings";
import { loadMonitor } from "../intelligence/index";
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

export function createResearchTaskRuntime(pool: Pool, cpuExecutor: CpuExecutor, onError: (error: unknown) => void = () => {}, controlPool: Pool = pool): ResearchTaskRuntime {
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
        const { rows: [claimed] } = await controlPool.query<TaskRow>(
          `WITH candidate AS (
             SELECT id FROM intel_research_task
             WHERE status IN ('queued','running')
               AND (status='queued' OR lease_until IS NULL OR lease_until <= clock_timestamp())
               AND (after_collection_job_id IS NULL OR EXISTS (
                 SELECT 1 FROM source_collection_job j WHERE j.id=after_collection_job_id AND j.status IN ('succeeded','failed','cancelled')))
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
        const run = executeClaimedTask(pool, controlPool, cpuExecutor, claimed, token, activeControllers, () => stopping).finally(() => {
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

function taskFailureCode(error: unknown): string {
  const failure = error as { code?: string; statusCode?: number; message?: string };
  if (failure.code === "57014" || failure.message?.includes("timed out")) return "timeout";
  if (failure.code === "55P03") return "publish_lock_timeout";
  if (failure.statusCode === 409) return "input_changed";
  if (failure.statusCode === 403 || failure.statusCode === 404) return "authorization_changed";
  return "execution_failed";
}

type DiscoveryDependencies = { sample: ResearchSampleDependencies; auxiliaryFingerprint: string };

interface TaskRow {
  id: string;
  project_id: string | null;
  monitor_id: string | null;
  scope_kind: "project" | "monitor" | "adhoc";
  adhoc_owner_id: string | null;
  dependencies_json: DiscoveryDependencies | null;
  created_by_user_id: string | null;
  task_type: ResearchTaskTypeValue;
  status: ResearchTaskStatusValue;
  scope_hash: string;
  scope_json: NormalizedMonitorResearchScope;
  config_json: Record<string, unknown>;
  data_version: string;
  algorithm_version: string;
  sample_limit: number;
  sample_count: number;
  progress_pct: number;
  progress_stage: string;
  summary_json: L3SentimentSummary | L3TopicSummary | DeepDiscoverySummary | null;
  error_message: string | null;
  failure_code: string | null;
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
  "id" | "project_id" | "monitor_id" | "adhoc_owner_id" | "dependencies_json" | "scope_kind" | "task_type" | "status" | "data_version" | "algorithm_version" |
  "sample_limit" | "sample_count" | "progress_pct" | "progress_stage" | "error_message" | "failure_code" |
  "retry_count" | "started_at" | "finished_at" | "created_at" | "input_fingerprint" | "expires_at" | "scope_json"
>;

const TASK_STATUS_COLUMNS = `id, project_id, monitor_id, adhoc_owner_id, dependencies_json, scope_kind, task_type, status, data_version, algorithm_version,
  sample_limit, sample_count, progress_pct, progress_stage, error_message, failure_code, retry_count,
  started_at, finished_at, created_at, input_fingerprint, expires_at, scope_json`;

function rowToTaskStatus(row: TaskStatusRow, currentDataVersion: string, resultAvailable = false): ResearchTaskStatusRecord {
  return {
    id: row.id,
    ...(row.scope_kind === "adhoc" ? { scopeKind: "adhoc" as const } : row.scope_kind === "monitor" ? { scopeKind: "monitor" as const, monitorId: row.monitor_id! }
      : { scopeKind: "project" as const, projectId: row.project_id! }),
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
    failureCode: row.failure_code,
    retryCount: row.retry_count,
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at ? row.started_at.toISOString() : null,
    finishedAt: row.finished_at ? row.finished_at.toISOString() : null,
  };
}

function scopeInputForTask(scope: NormalizedMonitorResearchScope) {
  if (!Array.isArray(scope?.selectedBatchIds) || !Array.isArray(scope?.selectedSourceIds) ||
      !Array.isArray(scope?.selectedTargetKeys)) fail(409, "Research task input cannot be verified; retry the task");
  return {
    ...(scope.collectionJobId ? { collectionJobId: scope.collectionJobId } : scope.selectedBatchIds.length ? { batchIds: scope.selectedBatchIds } : { sourceIds: scope.selectedSourceIds }),
    ...(scope.query ? { query: scope.query } : {}),
    ...(scope.from ? { from: scope.from } : {}), ...(scope.to ? { to: scope.to } : {}),
    timeBasis: scope.timeBasis,
    ...(scope.platforms.length ? { platforms: scope.platforms } : {}),
    ...(scope.kinds.length ? { kinds: scope.kinds } : {}),
    ...(scope.communities.length ? { communities: scope.communities } : {}),
    ...(scope.languages.length ? { languages: scope.languages } : {}),
    ...(scope.signal ? { signal: scope.signal } : {}),
    threadAware: scope.threadAware, bucket: scope.bucket, includeUndated: scope.includeUndated,
  };
}

function scopeIdentity(scope: NormalizedMonitorResearchScope): string {
  return JSON.stringify([scope.emptySelection, scope.selectedTargetKeys, scope.selectedSourceIds, scope.selectedBatchIds,
    scope.from, scope.to, scope.timeBasis, scope.platforms, scope.kinds, scope.communities, scope.languages,
    scope.signal, scope.threadAware, scope.bucket, scope.includeUndated,
    ...(scope.query === undefined ? [] : [scope.query]), ...(scope.collectionJobId === undefined ? [] : [scope.collectionJobId])]);
}

function taskInputFingerprint(ctx: ScopedResearchContext, docs: L3SourceDocument[]): string {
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
  db: PoolClient, actor: Actor, source: ResearchSampleSource, scope: NormalizedMonitorResearchScope,
  expected: string | null, contentIds: string[], dependencies?: DiscoveryDependencies | null,
  machineScope: "read" | "export" = "read",
): Promise<void> {
  if (!expected) fail(409, "Research task input cannot be verified; retry the task");
  if (dependencies) {
    if (createHash("sha256").update(canonical(dependencies)).digest("hex") !== expected ||
        scopeIdentity(dependencies.sample.ctx.scope) !== scopeIdentity(scope)) fail(409, "Discovery dependencies changed; retry");
    const { ctx, currentActor, documents } = await validateResearchSample(db, actor, source, scopeInputForTask(scope), dependencies.sample, true, undefined, machineScope);
    const input = await loadFindingsInput(db, currentActor, ctx, dependencies.sample.documents.map(d => documents.get(d.id)!));
    if (findingsFingerprint(input.documents, input.windows) !== dependencies.auxiliaryFingerprint) fail(409, "Discovery context or observations changed; retry");
    return;
  }
  const currentActor = actor.clientKind === "browser"
    ? await refreshBrowserActor(db, actor)
    : await refreshMachineActor(db, actor, machineScope);
  const ctx = await resolveResearchSampleContext(db, currentActor, source, scopeInputForTask(scope));
  if (scopeIdentity(ctx.scope) !== scopeIdentity(scope)) fail(409, "Research task scope changed; retry the task");
  const { cteSql, values } = buildScopedSql(currentActor, ctx, { contentIds });
  const tsExpr = ctx.scope.timeBasis === "published_at_or_first_seen" ? "COALESCE(dc.created_at_source,dc.first_seen_at)"
    : ctx.scope.timeBasis === "collected" ? "dc.first_seen_at" : "dc.created_at_source";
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

async function taskStatusAvailable(db: PoolClient, actor: Actor, row: TaskStatusRow, dataVersion: string): Promise<boolean> {
  if (row.status !== "succeeded" || !row.input_fingerprint || row.expires_at.getTime() <= Date.now()) return false;
  if (actor.allowedSourceIds && row.scope_json.selectedSourceIds.some(id => !actor.allowedSourceIds!.includes(id))) return false;
  if (row.data_version === dataVersion) return true;
  try {
    const ctx = await resolveResearchSampleContext(db, actor, taskSource(row), scopeInputForTask(row.scope_json));
    return scopeIdentity(ctx.scope) === scopeIdentity(row.scope_json);
  } catch (error) {
    if ([403, 404, 409, 410, 422].includes(Number((error as { statusCode?: number }).statusCode))) return false;
    throw error;
  }
}

async function taskResultAvailable(db: PoolClient, actor: Actor, row: TaskStatusRow,
  machineScope: "read" | "export" = "read"): Promise<boolean> {
  if (row.status !== "succeeded" || !row.input_fingerprint || (row.task_type === "discovery" && !row.dependencies_json) || row.expires_at.getTime() <= Date.now()) return false;
  const { rows } = await db.query<{ content_id: string }>("SELECT content_id FROM intel_research_task_item WHERE task_id=$1", [row.id]);
  if (rows.length !== row.sample_count) return false;
  const contentIds = rows.map(item => item.content_id).sort();
  try {
    await verifyTaskInputs(db, actor, taskSource(row), row.scope_json, row.input_fingerprint, contentIds, row.dependencies_json, machineScope);
    return true;
  } catch (error) {
    if (typeof error === "object" && error !== null && "statusCode" in error &&
        [403, 404, 409, 410, 422].includes(Number(error.statusCode))) {
      return false;
    }
    throw error;
  }
}

async function executeClaimedTask(
  pool: Pool, controlPool: Pool, cpuExecutor: CpuExecutor, claimed: TaskRow, token: string,
  activeControllers: Map<string, { retryCount: number; controller: AbortController }>,
  isStopping: () => boolean,
) {
  const taskId = claimed.id, source = taskSource(claimed), retryCount = claimed.retry_count;
  const controller = new AbortController();
  activeControllers.set(taskId, { retryCount, controller });
  let renewal: Promise<void> | undefined;
  const heartbeat = setInterval(() => {
    if (renewal) return;
    renewal = controlPool.query(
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
      const ctx = await resolveResearchSampleContext(client, currentActor, source, scopeInputForTask(claimed.scope_json));
      return { currentActor, ctx };
    }, controller.signal);
    if (claimed.scope_json.collectionJobId) {
      claimed.scope_json = ctx.scope;
      const scopeHash = createHash("sha256").update(JSON.stringify([ctx.scope, claimed.task_type, claimed.config_json])).digest("hex").slice(0, 32);
      await pool.query("UPDATE intel_research_task SET scope_json=$2,scope_hash=$4 WHERE id=$1 AND lease_token=$3", [taskId, ctx.scope, token, scopeHash]);
    } else if (scopeIdentity(ctx.scope) !== scopeIdentity(claimed.scope_json)) fail(409, "Research task scope changed; retry the task");
    if (ctx.scope.emptySelection && claimed.task_type !== "discovery") {
      await pool.query(
        `UPDATE intel_research_task
         SET status = 'failed', progress_stage='failed', failure_code='empty_scope',
             error_message = 'Selected scope contains 0 targets or batches', lease_token=NULL, lease_until=NULL,
             finished_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND status = 'running' AND retry_count = $2 AND lease_token=$3 AND lease_until>clock_timestamp()`,
        [taskId, retryCount, token],
      );
      return;
    }

    const { cteSql, values } = buildScopedSql(currentActor, ctx);
    const tsExpr = ctx.scope.timeBasis === "published_at_or_first_seen" ? "COALESCE(dc.created_at_source,dc.first_seen_at)"
      : ctx.scope.timeBasis === "collected" ? "dc.first_seen_at" : "dc.created_at_source";

    let sampleCount = 0;
    let byteBudgetReached = false;
    let inputFingerprint: string | null = null;
    let sampledIds: string[] = [];
    let dependencies: DiscoveryDependencies | null = null;
    let outputDataVersion = claimed.data_version;
    const loadJob = async (readSignal: AbortSignal) => {
      if (claimed.task_type === "discovery") {
        const prepared = await transaction(pool, async client => {
          const snapshot = await loadResearchSample(client, currentActor, source, scopeInputForTask(claimed.scope_json));
          const input = await loadFindingsInput(client, currentActor, snapshot.ctx, snapshot.documents);
          return { snapshot, input };
        }, readSignal);
        dependencies = { sample: researchSampleDependencies(prepared.snapshot),
          auxiliaryFingerprint: findingsFingerprint(prepared.input.documents, prepared.input.windows) };
        inputFingerprint = createHash("sha256").update(canonical(dependencies)).digest("hex");
        sampledIds = prepared.snapshot.documents.map(d => d.id);
        sampleCount = sampledIds.length;
        byteBudgetReached = prepared.snapshot.truncatedByByteBudget;
        outputDataVersion = prepared.snapshot.ctx.dataVersion;
        return { sourceEntry: "src/modules/research/findings-analysis.ts", compiledEntry: "dist/src/modules/research/findings-analysis.js",
          workerData: { ...prepared.input, totalScopedCount: prepared.snapshot.totalInScope, snapshotAt: prepared.snapshot.snapshotAt,
            dataVersion: outputDataVersion, truncatedByByteBudget: byteBudgetReached },
          timeoutMs: 120_000, lane: "background" as const, signal: controller.signal };
      }
      const docsRes = await transaction(pool, async (client) => {
        await client.query("SET LOCAL statement_timeout = '20000'");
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
    const progress = await pool.query(
      `UPDATE intel_research_task
       SET progress_pct = 20, progress_stage = 'analyzing', updated_at = NOW()
       WHERE id = $1 AND status = 'running' AND retry_count = $2 AND lease_token=$3 AND lease_until>clock_timestamp()`,
      [taskId, retryCount, token],
    );
    if (!progress.rowCount) throw new Error("Task lease lost");
    let result: { summary: L3SentimentSummary | L3TopicSummary | DeepDiscoverySummary; items: Array<L3ItemAssignment & { findings?: NeedFinding[] }> };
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

    const sampledIdSet = new Set(sampledIds);
    if (!inputFingerprint || result.items.length !== sampledIds.length ||
        new Set(result.items.map(item => item.contentId)).size !== sampledIds.length ||
        result.items.some(item => !sampledIdSet.has(item.contentId))) {
      fail(409, "Research task output does not match its input");
    }
    await withResearchRead(readSignal => transaction(pool, async client => {
      await configureTaskRead(client);
      await verifyTaskInputs(client, actor, source, claimed.scope_json, inputFingerprint, sampledIds, dependencies);
    }, readSignal), controller.signal);
    await transaction(pool, async (client) => {
      await client.query("SET LOCAL statement_timeout = '1000'");
      await client.query("SET LOCAL lock_timeout = '250'");
      const { rows: [curRow] } = await client.query<{ status: string; retry_count: number; lease_token: string; lease_valid: boolean }>(
        `SELECT status, retry_count, lease_token, lease_until>clock_timestamp() AS lease_valid
         FROM intel_research_task WHERE id = $1 FOR UPDATE`,
        [taskId],
      );
      if (!curRow || curRow.status !== "running" || curRow.retry_count !== retryCount ||
          curRow.lease_token !== token || !curRow.lease_valid || controller.signal.aborted) {
        throw new Error("Task lease lost before publication");
      }
      await client.query(`DELETE FROM intel_research_task_item WHERE task_id = $1`, [taskId]);

      if (result.items.length > 0) {
        const contentIds = result.items.map((it) => it.contentId);
        const sentLabels = result.items.map((it) => it.sentimentLabel ?? null);
        const sentScores = result.items.map((it) => it.sentimentScore ?? null);
        const topicIdx = result.items.map((it) => it.topicIndex ?? null);
        const topicScores = result.items.map((it) => it.topicScore ?? null);
        const findings = result.items.map(it => it.findings ? JSON.stringify(it.findings) : null);
        await client.query(
          `INSERT INTO intel_research_task_item(
             task_id, content_id, sentiment_label, sentiment_score, topic_index, topic_score, findings_json
           )
           SELECT $1, cid, sl, ss, ti, ts, f
           FROM UNNEST($2::uuid[], $3::text[], $4::double precision[], $5::int[], $6::double precision[], $7::jsonb[])
             AS t(cid, sl, ss, ti, ts, f)
           ON CONFLICT (task_id, content_id) DO UPDATE SET
             sentiment_label = EXCLUDED.sentiment_label,
             sentiment_score = EXCLUDED.sentiment_score,
             topic_index = EXCLUDED.topic_index,
             topic_score = EXCLUDED.topic_score, findings_json = EXCLUDED.findings_json`,
          [taskId, contentIds, sentLabels, sentScores, topicIdx, topicScores, findings],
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
             input_fingerprint = $5, dependencies_json=$7::jsonb, data_version=$8,
             lease_token = NULL, lease_until = NULL,
             finished_at = NOW(),
             updated_at = NOW()
         WHERE id = $1 AND status = 'running' AND retry_count = $4 AND lease_token=$6 AND lease_until>clock_timestamp()`,
        [taskId, sampleCount, JSON.stringify({ ...result.summary, inputLimits: { byteBudgetReached, maxTitleChars: 512, maxBodyChars: 4000 } }), retryCount, inputFingerprint, token, dependencies ? JSON.stringify(dependencies) : null, outputDataVersion],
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
    } else if (controller.signal.aborted) {
      await controlPool.query(`UPDATE intel_research_task SET status='failed',progress_stage='failed',failure_code='lease_lost',
        error_message='Task lease lost',lease_token=NULL,lease_until=NULL,finished_at=NOW(),updated_at=NOW()
        WHERE id=$1 AND status='running' AND retry_count=$2 AND lease_token=$3`, [taskId,retryCount,token]);
    } else {
      const msg = err instanceof Error ? err.message : "Unknown task execution failure";
      await pool.query(
        `UPDATE intel_research_task
         SET status='failed', progress_stage='failed', error_message=$2, failure_code=$5, finished_at=NOW(), updated_at=NOW(),
             lease_token=NULL, lease_until=NULL
         WHERE id=$1 AND status='running' AND retry_count=$3 AND lease_token=$4 AND lease_until>clock_timestamp()`,
        [taskId, msg.slice(0, 400), retryCount, token, taskFailureCode(err)],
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

async function configureTaskRead(client: PoolClient, readOnly = true) {
  await client.query(`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ ${readOnly ? "READ ONLY" : "READ WRITE"}`);
  await client.query("SET LOCAL statement_timeout = '20000'");
}

export async function listResearchTasks(
  pool: Pool,
  actor: Actor,
  source: ResearchSampleSource,
  signal?: AbortSignal,
): Promise<{ dataVersion: string; tasks: ResearchTaskStatusRecord[] }> {
  return withResearchRead(readSignal => transaction(pool, async (client) => {
    await configureTaskRead(client);
    const { dataVersion } = await loadTaskDataVersion(client, actor, source);
    const { rows } = await client.query<TaskStatusRow>(
      `SELECT ${TASK_STATUS_COLUMNS} FROM intel_research_task
       WHERE ${taskSourceColumn(source)} = $1
       ORDER BY created_at DESC
       LIMIT 30`,
      [taskSourceId(source)],
    );
    const tasks: ResearchTaskStatusRecord[] = [];
    for (const row of rows) tasks.push(rowToTaskStatus(row, dataVersion, await taskStatusAvailable(client, actor, row, dataVersion)));
    return { dataVersion, tasks };
  }, readSignal), signal);
}

export async function getResearchTask(
  pool: Pool,
  actor: Actor,
  source: ResearchSampleSource,
  taskId: string,
  signal?: AbortSignal,
): Promise<ResearchTaskStatusRecord> {
  return withResearchRead(readSignal => transaction(pool, async (client) => {
    await configureTaskRead(client);
    const { dataVersion } = await loadTaskDataVersion(client, actor, source);
    const { rows: [row] } = await client.query<TaskStatusRow>(
      `SELECT ${TASK_STATUS_COLUMNS} FROM intel_research_task WHERE id = $1 AND ${taskSourceColumn(source)} = $2`,
      [taskId, taskSourceId(source)],
    );
    if (!row) fail(404, "Research task not found");
    return rowToTaskStatus(row, dataVersion, await taskStatusAvailable(client, actor, row, dataVersion));
  }, readSignal), signal);
}

async function readResearchTaskResult(
  db: PoolClient,
  actor: Actor,
  source: ResearchSampleSource,
  taskId: string,
  machineScope: "read" | "export" = "read",
): Promise<ResearchTaskResultRecord> {
  const { dataVersion } = await loadTaskDataVersion(db, actor, source);
  const { rows: [row] } = await db.query<TaskRow>(
    `SELECT ${TASK_STATUS_COLUMNS}, config_json, summary_json
     FROM intel_research_task WHERE id = $1 AND ${taskSourceColumn(source)} = $2`,
    [taskId, taskSourceId(source)],
  );
  if (!row) fail(404, "Research task not found");
  if (row.status !== "succeeded" || !row.summary_json) fail(409, "Research task result is not available");
  if (row.expires_at.getTime() <= Date.now()) fail(410, "Research task result has expired; retry the task");
  if (!(await taskResultAvailable(db, actor, row, machineScope))) fail(409, "Research task input changed or is no longer authorized; retry the task");
  return {
    task: rowToTaskStatus(row, dataVersion, true),
    scope: row.scope_json,
    config: row.config_json ?? {},
    summary: row.summary_json,
  };
}

export async function getResearchTaskResult(
  pool: Pool, actor: Actor, source: ResearchSampleSource, taskId: string, signal?: AbortSignal,
): Promise<ResearchTaskResultRecord> {
  return withResearchTaskResult(pool, actor, source, taskId, signal, async (_db, result) => result);
}

export async function withResearchTaskResult<T>(
  pool: Pool, actor: Actor, source: ResearchSampleSource, taskId: string, signal: AbortSignal | undefined,
  read: (db: PoolClient, result: ResearchTaskResultRecord, signal: AbortSignal) => Promise<T>,
  options: { readOnly?: boolean; machineScope?: "read" | "export" } = {},
): Promise<T> {
  return withResearchRead(readSignal => transaction(pool, async client => {
    await configureTaskRead(client, options.readOnly ?? true);
    return read(client, await readResearchTaskResult(client, actor, source, taskId, options.machineScope), readSignal);
  }, readSignal), signal);
}

function taskSource(row: Pick<TaskRow, "scope_kind" | "project_id" | "monitor_id" | "adhoc_owner_id">): ResearchSampleSource {
  return row.scope_kind === "adhoc" ? { adhocOwnerId: row.adhoc_owner_id! }
    : row.scope_kind === "monitor" ? { monitorId: row.monitor_id! } : row.project_id!;
}

function taskSourceColumn(source: ResearchSampleSource): "project_id" | "monitor_id" | "adhoc_owner_id" {
  return typeof source === "string" ? "project_id" : "monitorId" in source ? "monitor_id" : "adhoc_owner_id";
}

function taskSourceId(source: ResearchSampleSource): string {
  return typeof source === "string" ? source : "monitorId" in source ? source.monitorId : source.adhocOwnerId;
}

async function loadTaskDataVersion(db: Pool | PoolClient, actor: Actor, source: ResearchSampleSource) {
  if (typeof source !== "string") {
    const { revision, dataVersion } = await resolveResearchSampleContext(db, actor, source, {});
    return { revision, dataVersion };
  }
  const { project, dataVersion } = await loadResearchDataVersion(db, actor, source);
  return { revision: project.revision, dataVersion };
}

async function lockTaskSource(client: PoolClient, actor: Actor, source: ResearchSampleSource) {
  const table = typeof source === "string" ? "monitor_project" : "monitorId" in source ? "intel_monitor" : "app_user";
  const locked = await client.query(`SELECT id FROM ${table} WHERE id=$1 FOR UPDATE`, [taskSourceId(source)]);
  if (!locked.rowCount) fail(404, "Research scope not found");
  return authorizeTaskSource(client, actor, source);
}

async function authorizeTaskSource(db: Pool | PoolClient, actor: Actor, source: ResearchSampleSource) {
  if (typeof source === "string") return (await loadProjectAccess(db, actor, source)).revision;
  if ("monitorId" in source) return (await loadMonitor(db, actor, source.monitorId)).monitor.revision;
  if (source.adhocOwnerId !== actor.userId) fail(404, "Research scope not found");
  return 1;
}

async function requireTaskCapacity(client: PoolClient, source: ResearchSampleSource) {
  const { rows: [activeCnt] } = await client.query<{ cnt: number }>(
    `SELECT COUNT(*)::int AS cnt FROM intel_research_task
     WHERE ${taskSourceColumn(source)} = $1 AND status IN ('queued', 'running')`,
    [taskSourceId(source)],
  );
  if ((activeCnt?.cnt ?? 0) >= 5) {
    fail(429, "当前范围同时排队的深入分析任务较多，请等待部分完成后再发起新任务。");
  }
}

export async function createResearchTask(
  pool: Pool,
  actor: Actor,
  source: ResearchSampleSource,
  input: CreateResearchTaskRequest | CreateMonitorResearchTaskRequest | CreateAdhocResearchTaskRequest,
  requestKey: string,
  runtime: ResearchTaskRuntime,
): Promise<ResearchTaskStatusRecord> {
  const requestHash = createHash("sha256").update(canonical(input)).digest("hex");
  await authorizeTaskSource(pool, actor, source);
  const { rows: [previous] } = await pool.query<TaskStatusRow & { request_hash: string }>(
    `SELECT ${TASK_STATUS_COLUMNS}, request_hash FROM intel_research_task
     WHERE ${taskSourceColumn(source)}=$1 AND created_by_user_id=$2 AND idempotency_key=$3`, [taskSourceId(source), actor.userId, requestKey],
  );
  if (previous) {
    if (previous.request_hash !== requestHash) fail(409, "Idempotency key was already used for a different research request");
    return getResearchTask(pool, actor, source, previous.id);
  }
  const ctx = await resolveResearchSampleContext(pool, actor, source, input.scope ?? {});
  if (ctx.scope.emptySelection && input.taskType !== "discovery") {
    fail(422, "请至少选择一个关键词或数据批次后再启动深入分析任务。");
  }

  const taskId = randomUUID();
  if (input.taskType === "discovery" && input.config && Object.keys(input.config).length) fail(422, "Discovery uses the fixed stratified sampling configuration");
  const sampleLimit = input.taskType === "discovery" ? 5000 : Math.max(20, Math.min(20_000, input.config?.sampleLimit ?? 3000));
  const algorithmVersion = input.taskType === "discovery" ? FINDINGS_METHOD : input.taskType === "sentiment" ? SENTIMENT_ALGO_VERSION : TOPIC_ALGO_VERSION;
  const configJson = {
    ...(input.config ?? {}),
    lang: input.scope?.lang ?? "zh",
  };
  const scopeHash = createHash("sha256")
    .update(JSON.stringify([ctx.scope, input.taskType, configJson]))
    .digest("hex")
    .slice(0, 32);

  const inserted = await transaction(pool, async (client) => {
    const currentRevision = await lockTaskSource(client, actor, source);
    const { rows: [replayed] } = await client.query<TaskStatusRow & { request_hash: string }>(
      `SELECT ${TASK_STATUS_COLUMNS}, request_hash FROM intel_research_task
       WHERE ${taskSourceColumn(source)}=$1 AND created_by_user_id=$2 AND idempotency_key=$3`, [taskSourceId(source), actor.userId, requestKey],
    );
    if (replayed) {
      if (replayed.request_hash !== requestHash) fail(409, "Idempotency key was already used for a different research request");
      return { row: replayed, inserted: false };
    }
    if (currentRevision !== ctx.revision) fail(409, "Research scope changed during task admission; retry");
    await requireTaskCapacity(client, source);
    const { rows: [row] } = await client.query<TaskStatusRow>(
      `INSERT INTO intel_research_task(
         id, project_id, created_by_user_id, task_type, status, scope_hash, scope_json,
         config_json, data_version, algorithm_version, sample_limit, progress_pct, progress_stage,
         execution_user_id, execution_session_id, execution_role, idempotency_key, request_hash, scope_kind, monitor_id, adhoc_owner_id, after_collection_job_id
       ) VALUES ($1, $2, $3, $4, 'queued', $5, $6::jsonb, $7::jsonb, $8, $9, $10, 0, 'queued', $3, $11, $12, $13, $14, $15, $16, $17, $18)
       RETURNING ${TASK_STATUS_COLUMNS}`,
      [taskId, typeof source === "string" ? source : null, actor.userId, input.taskType, scopeHash, JSON.stringify(ctx.scope),
        JSON.stringify(configJson), ctx.dataVersion, algorithmVersion, sampleLimit, actor.sessionId, actor.role, requestKey, requestHash,
        typeof source === "string" ? "project" : "monitorId" in source ? "monitor" : "adhoc",
        typeof source !== "string" && "monitorId" in source ? source.monitorId : null,
        typeof source !== "string" && "adhocOwnerId" in source ? source.adhocOwnerId : null,
        ctx.scope.collectionJobId ?? null],
    );
    return { row, inserted: true };
  });

  if (inserted.inserted) { await notifyChannel(pool, "research_tasks_ready"); runtime.wake(); }
  return inserted.inserted ? rowToTaskStatus(inserted.row, ctx.dataVersion) : getResearchTask(pool, actor, source, inserted.row.id);
}

export async function latestDiscoveryTask(
  pool: Pool, actor: Actor, source: ResearchSampleSource,
  scope: CreateAdhocResearchTaskRequest["scope"], signal?: AbortSignal,
) {
  const ctx = await resolveResearchSampleContext(pool, actor, source, scope ?? {});
  const hash = createHash("sha256").update(JSON.stringify([ctx.scope, "discovery", { lang: scope?.lang ?? "zh" }])).digest("hex").slice(0, 32);
  const { rows: [row] } = await pool.query<{ id: string }>(
    `SELECT id FROM intel_research_task WHERE ${taskSourceColumn(source)}=$1 AND scope_hash=$2
      AND task_type='discovery' AND status='succeeded' AND expires_at>clock_timestamp() ORDER BY created_at DESC LIMIT 1`,
    [taskSourceId(source), hash]);
  if (!row) return null;
  const task = await getResearchTask(pool, actor, source, row.id, signal);
  return task.resultAvailable ? task : null;
}

export async function cancelResearchTask(
  pool: Pool,
  actor: Actor,
  source: ResearchSampleSource,
  taskId: string,
  runtime: ResearchTaskRuntime,
): Promise<ResearchTaskStatusRecord> {
  const { dataVersion } = await loadTaskDataVersion(pool, actor, source);

  const updated = await transaction(pool, async (client) => {
    await lockTaskSource(client, actor, source);
    const { rows: [existing] } = await client.query<{ status: ResearchTaskStatusValue; retry_count: number }>(
      `SELECT status,retry_count FROM intel_research_task WHERE id=$1 AND ${taskSourceColumn(source)}=$2 FOR UPDATE`, [taskId, taskSourceId(source)],
    );
    if (!existing) fail(404, "Research task not found");
    const { rows: [row] } = await client.query<TaskStatusRow>(
      `UPDATE intel_research_task
       SET status = CASE WHEN status IN ('queued', 'running') THEN 'cancelled' ELSE status END,
           progress_stage = CASE WHEN status IN ('queued', 'running') THEN 'cancelled' ELSE progress_stage END,
           failure_code = CASE WHEN status IN ('queued', 'running') THEN 'cancelled' ELSE failure_code END,
           finished_at = CASE WHEN status IN ('queued', 'running') THEN NOW() ELSE finished_at END,
           lease_token = NULL, lease_until = NULL, updated_at = NOW()
       WHERE id = $1 AND ${taskSourceColumn(source)} = $2
       RETURNING ${TASK_STATUS_COLUMNS}`,
      [taskId, taskSourceId(source)],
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
  source: ResearchSampleSource,
  taskId: string,
  runtime: ResearchTaskRuntime,
): Promise<ResearchTaskStatusRecord> {
  const ctx = await loadTaskDataVersion(pool, actor, source);
  const result = await transaction(pool, async (client) => {
    const currentRevision = await lockTaskSource(client, actor, source);
    if (currentRevision !== ctx.revision) fail(409, "Research scope changed during task admission; retry");
    const { rows: [existing] } = await client.query<TaskStatusRow>(
      `SELECT ${TASK_STATUS_COLUMNS} FROM intel_research_task WHERE id = $1 AND ${taskSourceColumn(source)} = $2 FOR UPDATE`,
      [taskId, taskSourceId(source)],
    );
    if (!existing) fail(404, "Research task not found");
    if (existing.status === "queued" || existing.status === "running") return { row: existing, enqueue: false };
    await requireTaskCapacity(client, source);
    const { rows: [row] } = await client.query<TaskStatusRow>(
      `UPDATE intel_research_task
       SET status = 'queued', progress_pct = 0, progress_stage = 'queued', error_message = NULL, failure_code = NULL,
           summary_json = NULL, input_fingerprint = NULL, dependencies_json=NULL, data_version = $3, retry_count = retry_count + 1,
           started_at = NULL, finished_at = NULL, expires_at = NOW() + interval '30 days', updated_at = NOW(),
           execution_user_id=$4, execution_session_id=$5, execution_role=$6, lease_token=NULL, lease_until=NULL
       WHERE id = $1 AND ${taskSourceColumn(source)} = $2
       RETURNING ${TASK_STATUS_COLUMNS}`,
      [taskId, taskSourceId(source), ctx.dataVersion, actor.userId, actor.sessionId, actor.role],
    );
    return { row, enqueue: true };
  });
  if (result.enqueue) { await notifyChannel(pool, "research_tasks_ready"); runtime.wake(); }
  return rowToTaskStatus(result.row, ctx.dataVersion);
}

export async function deleteResearchTask(
  pool: Pool,
  actor: Actor,
  source: ResearchSampleSource,
  taskId: string,
  runtime: ResearchTaskRuntime,
): Promise<{ deleted: true; taskId: string }> {
  await authorizeTaskSource(pool, actor, source);
  await transaction(pool, async (client) => {
    await lockTaskSource(client, actor, source);
    const { rowCount } = await client.query(
      `DELETE FROM intel_research_task WHERE id = $1 AND ${taskSourceColumn(source)} = $2`,
      [taskId, taskSourceId(source)],
    );
    if (!rowCount) fail(404, "Research task not found");
  });
  runtime.cancel(taskId);
  return { deleted: true, taskId };
}

export async function getResearchTaskEvidence(
  pool: Pool,
  actor: Actor,
  source: ResearchSampleSource,
  taskId: string,
  query: {
    sentiment?: "positive" | "neutral" | "negative" | "unclassified";
    topicIndex?: number;
    needBucket?: NeedBucket;
    deduplicated?: boolean;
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

  const loaded = await withResearchRead(readSignal => transaction(pool, async (client) => {
    await configureTaskRead(client);
    const { task } = await readResearchTaskResult(client, actor, source, taskId);
    if (task.taskType === "discovery") {
      if (query.sentiment || query.topicIndex !== undefined) fail(422, "Discovery evidence uses needBucket, not sentiment/topic filters");
      const filter = `ti.task_id=$1 AND ($2::text IS NULL OR f.value->>'bucket'=$2)
        AND (NOT $3::boolean OR f.value->>'duplicateOf' IS NULL)`;
      const parameters = [taskId, query.needBucket ?? null, query.deduplicated ?? false];
      const found = await client.query<{ finding: NeedFinding }>(`SELECT f.value AS finding FROM intel_research_task_item ti
        CROSS JOIN LATERAL jsonb_array_elements(ti.findings_json) f(value) WHERE ${filter}
        ORDER BY ti.content_id,f.value->>'bucket' LIMIT $4 OFFSET $5`, [...parameters, limit, offset]);
      const count = await client.query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM intel_research_task_item ti
        CROSS JOIN LATERAL jsonb_array_elements(ti.findings_json) f(value) WHERE ${filter}`, parameters);
      return { task, findings: found.rows.map(r => r.finding), total: count.rows[0].count };
    }
    if (query.needBucket || query.deduplicated !== undefined) fail(422, "Need filters require a discovery task");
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
  }, readSignal), signal);
  const { task } = await getResearchTaskResult(pool, actor, source, taskId, signal);
  if (task.retryCount !== loaded.task.retryCount) fail(409, "Research task changed during evidence read; retry");
  if ("findings" in loaded) return { task, total: loaded.total, limit, offset, items: loaded.findings };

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
