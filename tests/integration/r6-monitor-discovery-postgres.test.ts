import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import test from "node:test";
import { buildApp } from "../../apps/api/src/app";
import type { Actor } from "../../packages/contracts/src/access";
import { createSession } from "../../src/modules/access/sql";
import { analyzeResearchDiscovery, type DiscoveryAnalysisJob } from "../../src/modules/research/discovery-analysis";
import { runMonitorResearchDiscovery } from "../../src/modules/research/discovery";
import type { CpuExecutor } from "../../src/platform/cpu-executor";
import { testDatabase } from "../helpers/database";

test("monitor discovery reads only the current viewer's stored scope without creating projects or collection jobs", async (t) => {
  const db = await testDatabase();
  t.after(db.close);
  const origin = "http://monitor-research.test";
  const secret = "monitor-research-fixture-secret".repeat(2);
  const app = await buildApp({ pool: db.pool, origin, sessionSecret: secret, secureCookies: false, providers: [], publicRead: true });
  t.after(() => app.close());

  const viewerId = randomUUID();
  const otherId = randomUUID();
  const staffId = randomUUID();
  await db.pool.query(`INSERT INTO app_user(id,email,role,status) VALUES
    ($1,'monitor-r6-viewer@example.test','viewer','active'),($2,'monitor-r6-other@example.test','viewer','active'),
    ($3,'monitor-r6-staff@example.test','admin','active')`, [viewerId, otherId, staffId]);
  const viewerSession = await createSession(db.pool, viewerId, "browser", [], null, 1);
  const otherSession = await createSession(db.pool, otherId, "browser", [], null, 1);
  const staffSession = await createSession(db.pool, staffId, "browser", [], null, 1);
  const machineSession = await createSession(db.pool, viewerId, "machine", ["read"], null, 1);
  const headers = (token: string) => ({ origin, cookie: `app_session=${token}.${createHmac("sha256", secret).update(token).digest("hex")}` });
  const viewerHeaders = headers(viewerSession.token);
  const otherHeaders = headers(otherSession.token);
  const actor: Actor = { sessionId: viewerSession.id, userId: viewerId, email: "monitor-r6-viewer@example.test", role: "viewer",
    clientKind: "browser", scopes: [], allowedSourceIds: null };

  const sources = [randomUUID(), randomUUID(), randomUUID()];
  const monitorId = randomUUID();
  const emptyMonitorId = randomUUID();
  const contents = Array.from({ length: 6 }, () => randomUUID());
  const batches = Array.from({ length: 5 }, () => randomUUID());
  const { rows: [platform] } = await db.pool.query<{ id: string }>("SELECT id FROM source WHERE code='reddit'");
  for (const [index, id] of sources.entries()) {
    await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,state,created_at,updated_at)
      VALUES($1,$2,'external_ingest',$3,$4,'post',$5,'active',NOW(),NOW())`,
    [id, platform.id, `Monitor source ${index}`, { type: "search", query: `r6-${index}` }, index === 1 ? "push" : "pull"]);
  }
  await db.pool.query(`INSERT INTO intel_monitor(id,owner_user_id,kind,name,config) VALUES
    ($1,$3,'keyword','Projectless monitor','{"platforms":["reddit"]}'),
    ($2,$3,'keyword','Empty monitor','{"platforms":["reddit"]}')`, [monitorId, emptyMonitorId, viewerId]);
  await db.pool.query("INSERT INTO intel_monitor_source(monitor_id,collection_source_id) VALUES($1,$2),($1,$3)",
    [monitorId, sources[0], sources[1]]);

  const texts = ["coffee grinder breaks", "hiddenprivate secret", "coffee grinder works", "coffee manual grinder", "outsidemonitor secret", "tea infuser"];
  for (const [index, id] of contents.entries()) {
    await db.pool.query(`INSERT INTO content(id,source_id,kind,external_id,body_text,created_at_source,first_seen_at,last_seen_at,
      availability,engagement_score,content_evidence_key,content_version_fetched_at)
      VALUES($1,$2,'post',$3,$4,$5,$6,NOW(),'available',0,$3,NOW())`,
    [id, platform.id, `r6-monitor-${index}`, texts[index], index === 5 ? null : `2026-01-0${index + 1}T00:00:00Z`,
      index === 5 ? "2026-01-03T12:00:00Z" : "2026-01-10T00:00:00Z"]);
    const sourceId = index === 3 ? sources[1] : index === 4 ? sources[2] : sources[0];
    await db.pool.query("INSERT INTO content_discovery(collection_source_id,content_id,first_fetched_at,last_fetched_at) VALUES($1,$2,NOW(),NOW())",
      [sourceId, id]);
  }
  // The first content is discovered on both monitor sources but still counts once.
  await db.pool.query("INSERT INTO content_discovery(collection_source_id,content_id,first_fetched_at,last_fetched_at) VALUES($1,$2,NOW(),NOW())",
    [sources[1], contents[0]]);
  for (const [index, batchId] of batches.entries()) {
    await db.pool.query(`INSERT INTO collection_batch(id,collection_source_id,created_by_user_id,label,item_count,visibility)
      VALUES($1,$2,$3,'fixture',1,$4)`,
    [batchId, index === 3 ? sources[1] : sources[0], index === 1 ? otherId : viewerId, index === 2 ? "shared" : "private"]);
    await db.pool.query("INSERT INTO collection_batch_item(batch_id,content_id) VALUES($1,$2)", [batchId, contents[index === 4 ? 5 : index]]);
  }

  const url = `/v1/intelligence/monitors/${monitorId}/research/discovery`;
  const post = (payload: object, requestHeaders = viewerHeaders) => app.inject({ method: "POST", url, headers: requestHeaders, payload });
  assert.equal((await app.inject({ method: "POST", url, headers: { origin }, payload: {} })).statusCode, 401);
  assert.equal((await post({}, otherHeaders)).statusCode, 404);
  assert.equal((await app.inject({ method: "POST", url, headers: { origin, authorization: `Bearer ${machineSession.token}` }, payload: {} })).statusCode, 403);
  const restrictedSession = await createSession(db.pool, viewerId, "browser", [], [sources[0]], 1);
  assert.equal((await post({}, headers(restrictedSession.token))).statusCode, 404);
  const staff = await post({}, headers(staffSession.token));
  assert.equal(staff.statusCode, 200, staff.body);
  assert.equal(staff.json().sampling.totalInScope, 5);
  assert.ok(staff.body.includes("hiddenprivate"));
  const before = await db.pool.query("SELECT (SELECT COUNT(*) FROM monitor_project) AS projects, (SELECT COUNT(*) FROM source_collection_job) AS jobs");
  const first = await post({});
  assert.equal(first.statusCode, 200, first.body);
  const result = first.json();
  assert.equal(result.monitorId, monitorId);
  assert.equal(result.projectId, undefined);
  assert.equal(result.status, "ready");
  assert.equal(result.scope.timeBasis, "published_at_or_first_seen");
  assert.equal(result.sampling.totalInScope, 4);
  assert.deepEqual(new Set(result.sampling.sampledContentIds), new Set([contents[0], contents[2], contents[3], contents[5]]));
  assert.ok(!first.body.includes("hiddenprivate") && !first.body.includes("outsidemonitor"));
  const coffee = result.keywords.find((row: { term: string }) => row.term === "coffee");
  assert.equal(coffee.contentCount, 3);
  const pageRequest = { evidence: { kind: "keyword", key: "coffee", offset: 1, limit: 1, expectedFingerprint: result.analysisFingerprint } };
  const page = await post(pageRequest);
  assert.equal(page.statusCode, 200, page.body);
  assert.equal(page.json().keywords.find((row: { term: string }) => row.term === "coffee").evidence[0].contentId, coffee.evidence[1].contentId);
  assert.equal(page.json().evidencePage.hasMore, true);

  const push = await post({ scope: { sourceIds: [sources[1]] } });
  assert.equal(push.statusCode, 200, push.body);
  assert.equal(push.json().sampling.totalInScope, 2);
  const outside = await post({ scope: { sourceIds: [sources[2]] } });
  assert.equal(outside.statusCode, 200, outside.body);
  assert.equal(outside.json().status, "empty_scope");
  const window = await post({ scope: { from: "2026-01-03T00:00:00Z", to: "2026-01-04T00:00:00Z" } });
  assert.equal(window.statusCode, 200, window.body);
  assert.deepEqual(new Set(window.json().sampling.sampledContentIds), new Set([contents[2], contents[5]]));
  const overview = await app.inject({ url: `/v1/intelligence/monitors/${monitorId}/overview?from=2026-01-03T00%3A00%3A00Z&to=2026-01-04T00%3A00%3A00Z`, headers: viewerHeaders });
  assert.equal(overview.statusCode, 200, overview.body);
  assert.equal(overview.json().window.timeBasis, window.json().scope.timeBasis);
  assert.equal(overview.json().kpis.posts.current, window.json().sampling.totalInScope);
  const publishedOnly = await post({ scope: { from: "2026-01-03T00:00:00Z", to: "2026-01-04T00:00:00Z", timeBasis: "published" } });
  assert.equal(publishedOnly.statusCode, 200, publishedOnly.body);
  assert.deepEqual(publishedOnly.json().sampling.sampledContentIds, [contents[2]]);
  const collected = await post({ scope: { from: "2026-01-03T00:00:00Z", to: "2026-01-04T00:00:00Z", timeBasis: "collected" } });
  assert.equal(collected.statusCode, 200, collected.body);
  assert.deepEqual(collected.json().sampling.sampledContentIds, [contents[5]]);
  assert.equal((await post({ scope: { from: "2026-01-04T00:00:00Z", to: "2026-01-03T00:00:00Z" } })).statusCode, 422);
  assert.equal((await post({ scope: { batchIds: [batches[0]] } })).statusCode, 400);
  assert.equal((await post({ scope: { threadAware: true } })).statusCode, 400);
  assert.equal((await post({ scope: { sourceIds: [sources[0]], targetKeys: ["search:r6-0"] } })).statusCode, 422);
  const empty = await app.inject({ method: "POST", url: `/v1/intelligence/monitors/${emptyMonitorId}/research/discovery`, headers: viewerHeaders, payload: {} });
  assert.equal(empty.statusCode, 200, empty.body);
  assert.equal(empty.json().status, "empty_scope");
  const after = await db.pool.query("SELECT (SELECT COUNT(*) FROM monitor_project) AS projects, (SELECT COUNT(*) FROM source_collection_job) AS jobs");
  assert.deepEqual(after.rows, before.rows);

  // An old evidence cursor cannot recover material after its batch is no longer shared.
  await db.pool.query("UPDATE collection_batch SET visibility='private', created_by_user_id=$2 WHERE id=$1", [batches[2], otherId]);
  const revokedPage = await post(pageRequest);
  assert.equal(revokedPage.statusCode, 409, revokedPage.body);
  assert.ok(!revokedPage.body.includes(texts[2]));
  await db.pool.query("UPDATE collection_batch SET visibility='shared', created_by_user_id=$2 WHERE id=$1", [batches[2], viewerId]);

  const executor = (change: () => Promise<unknown>): CpuExecutor => ({
    async run<T>(job: Parameters<CpuExecutor["run"]>[0]): Promise<T> {
      const ready = typeof job === "function" ? await job() : job;
      const output = analyzeResearchDiscovery(ready.workerData as DiscoveryAnalysisJob);
      await change();
      return output as T;
    },
    async stop() {},
  });
  try {
    await assert.rejects(runMonitorResearchDiscovery(db.pool, actor, monitorId, {}, executor(() =>
      db.pool.query("UPDATE collection_batch SET visibility='private', created_by_user_id=$2 WHERE id=$1", [batches[2], otherId]))), { statusCode: 409 });
  } finally {
    await db.pool.query("UPDATE collection_batch SET visibility='shared', created_by_user_id=$2 WHERE id=$1", [batches[2], viewerId]);
  }
  try {
    await assert.rejects(runMonitorResearchDiscovery(db.pool, actor, monitorId, {}, executor(() =>
      db.pool.query("UPDATE content SET body_text='changed during discovery' WHERE id=$1", [contents[2]]))), { statusCode: 409 });
  } finally {
    await db.pool.query("UPDATE content SET body_text=$2 WHERE id=$1", [contents[2], texts[2]]);
  }
  try {
    await assert.rejects(runMonitorResearchDiscovery(db.pool, actor, monitorId, {}, executor(() =>
      db.pool.query("UPDATE intel_monitor SET revision=revision+1 WHERE id=$1", [monitorId]))), { statusCode: 409 });
  } finally {
    await db.pool.query("UPDATE intel_monitor SET revision=revision-1 WHERE id=$1", [monitorId]);
  }
  try {
    await assert.rejects(runMonitorResearchDiscovery(db.pool, actor, monitorId, {}, executor(() =>
      db.pool.query("DELETE FROM intel_monitor_source WHERE monitor_id=$1 AND collection_source_id=$2", [monitorId, sources[1]]))), { statusCode: 409 });
  } finally {
    await db.pool.query("INSERT INTO intel_monitor_source(monitor_id,collection_source_id) VALUES($1,$2)", [monitorId, sources[1]]);
  }
  try {
    await assert.rejects(runMonitorResearchDiscovery(db.pool, actor, monitorId, {}, executor(() =>
      db.pool.query("UPDATE intel_monitor SET owner_user_id=$2 WHERE id=$1", [monitorId, otherId]))), { statusCode: 404 });
  } finally {
    await db.pool.query("UPDATE intel_monitor SET owner_user_id=$2 WHERE id=$1", [monitorId, viewerId]);
  }
  try {
    await assert.rejects(runMonitorResearchDiscovery(db.pool, actor, monitorId, {}, executor(() =>
      db.pool.query("UPDATE app_session SET allowed_source_ids='{}'::uuid[] WHERE id=$1", [viewerSession.id]))), { statusCode: 404 });
  } finally {
    await db.pool.query("UPDATE app_session SET allowed_source_ids=NULL WHERE id=$1", [viewerSession.id]);
  }
  await assert.rejects(runMonitorResearchDiscovery(db.pool, actor, monitorId, {}, executor(() =>
    db.pool.query("DELETE FROM app_session WHERE id=$1", [viewerSession.id]))), { statusCode: 401 });
});
