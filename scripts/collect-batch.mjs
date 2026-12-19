import { createHash, randomUUID } from "node:crypto";
import { link, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";

const [planPath, mode, ...extra] = process.argv.slice(2);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const terminal = new Set(["succeeded", "failed", "cancelled"]);
const windowSize = 32;
const hash = (data) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

function normalizeTask(task, index) {
  if (!task || typeof task !== "object" ||
      Object.keys(task).some(key => !["sourceId", "from", "to", "limit", "includeComments", "maxCommentPosts", "maxCommentsPerPost", "queryHints", "useFallback"].includes(key))) {
    throw new Error(`Invalid task ${index + 1}`);
  }
  const { sourceId, from, to, limit, includeComments = false, maxCommentPosts, maxCommentsPerPost, queryHints, useFallback = false } = task;
  const start = typeof from === "string" ? Date.parse(from) : NaN;
  const end = typeof to === "string" ? Date.parse(to) : NaN;
  if (typeof sourceId !== "string" || !uuid.test(sourceId) || !Number.isFinite(start) || !Number.isFinite(end) || start >= end ||
      !Number.isInteger(limit) || limit < 1 || limit > 50_000 ||
      typeof includeComments !== "boolean" || typeof useFallback !== "boolean" ||
      (maxCommentPosts !== undefined && (!Number.isInteger(maxCommentPosts) || maxCommentPosts < 1 || maxCommentPosts > 2000)) ||
      (maxCommentsPerPost !== undefined && (!Number.isInteger(maxCommentsPerPost) || maxCommentsPerPost < 1 || maxCommentsPerPost > 500)) ||
      (queryHints !== undefined && (!queryHints || typeof queryHints !== "object" || Array.isArray(queryHints)))) {
    throw new Error(`Invalid source, dates, or collection limits in task ${index + 1}`);
  }
  const body = {
    from: new Date(start).toISOString(), to: new Date(end).toISOString(),
    limit, includeComments,
    ...(maxCommentPosts !== undefined ? { maxCommentPosts } : {}),
    ...(maxCommentsPerPost !== undefined ? { maxCommentsPerPost } : {}),
    ...(queryHints !== undefined ? { queryHints } : {}),
    useFallback,
  };
  const normalizedSourceId = sourceId.toLowerCase();
  return { sourceId: normalizedSourceId, body, key: `batch:${hash([normalizedSourceId, body])}` };
}

async function main() {
  const communityMode = mode === "--resolve-communities" || mode === "--apply-communities";
  if (!planPath || (mode !== undefined && !communityMode && mode !== "--apply" && mode !== "--check-sources") || extra.length) {
    throw new Error("Usage: npm run collect:batch -- plan.json [--resolve-communities|--check-sources|--apply|--apply-communities]");
  }
  const raw = JSON.parse(await readFile(planPath, "utf8"));
  if (!Array.isArray(raw) || raw.length === 0) throw new Error("Expected a nonempty array of collection tasks");
  const normalizePlan = plan => [...new Map(plan.map(normalizeTask).map(task => [task.key, task])).values()];
  let tasks = communityMode ? [] : normalizePlan(raw);
  if (mode === undefined) {
    console.log(JSON.stringify({
      plannedTasks: tasks.length, duplicateTasks: raw.length - tasks.length,
      requestedLimitSum: tasks.reduce((sum, task) => sum + task.body.limit, 0),
    }));
    return;
  }

  const base = new URL(process.env.COLLECT_API_URL ?? "");
  const token = process.env.COLLECT_API_TOKEN_FILE
    ? (await readFile(process.env.COLLECT_API_TOKEN_FILE, "utf8")).trim()
    : process.env.COLLECT_API_TOKEN;
  const localHttp = base.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  if (!token || (base.protocol !== "https:" && !localHttp) || base.username || base.password || base.search || base.hash) {
    throw new Error("Set COLLECT_API_TOKEN and COLLECT_API_URL (HTTPS or loopback HTTP)");
  }
  const url = base.href.replace(/\/$/, "");
  const progressPath = planPath + ".progress.json";

  async function saveProgress() {
    const temporary = progressPath + "." + randomUUID() + ".tmp";
    await writeFile(temporary, JSON.stringify(progress, null, 2) + "\n", { mode: 0o600 });
    await rename(temporary, progressPath);
  }

  let stopping = false;
  let nextRequest = 0;
  const stop = () => { stopping = true; };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  async function request(path, task) {
    for (let attempt = 0; attempt < 4; attempt++) {
      if (stopping) throw new Error("Interrupted. Resume with the same plan.");
      await wait(Math.max(0, nextRequest - Date.now()));
      if (stopping) throw new Error("Interrupted. Resume with the same plan.");
      nextRequest = Date.now() + 1000;
      const response = await fetch(url + path, {
        method: task ? "POST" : "GET",
        headers: {
          authorization: `Bearer ${token}`,
          ...(task ? { "content-type": "application/json", "idempotency-key": task.key } : {}),
        },
        body: task ? JSON.stringify(task.body) : undefined,
        redirect: "error",
        signal: AbortSignal.timeout(20000),
      });
      if (response.status === 429) {
        const header = response.headers.get("retry-after");
        const seconds = header === null ? NaN : Number(header);
        const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
        await response.body?.cancel();
        nextRequest = Date.now() + (Number.isFinite(delay) ? Math.max(1000, delay) : 60000);
        continue;
      }
      if (!response.ok) {
        const detail = (await response.json().catch(() => null))?.error?.message;
        const hint = task && response.status === 404 ? " Select an accessible source from GET /v1/sources." : "";
        throw new Error(`Collection API HTTP ${response.status} at ${path}: ${detail ?? response.statusText}.${hint}`);
      }
      return response.json();
    }
    throw new Error("Collection API still rate limited. Resume with the same plan.");
  }

  const activeSources = async () => (await request("/v1/sources?state=active")).sources;
  const communityName = community => community.toLowerCase().replace(/^r\//, "");
  const isKaixCommunity = (s, name) => s.platform === "reddit" && s.primaryProvider === "kaix" && s.deliveryMode === "pull" &&
    s.contentKind === "post" && !s.automaticCollectionBlocked && s.target.type === "community" &&
    s.target.community.toLowerCase() === name && Object.keys(s.target).every(k => k === "type" || k === "community");

  async function resolveCommunities() {
    const sources = await activeSources();
    const plan = [], missing = [];
    for (const [index, { community, ...options }] of raw.entries()) {
      if (typeof community !== "string" || !/^(?:r\/)?[a-z0-9_]{2,21}$/i.test(community) || "sourceId" in options || options.useFallback) {
        throw new Error(`Expected a Kaix community without sourceId or fallback at task ${index + 1}`);
      }
      const name = communityName(community);
      const source = sources.find(s => isKaixCommunity(s, name));
      if (!source) { missing.push(name); continue; }
      const task = { ...options, sourceId: source.id };
      normalizeTask(task, index);
      plan.push(task);
    }
    if (missing.length) throw new Error(`No active accessible plain Kaix post source for: ${[...new Set(missing)].join(", ")}`);
    return plan;
  }

  async function checkSources(plannedTasks, expectedCommunities) {
    const planned = [...new Set(plannedTasks.map(task => task.sourceId))];
    if (!planned.length) return { plannedSources: 0, activeVisibleSources: 0, unavailableSourceIds: [] };
    const visible = new Set((await activeSources())
      .filter(source => !expectedCommunities || isKaixCommunity(source, expectedCommunities.get(source.id)))
      .map(source => source.id));
    const unavailableSourceIds = planned.filter(id => !visible.has(id));
    return { plannedSources: planned.length, activeVisibleSources: planned.length - unavailableSourceIds.length, unavailableSourceIds };
  }

  if (mode === "--resolve-communities") {
    console.log(JSON.stringify(await resolveCommunities()));
    return;
  }
  if (mode === "--check-sources") {
    const result = await checkSources(tasks);
    console.log(JSON.stringify(result));
    if (result.unavailableSourceIds.length) process.exitCode = 2;
    return;
  }

  const existing = await readFile(progressPath, "utf8").then(JSON.parse, error => {
    if (error.code !== "ENOENT") throw error;
  });
  const communityInput = communityMode ? hash([url, raw]) : undefined;
  if (existing && existing.communityInput !== communityInput) {
    throw new Error("Plan or API changed. Resume with the original plan and mode.");
  }
  const pinnedPlan = communityMode ? (existing ? existing.pinnedPlan : await resolveCommunities()) : undefined;
  if (communityMode) tasks = normalizePlan(pinnedPlan);
  const fingerprint = hash([url, tasks.map(task => task.key)]);
  if (existing && existing.fingerprint !== fingerprint) throw new Error("Plan or API changed. Use a different plan file to start a new run.");
  const progress = existing ?? { fingerprint, tasks: {}, ...(communityMode ? { communityInput, pinnedPlan } : {}) };
  // Initial community resolution checks every source. On resume and UUID plans,
  // check unsent tasks only: accepted jobs keep their original source and key.
  if (!communityMode || existing) {
    const expectedCommunities = pinnedPlan && new Map(pinnedPlan.map((task, index) => [task.sourceId.toLowerCase(), communityName(raw[index].community)]));
    const result = await checkSources(tasks.filter(task => !progress.tasks[task.key]), expectedCommunities);
    if (result.unavailableSourceIds.length) throw new Error(`Inactive or inaccessible sources: ${result.unavailableSourceIds.join(", ")}`);
  }
  if (!existing) {
    // Publish the pinned plan before any POST, without replacing another process's plan.
    const temporary = progressPath + "." + randomUUID() + ".tmp";
    await writeFile(temporary, JSON.stringify(progress, null, 2) + "\n", { mode: 0o600 });
    try {
      await link(temporary, progressPath);
    } finally {
      await unlink(temporary);
    }
  }
  let paused = false;
  for (let offset = 0; offset < tasks.length && !stopping && !paused; offset += windowSize) {
    const window = tasks.slice(offset, offset + windowSize);
    for (const task of window) {
      if (stopping) break;
      if (!progress.tasks[task.key]) {
        const { jobId } = await request(`/v1/sources/${task.sourceId}/collect`, task);
        if (typeof jobId !== "string" || !uuid.test(jobId)) throw new Error("Invalid task receipt");
        progress.tasks[task.key] = { jobId, status: "queued" };
        await saveProgress();
      }
    }

    const pending = window.map(task => progress.tasks[task.key]).filter(row => row && !terminal.has(row.status));
    const deadline = Date.now() + 5 * 60_000;
    while (pending.length && !stopping && Date.now() < deadline) {
      const { jobs } = await request(`/v1/source-jobs?ids=${pending.map(row => row.jobId).join(",")}`);
      const byId = new Map(jobs.map(job => [job.id, job]));
      for (const row of pending) {
        const job = byId.get(row.jobId);
        if (!job) throw new Error("A submitted job is missing or outside the API key's source scope.");
        Object.assign(row, job);
      }
      await saveProgress();
      for (let index = pending.length - 1; index >= 0; index--) {
        if (terminal.has(pending[index].status)) pending.splice(index, 1);
      }
      if (pending.some(row => row.status === "queued" && row.error === "Budget disabled, exhausted or request spacing")) break;
      if (pending.length && !stopping) await wait(5000);
    }
    paused = pending.length > 0;
  }
  const rows = Object.values(progress.tasks);
  const count = (field) => rows.reduce((sum, row) => sum + Number(row[field] ?? 0), 0);
  const failed = rows.filter(row => row.status === "failed" || row.status === "cancelled").length;
  console.log(JSON.stringify({
    planned: tasks.length, submitted: rows.length, succeeded: rows.filter(row => row.status === "succeeded").length,
    failed, pending: rows.filter(row => !terminal.has(row.status)).length,
    requests: count("request_count"), processed: count("records_processed"),
    inserted: count("records_inserted"), updated: count("records_updated"), progressPath,
  }));
  if (paused || stopping || failed) process.exitCode = 1;
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
