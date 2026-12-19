import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Actor } from "../../packages/contracts/src/access";
import type { Scope } from "../../packages/contracts/src/analytics-scope";
import { compileAnalyticsScope, commitContentBatch, prepareContentBatch } from "../../src/modules/content/index";
import { contentFacets } from "../../src/modules/content/facets";
import { createSnapshotBatch } from "../../src/modules/collection/batches";
import { resolveAnalyticsScopeAccess, resolveAdhocResearchContext, buildScopedSql } from "../../src/modules/research/scope";
import { queryCommunityMatrix, queryAuthorDirectory } from "../../src/modules/intelligence/queries";
import { getMonitorOverview, listMonitorPosts } from "../../src/modules/intelligence/analytics";
import { listMonitors, markMonitorRead } from "../../src/modules/intelligence/sql";
import { computeExactTrendsSql } from "../../src/modules/research/trends-sql";
import { transaction } from "../../src/storage/db";
import { testDatabase } from "../helpers/database";

test("unified scope shares counts, binds batches to the same discovery, and filters communities before TopN", async t => {
  const db = await testDatabase();
  t.after(db.close);
  const viewer = randomUUID(), owner = randomUUID();
  await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'scope-viewer@test.local','viewer','active'),($2,'scope-owner@test.local','owner','active')", [viewer, owner]);
  const sources = [randomUUID(), randomUUID()];
  await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,state,created_at,updated_at)
    SELECT sid,id,'external_ingest','scope',jsonb_build_object('type','search','query',sid::text),'post','push','active',NOW(),NOW() FROM source CROSS JOIN unnest($1::uuid[]) sid WHERE code='reddit'`, [sources]);
  const platformId = (await db.pool.query("SELECT id FROM source WHERE code='reddit'")).rows[0].id as string;
  const actor: Actor = { userId: viewer, sessionId: randomUUID(), email: "scope-viewer@test.local", role: "viewer", clientKind: "browser", scopes: [], allowedSourceIds: sources };
  const at = "2026-12-01T00:00:00.000Z";
  const ids: string[] = [];
  const batches: string[] = [];
  for (const [index, sourceId] of sources.entries()) {
    const item = { id: randomUUID(), platform: "reddit" as const, kind: "post" as const, externalId: `t3_scope${index}`, title: "Battery life feedback", text: "Battery is excellent.", url: null, language: "en", publishedAt: at, fetchedAt: at, availability: "available" as const,
      author: { externalId: `author-${index}`, handle: `author-${index}`, displayName: null, url: null }, references: [], media: [], platformDetails: { platform: "reddit" as const, community: index === 0 ? "longtail" : "popular", flair: null, nsfw: false },
      observation: { sourceId, provider: "external_ingest", sourceObservedAt: at, fetchedAt: at, timeBasis: "provider_snapshot" as const, maturity: "initial" as const, metrics: { "reddit.score": index === 0 ? 1 : 1000 }, evidenceKey: `scope-${index}` } };
    const prepared = await prepareContentBatch([item]);
    await transaction(db.pool, async client => {
      const committed = await commitContentBatch(client, { id: sourceId, platformId, platform: "reddit", provider: "external_ingest", contentKinds: ["post"] }, prepared, at);
      ids.push(...committed.contentIds);
      const batch = await createSnapshotBatch(client, { sourceId, userId: index === 0 ? viewer : owner, contentIds: committed.contentIds, label: "scope", visibility: "private" });
      batches.push(batch.batchId);
    });
  }
  const scope: Scope = { universe: "authorized", sourceIds: [sources[0]], window: { from: "2026-11-01T00:00:00Z", to: "2026-12-02T00:00:00Z" }, timeBasis: "published" };
  const selected = await compileAnalyticsScope(db.pool, actor, scope, resolveAnalyticsScopeAccess);
  assert.equal(Number((await db.pool.query(`${selected.cteSql} SELECT count(*) FROM scoped_content`, selected.compiled.values)).rows[0].count), 1);
  const facets = await contentFacets(db.pool, actor, { ...selected.filter, from: selected.resolvedWindow.from, to: selected.resolvedWindow.to }, undefined, () => selected.access.visibility);
  assert.equal(facets.count, 1);
  const legacy = await resolveAdhocResearchContext(db.pool, actor, viewer, { sourceIds: [sources[0]], from: selected.resolvedWindow.from, to: selected.resolvedWindow.to, timeBasis: "published" });
  const sql = buildScopedSql(actor, legacy);
  assert.equal(Number((await db.pool.query(`${sql.cteSql} SELECT count(*) FROM dedup_content`, sql.values)).rows[0].count), 1);
  const denied = await compileAnalyticsScope(db.pool, actor, { ...scope, batchIds: [batches[1]] }, resolveAnalyticsScopeAccess);
  assert.equal(Number((await db.pool.query(`${denied.cteSql} SELECT count(*) FROM scoped_content`, denied.compiled.values)).rows[0].count), 0);
  const empty = await compileAnalyticsScope(db.pool, actor, { ...scope, communities: [] }, resolveAnalyticsScopeAccess);
  assert.equal(Number((await db.pool.query(`${empty.cteSql} SELECT count(*) FROM scoped_content`, empty.compiled.values)).rows[0].count), 0);
  const staff = { ...actor, role: "owner" as const, userId: owner };
  const matrix = await queryCommunityMatrix(db.pool, staff, { from: new Date("2026-11-01T00:00:00Z"), to: new Date("2026-12-02T00:00:00Z"), community: "longtail", limit: 1 });
  assert.deepEqual(matrix.map(c => c.subreddit), ["longtail"]);
  const authors = await queryAuthorDirectory(db.pool, staff, { community: "longtail", sort: "engagement", limit: 1 });
  assert.deepEqual(authors.map(a => a.handle), ["author-0"]);
});

test("watchlist read state, monitor overview/posts enrichments, scope exclusions, and universe-normalized trends", async t => {
  const db = await testDatabase();
  t.after(db.close);
  const viewer = randomUUID(), monitorId = randomUUID(), sourceId = randomUUID();
  await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'watch@test.local','viewer','active')", [viewer]);
  const platformId = (await db.pool.query("SELECT id FROM source WHERE code='reddit'")).rows[0].id as string;
  await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,state,created_at,updated_at)
    VALUES($1,$2,'kaix','watch-src',jsonb_build_object('type','community','community','devwatch'),'post','push','active',NOW(),NOW())`, [sourceId, platformId]);
  await db.pool.query(`INSERT INTO intel_monitor(id,owner_user_id,kind,name,config,schedule_interval_hours,enabled)
    VALUES($1,$2,'community_bundle','Dev Watch',$3,24,true)`, [monitorId, viewer, { platforms: ["reddit"], subreddits: ["devwatch"] }]);
  await db.pool.query("INSERT INTO intel_monitor_source(monitor_id,collection_source_id,role,target_label) VALUES($1,$2,'bundle_member','r/devwatch')", [monitorId, sourceId]);
  await db.pool.query("INSERT INTO intel_monitor_target(id,monitor_id,target_kind,target_value,platform) VALUES($1,$2,'subreddit','devwatch','reddit')", [randomUUID(), monitorId]);

  const actor: Actor = { userId: viewer, sessionId: randomUUID(), email: "watch@test.local", role: "viewer", clientKind: "browser", scopes: [], allowedSourceIds: null };
  const nowMs = Date.now();
  const prevIso = new Date(nowMs - 8 * 86_400_000).toISOString();
  const curIso = new Date(nowMs - 1 * 86_400_000).toISOString();

  const batch1 = await prepareContentBatch([
    { id: randomUUID(), platform: "reddit", kind: "post", externalId: "t3_prev1", title: "Previous baseline post", text: "Baseline discussion", url: null, language: "en", publishedAt: prevIso, fetchedAt: prevIso, availability: "available",
      author: { externalId: "u0", handle: "alice", displayName: null, url: null }, references: [], media: [], platformDetails: { platform: "reddit", community: "devwatch", flair: null, nsfw: false },
      observation: { sourceId, provider: "kaix", sourceObservedAt: prevIso, fetchedAt: prevIso, timeBasis: "provider_snapshot", maturity: "initial", metrics: { "reddit.score": 15, "reddit.num_comments": 4 }, evidenceKey: "ev-p1" } },
    { id: randomUUID(), platform: "reddit", kind: "post", externalId: "t3_outlier", title: "Viral memory leak bug", text: "Memory leak crashes worker", url: null, language: "en", publishedAt: curIso, fetchedAt: curIso, availability: "available",
      author: { externalId: "u1", handle: "bob", displayName: null, url: null }, references: [], media: [], platformDetails: { platform: "reddit", community: "devwatch", flair: null, nsfw: false },
      observation: { sourceId, provider: "kaix", sourceObservedAt: curIso, fetchedAt: curIso, timeBasis: "provider_snapshot", maturity: "initial", metrics: { "reddit.score": 200, "reddit.num_comments": 12 }, evidenceKey: "ev-c1" } },
    { id: randomUUID(), platform: "reddit", kind: "post", externalId: "t3_norm", title: "Normal release update", text: "Routine changelog", url: null, language: "en", publishedAt: curIso, fetchedAt: curIso, availability: "available",
      author: { externalId: "u2", handle: "carol", displayName: null, url: null }, references: [], media: [], platformDetails: { platform: "reddit", community: "devwatch", flair: null, nsfw: false },
      observation: { sourceId, provider: "kaix", sourceObservedAt: curIso, fetchedAt: curIso, timeBasis: "provider_snapshot", maturity: "initial", metrics: { "reddit.score": 20, "reddit.num_comments": 2 }, evidenceKey: "ev-c2" } },
    { id: randomUUID(), platform: "reddit", kind: "comment", externalId: "t1_reply1", title: null, text: "Confirmed memory leak reproduction", url: null, language: "en", publishedAt: curIso, fetchedAt: curIso, availability: "available",
      author: { externalId: "u3", handle: "dave", displayName: null, url: null }, references: [{ kind: "post", externalId: "t3_outlier", relation: "thread_root" }], media: [], platformDetails: { platform: "reddit", community: "devwatch", flair: null, nsfw: false },
      observation: { sourceId, provider: "kaix", sourceObservedAt: curIso, fetchedAt: curIso, timeBasis: "provider_snapshot", maturity: "initial", metrics: { "reddit.score": 5 }, evidenceKey: "ev-r1" } },
  ]);
  await transaction(db.pool, async client => {
    const res = await commitContentBatch(client, { id: sourceId, platformId, platform: "reddit", provider: "kaix", contentKinds: ["post", "comment"] }, batch1, curIso);
    await createSnapshotBatch(client, { sourceId, userId: viewer, contentIds: res.contentIds, label: "b1", visibility: "shared" });
  });

  // Unread monitor shows 2 recent posts in 7d window and sparkline
  const beforeRead = (await listMonitors(db.pool, actor))[0];
  assert.equal(beforeRead.lastReadAt, null);
  assert.equal(beforeRead.unreadDelta?.insertedPosts, 2);
  assert.equal(beforeRead.unreadDelta?.sparkline.length, 7);

  // Mark monitor read zeroes unreadDelta immediately via dataVersion match
  const readRes = await markMonitorRead(db.pool, actor, monitorId, {});
  assert.ok(readRes.monitor.lastReadAt && readRes.monitor.lastReadDataVersion);
  assert.equal(readRes.monitor.unreadDelta?.insertedPosts, 0);
  assert.equal(readRes.monitor.unreadDelta?.revisedItems, 0);

  //MonitorOverview separates kpis.newReplies (1 stored comment) from kpis.comments (14 cumulative platform comments) and computes prevWindow delta
  const ov = await getMonitorOverview(db.pool, actor, monitorId, { days: 7 });
  assert.equal(ov.kpis.posts.current, 2);
  assert.equal(ov.kpis.posts.previous, 1);
  assert.equal(ov.kpis.posts.delta, 1);
  assert.equal(ov.kpis.comments.current, 14);
  assert.equal(ov.kpis.newReplies?.current, 1);
  assert.notEqual(ov.coverage.previousWindowCoverage, "unobserved");
  const activeBucket = ov.timeline.find(b => b.postCount > 0)!;
  assert.equal(activeBucket.medianScore, 110);
  assert.equal(activeBucket.excludedTop1Score, 20);

  // MonitorPosts reports storedCommentCount (1) vs unavailableCommentCount (12 - 1 = 11) and propagationRole
  const posts = await listMonitorPosts(db.pool, actor, monitorId, { days: 7, sort: "score" });
  assert.equal(posts.items[0].externalId, "t3_outlier");
  assert.equal(posts.items[0].storedCommentCount, 1);
  assert.equal(posts.items[0].unavailableCommentCount, 11);
  assert.equal(posts.items[0].propagationRole, "original");

  // Scope.filters.excludeThreadRoots drops both t3_outlier and its child reply t1_reply1
  const win = { from: new Date(nowMs - 3 * 86_400_000).toISOString(), to: new Date(nowMs + 60_000).toISOString() };
  const exclScope = await compileAnalyticsScope(db.pool, actor, {
    universe: "authorized", sourceIds: [sourceId], window: win, timeBasis: "published_at_or_first_seen", filters: { excludeThreadRoots: ["t3_outlier"] },
  }, resolveAnalyticsScopeAccess);
  assert.equal(Number((await db.pool.query(`${exclScope.cteSql} SELECT count(*) FROM scoped_content`, exclScope.compiled.values)).rows[0].count), 1);

  // Exact SQL trends with includeUniverseDenominator computes per1000Posts (1 matching post / 2 eligible posts = 500) and outlier Pareto
  const queryScope = await compileAnalyticsScope(db.pool, actor, {
    universe: "authorized", sourceIds: [sourceId], window: win, timeBasis: "published_at_or_first_seen", query: { op: "term", value: "memory" },
  }, resolveAnalyticsScopeAccess);
  const trends = await computeExactTrendsSql(db.pool, actor, queryScope, { granularity: "1d" }, { includeUniverseDenominator: true });
  const series = trends.points as Array<{ postCount: number; eligibleUniversePosts: number | null; per1000Posts: number | null }>;
  const hitDay = series.find(p => p.postCount > 0)!;
  assert.equal(hitDay.postCount, 1);
  assert.equal(hitDay.eligibleUniversePosts, 2);
  assert.equal(hitDay.per1000Posts, 500);
  assert.equal((trends.outliers as { top1PostSharePct: number }).top1PostSharePct, 100);
});
