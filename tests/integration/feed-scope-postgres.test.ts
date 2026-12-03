import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "../../apps/api/src/app";
import { bootstrapOwner } from "../../src/modules/access/index";
import { commitContentBatch, prepareContentBatch } from "../../src/modules/content/index";
import { transaction } from "../../src/storage/db";
import { batchItem } from "../helpers/content-batch-fixtures";
import { testDatabase } from "../helpers/database";

test("feed baselines, comment previews and warm stories honor source scope and monitor-only lanes", async (t) => {
  const db = await testDatabase();
  await bootstrapOwner(db.pool, "fixture-password-123", "owner@example.test");
  const origin = "http://feed-scope.test";
  const app = await buildApp({ pool: db.pool, origin, publicRead: true, secureCookies: false, sessionSecret: "feed-scope-secret".repeat(3) });
  t.after(() => app.close());
  t.after(db.close);
  const login = await app.inject({ method: "POST", url: "/v1/auth/login", headers: { origin }, payload: { email: "owner@example.test", password: "fixture-password-123" } });
  assert.equal(login.statusCode, 200, login.body);
  const headers = { origin, cookie: login.headers["set-cookie"]!.toString().split(";")[0] };
  const now = new Date(Date.now() - 60_000).toISOString();
  const publishedAt = new Date(Date.now() - 3_600_000).toISOString();
  const sources: string[] = [];
  const titles = ["Alpha orbital telescope", "Bison manufacturing furnace", "Cedar coastline rainfall"];
  await transaction(db.pool, async (client) => {
    for (const [i, lane] of ["discussion", "discussion", "monitor_only"].entries()) {
      const { rows: [source] } = await client.query<{ id: string; platform_id: string }>(
        `INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,feed_lane,created_at,updated_at)
         SELECT gen_random_uuid(),id,'kaix',$1,jsonb_build_object('type','community','community',$1::text),'post','pull',$2,NOW(),NOW() FROM source WHERE code='reddit'
         RETURNING id,platform_id`, [`scope-${i}`, lane],
      );
      sources.push(source.id);
      const post = batchItem(source.id, { externalId: `t3_scope${i}`, title: titles[i], text: titles[i],
        url: `https://www.reddit.com/r/scope/comments/scope${i}/`, publishedAt, fetchedAt: now });
      post.observation = { ...post.observation, fetchedAt: now, sourceObservedAt: now, metrics: { "reddit.score": i === 0 ? 10 : 10000 * i } };
      const comment = batchItem(source.id, { kind: "comment", externalId: `t1_scope${i}`, title: null, text: `Comment from source ${i}`,
        publishedAt, fetchedAt: now, references: [{ relation: "thread_root", kind: "post", externalId: "t3_scope0" }] });
      comment.observation = { ...comment.observation, fetchedAt: now, sourceObservedAt: now, metrics: { "reddit.score": 100 - i } };
      await commitContentBatch(client, { id: source.id, platformId: source.platform_id, platform: "reddit", provider: "kaix", contentKinds: ["post", "comment"] }, prepareContentBatch([post, comment]), now);
    }
  });
  const key = await app.inject({ method: "POST", url: "/v1/access/keys", headers,
    payload: { label: "scoped", scopes: ["read"], allowedSourceIds: [sources[0]], expiresInDays: 1 } });
  assert.equal(key.statusCode, 200, key.body);
  const scopedHeaders = { authorization: `Bearer ${key.json().token}` };
  const hot = async (h?: Record<string, string>) => {
    const res = await app.inject({ url: "/v1/feed/hot?limit=10", headers: h });
    assert.equal(res.statusCode, 200, res.body);
    return res.json().items.find((item: { card: { headline: string } }) => item.card.headline === titles[0]).card;
  };
  const guest = await hot();
  const scoped = await hot(scopedHeaders);
  assert.deepEqual(scoped.topCommentsPreview.map((c: { text: string }) => c.text), ["Comment from source 0"]);
  assert.deepEqual(guest.topCommentsPreview.map((c: { text: string }) => c.text).sort(), ["Comment from source 0", "Comment from source 1"]);
  assert.ok(scoped.discussion.unifiedHeat > guest.discussion.unifiedHeat, "restricted baseline must not use other sources");
  const event = await app.inject({ method: "POST", url: "/v1/feed/events", headers,
    payload: { events: [{ contentId: guest.id, eventType: "bookmark" }] } });
  assert.equal(event.statusCode, 200, event.body);
  assert.equal((await hot(headers)).viewerState.bookmarked, false, "an event is not current favorite state");
  const annotate = (favorite: boolean, revision: number) => app.inject({ method: "PUT",
    url: `/v1/workspace/annotations/${guest.id}`, headers, payload: { favorite, note: "", revision } });
  const favorite = await annotate(true, 0);
  assert.equal(favorite.statusCode, 200, favorite.body);
  assert.equal((await hot(headers)).viewerState.bookmarked, true);
  const unfavorite = await annotate(false, favorite.json().revision);
  assert.equal(unfavorite.statusCode, 200, unfavorite.body);
  assert.equal((await hot(headers)).viewerState.bookmarked, false);
  const repeated = await app.inject({ method: "POST", url: "/v1/feed/events", headers,
    payload: { events: [{ contentId: guest.id, eventType: "bookmark" }] } });
  assert.equal(repeated.statusCode, 200, repeated.body);
  assert.equal((await hot(headers)).viewerState.bookmarked, false, "historical events cannot restore a canceled favorite");
  assert.equal((await hot()).viewerState.bookmarked, false, "guest must not inherit another user's state");

  const readInsights = async () => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const res = await app.inject({ url: "/v1/content/stories/insights" });
      if (res.statusCode === 200) return res.json();
      assert.equal(res.statusCode, 202, res.body);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("Story insights did not finish");
  };
  const beforeInsights = await readInsights();
  assert.equal(beforeInsights.sample.analyzedCount, 2);
  assert.ok(beforeInsights.composition.bySource.some((source: { label: string }) => source.label === "scope-0"));

  const stories = await app.inject({ url: "/v1/content/stories" });
  assert.equal(stories.statusCode, 200, stories.body);
  assert.ok(stories.json().items.some((item: { representative: { title: string } }) => item.representative.title === titles[0]));
  assert.ok(!stories.json().items.some((item: { representative: { title: string } }) => item.representative.title === titles[2]));
  const { rows: [batch] } = await db.pool.query<{ id: string }>(
    "INSERT INTO collection_batch(id,collection_source_id,label,visibility) VALUES(gen_random_uuid(),$1,'private','private') RETURNING id",
    [sources[0]],
  );
  await db.pool.query("INSERT INTO collection_batch_item(batch_id,content_id) VALUES($1,$2)", [batch.id, guest.id]);
  const after = await app.inject({ url: "/v1/content/stories" });
  assert.equal(after.statusCode, 200, after.body);
  assert.ok(!after.json().items.some((item: { representative: { title: string } }) => item.representative.title === titles[0]), "warm results must not outlive visibility changes");
  const changedInsights = await app.inject({ url: "/v1/content/stories/insights" });
  assert.equal(changedInsights.statusCode, 202, "changed visibility must not reuse a completed insight");
  const afterInsights = await readInsights();
  assert.equal(afterInsights.sample.analyzedCount, 1);
  assert.ok(!afterInsights.composition.bySource.some((source: { label: string }) => source.label === "scope-0"));
  await db.pool.query("UPDATE collection_source SET feed_lane='monitor_only' WHERE id=$1", [sources[1]]);
  const afterLaneChange = await app.inject({ url: "/v1/content/stories" });
  assert.equal(afterLaneChange.statusCode, 200, afterLaneChange.body);
  assert.equal(afterLaneChange.json().totalCount, 0, "warm results must respect lane changes");
});
