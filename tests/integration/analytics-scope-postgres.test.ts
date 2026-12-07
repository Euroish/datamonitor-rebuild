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
