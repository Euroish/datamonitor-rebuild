import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import test from "node:test";
import { buildApp } from "../../apps/api/src/app";
import { createSession } from "../../src/modules/access/sql";
import { publicSearchDocument } from "../../src/modules/content/search";
import { readOpenTopic } from "../../src/modules/intelligence/open-topics";
import { testDatabase } from "../helpers/database";

test("open topics share one authorized snapshot, recheck revocation and never collect", async (t) => {
  const db = await testDatabase();
  const origin = "http://open-topics.test";
  const secret = "open-topics-fixture-secret-".repeat(2);
  const app = await buildApp({ pool: db.pool, origin, sessionSecret: secret, secureCookies: false, providers: [], publicRead: true });
  const apps = [app];
  t.after(async () => { for (const instance of apps) await instance.close(); await db.close(); });
  const userId = randomUUID();
  await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'open@example.test','viewer','active')", [userId]);
  const browser = await createSession(db.pool, userId, "browser", [], null, 1);
  const machine = await createSession(db.pool, userId, "machine", ["read"], [], 1);
  const headers = { cookie: `app_session=${browser.token}.${createHmac("sha256", secret).update(browser.token).digest("hex")}` };
  const { rows: [platform] } = await db.pool.query<{ id: string }>("SELECT id FROM source WHERE code='reddit'");
  const sources = Array.from({ length: 4 }, () => randomUUID());
  for (const [index, id] of sources.entries()) {
    await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,state,feed_lane,created_at,updated_at)
      VALUES($1,$2,'external_ingest',$3,$4,'post','push','active',$5,NOW(),NOW())`,
    [id, platform.id, `Source ${index}`, { type: "search", query: `open-${index}` }, index === 3 ? "discussion" : "monitor_only"]);
  }
  await db.pool.query("UPDATE collection_source SET source_group='ai-firsthand' WHERE id=$1", [sources[3]]);
  await db.pool.query("UPDATE collection_source SET automatic_collection_blocked=true WHERE id=$1", [sources[0]]);
  await db.pool.query("UPDATE source_provider_budget SET enabled=false,daily_requests=0,daily_resources=0 WHERE provider='kaix'");
  await db.pool.query(`INSERT INTO source_collection_job(id,collection_source_id,status,purpose,operation,provider,provider_state,
    from_at,to_at,page_size,max_pages,next_run_at,created_at)
    VALUES($1,$2,'failed','collect','radar','kaix','{"phase":"unknown"}',NOW()-interval '1 day',NOW(),10,1,NOW(),NOW())`,
  [randomUUID(), sources[0]]);
  const monitor = randomUUID();
  await db.pool.query("INSERT INTO intel_monitor(id,owner_user_id,kind,name,config,enabled) VALUES($1,$2,'keyword','Open fixture','{}',false)", [monitor, userId]);
  await db.pool.query("INSERT INTO intel_monitor_source(monitor_id,collection_source_id) VALUES($1,$2),($1,$3),($1,$4)",
    [monitor, sources[0], sources[1], sources[2]]);
  await db.pool.query("INSERT INTO intel_open_topic(slug,question,monitor_id) VALUES('coffee','What changed?',$1)", [monitor]);
  await db.pool.query(`INSERT INTO intel_open_topic_source(topic_slug,collection_source_id,authorization_basis,enabled,allowed_providers,allow_title,allow_url,allow_community)
    VALUES('coffee',$1,'fixture permission',true,ARRAY['external_ingest'],true,true,true),
      ('coffee',$2,'fixture permission',true,ARRAY['external_ingest'],false,false,false)`, [sources[0], sources[1]]);

  const ids = Array.from({ length: 10 }, () => randomUUID());
  const rows = [
    { title: "Coffee durable", text: "bodysecret", community: "brew", published: "2026-01-02T12:00:00Z", discoveries: [0], kind: "post", availability: "available" },
    { title: "Coffee shared", text: "cross body", community: "brew", published: "2026-01-02T06:00:00Z", discoveries: [0, 1], kind: "post", availability: "available" },
    { title: "private item", text: "privatebody", community: "brew", published: "2026-01-02T03:00:00Z", discoveries: [0], kind: "post", availability: "available" },
    { title: "other source enrichment", text: "outsidesecret", community: "brew", published: "2026-01-02T02:00:00Z", discoveries: [0, 2], kind: "post", availability: "available" },
    { title: "outside topic", text: "outside", community: "other", published: "2026-01-02T01:00:00Z", discoveries: [2], kind: "post", availability: "available" },
    { title: "Tea hidden", text: "tea body", community: "leaf", published: null, discoveries: [0, 1], kind: "post", availability: "available" },
    { title: "comment", text: "comment body", community: "brew", published: "2026-01-02T01:00:00Z", discoveries: [0], kind: "comment", availability: "available" },
    { title: "deleted item", text: "deleted body", community: "brew", published: "2026-01-02T01:00:00Z", discoveries: [0], kind: "post", availability: "deleted" },
    { title: "monitor enriched public feed", text: "monitorsecret", community: "brew", published: "2026-01-02T01:00:00Z", discoveries: [0, 3], kind: "post", availability: "available" },
    { title: `${"a".repeat(500)} hiddenneedle`, text: "long body", community: "brew", published: "2026-01-02T01:00:00Z", discoveries: [0], kind: "post", availability: "available" },
  ];
  for (const [index, item] of rows.entries()) {
    await db.pool.query(`INSERT INTO content(id,source_id,kind,external_id,title,body_text,url,permalink,community_name,clean_excerpt,
      created_at_source,first_seen_at,last_seen_at,availability,content_evidence_key,content_version_fetched_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$7,$8,$6,$9,'2026-01-03T12:00:00Z','2026-01-04T00:00:00Z',$10,$4,NOW())`,
    [ids[index], platform.id, item.kind, `open-${index}`, item.title, item.text, `https://example.test/${index}`, item.community, item.published, item.availability]);
    for (const source of item.discoveries) {
      await db.pool.query(`INSERT INTO content_discovery(content_id,collection_source_id,first_fetched_at,last_fetched_at)
        VALUES($1,$2,$3,$3)`, [ids[index], sources[source], index === 5 && source === 1 ? "2026-01-06T00:00:00Z" : "2026-01-03T12:00:00Z"]);
      await db.pool.query(`INSERT INTO content_observation(content_id,collection_source_id,provider,fetched_at,time_basis,maturity,metrics,evidence_key)
        VALUES($1,$2,'external_ingest',NOW(),'unknown','initial','{}',$3)`, [ids[index], sources[source], `fixture-${index}-${source}`]);
    }
    const doc = publicSearchDocument(item.title, item.text, "2026-01-04T00:00:00Z");
    await db.pool.query(`INSERT INTO public_content_search_document(content_id,format_version,search_text,title_length,text_present,indexed_at,fingerprint)
      VALUES($1,1,$2,$3,true,NOW(),$4)`, [ids[index], `${doc.normalizedTitle}\x1f${doc.normalizedText}`, Array.from(doc.normalizedTitle).length, doc.fingerprint]);
  }
  const privateBatch = randomUUID();
  await db.pool.query("INSERT INTO collection_batch(id,collection_source_id,created_by_user_id,label,item_count,visibility) VALUES($1,$2,$3,'private',1,'private')", [privateBatch, sources[0], userId]);
  await db.pool.query("INSERT INTO collection_batch_item(batch_id,content_id) VALUES($1,$2)", [privateBatch, ids[2]]);

  const from = "2026-01-01T00:00:00.000Z", to = "2026-01-05T00:00:00.000Z";
  const window = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  // No published topics: the public directory must not depend on editorial setup.
  await db.pool.query(`UPDATE collection_source SET target='{"type":"community","community":"books"}' WHERE id=$1`,[sources[3]]);
  await db.pool.query("UPDATE content SET community_name='books' WHERE id=$1",[ids[8]]);
  const directory = "/v1/intelligence/communities";
  const baseline = await app.inject({url:directory+"?window=30d&summary=true"});
  assert.equal(baseline.statusCode,200,baseline.body);
  assert.equal(baseline.json().items.length,30);
  assert.equal(baseline.json().items[1].summary.totalCount,0);
  const books = directory+"?summary=true&search=books&"+window;
  assert.equal((await app.inject({url:books})).json().items[0].summary.postCount,0);
  await db.pool.query("UPDATE content_discovery SET collection_source_id=$1 WHERE content_id=$2",[sources[3],ids[4]]);
  await db.pool.query("UPDATE content_observation SET collection_source_id=$1 WHERE content_id=$2",[sources[3],ids[4]]);
  await db.pool.query("UPDATE content SET community_name='books' WHERE id=$1",[ids[4]]);
  const sample = (await app.inject({url:books})).json().items[0].summary;
  assert.equal(sample.postCount,1);
  assert.equal(sample.representativePost.id,ids[4]);
  assert.deepEqual(sample.trend,[{day:"2026-01-02",postCount:1}]);
  const detail = (await app.inject({url:directory+"/books?"+window})).json();
  assert.deepEqual(detail.evidence.map((item:{id:string})=>item.id),[ids[4]]);
  await db.pool.query("UPDATE content SET community_name='other' WHERE id=$1",[ids[4]]);
  await db.pool.query("UPDATE content_discovery SET collection_source_id=$1 WHERE content_id=$2",[sources[2],ids[4]]);
  await db.pool.query("UPDATE content_observation SET collection_source_id=$1 WHERE content_id=$2",[sources[2],ids[4]]);
  await db.pool.query("UPDATE content SET community_name='brew' WHERE id=$1",[ids[8]]);
  await db.pool.query("UPDATE collection_source SET target='{\"type\":\"search\",\"query\":\"open-3\"}' WHERE id=$1",[sources[3]]);
  const get = (params = "", extraHeaders = {}) => app.inject({ url: `/v1/open/topics/coffee?${window}${params}`, headers: extraHeaders });
  await assert.rejects(readOpenTopic(db.pool, "coffee", { from, to }), (error: { statusCode?: number; stack?: string }) => {
    assert.equal(error.statusCode, 404, error.stack);
    return true;
  });
  assert.equal((await get()).statusCode, 404, "unpublished topic is not visible");
  await db.pool.query("UPDATE intel_open_topic SET published=true WHERE slug='coffee'");
  const privateApp = await buildApp({ pool: db.pool, origin, sessionSecret: secret, secureCookies: false, providers: [], publicRead: false });
  apps.push(privateApp);
  assert.equal((await privateApp.inject({ url: "/v1/open/topics" })).statusCode, 401);
  assert.equal((await privateApp.inject({ url: "/v1/open/topics", headers })).statusCode, 200);
  const before = await db.pool.query("SELECT (SELECT count(*) FROM source_collection_job) jobs, (SELECT count(*) FROM intel_research_task) tasks");
  const first = await get("&limit=1");
  assert.equal(first.statusCode, 200, first.body);
  const result = first.json();
  assert.equal(result.topic.sampleSize, 4);
  assert.equal(result.topic.coverage.monitorPaused, true);
  assert.equal(result.topic.coverage.blockedSources, 1);
  assert.equal(result.topic.coverage.lastEvidenceAt, "2026-01-06T00:00:00.000Z");
  assert.equal(result.topic.coverage.completeness, "unknown");
  assert.deepEqual(result.buckets, [{ day: "2026-01-02", count: 3 }, { day: "2026-01-03", count: 1 }]);
  assert.equal(result.buckets.reduce((n: number, b: { count: number }) => n + b.count, 0), result.topic.sampleSize);
  assert.equal(result.evidence[0].id, ids[5]);
  assert.equal(result.evidence[0].title, null);
  assert.equal(result.evidence[0].community, null);
  assert.equal(result.evidence[0].url, null);
  assert.ok(result.nextCursor);
  const all = await get("&limit=100");
  assert.equal(all.statusCode, 200, all.body);
  assert.deepEqual(new Set(all.json().evidence.map((item: { id: string }) => item.id)), new Set([ids[0], ids[1], ids[5], ids[9]]));
  assert.equal(all.json().evidence.find((item: { id: string }) => item.id === ids[9]).title, null);
  assert.ok(!all.body.includes("bodysecret") && !all.body.includes("outsidesecret") && !all.body.includes("Tea hidden"));
  await db.pool.query(`INSERT INTO content_observation(content_id,collection_source_id,provider,fetched_at,time_basis,maturity,metrics,evidence_key)
    VALUES($1,$2,'other_provider',NOW(),'unknown','initial','{}','unapproved-provider')`, [ids[0], sources[0]]);
  assert.equal((await get()).json().topic.sampleSize, 3, "a different provider on the same source is not automatically authorized");
  await db.pool.query("UPDATE intel_open_topic_source SET allowed_providers='{}' WHERE topic_slug='coffee' AND collection_source_id=$1", [sources[0]]);
  assert.equal((await get()).json().topic.sampleSize, 0, "an empty provider allowlist fails closed");
  await db.pool.query("UPDATE intel_open_topic_source SET allowed_providers=ARRAY['external_ingest','other_provider'] WHERE topic_slug='coffee' AND collection_source_id=$1", [sources[0]]);
  assert.equal((await get()).json().topic.sampleSize, 4);
  await db.pool.query("DELETE FROM content_observation WHERE content_id=$1 AND evidence_key='unapproved-provider'", [ids[0]]);
  await db.pool.query("UPDATE intel_open_topic_source SET allowed_providers=ARRAY['external_ingest'] WHERE topic_slug='coffee' AND collection_source_id=$1", [sources[0]]);
  await db.pool.query("DELETE FROM content_observation WHERE content_id=$1 AND collection_source_id=$2", [ids[9], sources[0]]);
  assert.equal((await get()).json().topic.sampleSize, 3, "an unknown provider cannot be assumed authorized");
  await db.pool.query(`INSERT INTO content_observation(content_id,collection_source_id,provider,fetched_at,time_basis,maturity,metrics,evidence_key)
    VALUES($1,$2,'external_ingest',NOW(),'unknown','initial','{}','fixture-restored')`, [ids[9], sources[0]]);
  assert.deepEqual((await get("&query=coffee")).json().evidence.map((e: { id: string }) => e.id), [ids[0]]);
  assert.equal((await get("&query=bodysecret")).json().topic.sampleSize, 0);
  assert.equal((await get("&query=hiddenneedle")).json().topic.sampleSize, 0);
  // A pre-cutover search projection may contain raw HTML, unlike the visible
  // sanitized title. Searching it must not reveal removed script contents.
  const originalDoc = (await db.pool.query("SELECT search_text,title_length FROM public_content_search_document WHERE content_id=$1", [ids[0]])).rows[0];
  const legacyTitle = "<b>Coffee durable</b><script>secrettitle</script>";
  await db.pool.query("UPDATE content SET title=$2 WHERE id=$1", [ids[0], legacyTitle]);
  await db.pool.query("UPDATE public_content_search_document SET search_text=$2,title_length=$3 WHERE content_id=$1",
    [ids[0], `${legacyTitle.toLowerCase()}\x1fbodysecret`, legacyTitle.length]);
  assert.equal((await get("&query=secrettitle")).json().topic.sampleSize, 0);
  assert.equal((await get("&limit=100")).json().evidence.find((item: { id: string }) => item.id === ids[0]).title, "Coffee durable");
  await db.pool.query("UPDATE content SET title='Coffee durable' WHERE id=$1", [ids[0]]);
  await db.pool.query("UPDATE public_content_search_document SET search_text=$2,title_length=$3 WHERE content_id=$1",
    [ids[0], originalDoc.search_text, originalDoc.title_length]);
  assert.deepEqual((await get("&community=brew")).json().evidence.map((e: { id: string }) => e.id), [ids[0], ids[9]]);
  assert.equal((await get("&community=leaf")).json().topic.sampleSize, 0);
  assert.equal((await app.inject({ url: `/v1/open/topics/coffee?from=${encodeURIComponent(from)}` })).statusCode, 422);
  assert.equal((await app.inject({ url: `/v1/open/topics/coffee?from=${encodeURIComponent(to)}&to=${encodeURIComponent(from)}` })).statusCode, 422);
  await db.pool.query("UPDATE intel_open_topic_source SET allow_excerpt=true WHERE topic_slug='coffee' AND collection_source_id=$1", [sources[0]]);
  const excerpt = (await get("&query=coffee")).json().evidence[0];
  assert.equal(excerpt.excerpt, "bodysecret");
  assert.equal(excerpt.url, "https://example.test/0");
  await db.pool.query("UPDATE intel_open_topic_source SET allow_excerpt=false WHERE topic_slug='coffee' AND collection_source_id=$1", [sources[0]]);
  await db.pool.query("UPDATE content SET availability='deleted' WHERE id=$1", [ids[0]]);
  assert.equal((await get()).json().topic.sampleSize, 3);
  await db.pool.query("UPDATE content SET availability='available' WHERE id=$1", [ids[0]]);
  const extraPrivate = randomUUID();
  await db.pool.query("INSERT INTO collection_batch(id,collection_source_id,created_by_user_id,label,item_count,visibility) VALUES($1,$2,$3,'private update',1,'private')", [extraPrivate, sources[0], userId]);
  await db.pool.query("INSERT INTO collection_batch_item(batch_id,content_id) VALUES($1,$2)", [extraPrivate, ids[1]]);
  assert.equal((await get()).json().topic.sampleSize, 3, "private provenance cannot be overridden by another source");
  await db.pool.query("UPDATE collection_batch SET visibility='shared' WHERE id=$1", [extraPrivate]);
  assert.equal((await get()).json().topic.sampleSize, 4);
  const loggedIn = await get("&limit=100", headers);
  assert.equal(loggedIn.statusCode, 200, loggedIn.body);
  assert.deepEqual(loggedIn.json().evidence, (await get("&limit=100")).json().evidence);
  const saved = await app.inject({ method: "POST", url: "/v1/workspace/queries", headers: { ...headers, origin },
    payload: { name: "Coffee", openTopic: { slug: "coffee", from, to, community: "r/BREW", query: " COFFEE " } } });
  assert.equal(saved.statusCode, 200, saved.body);
  const savedList = await app.inject({ url: "/v1/workspace/queries", headers });
  assert.deepEqual(savedList.json().queries[0].query, { kind: "open_topic", slug: "coffee", from, to, community: "brew", query: "coffee" });
  assert.equal((await app.inject({ method: "POST", url: "/v1/workspace/queries", headers: { ...headers, origin },
    payload: { name: "Bad window", openTopic: { slug: "coffee", from: to, to: from } } })).statusCode, 422);
  const favorite = await app.inject({ method: "PUT", url: `/v1/workspace/annotations/${ids[0]}`, headers: { ...headers, origin },
    payload: { favorite: true, note: "", revision: 0 } });
  assert.equal(favorite.statusCode, 200, favorite.body);
  assert.equal((await app.inject({ url: "/v1/workspace/annotations", headers })).json().annotations[0].content_id, ids[0]);
  assert.equal((await get("", { authorization: `Bearer ${machine.token}` })).statusCode, 403);
  assert.equal((await app.inject({ method: "POST", url: "/v1/open/topics/coffee", headers: { origin }, payload: {} })).statusCode, 401);
  const list = await app.inject({ url: "/v1/open/topics" });
  assert.equal(list.statusCode, 200, list.body);
  assert.equal(list.json().topics[0].slug, "coffee");
  assert.equal(list.headers["cache-control"], "no-store");
  const cursor = encodeURIComponent(result.nextCursor);
  const malformedCursor = JSON.parse(Buffer.from(result.nextCursor, "base64url").toString());
  malformedCursor.time = "2026-02-31T00:00:00.000000Z";
  assert.equal((await get(`&cursor=${Buffer.from(JSON.stringify(malformedCursor)).toString("base64url")}`)).statusCode, 422);
  assert.equal((await get(`&cursor=${cursor}&query=coffee`)).statusCode, 409);
  assert.equal((await app.inject({ url: `/v1/open/topics/coffee?cursor=${cursor}` })).statusCode, 422);
  const second = await get(`&limit=100&cursor=${cursor}`);
  assert.equal(second.statusCode, 200, second.body);
  assert.equal(second.json().evidence.length, 3);

  // Withdrawing one approved source removes its own and mixed-source content,
  // even from an old cursor. No private or other-source fields are substituted.
  await db.pool.query("UPDATE intel_open_topic_source SET enabled=false WHERE topic_slug='coffee' AND collection_source_id=$1", [sources[1]]);
  const withdrawn = await get(`&limit=100&cursor=${cursor}`);
  assert.equal(withdrawn.statusCode, 200, withdrawn.body);
  assert.equal(withdrawn.json().topic.sampleSize, 2);
  assert.deepEqual(new Set(withdrawn.json().evidence.map((item: { id: string }) => item.id)), new Set([ids[0], ids[9]]));
  await db.pool.query("UPDATE intel_open_topic_source SET allow_title=false WHERE topic_slug='coffee' AND collection_source_id=$1", [sources[0]]);
  assert.equal((await get("&query=coffee")).json().topic.sampleSize, 0);
  assert.equal((await get()).json().evidence.every((item: { title: string | null }) => item.title === null), true);
  // The legacy public paths cannot expose a monitor discovery, including a
  // canonical also seen by a normal feed source. Put the latter in each feed's
  // live window so a time filter cannot make this test pass by accident.
  await db.pool.query("UPDATE content SET created_at_source=NOW() WHERE id=$1", [ids[8]]);
  for (const url of ["/v1/content?query=monitorsecret", "/v1/feed/stream?mode=explore", "/v1/feed/hot", "/v1/content/stories?view=latest"]) {
    const response = await app.inject({ url });
    assert.equal(response.statusCode, 200, response.body);
    assert.ok(!response.body.includes(ids[8]) && !response.body.includes("monitor enriched public feed"), url);
  }
  for (const id of [ids[0], ids[8]]) {
    assert.equal((await app.inject({ url: `/v1/content/${id}` })).statusCode, 404);
    assert.equal((await app.inject({ url: `/v1/content/${id}/translation` })).statusCode, 404);
  }
  await db.pool.query("UPDATE collection_source SET feed_lane='discussion' WHERE id=$1", [sources[0]]);
  assert.equal((await get()).json().topic.sampleSize, 0);
  assert.equal((await app.inject({ url: `/v1/content/${ids[0]}` })).statusCode, 404, "withdrawn grants remain legacy tombstones");
  await assert.rejects(db.pool.query("DELETE FROM intel_open_topic_source WHERE topic_slug='coffee' AND collection_source_id=$1", [sources[0]]));
  await assert.rejects(db.pool.query("UPDATE intel_open_topic_source SET collection_source_id=$2 WHERE topic_slug='coffee' AND collection_source_id=$1", [sources[0], sources[2]]));
  await db.pool.query("UPDATE intel_open_topic SET published=false WHERE slug='coffee'");
  assert.equal((await get()).statusCode, 404);
  assert.equal((await get(`&cursor=${cursor}`)).statusCode, 404);
  assert.equal((await app.inject({ url: "/v1/open/topics" })).json().topics.length, 0);
  await db.pool.query("DELETE FROM intel_monitor WHERE id=$1", [monitor]);
  assert.equal((await db.pool.query("SELECT monitor_id FROM intel_open_topic WHERE slug='coffee'")).rows[0].monitor_id, null);
  assert.equal((await app.inject({ url: `/v1/content/${ids[0]}` })).statusCode, 404);
  assert.equal((await app.inject({ url: "/v1/workspace/queries", headers })).json().queries[0].query.kind, "open_topic");
  const after = await db.pool.query("SELECT (SELECT count(*) FROM source_collection_job) jobs, (SELECT count(*) FROM intel_research_task) tasks");
  assert.deepEqual(after.rows, before.rows);
});
