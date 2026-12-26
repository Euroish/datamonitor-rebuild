import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { buildApp } from "../../apps/api/src/app";
import { bootstrapOwner } from "../../src/modules/access/index";
import { KaixContentConnector } from "../../src/connectors/reddit/kaix-content.connector";
import { redCrawler } from "../../src/connectors/reddit/red-crawler";
import { twitterApis } from "../../src/connectors/x/twitterapis";
import type { ContentProvider } from "../../src/connectors/shared/content-provider.interface";
import { automaticRestriction, readAutomaticCollectionPolicy } from "../../src/modules/collection/index";
import { workOnce } from "../../src/modules/collection/dispatch";
import { commitContentBatch, prepareContentBatch } from "../../src/modules/content/index";
import { authorizeScheduledSourceDispatch } from "../../src/modules/intelligence/index";
import { transaction } from "../../src/storage/db";
import { batchItem } from "../helpers/content-batch-fixtures";
import { testDatabase } from "../helpers/database";

test("monitor plan preview and creation use the same normalized sources without side effects", async t => {
  const db = await testDatabase();
  const origin = "http://monitor-plan.test";
  await bootstrapOwner(db.pool, "fixture-password-123", "owner@monitor-plan.test");
  const app = await buildApp({ pool: db.pool, origin, secureCookies: false, sessionSecret: "monitor-plan-secret".repeat(3),
    providers: [new KaixContentConnector({ networkEnabled: true, apiToken: "fixture" }),
      redCrawler({ SOURCE_NETWORK_ENABLED: "true", APIFY_API_TOKEN: "fixture" }),
      twitterApis({ SOURCE_NETWORK_ENABLED: "true", TWITTERAPIS_API_KEY: "fixture" })] });
  t.after(() => app.close());
  t.after(db.close);
  const login = await app.inject({ method: "POST", url: "/v1/auth/login", headers: { origin },
    payload: { email: "owner@monitor-plan.test", password: "fixture-password-123" } });
  const headers = { origin, cookie: login.headers["set-cookie"]!.toString().split(";")[0] };
  const body = { kind: "keyword", name: "Scoped search", scheduleIntervalHours: 6, dailyItemBudget: 5000,
    config: { platforms: ["reddit"], keywords: [" llama ", "ollama"], subreddits: ["r/LocalLLaMA", "selfhosted"],
      redditKeywordScope: "subreddits" } };
  const before = (await db.pool.query(`SELECT (SELECT count(*)::int FROM intel_monitor) AS monitors,
    (SELECT count(*)::int FROM collection_source) AS sources, (SELECT count(*)::int FROM source_collection_job) AS jobs,
    (SELECT count(*)::int FROM source_provider_usage) AS usage`)).rows[0];
  const preview = await app.inject({ method: "POST", url: "/v1/intelligence/monitors/preview", headers, payload: body });
  assert.equal(preview.statusCode, 200, preview.body);
  const plan = preview.json();
  assert.equal(plan.sources.length, 4);
  assert.equal(plan.estimatedDaily.requests, 16);
  assert.ok(plan.sources.every((s: { target: { type: string; sort: string } }) => s.target.type === "community" && s.target.sort === "new"));
  assert.equal(plan.sources[0].filters.engagement, "post_filter");
  assert.equal(plan.sources[0].filters.language, "unsupported");
  assert.equal(plan.sources[0].filters.requestedWindow, "post_filter");
  assert.equal(plan.sources[0].scheduled.pageSize, 50);
  assert.equal(plan.sources[0].scheduled.systemResources, 51);
  assert.equal(plan.sources[0].scheduled.providerReady, false);
  assert.ok(plan.blockers.some((reason: string) => reason.includes("budget")));
  await db.pool.query(`INSERT INTO source_worker_heartbeat(id,started_at,last_heartbeat_at,state,enabled_providers,automatic_enabled,automatic_source_ids)
    VALUES('unified-collection',now(),now(),'active','{kaix}',true,'{}')`);
  // The editorial allowlist still excludes unapproved sources, not proposed owner monitors.
  const worker = await readAutomaticCollectionPolicy(db.pool);
  assert.equal(automaticRestriction(worker, "kaix", null)?.reason, "Source is outside the automatic collection allowlist");
  await db.pool.query(`UPDATE source_provider_budget SET enabled=true,daily_requests=1000,monthly_requests=10000,
    daily_resources=100000,monthly_resources=1000000 WHERE provider='kaix'`);
  const proposed = await app.inject({ method: "POST", url: "/v1/intelligence/monitors/preview", headers, payload: body });
  assert.equal(proposed.statusCode, 200, proposed.body);
  assert.deepEqual(proposed.json().blockers, []);
  assert.deepEqual(proposed.json().sources.map((s: { scheduled: { providerReady: boolean } }) => s.scheduled.providerReady), [true, true, true, true]);
  await db.pool.query("UPDATE source_worker_heartbeat SET enabled_providers='{}' WHERE id='unified-collection'");
  const disabled = await app.inject({ method: "POST", url: "/v1/intelligence/monitors/preview", headers, payload: body });
  assert.deepEqual(disabled.json().blockers, ["Collection worker has disabled this provider"]);
  assert.equal(disabled.json().sources[0].scheduled.providerReady, false);
  const manual = await app.inject({ method: "POST", url: "/v1/intelligence/monitors/preview", headers, payload: { ...body, enabled: false } });
  assert.deepEqual(manual.json().blockers, []);
  await db.pool.query("DELETE FROM source_worker_heartbeat WHERE id='unified-collection'");
  const popularPreview = await app.inject({ method: "POST", url: "/v1/intelligence/monitors/preview", headers,
    payload: { ...body, config: { ...body.config, sort: "top" } } });
  assert.equal(popularPreview.statusCode, 200, popularPreview.body);
  assert.ok(popularPreview.json().sources.every((s: { target: { sort: string }; sampling: string }) =>
    s.target.sort === "top" && s.sampling === "popular_sample"));
  const after = (await db.pool.query(`SELECT (SELECT count(*)::int FROM intel_monitor) AS monitors,
    (SELECT count(*)::int FROM collection_source) AS sources, (SELECT count(*)::int FROM source_collection_job) AS jobs,
    (SELECT count(*)::int FROM source_provider_usage) AS usage`)).rows[0];
  assert.deepEqual(after, before);
  const created = await app.inject({ method: "POST", url: "/v1/intelligence/monitors", headers, payload: body });
  assert.equal(created.statusCode, 200, created.body);
  const monitorId = created.json().monitor.id;
  const sources = (await db.pool.query(`SELECT cs.target FROM collection_source cs JOIN intel_monitor_source ms
    ON ms.collection_source_id=cs.id WHERE ms.monitor_id=$1 ORDER BY cs.target->>'community', cs.target->>'query'`, [monitorId])).rows.map(r => r.target);
  const previewTargets = plan.sources.map((s: { target: { community: string; query: string } }) => s.target)
    .sort((a: { community: string; query: string }, b: { community: string; query: string }) =>
      a.community.localeCompare(b.community) || a.query.localeCompare(b.query));
  assert.deepEqual(sources, previewTargets);
  assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM intel_monitor_source WHERE monitor_id=$1", [monitorId])).rows[0].n, 4);

  const ignoredLanguage = { ...body, config: { ...body.config, language: "en" } };
  for (const path of ["/v1/intelligence/monitors/preview", "/v1/intelligence/monitors"]) {
    const rejected = await app.inject({ method: "POST", url: path, headers, payload: ignoredLanguage });
    assert.equal(rejected.statusCode, 422, rejected.body);
  }
  const conflict = await app.inject({ method: "POST", url: "/v1/intelligence/monitors", headers,
    payload: { ...body, name: "Conflict", config: { ...body.config, keywords: [" llama "], competitorKeywords: ["llama"] } } });
  assert.equal(conflict.statusCode, 422, conflict.body);
  const fanout = await app.inject({ method: "POST", url: "/v1/intelligence/monitors", headers,
    payload: { ...body, name: "Too many", config: { ...body.config, keywords: ["a", "b", "c"],
      subreddits: Array.from({ length: 8 }, (_, i) => `sub${i}`) } } });
  assert.equal(fanout.statusCode, 422, fanout.body);
  assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM intel_monitor")).rows[0].n, before.monitors + 1);

  const estimate = await app.inject({ method: "POST", url: `/v1/intelligence/monitors/${monitorId}/estimate`, headers,
    payload: { limitPerSource: 20, includeComments: true, maxCommentsPerPost: 2 } });
  assert.equal(estimate.statusCode, 200, estimate.body);
  assert.equal(estimate.json().estimatedMaxItems, 4 * 80);
  const collect = await app.inject({ method: "POST", url: `/v1/intelligence/monitors/${monitorId}/collect`,
    headers: { ...headers, "idempotency-key": randomUUID() }, payload: { limitPerSource: 20, includeComments: true, maxCommentsPerPost: 2 } });
  assert.equal(collect.statusCode, 200, collect.body);
  assert.equal(collect.json().estimatedMaxItems, estimate.json().estimatedMaxItems);
  assert.equal((await db.pool.query("SELECT resources_reserved FROM intel_monitor_usage WHERE monitor_id=$1", [monitorId])).rows[0].resources_reserved, estimate.json().estimatedMaxItems);

  await t.test("manual runs reserve the exact window and sort demand once across shared providers", async () => {
    const create = async (sort: string) => {
      const response = await app.inject({ method: "POST", url: "/v1/intelligence/monitors", headers,
        payload: { kind: "community_bundle", name: `Window ${sort}`,
          config: { platforms: ["reddit"], subreddits: [`window${sort}`], sort } } });
      assert.equal(response.statusCode, 200, response.body);
      return response.json().monitor.id as string;
    };
    const id = await create("new");
    const run = (lookbackHours: number, key?: string) => app.inject({
      method: "POST", url: `/v1/intelligence/monitors/${id}/${key ? "collect" : "estimate"}`,
      headers: key ? { ...headers, "idempotency-key": key } : headers,
      payload: { lookbackHours, limitPerSource: 50 },
    });
    const usage = async () => (await db.pool.query(`SELECT m.requests, m.resources_reserved AS monitor,
        u.requests_reserved AS personal_requests, u.resources_reserved AS personal
      FROM intel_monitor_usage m JOIN intel_monitor i ON i.id=m.monitor_id
      JOIN user_provider_usage u ON u.user_id=i.owner_user_id AND u.day=m.day AND u.provider='kaix'
      WHERE m.monitor_id=$1`, [id])).rows[0];
    const week = await run(168);
    assert.equal(week.statusCode, 200, week.body);
    assert.deepEqual([week.json().estimatedRequests, week.json().estimatedMaxItems, week.json().estimatedSystemResources], [1, 50, 51]);
    const first = await run(168, randomUUID());
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(first.json().estimatedMaxItems, 50);
    const firstJob = await db.pool.query(`UPDATE source_collection_job SET status='cancelled', finished_at=now()
      WHERE id=$1 RETURNING max_pages`, [first.json().jobIds[0]]);
    assert.equal(firstJob.rows[0].max_pages, 1);
    const beforeRun = await usage();
    assert.equal(beforeRun.monitor, 50);

    // A legacy monitor can bind sources with different sorts on the same provider.
    const hot = await create("hot");
    await db.pool.query(`INSERT INTO intel_monitor_source(monitor_id,collection_source_id,role,target_label,authorization_scope)
      SELECT $1,collection_source_id,role,target_label,authorization_scope FROM intel_monitor_source WHERE monitor_id=$2`, [id, hot]);
    await db.pool.query("UPDATE source_global_budget SET daily_social_item_ceiling=203");
    await db.pool.query("UPDATE source_billing_account SET daily_limit=3 WHERE account='apify'");
    const month = await run(720);
    assert.equal(month.statusCode, 200, month.body);
    const plan = month.json();
    assert.deepEqual([plan.estimatedRequests, plan.estimatedMaxItems, plan.estimatedSystemResources], [4, 200, 204]);
    assert.equal(plan.exceedsSystemCeiling, true);
    for (const source of plan.sources) {
      assert.deepEqual([source.requests, source.personalResources, source.systemResources],
        source.target.sort === "new" ? [3, 150, 153] : [1, 50, 51]);
      assert.ok(source.blockers.some((reason: string) => reason.includes("account spend budget")),
        "both sources must be quoted with all four starts");
    }
    await db.pool.query("UPDATE source_billing_account SET daily_limit=10000 WHERE account='apify'");
    const key = randomUUID();
    const denied = await run(720, key);
    assert.equal(denied.statusCode, 429, denied.body);
    assert.deepEqual(await usage(), beforeRun);
    assert.equal((await db.pool.query("SELECT 1 FROM source_collection_job WHERE request_key LIKE $1", [`${key}:%`])).rowCount, 0);

    await db.pool.query("UPDATE source_global_budget SET daily_social_item_ceiling=204");
    const accepted = await run(720, key);
    assert.equal(accepted.statusCode, 200, accepted.body);
    assert.equal(accepted.json().estimatedMaxItems, plan.estimatedMaxItems);
    const { rows: jobs } = await db.pool.query(`SELECT cs.target->>'sort' AS sort,j.max_pages,j.from_at,j.to_at
      FROM source_collection_job j JOIN collection_source cs ON cs.id=j.collection_source_id
      WHERE j.id=ANY($1::uuid[]) ORDER BY sort`, [accepted.json().jobIds]);
    assert.deepEqual(jobs.map(job => [job.sort, job.max_pages]), [["hot", 1], ["new", 3]]);
    assert.equal(jobs[0].to_at.getTime() - jobs[0].from_at.getTime(), 720 * 3_600_000);
    assert.deepEqual(jobs[0].from_at, jobs[1].from_at);
    assert.deepEqual(jobs[0].to_at, jobs[1].to_at);
    const charged = await usage();
    assert.deepEqual(charged, { requests: 3, monitor: 250, personal_requests: beforeRun.personal_requests + 2, personal: beforeRun.personal + 200 });
    await db.pool.query("UPDATE source_global_budget SET daily_social_item_ceiling=0");
    const replay = await run(720, key);
    assert.equal(replay.statusCode, 200, replay.body);
    assert.deepEqual(replay.json(), accepted.json());
    assert.equal((await run(168, key)).statusCode, 409);
    assert.deepEqual(await usage(), charged);
    await db.pool.query("UPDATE source_global_budget SET daily_social_item_ceiling=NULL");
  });

  await t.test("editing a legacy configuration preserves its original ordering and source", async () => {
    const legacyConfig = { platforms: ["reddit"], keywords: ["legacy topic", "legacy other"], sort: "top" };
    const old = await app.inject({ method: "POST", url: "/v1/intelligence/monitors", headers,
      payload: { kind: "keyword", name: "Legacy", config: legacyConfig } });
    assert.equal(old.statusCode, 200, old.body);
    const legacyId = old.json().monitor.id;
    const original = (await db.pool.query("SELECT collection_source_id FROM intel_monitor_source WHERE monitor_id=$1 ORDER BY collection_source_id", [legacyId])).rows.map(r => r.collection_source_id);
    await db.pool.query("UPDATE intel_monitor SET config=config-'sort'-'scheduleMode' WHERE id=$1", [legacyId]);
    const changed = await app.inject({ method: "PATCH", url: `/v1/intelligence/monitors/${legacyId}`, headers,
      payload: { revision: 1, config: { platforms: ["reddit"], keywords: ["legacy topic", "legacy other"] } } });
    assert.equal(changed.statusCode, 200, changed.body);
    assert.equal(changed.json().monitor.config.sort, "top");
    assert.equal(changed.json().monitor.config.scheduleMode, undefined);
    const { rows } = await db.pool.query(`SELECT ms.collection_source_id, cs.target FROM intel_monitor_source ms
      JOIN collection_source cs ON cs.id=ms.collection_source_id WHERE ms.monitor_id=$1 ORDER BY ms.collection_source_id`, [legacyId]);
    assert.deepEqual(rows.map(row => row.collection_source_id), original);
    assert.ok(rows.every(row => row.target.sort === "top"));
    const dispatch = (sourceId: string) => transaction(db.pool, client => authorizeScheduledSourceDispatch(client,
      { sourceId, provider: "kaix", resources: 51 }));
    assert.deepEqual(await dispatch(original[0]), { admitted: false, deferReason: "needs_owner" });
    const confirmed = await app.inject({ method: "PATCH", url: `/v1/intelligence/monitors/${legacyId}`, headers,
      payload: { revision: changed.json().monitor.revision, enabled: true } });
    assert.equal(confirmed.statusCode, 200, confirmed.body);
    assert.equal((await dispatch(original[0])).admitted, true);
    assert.equal((await dispatch(original[1])).admitted, false, "legacy monitors retain the existing per-monitor spending cadence");
  });

  await t.test("scheduled dispatch admits every due source independently", async () => {
    const rows = (await db.pool.query(`SELECT collection_source_id FROM intel_monitor_source WHERE monitor_id=$1 ORDER BY collection_source_id`, [monitorId])).rows;
    for (const row of rows) {
      const result = await transaction(db.pool, client => authorizeScheduledSourceDispatch(client,
        { sourceId: row.collection_source_id, provider: "kaix", resources: 51 }));
      assert.equal(result.admitted, true, JSON.stringify(result));
    }
  });

  await t.test("concurrent admission of the same scheduled source charges once", async () => {
    const { rows: [source] } = await db.pool.query("SELECT collection_source_id FROM intel_monitor_source WHERE monitor_id=$1 LIMIT 1", [monitorId]);
    await db.pool.query("UPDATE intel_monitor_source SET next_due_at=NOW() WHERE monitor_id=$1 AND collection_source_id=$2", [monitorId, source.collection_source_id]);
    const first = await db.pool.connect(), second = await db.pool.connect();
    try {
      await first.query("BEGIN");
      await second.query("BEGIN");
      const { rows: [pid] } = await second.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const info = { sourceId: source.collection_source_id, provider: "kaix", resources: 51 };
      assert.equal((await authorizeScheduledSourceDispatch(first, info)).admitted, true);
      const waiting = authorizeScheduledSourceDispatch(second, info);
      let locked = false;
      for (let i = 0; i < 100; i++) {
        const { rows: [row] } = await db.pool.query<{ locked: boolean }>("SELECT wait_event_type='Lock' AS locked FROM pg_stat_activity WHERE pid=$1", [pid.pid]);
        if (row?.locked) { locked = true; break; }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.equal(locked, true, "second admission must wait for the first transaction");
      await first.query("COMMIT");
      assert.equal((await waiting).admitted, false);
      await second.query("COMMIT");
    } finally {
      await first.query("ROLLBACK");
      await second.query("ROLLBACK");
      first.release(); second.release();
    }
  });

  await t.test("keyword counts use discovery evidence, including overlap, rather than text matching", async () => {
    const rows = (await db.pool.query(`SELECT cs.id, cs.platform_id, cs.target FROM collection_source cs
      JOIN intel_monitor_source ms ON ms.collection_source_id=cs.id WHERE ms.monitor_id=$1 ORDER BY cs.target->>'community'`, [monitorId])).rows;
    const llama = rows.filter(r => r.target.query === "llama");
    const ollama = rows.filter(r => r.target.query === "ollama");
    const now = new Date().toISOString();
    for (const [source, ids] of [[llama[0], ["t3_shared"]], [llama[1], ["t3_shared"]],
      [ollama[0], ["t3_shared", "t3_other"]]] as Array<[typeof rows[number], string[]]>) {
      const items = ids.map(externalId => {
        const item = batchItem(source.id, { externalId, title: "An upstream match", text: "No literal query here", publishedAt: now, fetchedAt: now });
        item.observation = { ...item.observation, sourceId: source.id, fetchedAt: now, sourceObservedAt: now };
        return item;
      });
      await transaction(db.pool, client => commitContentBatch(client,
        { id: source.id, platformId: source.platform_id, platform: "reddit", provider: "kaix", contentKinds: ["post"] }, prepareContentBatch(items), now));
    }
    const response = await app.inject({ url: `/v1/intelligence/monitors/${monitorId}/overview`, headers });
    assert.equal(response.statusCode, 200, response.body);
    const voices = response.json().shareOfVoice;
    assert.equal(voices.find((v: { label: string }) => v.label === "llama").mentions, 1);
    assert.equal(voices.find((v: { label: string }) => v.label === "ollama").mentions, 2);
  });

  await t.test("manual historical collection does not advance the scheduled cursor", async () => {
    const [jobId] = collect.json().jobIds as string[];
    const { rows: [job] } = await db.pool.query("SELECT collection_source_id FROM source_collection_job WHERE id=$1", [jobId]);
    await db.pool.query("UPDATE source_collection_job SET status='cancelled' WHERE id<>$1", [jobId]);
    await db.pool.query("UPDATE collection_source SET incremental_to='2020-01-01T00:00:00Z' WHERE id=$1", [job.collection_source_id]);
    const connector = new KaixContentConnector({ networkEnabled: true, apiToken: "fixture" });
    const mock: ContentProvider = { capability: connector.capability, normalizeTarget: (target, kind) => connector.normalizeTarget(target, kind),
      async collectPage(request) {
        await request.execution!.saveState({ phase: "running", runId: "fixtureRun", datasetId: "fixtureDataset" });
        await request.execution!.saveState({ phase: "reading", runId: "fixtureRun", datasetId: "fixtureDataset" });
        const now = new Date().toISOString();
        const item = batchItem(job.collection_source_id, { externalId: "t3_history", publishedAt: now, fetchedAt: now });
        item.observation = { ...item.observation, fetchedAt: now, sourceObservedAt: now };
        return { items: [item], nextCheckpoint: null, exhausted: true, coverage: "partial", warning: null };
      } };
    assert.equal(await workOnce(db.pool, [mock]), true);
    assert.equal((await db.pool.query("SELECT status FROM source_collection_job WHERE id=$1", [jobId])).rows[0].status, "succeeded");
    assert.equal((await db.pool.query("SELECT incremental_to FROM collection_source WHERE id=$1", [job.collection_source_id])).rows[0].incremental_to.toISOString(), "2020-01-01T00:00:00.000Z");
  });
});
