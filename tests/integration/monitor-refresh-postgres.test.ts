import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import type { Actor } from "../../packages/contracts/src/access";
import { providerResourceReservation } from "../../packages/contracts/src/collection-budget";
import { KaixContentConnector } from "../../src/connectors/reddit/kaix-content.connector";
import { redCrawler } from "../../src/connectors/reddit/red-crawler";
import { contentVisibility, createSnapshotBatch, recordCommittedBatch } from "../../src/modules/collection/batches";
import { enqueueHydrationForScope } from "../../src/modules/collection/hydrate";
import { workOnce } from "../../src/modules/collection/dispatch";
import { commitContentBatch, findCommunityHydrationCandidates, prepareContentBatch, sourceDiscoveryDays } from "../../src/modules/content/index";
import { hydrateHotCommunityPost, startMonitorRefreshWorker } from "../../src/modules/intelligence/index";
import { getMonitorOverview, listMonitorPosts } from "../../src/modules/intelligence/analytics";
import { crossWindow } from "../../packages/contracts/src/community.examples";
import { communityReport } from "../../src/modules/intelligence/community-report";
import { refreshMonitorRollups } from "../../src/modules/intelligence/rollups";
import { deleteMonitor, listMonitors, markMonitorRead } from "../../src/modules/intelligence/sql";
import { forkProject } from "../../src/modules/projects/sql";
import { transaction } from "../../src/storage/db";
import { batchItem } from "../helpers/content-batch-fixtures";
import { testDatabase } from "../helpers/database";

async function fixture(t: TestContext, withComments = false) {
  const db = await testDatabase();
  t.after(db.close);
  const ownerId = randomUUID();
  await db.pool.query("INSERT INTO app_user(id,email,role,status) VALUES($1,'monitor-refresh@example.test','owner','active')", [ownerId]);
  const { rows: [source] } = await db.pool.query<{ id: string; platform_id: string }>(
    `INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,created_at,updated_at)
     SELECT $1,id,'kaix','refresh fixture','{"type":"search","query":"refresh"}','post','pull',now()-interval '10 days',now()
     FROM source WHERE code='reddit' RETURNING id,platform_id`, [randomUUID()],
  );
  const monitorId = randomUUID();
  await db.pool.query(
    `INSERT INTO intel_monitor(id,owner_user_id,kind,name,config) VALUES($1,$2,'author_list','refresh','{"platforms":["reddit"]}')`,
    [monitorId, ownerId],
  );
  await db.pool.query("INSERT INTO intel_monitor_source(monitor_id,collection_source_id) VALUES($1,$2)", [monitorId, source.id]);
  const now = Date.now();
  const fetchedAt = new Date(now - 60_000).toISOString();
  const posts = [
    { age: 2 * 3_600_000, score: 10, followers: 10 },
    { age: 2 * 3_600_000 + 1000, score: 2, followers: null },
    { age: 26 * 3_600_000, score: 30, followers: 10 },
    { age: 48 * 3_600_000 - 60_000, score: 1, followers: null },
  ].map(({ age, score, followers }, i) => batchItem(source.id, {
    externalId: `t3_refresh${i}`,
    publishedAt: new Date(now - age).toISOString(),
    fetchedAt,
    author: followers === null ? null : { externalId: null, handle: `refresh${i}`, displayName: null, url: null, followersCount: followers },
    observation: { sourceId: source.id, provider: "kaix", sourceObservedAt: null, fetchedAt,
      timeBasis: "provider_snapshot", maturity: "initial", metrics: { "reddit.score": score, ...(withComments ? { "reddit.num_comments": score } : {}) }, evidenceKey: `refresh-${i}` },
  }));
  await transaction(db.pool, client => commitContentBatch(client, {
    id: source.id, platformId: source.platform_id, platform: "reddit", provider: "kaix", contentKinds: ["post"],
  }, prepareContentBatch(posts), fetchedAt));
  const actor: Actor = { userId: ownerId, email: "monitor-refresh@example.test", role: "owner", clientKind: "browser",
    sessionId: randomUUID(), scopes: [], allowedSourceIds: null };
  return { db, actor, monitorId, source, posts };
}

test("watchlist reads current rollups and batches only misses after withdrawal", async t => {
  const { db, actor, monitorId, source } = await fixture(t);
  const [before] = await listMonitors(db.pool, actor);
  assert.equal(before.unreadDelta?.insertedPosts, 4);
  await refreshMonitorRollups(db.pool, monitorId);
  let scans = 0;
  const observed = new Proxy(db.pool, { get(target, key) {
    if (key === "query") return (...args: unknown[]) => {
      if (typeof args[0] === "string" && args[0].includes("JOIN content_discovery")) scans++;
      return Reflect.apply(target.query, target, args);
    };
    return Reflect.get(target, key, target);
  } });
  assert.deepEqual((await listMonitors(observed, actor))[0].unreadDelta, before.unreadDelta);
  assert.equal(scans, 0);
  assert.deepEqual(await listMonitors(observed, { ...actor, clientKind: "machine", allowedSourceIds: [] }), []);
  await db.pool.query("DELETE FROM content_discovery WHERE collection_source_id=$1", [source.id]);
  const [first, second] = await Promise.all([listMonitors(observed, actor), listMonitors(observed, actor)]);
  assert.equal(first[0].unreadDelta?.insertedPosts, 0);
  assert.deepEqual(first, second);
  assert.equal(scans, 1);
  await markMonitorRead(db.pool, actor, monitorId);
  assert.ok((await listMonitors(observed, actor))[0].lastReadAt);
  assert.equal(scans, 2);
});

test("monitor overview uses exact windows and does not invent prior coverage", async t => {
  const { db, actor, monitorId } = await fixture(t);
  const result = await getMonitorOverview(db.pool, actor, monitorId, { days: 2, bucket: "1d" });
  assert.equal(result.kpis.posts.current, 4);
  assert.equal(result.kpis.posts.previous, null);
  assert.equal(result.kpis.posts.status, "unknown");
  assert.equal(result.kpis.avgEngagementRate, 2);
  assert.equal(result.kpis.engagementRateSampleSize, 2);
  assert.equal(result.kpis.views.current, null);
  assert.equal(result.kpis.comments.current, null);
  assert.equal(result.kpis.discussionDepth, null);
  assert.equal(result.coverage.metricSamples.views, 0);
  assert.equal(result.window.timeBasis, "published_at_or_first_seen");
  assert.deepEqual(result.cooccurringTermsMethod, { selection: "content_id", sampleSize: 4, sampleLimit: 200, truncated: false });
  assert.ok(result.timeline.every(bucket => bucket.sumViews === null));
  await refreshMonitorRollups(db.pool, monitorId);
  const completed = await getMonitorOverview(db.pool, actor, monitorId, { days: 2, bucket: "1d" });
  assert.equal(completed.freshness.mode, "rollup_with_live_boundaries");
  assert.deepEqual(completed.kpis, result.kpis);
  assert.deepEqual(completed.timeline, result.timeline);
  const staff = await getMonitorOverview(db.pool, { ...actor, role: "admin" }, monitorId, { days: 2, bucket: "1d" });
  assert.equal(staff.freshness.mode, "live_snapshot");
  await db.pool.query("UPDATE collection_source SET evidence_revision=evidence_revision+1 WHERE id=(SELECT collection_source_id FROM intel_monitor_source WHERE monitor_id=$1)", [monitorId]);
  const changed = await getMonitorOverview(db.pool, actor, monitorId, { days: 2, bucket: "1d" });
  assert.equal(changed.freshness.mode, "live_snapshot");
});

test("monitor evidence reuses the exact half-open overview window", async t => {
  const { db, actor, monitorId, posts } = await fixture(t);
  const from = posts[2].publishedAt!;
  const to = posts[0].publishedAt!;
  const overview = await getMonitorOverview(db.pool, actor, monitorId, { from, to });
  const evidence = await listMonitorPosts(db.pool, actor, monitorId, { from, to });
  assert.equal(overview.window.from, from);
  assert.equal(overview.window.to, to);
  assert.equal(Date.parse(overview.window.previousFrom), 2 * Date.parse(from) - Date.parse(to));
  assert.equal(overview.kpis.posts.current, evidence.totalCount);
  assert.deepEqual(evidence.items.map(item => item.externalId).sort(), ["t3_refresh1", "t3_refresh2"]);
  await assert.rejects(listMonitorPosts(db.pool, actor, monitorId, { from }), { statusCode: 422 });
  await assert.rejects(getMonitorOverview(db.pool, actor, monitorId, { from, to, days: 1 }), { statusCode: 422 });
  await assert.rejects(getMonitorOverview(db.pool, actor, monitorId, { from: to, to: from }), { statusCode: 422 });
});

test("monitor post metric ordering keeps measured zero and negative scores ahead of missing values", async t => {
  const { db, actor, monitorId } = await fixture(t);
  await db.pool.query(`UPDATE content SET
    metric_score=CASE external_id WHEN 't3_refresh0' THEN NULL WHEN 't3_refresh1' THEN -2 WHEN 't3_refresh2' THEN 0 ELSE 5 END,
    metric_comments=CASE external_id WHEN 't3_refresh0' THEN NULL WHEN 't3_refresh1' THEN 0 WHEN 't3_refresh2' THEN 2 ELSE 1 END,
    metric_views=CASE external_id WHEN 't3_refresh0' THEN NULL WHEN 't3_refresh1' THEN 0 WHEN 't3_refresh2' THEN 1 ELSE 2 END
    WHERE external_id LIKE 't3_refresh%'`);
  for (const [sort, expected] of [
    ['score', ['t3_refresh3','t3_refresh2','t3_refresh1','t3_refresh0']],
    ['comments', ['t3_refresh2','t3_refresh3','t3_refresh1','t3_refresh0']],
    ['views', ['t3_refresh3','t3_refresh2','t3_refresh1','t3_refresh0']],
  ] as const) {
    const ids: string[] = [];
    for (let offset=0; offset<4; offset+=2) {
      const page=await listMonitorPosts(db.pool,actor,monitorId,{days:3,sort,limit:2,offset});
      ids.push(...page.items.map(item=>item.externalId));
    }
    assert.deepEqual(ids,expected);
  }
});

test("daily community metrics count only visible posts and preserve missing and signed scores", async t => {
  const { db, actor, source } = await fixture(t);
  const range={from:'2025-05-01T00:00:00Z',to:'2025-05-04T00:00:00Z'};
  const items=[
    {id:'dailyhigh',score:8,comments:5}, {id:'dailyzero',score:0,comments:0},
    {id:'dailynegative',score:-3}, {id:'dailymissing'},
  ].map(item=>batchItem(source.id,{externalId:'t3_'+item.id,title:item.id,publishedAt:'2025-05-01T12:00:00Z',fetchedAt:range.to,
    observation:{sourceId:source.id,provider:'kaix',sourceObservedAt:range.to,fetchedAt:range.to,timeBasis:'provider_snapshot',maturity:'initial',
      metrics:{...(item.score!==undefined?{'reddit.score':item.score}:{}),...(item.comments!==undefined?{'reddit.num_comments':item.comments}:{})},evidenceKey:item.id}}));
  const reply=batchItem(source.id,{kind:'comment',externalId:'t1_daily',publishedAt:'2025-05-02T12:00:00Z',fetchedAt:range.to,
    observation:{sourceId:source.id,provider:'kaix',sourceObservedAt:range.to,fetchedAt:range.to,timeBasis:'provider_snapshot',maturity:'initial',
      metrics:{'reddit.score':999,'reddit.num_comments':999},evidenceKey:'daily-reply'}});
  await transaction(db.pool,client=>commitContentBatch(client,{id:source.id,platformId:source.platform_id,platform:'reddit',provider:'kaix',contentKinds:['post','comment']},prepareContentBatch([...items,reply]),range.to));
  await transaction(db.pool,client=>createSnapshotBatch(client,{sourceId:source.id,userId:actor.userId,label:'private',contentIds:[items[0].id]}));
  const viewer={...actor,role:'viewer' as const,userId:randomUUID()};
  const report=await communityReport(db.pool,viewer,'fixture',range,{timeBasis:'published'});
  const [first,commentsOnly,unobserved]=report.buckets;
  assert.deepEqual([first.sumScore,first.scoredPosts,first.sumComments,first.reportedPosts],[-3,2,0,1]);
  assert.deepEqual(first.topScore,{id:items[1].id,title:'dailyzero',score:0});
  for(const day of [commentsOnly,unobserved]) assert.deepEqual([day.sumScore,day.scoredPosts,day.reportedPosts,day.topScore],[null,0,0,null]);
});

test("automatic selection only ranks posts visible to the monitor owner", async t => {
  const { db, actor, source } = await fixture(t, true);
  const { rows: [hidden] } = await db.pool.query<{ id: string }>("SELECT id FROM content WHERE external_id='t3_refresh2'");
  await transaction(db.pool, client => createSnapshotBatch(client, {
    sourceId: source.id, userId: actor.userId, label: "private", contentIds: [hidden.id],
  }));
  const visible = (userId: string) => transaction(db.pool, client =>
    findCommunityHydrationCandidates(client, source.id, "fixture", contentVisibility({ role: "viewer", userId })));
  assert.deepEqual(await visible(randomUUID()), ["t3_refresh0"]);
  assert.deepEqual(await visible(actor.userId), ["t3_refresh2"]);
});

test("community: cross-window threads, exact evidence, clocks and revoked roots", async t => {
  const { db, actor, source } = await fixture(t, true);
  const { from, to, replies, posts } = crossWindow;
  const fetchedAt = "2025-04-03T00:00:00Z";
  const roots = replies.map((_,i) => batchItem(source.id, { externalId: "t3_old"+i, title: "old "+i,
    publishedAt: "2025-03-01T00:00:00Z", fetchedAt }));
  const comments = replies.flatMap((n,i) => Array.from({length:n}, (_,j) => batchItem(source.id, {
    kind:"comment", title:null, externalId: "t1_old"+i+"x"+j, fetchedAt, publishedAt:"2025-04-02T01:00:00Z",
    references:[{kind:"post",relation:"thread_root",externalId:roots[i].externalId}],
  })));
  const items = [...roots,...comments,...Array.from({length:posts}, (_,i) => batchItem(source.id, {
    externalId:"t3_new"+i, fetchedAt, publishedAt:from,
  })),batchItem(source.id,{ externalId:"t3_missing", fetchedAt })];
  await transaction(db.pool, client => commitContentBatch(client, {
    id: source.id, platformId: source.platform_id, platform:"reddit", provider:"kaix", contentKinds:["post","comment"],
  }, prepareContentBatch(items),fetchedAt));
  const viewer = {...actor,role:"viewer" as const,userId:randomUUID()};
  const range = {from,to};
  const read = (options = {}) => communityReport(db.pool,viewer,"fixture",range,{timeBasis:"published",...options});
  await db.pool.query(`UPDATE collection_source SET target='{"type":"community","community":"fixture"}',
    schedule='{"enabled":true}',next_due_at=now() WHERE id=$1`,[source.id]);
  await db.pool.query(`INSERT INTO source_worker_heartbeat(id,started_at,last_heartbeat_at,state,enabled_providers,automatic_enabled,automatic_source_ids)
    VALUES('unified-collection',now(),now(),'active','{kaix}',true,'{}')`);
  const { summary, version, activity, buckets, collectionState, supply } = await read();
  assert.equal(collectionState, "excluded");
  assert.deepEqual([summary.postCount,summary.commentCount,summary.postsWithReplies],[112,190,0]);
  assert.deepEqual(buckets.map((b:{lateCount:number;postLateCount:number;commentLateCount:number})=>
    [b.lateCount,b.postLateCount,b.commentLateCount]),[[112,112,0],[190,0,190]]);
  assert.deepEqual([supply.posts.observedDays,supply.comments.observedDays], [1,1]);
  assert.deepEqual([supply.posts.lateCount,supply.comments.lateCount], [112,190]);
  assert.equal(Date.parse(supply.posts.latestPublishedAt),Date.parse(from));
  assert.equal(Date.parse(supply.comments.latestPublishedAt),Date.parse("2025-04-02T01:00:00Z"));
  assert.equal(Date.parse(supply.comments.latestFirstSeenAt),Date.parse(fetchedAt));
  assert.deepEqual(activity.top.map((p:{replies:number})=>p.replies),[50,34,24]);
  assert.deepEqual([activity.threadCount,activity.otherReplies,activity.ungrouped],[15,82,0]);
  const query = {version,evidenceKind:"comment",day:"2025-04-02"};
  const ids:string[] = [];
  do {
    const page = await read({...query,offset:ids.length});
    assert.ok("metricsUpdatedAt" in page.items[0] && "metricScore" in page.items[0]);
    ids.push(...page.items.map((p:{id:string})=>p.id));
    if (page.nextOffset===null) break;
  } while (ids.length<200);
  assert.deepEqual(ids.sort(),comments.map(c=>c.id).sort());
  assert.equal((await read({...query,thread:roots[0].id})).items.length,50);
  await transaction(db.pool,client=>createSnapshotBatch(client,{
    sourceId:source.id,userId:actor.userId,label:"private root",contentIds:[roots[0].id],
  }));
  await assert.rejects(read(query),{statusCode:409});
  const after = await read();
  assert.equal(after.activity.ungrouped,50);
  assert.equal(JSON.stringify(after).includes(roots[0].id),false);
  const late = {from:fetchedAt,to:"2025-04-04T00:00:00Z"};
  const fallback = await communityReport(db.pool,actor,"fixture",late);
  assert.equal(fallback.summary.fallbackCount,1);
  assert.deepEqual(fallback.supply.comments,{observedDays:0,latestPublishedAt:null,latestFirstSeenAt:null,lateCount:0});
  assert.equal(Date.parse(fallback.supply.posts.latestFirstSeenAt),Date.parse(fetchedAt));
  assert.deepEqual([fallback.supply.posts.observedDays,fallback.supply.posts.latestPublishedAt,fallback.supply.posts.lateCount],[1,null,0]);
  assert.equal((await communityReport(db.pool,actor,"fixture",late,{timeBasis:"published"})).summary.postCount,0);
});

test('community evidence searches literal title/body substrings and pages stable metric rankings in one version',async t=>{
  const {db,actor,source}=await fixture(t);
  const range={from:'2025-05-01T00:00:00Z',to:'2025-05-02T00:00:00Z'};
  const items=Array.from({length:57},(_,i)=>batchItem(source.id,{
    externalId:'t3_evidencesort'+i,publishedAt:'2025-05-01T12:00:00Z',fetchedAt:range.to,
    title:i<55 && i%2===0?'Needle%_ in title':'Different title',
    text:i<55 && i%2===1?'body has NEEDLE%_ here':'Different body',
    observation:{sourceId:source.id,provider:'kaix',sourceObservedAt:range.to,fetchedAt:range.to,timeBasis:'provider_snapshot',maturity:'initial',
      metrics:{...(i%5===0?{}:{'reddit.score':i%3-1}),...(i%7===0?{}:{'reddit.num_comments':i%4})},evidenceKey:'evidence-sort-'+i},
  }));
  await transaction(db.pool,client=>commitContentBatch(client,{
    id:source.id,platformId:source.platform_id,platform:'reddit',provider:'kaix',contentKinds:['post'],
  },prepareContentBatch(items),range.to));
  const read=(query:Parameters<typeof communityReport>[4]={})=>communityReport(db.pool,actor,'fixture',range,{timeBasis:'published',...query});
  const report=await read();
  const legacy=await read({evidenceKind:'post',version:report.version});
  assert.equal(legacy.version,report.version);assert.equal(legacy.total,57);
  assert.equal((await read({evidenceKind:'post',version:report.version,evidenceQuery:'   '})).version,report.version);
  for(const sort of ['recent','score','comments'] as const){
    const options={evidenceKind:'post' as const,evidenceQuery:'needle%_',evidenceSort:sort};
    const first=await read({...options,version:report.version});
    assert.equal(first.total,55);assert.equal(first.items.length,50);assert.equal(first.nextOffset,50);
    const next=await read({...options,version:first.version,offset:first.nextOffset});
    assert.equal(next.total,55);assert.equal(next.items.length,5);assert.equal(next.nextOffset,null);
    const ids=[...first.items,...next.items].map((p:{id:string})=>p.id);
    assert.equal(new Set(ids).size,55);
    const metric=sort==='score'?'reddit.score':sort==='comments'?'reddit.num_comments':null;
    const expected=items.slice(0,55).sort((a,b)=>{
      const av=metric?a.observation.metrics[metric]:0,bv=metric?b.observation.metrics[metric]:0;
      return av===undefined?bv===undefined?a.id.localeCompare(b.id):1:bv===undefined?-1:Number(bv)-Number(av)||a.id.localeCompare(b.id);
    }).map(p=>p.id);
    assert.deepEqual(ids,expected);
    await assert.rejects(read({...options,evidenceSort:sort==='score'?'comments':'score',version:first.version,offset:50}),{statusCode:409});
  }
  const empty=await read({evidenceKind:'post',version:report.version,evidenceQuery:'missing'});
  assert.equal(empty.total,0);assert.deepEqual(empty.items,[]);assert.equal(empty.nextOffset,null);
  const first=await read({evidenceKind:'post',version:report.version,evidenceSort:'score'});
  await db.pool.query("UPDATE content SET body_text='changed' WHERE id=$1",[items[0].id]);
  await assert.rejects(read({evidenceKind:'post',version:first.version,evidenceSort:'score',offset:50}),{statusCode:409});
});

test("community highlights span threads and only visible replies satisfy the automatic sample", async t => {
  const { db, actor, source, posts } = await fixture(t, true);
  const fetchedAt = posts[0].fetchedAt;
  const replies = Array.from({ length: 16 }, (_, i) => batchItem(source.id, {
    kind: "comment", externalId: "t1_sample" + i, title: null,
    text: "Specific measurement and discussion " + i, fetchedAt, publishedAt: fetchedAt,
    references: [{ kind: "post", relation: "thread_root", externalId: posts[i === 0 ? 0 : 2].externalId }],
    observation: { ...posts[0].observation, metrics: { "reddit.score": i + 1 }, evidenceKey: randomUUID() },
  }));
  await transaction(db.pool, client => commitContentBatch(client, {
    id: source.id, platformId: source.platform_id, platform: "reddit", provider: "kaix", contentKinds: ["comment"],
  }, prepareContentBatch(replies), fetchedAt));
  const range = { from: posts[3].publishedAt!, to: new Date().toISOString() };
  const report = await communityReport(db.pool, actor, "fixture", range);
  assert.equal(report.summary.postsWithReplies, 2);
  assert.equal(report.discussion.sampled, 4);
  assert.equal(report.discussion.topics[0].count, 4);
  assert.equal(report.discussion.topics[0].examples.length, 3);
  assert.deepEqual(report.commentHighlights.map((r: { score: number }) => r.score), [16, 1]);
  assert.equal(report.commentHighlights[0].sampleCount, 15);
  const candidates = (user: Actor) => transaction(db.pool, client =>
    findCommunityHydrationCandidates(client, source.id, "fixture", contentVisibility(user)));
  assert.deepEqual(await candidates(actor), []);
  await transaction(db.pool, client => createSnapshotBatch(client, {
    sourceId: source.id, userId: actor.userId, label: "private", contentIds: [replies[15].id],
  }));
  const viewer: Actor = { ...actor, role: "viewer", userId: randomUUID() };
  assert.deepEqual(await candidates(viewer), ["t3_refresh2"]);
  const visible = await communityReport(db.pool, viewer, "fixture", range);
  assert.equal(visible.commentHighlights[0].score, 15);
  assert.equal(visible.commentHighlights[0].sampleCount, 14);
  const daily = (user: Actor) => sourceDiscoveryDays(db.pool, user, [source.id], range.from, range.to, contentVisibility(user));
  assert.equal((await daily(viewer)).reduce((n, d) => n + d.comments, 0), 15);
  assert.equal((await daily(actor)).reduce((n, d) => n + d.comments, 0), 16);
});

test("automatic sampling retains one active thread for tied maxima and single-post communities", async t => {
  const { db, actor, source } = await fixture(t, true);
  const candidates = () => transaction(db.pool, client =>
    findCommunityHydrationCandidates(client, source.id, "fixture", contentVisibility(actor)));
  await db.pool.query("UPDATE content SET metric_comments=2 WHERE kind='post'");
  assert.equal((await candidates()).length, 1);
  await db.pool.query("UPDATE content SET metric_comments=NULL WHERE external_id <> 't3_refresh1'");
  assert.deepEqual(await candidates(), ["t3_refresh1"]);
  await db.pool.query("UPDATE content SET metric_comments=0 WHERE external_id='t3_refresh1'");
  assert.deepEqual(await candidates(), []);
});

test("manual hydration cannot duplicate an active automatic hydration", async t => {
  const { db, actor, monitorId, source } = await fixture(t, true);
  await db.pool.query("UPDATE intel_monitor SET kind='community_bundle' WHERE id=$1", [monitorId]);
  await db.pool.query(`UPDATE collection_source SET target='{"type":"community","community":"fixture"}' WHERE id=$1`, [source.id]);
  await db.pool.query("UPDATE source_provider_budget SET enabled=true WHERE provider='kaix'");
  const provider = new KaixContentConnector({ networkEnabled: true, apiToken: "fixture-only" });
  assert.equal(await hydrateHotCommunityPost(db.pool, [provider], source.id), false);
  const { rows: [post] } = await db.pool.query<{ id: string }>(`SELECT c.id FROM content c JOIN source_collection_job j
    ON j.request_json->>'postId'=c.external_id WHERE j.operation='hydrate' AND j.collection_source_id=$1`, [source.id]);
  assert.ok(post);
  await assert.rejects(transaction(db.pool, client => enqueueHydrationForScope(client, actor, [provider],
    { projectId: randomUUID(), sourceIds: [source.id], filter: {} }, randomUUID(),
    { contentIds: [post.id], maxCommentsPerPost: 15 })), (error: { statusCode?: number }) => error.statusCode === 409);
  assert.equal(Number((await db.pool.query("SELECT count(*) FROM source_collection_job WHERE operation='hydrate'")).rows[0].count), 1);
});

test("manual hydration uses an available Reddit comment provider without silently truncating", async t => {
  const { db, actor, source, posts } = await fixture(t, true);
  await db.pool.query("UPDATE collection_source SET primary_provider='red_crawler' WHERE id=$1", [source.id]);
  const provider = redCrawler({ SOURCE_NETWORK_ENABLED: "true", APIFY_API_TOKEN: "fixture-only" });
  const ids = (await db.pool.query<{ id: string; external_id: string }>(
    "SELECT id,external_id FROM content WHERE external_id=ANY($1::text[])", [[posts[0].externalId, posts[1].externalId]],
  )).rows;
  const scope = { projectId: randomUUID(), sourceIds: [source.id], filter: {} };
  const result = await transaction(db.pool, client => enqueueHydrationForScope(client, actor, [provider], scope, randomUUID(),
    { contentIds: [ids[0].id], maxCommentsPerPost: 15 }));
  assert.equal((await db.pool.query("SELECT provider FROM source_collection_job WHERE id=$1", [result.jobIds[0]])).rows[0].provider, "red_crawler");
  await db.pool.query("UPDATE collection_source SET primary_provider='kaix',fallback_provider='red_crawler' WHERE id=$1", [source.id]);
  const fallback = await transaction(db.pool, client => enqueueHydrationForScope(client, actor, [provider], scope, randomUUID(),
    { contentIds: [ids[1].id], maxCommentsPerPost: 15 }));
  assert.equal((await db.pool.query("SELECT provider FROM source_collection_job WHERE id=$1", [fallback.jobIds[0]])).rows[0].provider, "red_crawler");
  await assert.rejects(transaction(db.pool, client => enqueueHydrationForScope(client, actor, [provider], scope, randomUUID(),
    { contentIds: [ids[1].id], maxCommentsPerPost: 51 })), (error: { statusCode?: number }) => error.statusCode === 422);
});

test("concurrent projects cannot buy the same post twice or bypass an unknown paid run", async t => {
  const { db, actor, source, posts } = await fixture(t, true);
  const otherSource = randomUUID();
  await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,created_at,updated_at)
    VALUES($1,$2,'kaix','other','{"type":"community","community":"other"}','post','pull',now(),now())`, [otherSource, source.platform_id]);
  const post = { ...posts[0], observation: { ...posts[0].observation, sourceId: otherSource } };
  await transaction(db.pool, client => commitContentBatch(client,
    { id: otherSource, platformId: source.platform_id, platform: "reddit", provider: "kaix", contentKinds: ["post"] },
    prepareContentBatch([post]), post.fetchedAt));
  const contentId = (await db.pool.query<{ id: string }>("SELECT id FROM content WHERE external_id=$1", [post.externalId])).rows[0].id;
  const provider = new KaixContentConnector({ networkEnabled: true, apiToken: "fixture-only" });
  const scopes = [source.id, otherSource].map(sourceId => ({ projectId: randomUUID(), sourceIds: [sourceId], filter: {} }));
  const keys = [randomUUID(), randomUUID()];
  const input = { contentIds: [contentId], maxCommentsPerPost: 15 };
  const enqueue = (i: number, providers = [provider]) => transaction(db.pool,
    client => enqueueHydrationForScope(client, actor, providers, scopes[i], keys[i], input));
  const outcomes = await Promise.allSettled([enqueue(0), enqueue(1)]);
  const winner = outcomes.findIndex(result => result.status === "fulfilled");
  const loser = 1 - winner;
  assert.notEqual(winner, -1);
  assert.equal(outcomes[loser].status, "rejected");
  if (outcomes[loser].status === "rejected") assert.equal(outcomes[loser].reason.statusCode, 409);
  const jobId = (outcomes[winner] as PromiseFulfilledResult<{ jobIds: string[] }>).value.jobIds[0];
  assert.deepEqual((await enqueue(winner, [])).jobIds, [jobId], "an existing intent can be replayed after provider disablement");
  await db.pool.query(`UPDATE source_collection_job SET status='failed',finished_at=now(),provider_state='{"phase":"unknown"}' WHERE id=$1`, [jobId]);
  await assert.rejects(enqueue(loser), (error: { statusCode?: number }) => error.statusCode === 409);
  await db.pool.query(`UPDATE source_collection_job SET provider_state='{"phase":"resolved"}' WHERE id=$1`, [jobId]);
  assert.equal((await enqueue(loser)).created, true);
});

test("manual hydration respects a staged comment Run on another source", async t => {
  const { db, actor, source, posts } = await fixture(t, true);
  const otherSource = randomUUID();
  await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,created_at,updated_at)
    VALUES($1,$2,'kaix','staged','{"type":"community","community":"staged"}','post','pull',now(),now())`, [otherSource, source.platform_id]);
  await db.pool.query(`INSERT INTO source_collection_job(id,collection_source_id,status,purpose,operation,provider,from_at,to_at,
    page_size,max_pages,next_run_at,created_at,checkpoint,request_json)
    VALUES($1,$2,'queued','collect','radar','kaix',now()-interval '1 day',now(),50,3,now(),now(),
      jsonb_build_object('phase','hydrate_comments','postIds',jsonb_build_array($3::text),'missingComments',false),
      '{"includeComments":true,"maxCommentsPerPost":15}')`, [randomUUID(), otherSource, posts[0].externalId]);
  const contentId = (await db.pool.query<{ id: string }>("SELECT id FROM content WHERE external_id=$1", [posts[0].externalId])).rows[0].id;
  const provider = new KaixContentConnector({ networkEnabled: true, apiToken: "fixture-only" });
  await assert.rejects(transaction(db.pool, client => enqueueHydrationForScope(client, actor, [provider],
    { projectId: randomUUID(), sourceIds: [source.id], filter: {} }, randomUUID(),
    { contentIds: [contentId], maxCommentsPerPost: 15 })), (error: { statusCode?: number }) => error.statusCode === 409);
});

test("staged comment dispatch waits for explicit hydration and another paid stage", async t => {
  const { db, actor, source, posts } = await fixture(t, true);
  await db.pool.query("UPDATE source_provider_budget SET enabled=true WHERE provider='kaix'");
  let starts = 0;
  const provider = new KaixContentConnector({ networkEnabled: true, apiToken: "fixture-only" }, async (_url, init) => {
    assert.equal(init?.method, "POST");
    starts++;
    return Response.json({ data: { id: `stage${starts}`, defaultDatasetId: "fixturedata", status: "RUNNING" } });
  });
  const contentId = (await db.pool.query<{ id: string }>("SELECT id FROM content WHERE external_id=$1", [posts[0].externalId])).rows[0].id;
  const manual = await transaction(db.pool, client => enqueueHydrationForScope(client, actor, [provider],
    { projectId: randomUUID(), sourceIds: [source.id], filter: {} }, randomUUID(),
    { contentIds: [contentId], maxCommentsPerPost: 15 }));
  async function stage(label: string, age: number) {
    const sourceId = randomUUID(), jobId = randomUUID();
    await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,created_at,updated_at)
      VALUES($1,$2,'kaix',$3,jsonb_build_object('type','community','community',$3::text),'post','pull',now(),now())`,
    [sourceId, source.platform_id, label]);
    await db.pool.query(`INSERT INTO source_collection_job(id,collection_source_id,status,purpose,operation,provider,from_at,to_at,
      page_size,max_pages,next_run_at,created_at,checkpoint,request_json)
      VALUES($1,$2,'queued','collect','radar','kaix',now()-interval '1 day',now(),50,3,now()-make_interval(secs=>$4),
        now()-make_interval(secs=>$4),jsonb_build_object('phase','hydrate_comments','postIds',jsonb_build_array($3::text),'missingComments',false),
        '{"includeComments":true,"maxCommentsPerPost":15}')`, [jobId, sourceId, posts[0].externalId, age]);
    return jobId;
  }
  const first = await stage("stagefirst", 30);
  assert.equal(await workOnce(db.pool, [provider]), true);
  const waiting = (await db.pool.query("SELECT status,error,request_count FROM source_collection_job WHERE id=$1", [first])).rows[0];
  assert.deepEqual(waiting, { status: "queued", error: "Waiting for comment hydration", request_count: 0 });
  assert.equal(starts, 0);
  await db.pool.query("UPDATE source_collection_job SET status='failed',finished_at=now() WHERE id=$1", [manual.jobIds[0]]);
  await db.pool.query("UPDATE source_collection_job SET next_run_at=now()-interval '30 seconds' WHERE id=$1", [first]);
  const second = await stage("stagesecond", 10);
  assert.equal(await workOnce(db.pool, [provider]), true);
  assert.equal(starts, 1);
  assert.equal(await workOnce(db.pool, [provider]), true);
  assert.equal(starts, 1);
  const secondJob = (await db.pool.query("SELECT status,error,request_count FROM source_collection_job WHERE id=$1", [second])).rows[0];
  assert.deepEqual(secondJob, { status: "queued", error: "Waiting for comment hydration", request_count: 0 });
});

test("automatic hydration yields instead of waiting for a manually locked post", async t => {
  const { db, actor, monitorId, source } = await fixture(t, true);
  await db.pool.query("UPDATE intel_monitor SET kind='community_bundle' WHERE id=$1", [monitorId]);
  await db.pool.query(`UPDATE collection_source SET target='{"type":"community","community":"fixture"}' WHERE id=$1`, [source.id]);
  await db.pool.query("UPDATE source_provider_budget SET enabled=true WHERE provider='kaix'");
  const provider = new KaixContentConnector({ networkEnabled: true, apiToken: "fixture-only" });
  const [postId] = await transaction(db.pool, client => findCommunityHydrationCandidates(client, source.id, "fixture", contentVisibility(actor)));
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('reddit-hydration:' || $1, 0))", [postId]);
    assert.equal(await hydrateHotCommunityPost(db.pool, [provider], source.id), true);
    assert.equal((await db.pool.query("SELECT count(*)::int AS count FROM source_collection_job WHERE operation='hydrate'")).rows[0].count, 0);
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
  assert.equal(await hydrateHotCommunityPost(db.pool, [provider], source.id), false);
});

test("automatic hydration defers rather than deadlocking lifecycle and scheduled dispatch", async t => {
  const { db, monitorId, source } = await fixture(t, true);
  await db.pool.query("UPDATE intel_monitor SET kind='community_bundle' WHERE id=$1", [monitorId]);
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT id FROM intel_monitor WHERE id=$1 FOR UPDATE", [monitorId]);
    assert.equal(await hydrateHotCommunityPost(db.pool, [], source.id), true);
    await client.query("SELECT id FROM collection_source WHERE id=$1 FOR UPDATE NOWAIT", [source.id]);
    await client.query("ROLLBACK");

    await client.query("BEGIN");
    await client.query("SELECT id FROM collection_source WHERE id=$1 FOR UPDATE", [source.id]);
    assert.equal(await hydrateHotCommunityPost(db.pool, [], source.id), true);
    await client.query("SELECT id FROM intel_monitor WHERE id=$1 FOR UPDATE NOWAIT", [monitorId]);
    await client.query("ROLLBACK");

    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(728419,3)");
    assert.equal(await hydrateHotCommunityPost(db.pool, [], source.id), true);
    await client.query("SELECT id FROM collection_source WHERE id=$1 FOR UPDATE NOWAIT", [source.id]);
    await client.query("ROLLBACK");
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
});

test("automatic fallback hydration reserves the same resources as dispatch", async t => {
  const { db, actor, monitorId, source } = await fixture(t, true);
  const reservation = providerResourceReservation({ provider: "red_crawler", targetType: "post", pageSize: 15,
    hydration: true, includeComments: true, maxCommentsPerPost: 15 });
  await db.pool.query("UPDATE intel_monitor SET kind='community_bundle',daily_item_budget=$2 WHERE id=$1",
    [monitorId, Math.max(20, reservation - 1)]);
  await db.pool.query(`UPDATE collection_source SET primary_provider='red_crawler',
    target='{"type":"community","community":"fixture"}' WHERE id=$1`, [source.id]);
  const provider = redCrawler({ SOURCE_NETWORK_ENABLED: "true", APIFY_API_TOKEN: "fixture-only" });
  await db.pool.query("UPDATE source_provider_budget SET enabled=true WHERE provider='red_crawler'");
  const otherSource = randomUUID();
  await db.pool.query(`INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,created_at,updated_at)
    VALUES($1,$2,'red_crawler','other','{"type":"community","community":"other"}','post','pull',now(),now())`, [otherSource, source.platform_id]);
  await db.pool.query(`INSERT INTO source_collection_job(id,collection_source_id,status,purpose,operation,provider,from_at,to_at,page_size,max_pages,next_run_at,request_json,created_at)
    VALUES($1,$2,'queued','manual','hydrate','red_crawler',now()-interval '1 second',now(),15,1,now(),jsonb_build_object('autoMonitorId',$3::text,'postId','other'),now())`,
    [randomUUID(), otherSource, randomUUID()]);
  await db.pool.query("UPDATE source_global_budget SET daily_social_item_ceiling=$1 WHERE id='default'", [reservation * 2 - 1]);
  await db.pool.query("UPDATE intel_monitor SET daily_item_budget=$2 WHERE id=$1", [monitorId, Math.max(20, reservation)]);
  assert.equal(await hydrateHotCommunityPost(db.pool, [provider], source.id), true);
  assert.equal(Number((await db.pool.query("SELECT count(*) FROM source_collection_job WHERE collection_source_id=$1", [source.id])).rows[0].count), 0);
  await db.pool.query("DELETE FROM source_collection_job WHERE collection_source_id=$1", [otherSource]);
  await db.pool.query("UPDATE source_global_budget SET daily_social_item_ceiling=20000 WHERE id='default'");
  // Only viewers are subject to the per-monitor budget. The global ceiling above applies to owners too.
  await db.pool.query("UPDATE app_user SET role='viewer' WHERE id=$1", [actor.userId]);
  await db.pool.query("UPDATE intel_monitor SET daily_item_budget=$2 WHERE id=$1", [monitorId, Math.max(20, reservation - 1)]);
  if (reservation > 20) {
    assert.equal(await hydrateHotCommunityPost(db.pool, [provider], source.id), true);
    assert.equal(Number((await db.pool.query("SELECT count(*) FROM source_collection_job WHERE operation='hydrate'")).rows[0].count), 0);
  }
  await db.pool.query("UPDATE intel_monitor SET daily_item_budget=$2 WHERE id=$1", [monitorId, Math.max(20, reservation)]);
  assert.equal(await hydrateHotCommunityPost(db.pool, [provider], source.id), false);
  const job = (await db.pool.query("SELECT provider,page_size FROM source_collection_job WHERE operation='hydrate'")).rows[0];
  assert.equal(job.provider, "red_crawler");
  assert.equal(job.page_size, 15);
  assert.equal((await db.pool.query("SELECT resources_reserved FROM intel_monitor_usage WHERE monitor_id=$1", [monitorId])).rows[0].resources_reserved, reservation);
});

test("a failed rollup publication leaves the last complete buckets visible", async t => {
  const { db, monitorId } = await fixture(t);
  await refreshMonitorRollups(db.pool, monitorId, 14);
  const before = await db.pool.query("SELECT bucket_at,platform,post_count FROM intel_rollup_bucket WHERE scope_id=$1 ORDER BY bucket_at,platform", [monitorId]);
  assert.ok(before.rowCount);
  await db.pool.query(`CREATE FUNCTION fail_rollup_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture failure'; END $$`);
  await db.pool.query("CREATE TRIGGER fail_rollup_fixture BEFORE INSERT ON intel_rollup_bucket FOR EACH ROW EXECUTE FUNCTION fail_rollup_fixture()");
  await assert.rejects(refreshMonitorRollups(db.pool, monitorId, 14), /fixture failure/);
  const after = await db.pool.query("SELECT bucket_at,platform,post_count FROM intel_rollup_bucket WHERE scope_id=$1 ORDER BY bucket_at,platform", [monitorId]);
  assert.deepEqual(after.rows, before.rows);
});

test("new attribution is transactional and a restarted refresh worker catches up without a notification", async t => {
  const { db, actor, monitorId, source, posts } = await fixture(t);
  const secondId = randomUUID();
  await db.pool.query(
    `INSERT INTO collection_source(id,platform_id,primary_provider,label,target,content_kind,delivery_mode,created_at,updated_at)
     VALUES($1,$2,'kaix','second','{"type":"search","query":"second"}','post','pull',now(),now())`, [secondId, source.platform_id],
  );
  await db.pool.query("DELETE FROM intel_monitor_source WHERE monitor_id=$1", [monitorId]);
  await db.pool.query("INSERT INTO intel_monitor_source(monitor_id,collection_source_id) VALUES($1,$2)", [monitorId, secondId]);
  await refreshMonitorRollups(db.pool, monitorId);
  const jobId = randomUUID();
  await db.pool.query(
    `INSERT INTO source_collection_job(id,collection_source_id,status,purpose,operation,provider,next_run_at,created_at)
     VALUES($1,$2,'succeeded','ingest','ingest','kaix',now(),now())`, [jobId, secondId],
  );
  const post = { ...posts[0], observation: { ...posts[0].observation, sourceId: secondId } };
  const commit = async (rollback: boolean) => transaction(db.pool, async client => {
    const counts = await commitContentBatch(client,
      { id: secondId, platformId: source.platform_id, platform: "reddit", provider: "kaix", contentKinds: ["post"] },
      prepareContentBatch([post]), post.fetchedAt);
    assert.equal(counts.added + counts.updated, 0);
    await recordCommittedBatch(client, { jobId, sourceId: secondId, sourceLabel: "second", userId: actor.userId, contentIds: counts.contentIds });
    if (rollback) throw new Error("rollback fixture");
  });
  await assert.rejects(commit(true), /rollback fixture/);
  assert.equal((await db.pool.query("SELECT evidence_revision FROM collection_source WHERE id=$1", [secondId])).rows[0].evidence_revision, "0");
  await commit(false);
  assert.equal((await db.pool.query("SELECT evidence_revision FROM collection_source WHERE id=$1", [secondId])).rows[0].evidence_revision, "1");
  const worker = startMonitorRefreshWorker(db.pool, []);
  try {
    let refreshed = false;
    for (let i = 0; i < 100 && !refreshed; i++) {
      const { rows: [row] } = await db.pool.query<{ count: number }>(
        "SELECT COALESCE(SUM(post_count),0)::int AS count FROM intel_rollup_bucket WHERE scope_id=$1 AND bucket_size='1d'", [monitorId],
      );
      refreshed = row.count === 1;
      if (!refreshed) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(refreshed, "the durable revision must be scanned after restart");
  } finally {
    await worker.stop();
  }
});

test("hydration progress is independent when a rollup refresh fails", async t => {
  const { db, monitorId, source } = await fixture(t);
  await refreshMonitorRollups(db.pool, monitorId);
  await db.pool.query("UPDATE intel_monitor SET kind='community_bundle' WHERE id=$1", [monitorId]);
  await db.pool.query(
    `UPDATE collection_source SET target='{"type":"community","community":"fixture"}',
       evidence_revision=evidence_revision+1,discovery_revision=discovery_revision+1 WHERE id=$1`, [source.id],
  );
  await db.pool.query(`CREATE FUNCTION fail_rollup_worker_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'rollup failure'; END $$`);
  await db.pool.query("CREATE TRIGGER fail_rollup_worker_fixture BEFORE INSERT ON intel_rollup_bucket FOR EACH ROW EXECUTE FUNCTION fail_rollup_worker_fixture()");
  assert.equal(await hydrateHotCommunityPost(db.pool, [], source.id, true), true);
  assert.equal((await db.pool.query("SELECT hydration_revision::text FROM intel_monitor_source WHERE monitor_id=$1", [monitorId])).rows[0].hydration_revision, "0");
  const errors: unknown[] = [];
  const provider = new KaixContentConnector({ networkEnabled: true, apiToken: "fixture-only" });
  const worker = startMonitorRefreshWorker(db.pool, [provider], error => errors.push(error));
  try {
    let consumed = false;
    for (let i = 0; i < 100 && !consumed; i++) {
      const { rows: [row] } = await db.pool.query<{ hydration_revision: string }>(
        "SELECT hydration_revision::text FROM intel_monitor_source WHERE monitor_id=$1", [monitorId],
      );
      consumed = row.hydration_revision === "1";
      if (!consumed) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(consumed);
    assert.ok(errors.length > 0);
    assert.equal((await db.pool.query("SELECT COUNT(*)::int AS count FROM source_collection_job WHERE operation='hydrate'")).rows[0].count, 0);
  } finally {
    await worker.stop();
  }
});

test("deleting a monitor removes its completed rollups", async t => {
  const { db, actor, monitorId } = await fixture(t);
  await refreshMonitorRollups(db.pool, monitorId);
  assert.ok(Number((await db.pool.query("SELECT count(*) FROM intel_rollup_bucket WHERE scope_kind='monitor' AND scope_id=$1", [monitorId])).rows[0].count) > 0);
  const revision = Number((await db.pool.query("SELECT revision FROM intel_monitor WHERE id=$1", [monitorId])).rows[0].revision);
  await deleteMonitor(db.pool, actor, monitorId, revision);
  assert.equal(Number((await db.pool.query("SELECT count(*) FROM intel_rollup_bucket WHERE scope_kind='monitor' AND scope_id=$1", [monitorId])).rows[0].count), 0);
});

test("project forks take source locks before project locks used by collection commits", async t => {
  const { db, actor, source } = await fixture(t);
  const projectId = randomUUID();
  await db.pool.query("INSERT INTO monitor_project(id,name,dataset_mode,visibility,owner_user_id) VALUES($1,'fork','source_filter','private',$2)",
    [projectId, actor.userId]);
  await db.pool.query("INSERT INTO monitor_project_source(project_id,collection_source_id) VALUES($1,$2)", [projectId, source.id]);
  const collection = await db.pool.connect();
  await collection.query("BEGIN");
  await collection.query("SELECT id FROM collection_source WHERE id=$1 FOR UPDATE", [source.id]);
  const fork = forkProject(db.pool, actor, projectId, {});
  try {
    let waiting = false;
    for (let i = 0; i < 100 && !waiting; i++) {
      const result = await db.pool.query<{ waiting: boolean }>(
        `SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
          AND wait_event_type='Lock' AND query LIKE 'SELECT id FROM collection_source WHERE id=ANY%FOR UPDATE') AS waiting`,
      );
      waiting = result.rows[0].waiting;
      if (!waiting) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(waiting);
    await collection.query("SELECT id FROM monitor_project WHERE id=$1 FOR UPDATE", [projectId]);
  } finally {
    await collection.query("ROLLBACK");
    collection.release();
  }
  const result = await fork;
  assert.equal(result.dataset_mode, "batch");
});

test("a changed input cannot publish a previously computed snapshot", async t => {
  const { db, monitorId, source } = await fixture(t);
  await refreshMonitorRollups(db.pool, monitorId);
  const before = (await db.pool.query("SELECT rollup_input,rollup_refreshed_at FROM intel_monitor WHERE id=$1", [monitorId])).rows[0];
  const blocker = await db.pool.connect();
  await blocker.query("BEGIN");
  await blocker.query("SELECT id FROM intel_monitor WHERE id=$1 FOR UPDATE", [monitorId]);
  const refresh = refreshMonitorRollups(db.pool, monitorId);
  try {
    let waiting = false;
    for (let i = 0; i < 100 && !waiting; i++) {
      const result = await db.pool.query<{ waiting: boolean }>(
        `SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
          AND wait_event_type='Lock' AND query='SELECT id FROM intel_monitor WHERE id=$1 FOR UPDATE') AS waiting`,
      );
      waiting = result.rows[0].waiting;
      if (!waiting) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(waiting, "refresh must reach its publication lock");
    await db.pool.query("UPDATE collection_source SET evidence_revision=evidence_revision+1 WHERE id=$1", [source.id]);
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
  }
  assert.equal(await refresh, 0);
  const after = (await db.pool.query("SELECT rollup_input,rollup_refreshed_at FROM intel_monitor WHERE id=$1", [monitorId])).rows[0];
  assert.deepEqual(after, before);
});
