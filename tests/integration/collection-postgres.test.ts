import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { buildApp } from "../../apps/api/src/app";
import { bootstrapOwner, createSession } from "../../src/modules/access/sql";
import { pruneCollectionJobs, startWorker, workOnce } from "../../src/modules/collection/dispatch";
import { KaixContentConnector } from "../../src/connectors/reddit/kaix-content.connector";
import { twitterApis } from "../../src/connectors/x/twitterapis";
import { scheduleDueSourcesOnce } from "../../src/modules/collection/schedule";
import { refreshApifySettlements } from "../../src/modules/collection/apify-settlement";
import { authorizeScheduledSourceDispatch } from "../../src/modules/intelligence/index";
import { webSource } from "../../src/connectors/web/sources";
import { testDatabase } from "../helpers/database";

const origin = "http://workbench.test";

test("owner approves one private Kaix community run with a fixed ceiling and an idempotent receipt", async t => {
  const db = await testDatabase();
  await bootstrapOwner(db.pool, "fixture-password-123", "owner@example.test");
  await db.pool.query(`UPDATE source_provider_budget SET enabled=true,daily_requests=30,monthly_requests=100,
    daily_resources=NULL,monthly_resources=NULL WHERE provider='kaix';
    UPDATE source_billing_price SET fixed_upper=1.25,platform_overhead_upper=0.25,batch_only=true WHERE provider='kaix'`);
  const caps: string[] = [];
  const groups: string[][] = [];
  const kaix = new KaixContentConnector({networkEnabled:true,apiToken:"synthetic-token"}, async (url,init) => {
    if (init?.method !== "POST") return Response.json(caps.length === 2 ? Array.from({length:50}, (_,i)=>({
      type: "post", id: "example"+i, subreddit: "space", createdUtc: Date.now()/1000-600, title: "Example", numComments: 3,
    })) : []);
    const {postUrls} = JSON.parse(String(init.body));
    if (postUrls) groups.push(postUrls);
    caps.push(new URL(String(url)).searchParams.get("maxTotalChargeUsd")!);
    return Response.json({data:{id:"sampleRun"+caps.length,defaultDatasetId:"sampleData",status:"SUCCEEDED"}});
  });
  const app = await buildApp({ pool:db.pool, sessionSecret:"owner-purchase-".repeat(3),origin,secureCookies:false,providers:[kaix] });
  t.after(() => app.close());
  t.after(db.close);
  const login = await app.inject({method:"POST",url:"/v1/auth/login",headers:{origin},
    payload:{email:"owner@example.test",password:"fixture-password-123"}});
  const headers = {origin,cookie:login.headers["set-cookie"]!.toString().split(";")[0]};
  const source = await app.inject({method:"POST",url:"/v1/sources",headers,
    payload:{platform:"reddit",primaryProvider:"kaix",deliveryMode:"pull",label:"space",target:{type:"community",community:"space"},contentKind:"post"}});
  assert.equal(source.statusCode,200,source.body);
  const {id:sourceId,revision}=source.json().source;
  const plan={sourceId,from:new Date(Date.now()-86400000).toISOString(),to:new Date().toISOString(),limit:20};
  const path="/v1/research/collection-plans/";
  const preview=await app.inject({method:"POST",url:path+"preview",headers,payload:plan});
  assert.deepEqual(preview.json().purchase,{unit:"USD",maximum:"1.250000",approval:"once",sourceRevision:revision});
  assert.ok(Date.parse(preview.json().expiresAt)>Date.now());
  const changed = await app.inject({method:"POST",url:path+"approve-once",headers:{...headers,"idempotency-key":randomUUID()},
    payload:{...plan, limit:21, quoteId:preview.json().quoteId, maximumUsd:"1.250000",sourceRevision:revision}});
  assert.equal(changed.statusCode,409);
  const key=randomUUID();
  const approve=(maximumUsd:string)=>app.inject({method:"POST",url:path+"approve-once",
    headers:{...headers,"idempotency-key":key},payload:{...plan,quoteId:preview.json().quoteId,maximumUsd,sourceRevision:revision}});
  assert.equal((await approve("1.000000")).statusCode,409);
  await db.pool.query("UPDATE source_billing_price SET platform_overhead_upper=0.20 WHERE provider='kaix'");
  assert.equal((await approve("1.250000")).statusCode,409);
  await db.pool.query("UPDATE source_billing_price SET platform_overhead_upper=0.25 WHERE provider='kaix'");
  assert.equal(caps.length,0);
  assert.equal((await db.pool.query("SELECT id FROM source_purchase_batch")).rowCount,0);
  const [a,b]=await Promise.all([approve("1.250000"),approve("1.250000")]);
  assert.equal(a.statusCode,200,a.body);
  assert.equal(b.statusCode,200,b.body);
  assert.equal(a.json().jobId,b.json().jobId);
  assert.equal((await db.pool.query("SELECT id FROM source_purchase_batch")).rowCount,1);
  await workOnce(db.pool,[kaix]);
  assert.deepEqual(caps,["1.000000"]);
  const ledger=await app.inject({url:"/v1/sources/purchases",headers});
  assert.equal(ledger.statusCode,200,ledger.body);
  const account=ledger.json().accounts.find((r:{account:string})=>r.account==="apify");
  assert.equal(account.unsettled,"1.250000");
  assert.equal(account.remaining,"9998.750000");
  assert.equal(ledger.json().receipts[0].jobId,a.json().jobId);
  assert.equal(ledger.json().receipts[0].reserved,"1.250000");
  assert.equal((await approve("1.250000")).json().jobId,a.json().jobId);

  // Finish the deferred dataset read before collecting from this source again.
  await db.pool.query("UPDATE source_collection_job SET next_run_at=now() WHERE id=$1", [a.json().jobId]);
  await workOnce(db.pool, [kaix]);
  assert.deepEqual(caps, ["1.000000"]);
  const { rows: [admin] } = await db.pool.query(`UPDATE app_user SET role='admin',
    quota_override='{"dailyResources":0,"dailyRequests":0,"allowAutoSchedule":false}' WHERE email='owner@example.test' RETURNING id`);
  const quota = (await app.inject({url:"/v1/quotas/summary?mine=true",headers})).json();
  assert.equal(quota.bypassPlanLimits, true);
  assert.equal(quota.effectivePolicy.dailyResources, null);
  const large = { ...plan, limit: 10000, includeComments: true, maxCommentPosts: 500, maxCommentsPerPost: 50 };
  const quote = (await app.inject({ method: "POST", url: path+"preview", headers, payload: large })).json();
  assert.deepEqual(quote.purchase, { unit: "USD", maximum: "18.750000", approval: "batch", sourceRevision: revision });
  assert.deepEqual(quote.estimate.commentSample, { threads: 500, perThread: 50, requests: 13 });
  await db.pool.query("UPDATE source_billing_account SET daily_limit=5.00 WHERE account='apify'");
  const reduced = (await app.inject({ method:"POST",url:path+"preview",headers,payload:large })).json();
  assert.equal(reduced.executable, false);
  assert.equal(reduced.limits.pendingReserved,"1.250000");
  assert.equal(reduced.blockersByStage[0].code,"account_capacity");
  assert.deepEqual(reduced.alternatives.map((a:{requests:number;maxCommentPosts?:number})=>[a.requests,a.maxCommentPosts]), [[3,40],[2,undefined]]);
  await db.pool.query("UPDATE source_billing_account SET daily_limit=10000 WHERE account='apify'");
  const batchKey = randomUUID();
  const submit = (maximumStarts: number) => app.inject({ method: "POST", url: path+"approve-once",
    headers: { ...headers, "idempotency-key": batchKey },
    payload: { ...large, quoteId:quote.quoteId, maximumStarts, maximumUsd: quote.purchase.maximum, sourceRevision: revision } });
  assert.equal((await submit(14)).statusCode, 409);
  const accepted = await submit(15);
  assert.equal(accepted.statusCode, 200, accepted.body);
  assert.equal((await submit(15)).json().jobId, accepted.json().jobId);
  assert.deepEqual((await db.pool.query(`SELECT j.max_pages,b.limit_usd FROM source_collection_job j
    JOIN source_purchase_batch b ON b.id=j.purchase_batch_id WHERE j.id=$1`, [accepted.json().jobId])).rows,
    [{ max_pages: 15, limit_usd: "18.750000" }]);

  const id = accepted.json().jobId;
  const recent = async () => (await app.inject({url:"/v1/source-jobs/recent?jobId="+id,headers})).json().jobs[0];
  assert.equal((await recent()).canPause,true);
  await db.pool.query("UPDATE source_billing_account SET daily_limit=5.00 WHERE account='apify'");
  const tick = async () => {
    await db.pool.query("UPDATE source_collection_job SET next_run_at=now() WHERE id=$1", [id]);
    assert.equal(await workOnce(db.pool, [kaix]), true);
  };
  const action = (name: string) => app.inject({ method:"POST",url:"/v1/source-jobs/"+id+"/"+name,headers,payload:{} });
  assert.equal((await action("pause")).statusCode,200);
  assert.equal(await workOnce(db.pool,[kaix]),false);
  assert.equal((await action("resume")).statusCode,200);
  await tick(); await tick(); await tick(); await tick(); await tick(); await tick(); await tick();
  const stopped = await recent();
  assert.deepEqual([stopped.resumeAction, stopped.completedGroups, stopped.remainingThreads],["reconcile",1,10]);
  const resume = (acknowledgePotentialCharge: boolean) => app.inject({ method: "POST", url: "/v1/source-jobs/"+id+"/continue",
    headers, payload: { acknowledgePotentialCharge } });
  assert.equal((await resume(true)).statusCode, 409);
  await db.pool.query("UPDATE source_purchase_receipt SET actual=0.1,settlement_reference='invoice' WHERE job_id IN ($1,$2)", [id,a.json().jobId]);
  assert.equal((await resume(false)).statusCode, 409);
  assert.equal((await recent()).resumeAction,"confirm_next_group");
  const resumed = await resume(true);
  assert.equal(resumed.statusCode, 200, resumed.body);
  await tick(); await tick();
  const row = (await db.pool.query("SELECT status,provider_state,result_summary FROM source_collection_job WHERE id=$1", [id])).rows[0];
  assert.equal(row.status, "succeeded");
  assert.equal(row.result_summary.stopReason, "bounded_sample");
  assert.equal(row.provider_state.completedRuns[0].runId, "sampleRun2");
  assert.equal(caps.length, 5);
  assert.deepEqual(groups.map(g=>g.length),[40,10]);
  assert.equal(new Set(groups.flat()).size,50);
  await db.pool.query("UPDATE source_purchase_receipt SET actual=0.2,settlement_reference='invoice2' WHERE job_id=$1 AND actual IS NULL",[id]);
  const receipt = (await app.inject({url:"/v1/source-jobs/recent?jobId="+id,headers})).json().jobs[0];
  assert.deepEqual(receipt.costPerInsertedEligibleText,{unit:"USD",amount:"0.0100000000"});

  const keySession = await createSession(db.pool, admin.id, "machine", ["collect"], [sourceId], 1);
  await db.pool.query("INSERT INTO source_purchase_batch VALUES ($1,'kaix',2.50)", [keySession.id]);
  const monitorId = randomUUID();
  await db.pool.query("INSERT INTO intel_monitor(id,owner_user_id,automatic_authorized,kind,name,next_due_at) VALUES ($1,$2,true,'keyword','Scheduled',now())",[monitorId,admin.id]);
  await db.pool.query(`INSERT INTO intel_monitor_source(monitor_id,collection_source_id,authorization_scope)
    SELECT $1,id,jsonb_build_object('target',target,'provider',primary_provider) FROM collection_source WHERE id=$2`,[monitorId,sourceId]);
  const schedule = async () => {
    await db.pool.query(`UPDATE collection_source SET schedule='{"enabled":true,"maxPages":1}',next_due_at=now() WHERE id=$1`,[sourceId]);
    assert.equal((await scheduleDueSourcesOnce(db.pool,[kaix],[sourceId])).enqueuedCount,1);
    await workOnce(db.pool,[kaix],undefined,undefined,{automaticCollectionEnabled:true,automaticSourceIds:[sourceId],
      scheduledKaixKey:keySession.token,authorizeScheduledSourceDispatch});
  };
  await db.pool.query("UPDATE app_session SET scopes='{read}' WHERE id=$1",[keySession.id]);
  await schedule();
  assert.equal(caps.length,5);
  await db.pool.query("UPDATE app_session SET scopes='{collect}' WHERE id=$1",[keySession.id]);
  await schedule();
  assert.equal(caps.length,6);
  assert.equal((await db.pool.query(`SELECT 1 FROM source_purchase_receipt r JOIN source_collection_job j ON j.id=r.job_id
    JOIN intel_monitor_source ms ON ms.collection_source_id=j.collection_source_id JOIN intel_monitor m ON m.id=ms.monitor_id
    WHERE j.purpose='scheduled' AND r.purchase_batch_id=$1 AND j.purchase_batch_id=$1 AND m.next_due_at>now()`,[keySession.id])).rowCount,1);
});

test("PG16 stages share one batch, reserve per Run, and do not replay an uncertain hydration", async (t) => {
  const db = await testDatabase();
  await bootstrapOwner(db.pool, "fixture-password-123", "owner@example.test");
  await db.pool.query(`UPDATE source_provider_budget SET enabled=true, daily_requests=30,
    monthly_requests=30, daily_resources=20000, monthly_resources=20000 WHERE provider='kaix'`);
  let jobId = "";
  let failHydration = false;
  const inputs: Array<{ mode: string; subreddit?: string; maxItems?: number; postUrls?: string[] }> = [];
  const to = new Date();
  const post = (id: string, ageDays: number, numComments = 0) => ({
    type: "post", id, subreddit: "fixture", createdUtc: to.getTime() / 1000 - ageDays * 86400,
    title: "Fixture", numComments,
  });
  const seed = Array.from({ length: 250 }, (_, i) => post(`seed${i}`, 1, i === 0 ? 1 : 0));
  const older = post("older", 45, 5);
  const connector = new KaixContentConnector({ networkEnabled: true, apiToken: "synthetic-token" }, async (_, init) => {
    if (init?.method === "POST") {
      const { rows: [row] } = await db.pool.query("SELECT provider_state,request_count,provider_run_id FROM source_collection_job WHERE id=$1", [jobId]);
      assert.equal(row.provider_state.phase, "starting");
      assert.equal(row.provider_state.executionSpec.actor, "kaix~reddit-scraper");
      assert.match(row.provider_state.executionSpec.inputHash, /^[a-f0-9]{64}$/);
      assert.equal(row.provider_run_id, null);
      assert.equal(row.request_count, inputs.length % 3 + 1);
      const input = JSON.parse(String(init.body));
      inputs.push(input);
      if (failHydration && input.mode === "post") throw new Error("ambiguous paid POST fixture");
      return Response.json({ data: { id: `run${inputs.length}`, defaultDatasetId: "fixtureDataset", status: "SUCCEEDED" } });
    }
    const input = inputs.at(-1)!;
    if (input.mode === "post") return Response.json([older, seed[0], ...input.postUrls!.map((id, i) => ({
      type: "comment", id: `reply${i}`, subreddit: "fixture", createdUtc: to.getTime() / 1000 - 86400,
      linkId: id, parentId: id, body: "Fixture reply",
    }))]);
    return Response.json(input.subreddit ? [older] : [...seed, seed[7]]);
  });
  const app = await buildApp({ pool: db.pool, sessionSecret: "staged-fixture-".repeat(3), origin, secureCookies: false, providers: [connector] });
  t.after(() => app.close());
  t.after(db.close);
  const login = await app.inject({ method: "POST", url: "/v1/auth/login", headers: { origin },
    payload: { email: "owner@example.test", password: "fixture-password-123" } });
  const headers = { cookie: login.headers["set-cookie"]!.toString().split(";")[0], origin };
  const scope = { from: new Date(to.getTime() - 90 * 86400000).toISOString(), to: to.toISOString(),
    limit: 251, includeComments: true, maxCommentPosts: 25, maxCommentsPerPost: 2 };
  const createJob = async (query: string) => {
    const source = await app.inject({ method: "POST", url: "/v1/sources", headers,
      payload: { platform: "reddit", primaryProvider: "kaix", deliveryMode: "pull", label: query,
        target: { type: "search", query }, contentKind: "post" } });
    assert.equal(source.statusCode, 200, source.body);
    const sourceId = source.json().source.id;
    const preview = await app.inject({ method: "POST", url: "/v1/research/collection-plans/preview", headers,
      payload: { ...scope, sourceId } });
    assert.equal(preview.statusCode, 200, preview.body);
    assert.deepEqual(preview.json().estimate, {
      requests: 4, systemResources: 830, personalResources: 826,
      commentSample: { threads: 25, perThread: 2, requests: 1 },
    });
    const collected = await app.inject({ method: "POST", url: `/v1/sources/${sourceId}/collect`,
      headers: { ...headers, "idempotency-key": randomUUID() }, payload: scope });
    assert.equal(collected.statusCode, 200, collected.body);
    jobId = collected.json().jobId;
  };
  const job = async () => (await db.pool.query("SELECT * FROM source_collection_job WHERE id=$1", [jobId])).rows[0];
  const runStage = async () => {
    assert.equal(await workOnce(db.pool, [connector]), true);
    if ((await job()).provider_state.phase === "reading") {
      await db.pool.query("UPDATE source_collection_job SET next_run_at=now() WHERE id=$1", [jobId]);
      assert.equal(await workOnce(db.pool, [connector]), true);
    }
  };
  await createJob("Staged success");
  assert.equal((await job()).max_pages, 4);
  for (const [index, phase] of ["fanout", "hydrate_comments"].entries()) {
    await runStage();
    const state = await job();
    assert.equal(state.status, "queued");
    assert.equal(state.checkpoint.phase, phase);
    assert.equal(state.provider_state.completedRuns.length, index + 1);
    assert.equal(state.provider_state.completedRuns[index].runId, `run${index + 1}`);
    assert.equal(state.provider_state.completedRuns[index].datasetId, "fixtureDataset");
    assert.match(state.provider_state.completedRuns[index].executionSpec.inputHash, /^[a-f0-9]{64}$/);
    assert.equal(state.page_request_attempts, 0);
  }
  assert.equal((await job()).records_processed, scope.limit);
  await runStage();
  assert.equal((await job()).status, "succeeded");
  assert.equal((await job()).records_processed, 253);
  assert.equal((await job()).result_summary.accounting.acceptedPrimary, 251);
  assert.equal((await job()).result_summary.accounting.acceptedSecondary, 2);
  const recent = await app.inject({ method: "GET", url: "/v1/source-jobs/recent?jobId=" + jobId, headers });
  const [summary] = recent.json().jobs;
  assert.deepEqual([summary.acceptedPosts, summary.acceptedComments], [251, 2]);
  assert.equal(summary.insertedEligibleText,253);
  const evidence = await app.inject({url:"/v1/content?batchIds="+summary.batchId+"&availableOnly=true&limit=20",headers});
  assert.equal(evidence.statusCode,200,evidence.body);
  assert.equal(evidence.json().items.length,20);
  assert.ok(evidence.json().nextCursor);
  assert.deepEqual(summary.stages.map((s:{stage:string;accepted:number;repeatedRoots:number}) => [s.stage,s.accepted,s.repeatedRoots]),
    [["posts",250,0],["fanout",1,0],["comments",2,2]]);
  assert.equal(summary.costStatus,"pending");
  assert.deepEqual(summary.commentSample, { requested: 2, covered: 2 });
  assert.deepEqual([summary.eligibleText, summary.duplicatesSkipped, summary.uniqueItems], [253, 1, 253]);
  const coverage = await app.inject({ url: "/v1/sources/coverage?days=7&ids="+summary.sourceId, headers });
  assert.equal(coverage.statusCode, 200, coverage.body);
  const [progress] = coverage.json().progress;
  assert.equal(progress.nextFrom, new Date(to.getTime()-300000).toISOString());
  assert.equal(progress.inserted, 253);
  assert.equal((await job()).result_summary.accounting.duplicatesSkipped, 1);
  assert.equal((await job()).coverage, "partial");
  assert.deepEqual((await job()).provider_state.completedRuns.map((run: { runId: string }) => run.runId), ["run1", "run2"]);
  assert.equal((await job()).provider_state.runId, "run3");
  assert.deepEqual(inputs.map(input => input.maxItems ?? input.postUrls), [251, 1, ["t3_older", "t3_seed0"]]);
  assert.deepEqual((await db.pool.query("SELECT item_count FROM collection_batch WHERE job_id=$1", [jobId])).rows, [{ item_count: 253 }]);
  assert.deepEqual((await db.pool.query("SELECT requests,resources_reserved FROM source_provider_usage WHERE provider='kaix'")).rows,
    [{ requests: 3, resources_reserved: 261 }]);

  failHydration = true;
  await createJob("Staged interruption");
  await runStage();
  await db.pool.query(`UPDATE source_collection_job SET result_summary=jsonb_set(result_summary,'{accounting}',
    (result_summary->'accounting')-'accountingVersion'-'acceptedSecondary') WHERE id=$1`, [jobId]);
  for (let i = 0; i < 2; i++) await runStage();
  assert.equal((await job()).status, "failed");
  assert.equal((await job()).result_summary.accounting.acceptedPrimary, null);
  assert.equal((await job()).result_summary.accounting.acceptedSecondary, null);
  assert.equal((await job()).result_summary.accounting.duplicatesSkipped, null);
  assert.equal((await job()).result_summary.accounting.legacyUnclassifiedAccepted, 250);
  assert.equal((await job()).provider_state.phase, "unknown");
  assert.deepEqual((await job()).provider_state.completedRuns.map((run: { runId: string }) => run.runId), ["run4", "run5"]);
  assert.equal((await job()).pages_committed, 2);
  assert.equal(await workOnce(db.pool, [connector]), false);
  assert.equal(inputs.length, 6);
});
test("PG16 paid state resumes after interruption, fences unknown starts, budgets, cancellation and stale leases", async (t) => {
  const db = await testDatabase();
  await bootstrapOwner(db.pool, "fixture-password-123", "owner@example.test");
  let mode: "success" | "interrupt" | "pause" = "success",
    posts = 0,
    reads = 0;
  let sourceId = "";
  let runInput: { mode?: string; commentSort?: string } = {};
  const now = new Date().toISOString();
  const connector = new KaixContentConnector(
    { networkEnabled: true, apiToken: "synthetic-token" },
    async (_, init) => {
      if (init?.method === "POST") {
        posts++;
        runInput = JSON.parse(String(init.body));
        if (mode === "interrupt") throw Error("synthetic interrupted POST");
        return Response.json({
          data: {
            id: "fixtureRun",
            defaultDatasetId: "fixtureDataset",
            status: "RUNNING",
          },
        });
      }
      reads++;
      if (reads % 2)
        return Response.json({
          data: {
            id: "fixtureRun",
            defaultDatasetId: "fixtureDataset",
            status: "SUCCEEDED",
          },
        });
      if (mode === "pause") {
        await db.pool.query(
          "UPDATE collection_source SET state='paused' WHERE id=$1",
          [sourceId],
        );
        await db.pool.query(
          "UPDATE source_collection_job SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE collection_source_id=$1 AND status='running'",
          [sourceId],
        );
      }
      return Response.json([
        {
          type: "post",
          id: "root123",
          fullName: "t3_root123",
          title: "Native OR result",
          score: 5,
          numComments: 12,
          subreddit: "fixture",
          selftext: "Evidence",
          createdUtc: Date.now() / 1000 - 60,
        },
        {
          type: "comment",
          id: "19riqx8r047lt",
          fullName: "t1_19riqx8r047lt",
          parentId: "t3_root123",
          linkId: "t3_root123",
          body: "Useful comment",
          subreddit: "fixture",
          createdUtc: Date.now() / 1000 - 30,
        },
      ]);
    },
  );
  const feedUrl = "https://fixture.example/atom";
  const listUrl = "https://fixture.example/releases";
  const jsonUrl = "https://fixture.example/api/releases";
  const published = new Date(Date.now() - 60000).toUTCString();
  let feedChecks = 0;
  let overflowingFeed = false;
  const feed = webSource("feed", { SOURCE_NETWORK_ENABLED: "true", FEED_ALLOWED_URLS: [feedUrl, listUrl, jsonUrl].join(",") }, async (url, _signal, requestHeaders) => {
    if (url.href === listUrl) return { status: 200, body: `<link rel="alternate" type="application/atom+xml" href="/atom">
      <article class="release"><h2><a href="/tool">Web result</a></h2><p>Summary</p><time datetime="2026-11-16T10:00:00Z"></time></article>` };
    if (url.href === jsonUrl) return { status: 200, body: JSON.stringify({ data: { releases: [
      { ref: { url: "/tool" }, title: "JSON result", description: "Summary" },
      { ref: { url: "/release" }, title: "开源算力工具", time: new Date(published).toISOString() },
    ] } }) };
    feedChecks++;
    if (!overflowingFeed && requestHeaders?.["If-None-Match"] === '"fixture"') return { status: 304, body: "" };
    return { status: 200, etag: '"fixture"', body: `<rss version="2.0"><channel><title>Fixture</title>
      <item><title>开源算力工具</title><link>https://fixture.example/release</link><pubDate>${published}</pubDate></item>
      ${overflowingFeed ? `<item><title>Another release</title><link>https://fixture.example/another</link><pubDate>${published}</pubDate></item>` : ""}
      </channel></rss>` };
  });
  const app = await buildApp({
    pool: db.pool,
    sessionSecret: "synthetic-secret-".repeat(3),
    origin,
    secureCookies: false,
    providers: [connector, feed],
  });
  await app.ready();
  t.after(() => app.close());
  t.after(db.close);
  const login = await app.inject({
    method: "POST",
    url: "/v1/auth/login",
    headers: { origin },
    payload: { email: "owner@example.test", password: "fixture-password-123" },
  });
  const headers = {
    cookie: login.headers["set-cookie"]!.toString().split(";")[0],
    origin,
  };
  const create = async (label: string) => {
    const response = await app.inject({
      method: "POST",
      url: "/v1/sources",
      headers,
      payload: {
        platform: "reddit",
        primaryProvider: "kaix",
        deliveryMode: "pull",
        label,
        target: { type: "search", query: label },
        contentKind: "post",
      },
    });
    assert.equal(response.statusCode, 200, response.body);
    sourceId = response.json().source.id;
    return sourceId;
  };
  const enqueue = async (id: string) => {
    const result = await app.inject({
      method: "POST",
      url: `/v1/sources/${id}/collect`,
      headers: { ...headers, "idempotency-key": randomUUID() },
      payload: {
        from: new Date(Date.now() - 86400000).toISOString(),
        to: now,
        limit: 5,
        includeComments: true,
      },
    });
    assert.equal(result.statusCode, 200, result.body);
    return result.json().jobId as string;
  };
  const wake = () =>
    db.pool.query(
      "UPDATE source_collection_job SET next_run_at=NOW() WHERE status IN ('queued','retrying')",
    );
  const first = await create("OpenAI OR Anthropic"),
    jobId = await enqueue(first);
  // Rollout compatibility: an already-enqueued max_pages=1 job kept its inline Actor input.
  await db.pool.query("UPDATE source_collection_job SET max_pages=1 WHERE id=$1", [jobId]);
  const missingFallback = await app.inject({
    method: "POST", url: `/v1/sources/${first}/collect`,
    headers: { ...headers, "idempotency-key": randomUUID() },
    payload: { from: new Date(Date.now() - 86400000).toISOString(), to: now, limit: 5, useFallback: true },
  });
  assert.equal(missingFallback.statusCode, 422);
  assert.match(missingFallback.body, /No fallback provider configured/);
  await workOnce(db.pool, [connector]);
  assert.equal(posts, 0, "New paid providers start with disabled zero budgets");
  const { rows: [parked] } = await db.pool.query(
    "SELECT attempts,next_run_at::text FROM source_collection_job WHERE id=$1", [jobId],
  );
  assert.deepEqual(parked, { attempts: 0, next_run_at: "infinity" });
  await db.pool.query(
    "UPDATE source_provider_budget SET enabled=TRUE,daily_requests=5,monthly_requests=5,daily_resources=1000,monthly_resources=1000 WHERE provider='kaix'",
  );
  await wake();
  await workOnce(db.pool, [connector]);
  assert.equal(posts, 1);
  const running = (
    await db.pool.query("SELECT * FROM source_collection_job WHERE id=$1", [
      jobId,
    ])
  ).rows[0];
  assert.equal(running.provider_state.phase, "running");
  assert.equal(running.provider_state.runId, "fixtureRun");
  assert.equal(running.provider_state.datasetId, "fixtureDataset");
  assert.equal(running.provider_state.remoteStatus, "RUNNING");
  assert.equal(running.provider_state.executionSpec.actor, "kaix~reddit-scraper");
  await wake();
  await Promise.all([
    workOnce(db.pool, [connector]),
    workOnce(db.pool, [connector]),
  ]);
  assert.equal(posts, 1, "Restart/polling never resubmits paid POST");
  await wake();
  await workOnce(db.pool, [connector]);
  assert.equal(
    (
      await db.pool.query(
        "SELECT status FROM source_collection_job WHERE id=$1",
        [jobId],
      )
    ).rows[0].status,
    "succeeded",
  );
  assert.equal(
    (
      await db.pool.query(
        "SELECT COUNT(*) FROM content_discovery WHERE collection_source_id=$1",
        [first],
      )
    ).rows[0].count,
    "2",
  );
  assert.equal(
    (
      await db.pool.query(
        "SELECT requests FROM source_provider_usage WHERE provider='kaix'",
      )
    ).rows[0].requests,
    1,
  );
  mode = "interrupt";
  const unknownSource = await create("Interrupted operation"),
    unknownJob = await enqueue(unknownSource);
  await workOnce(db.pool, [connector]);
  const unknown = (
    await db.pool.query("SELECT * FROM source_collection_job WHERE id=$1", [
      unknownJob,
    ])
  ).rows[0];
  assert.equal(unknown.provider_state.phase, "unknown");
  assert.equal(unknown.status, "failed");
  const before = posts;
  await workOnce(db.pool, [connector]);
  assert.equal(posts, before);
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: `/v1/sources/${unknownSource}/collect`,
        headers: { ...headers, "idempotency-key": randomUUID() },
        payload: {
          from: new Date(Date.now() - 86400000).toISOString(),
          to: now,
          limit: 5,
        },
      })
    ).statusCode,
    409,
  );
  const reconciledUnknown = await app.inject({ method: "POST", url: `/v1/source-jobs/${unknownJob}/reconcile`,
    headers, payload: { confirmedRemoteTerminal: true } });
  assert.equal(reconciledUnknown.statusCode, 200, reconciledUnknown.body);
  mode = "pause";
  const paused = await create("Paused operation"),
    pausedJob = await enqueue(paused);
  await workOnce(db.pool, [connector]);
  await wake();
  await workOnce(db.pool, [connector]);
  await wake();
  await workOnce(db.pool, [connector]);
  assert.equal(
    (
      await db.pool.query(
        "SELECT status FROM source_collection_job WHERE id=$1",
        [pausedJob],
      )
    ).rows[0].status,
    "cancelled",
  );
  assert.equal(
    (
      await db.pool.query(
        "SELECT COUNT(*) FROM content_discovery WHERE collection_source_id=$1",
        [paused],
      )
    ).rows[0].count,
    "0",
    "Revoked lease cannot commit returned dataset",
  );
  const crashed = await create("Crashed start"),
    crashedJob = await enqueue(crashed);
  await db.pool.query(
    "UPDATE source_collection_job SET status='running',lease_token=$2,lease_until=NOW()-interval '1 second',provider_state='{\"phase\":\"starting\"}' WHERE id=$1",
    [crashedJob, randomUUID()],
  );
  await workOnce(db.pool, [connector]);
  assert.equal(posts, before + 1);
  assert.equal(
    (
      await db.pool.query(
        "SELECT provider_state FROM source_collection_job WHERE id=$1",
        [crashedJob],
      )
    ).rows[0].provider_state.phase,
    "unknown",
  );
  const reconciledCrash = await app.inject({ method: "POST", url: `/v1/source-jobs/${crashedJob}/reconcile`,
    headers, payload: { confirmedRemoteTerminal: true } });
  assert.equal(reconciledCrash.statusCode, 200, reconciledCrash.body);
  await t.test("project hydration queues the selected root and preserves the discovery watermark", async () => {
    const project = await app.inject({
      method: "POST", url: "/v1/projects", headers,
      payload: { name: "Hydration", sourceIds: [first], filter: { query: "Useful comment" } },
    });
    assert.equal(project.statusCode, 200, project.body);
    const scoped = await app.inject({ url: `/v1/content?projectId=${project.json().id}`, headers });
    assert.equal(scoped.statusCode, 200, scoped.body);
    assert.deepEqual(scoped.json().items.map((item: { externalId: string }) => item.externalId), ["t3_root123"]);
    const overview = (await app.inject({ url: `/v1/projects/${project.json().id}/overview`, headers })).json();
    assert.equal(overview.contentCount, 1);
    assert.equal(overview.matchedContentCount, 1);
    assert.deepEqual(overview.providers, ["kaix"]);
    const day = overview.facets.find((facet: { day: string | null }) => facet.day)?.day;
    assert.ok(day);
    assert.deepEqual(overview.dayPlatformFacets, [{ day, platform: "reddit", count: 1, matchedContentCount: 1 }]);
    assert.equal(overview.facets.find((facet: { kind: string }) => facet.kind === "comment")?.matchedContentCount, 1);
    for (const signal of ["discussion", "pain"]) {
      const filtered = await app.inject({ url: `/v1/content?sourceId=${first}&signal=${signal}`, headers });
      assert.equal(filtered.statusCode, 200, filtered.body);
      assert.deepEqual(filtered.json().items.map((item: { externalId: string }) => item.externalId), ["t3_root123"]);
    }
    const hydrationKey = randomUUID();
    const hydrate = (idempotencyKey = randomUUID()) => app.inject({
      method: "POST", url: `/v1/projects/${project.json().id}/hydrate`,
      headers: { ...headers, "idempotency-key": idempotencyKey },
      payload: { contentIds: [scoped.json().items[0].id], maxCommentsPerPost: 4 },
    });
    const response = await hydrate(hydrationKey);
    assert.equal(response.statusCode, 200, response.body);
    const replay = await hydrate(hydrationKey);
    assert.equal(replay.statusCode, 200, replay.body);
    assert.deepEqual(replay.json().jobIds, response.json().jobIds);
    const machine = await app.inject({ method: "POST", url: "/v1/access/keys", headers,
      payload: { label: "Hydration replay", scopes: ["read", "collect"], allowedSourceIds: [first], expiresInDays: 7 } });
    assert.equal(machine.statusCode, 200, machine.body);
    const crossClient = await app.inject({ method: "POST", url: `/v1/projects/${project.json().id}/hydrate`,
      headers: { authorization: `Bearer ${machine.json().token}`, "idempotency-key": hydrationKey },
      payload: { contentIds: [scoped.json().items[0].id], maxCommentsPerPost: 4 } });
    assert.equal(crossClient.statusCode, 409, crossClient.body);
    const second = await hydrate();
    assert.equal(second.statusCode, 409, second.body);
    await db.pool.query("UPDATE source_collection_job SET status='failed',finished_at=now() WHERE id=$1", [response.json().jobIds[0]]);
    const replacement = await hydrate();
    assert.equal(replacement.statusCode, 200, replacement.body);
    const retry = () => app.inject({ method: "POST", url: `/v1/source-jobs/${response.json().jobIds[0]}/retry`, headers, payload: {} });
    assert.equal((await retry()).statusCode, 409);
    const cancelled = await app.inject({ method: "POST", url: `/v1/source-jobs/${replacement.json().jobIds[0]}/cancel`, headers, payload: {} });
    assert.equal(cancelled.statusCode, 200, cancelled.body);
    assert.equal((await retry()).statusCode, 200);
    mode = "success";
    const beforeHydrate = (await db.pool.query("SELECT incremental_to FROM collection_source WHERE id=$1", [first])).rows[0];
    await workOnce(db.pool, [connector]);
    assert.equal(await workOnce(db.pool, [connector]), false, "Waiting for the first run holds its source");
    await wake();
    await workOnce(db.pool, [connector]);
    await wake();
    await workOnce(db.pool, [connector]);
    assert.equal(runInput.mode, "post");
    assert.equal(runInput.commentSort, "top");
    const job = await app.inject({ url: `/v1/source-jobs/${response.json().jobIds[0]}`, headers });
    assert.equal(job.json().job.status, "succeeded");
    const afterHydrate = (await db.pool.query("SELECT incremental_to FROM collection_source WHERE id=$1", [first])).rows[0];
    assert.deepEqual(afterHydrate, beforeHydrate);
  });

  await t.test("the background worker schedules an approved feed and resumes its checkpoint after restarting", async () => {
    const response = await app.inject({
      method: "POST", url: "/v1/sources", headers,
      payload: {
        platform: "web", primaryProvider: "feed", deliveryMode: "pull",
        label: "Fixture feed", target: { type: "feed", url: feedUrl },
        contentKind: "article", schedule: { enabled: true, cadenceSeconds: 120 },
      },
    });
    assert.equal(response.statusCode, 200, response.body);
    const { id } = response.json().source;
    await scheduleDueSourcesOnce(db.pool, [feed]);
    assert.equal(feedChecks, 0);
    assert.equal((await db.pool.query("SELECT 1 FROM source_collection_job WHERE collection_source_id=$1", [id])).rowCount, 0);
    await db.pool.query(`
      UPDATE source_provider_budget SET enabled=true,daily_requests=4,monthly_requests=4,daily_resources=100,monthly_resources=100
      WHERE provider='feed'`);
    const plan = await app.inject({ method: "POST", url: "/v1/research/collection-plans/preview", headers,
      payload: { sourceId: id, from: new Date(Date.parse(now) - 86400000).toISOString(), to: now, limit: 20 } });
    assert.equal(plan.json().executable, true, plan.body);
    assert.equal(plan.json().purchase, null);
    const runUntil = async (runs: number) => {
      const worker = startWorker(db.pool, [feed], undefined, {automaticCollectionEnabled:true, automaticSourceIds:[id]});
      try {
        for (let attempt = 0; attempt < 300; attempt++) {
          const { rows: [result] } = await db.pool.query(`
            SELECT count(*)::int AS count FROM source_collection_job
            WHERE collection_source_id=$1 AND purpose='scheduled' AND status='succeeded'`, [id]);
          if (result.count === runs) return;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.fail("Scheduled collection did not complete");
      } finally {
        await worker.stop();
      }
    };
    await runUntil(1);
    const latest = await app.inject({ url: "/v1/content/feed?query=%E7%AE%97%E5%8A%9B&searchScope=title", headers });
    assert.equal(latest.statusCode, 200, latest.body);
    assert.deepEqual(latest.json().items.map(({ title }: { title: string }) => title), ["开源算力工具"]);
    await db.pool.query(`UPDATE collection_source SET next_due_at=now(),incremental_to=now()-interval '24 hours',
      schedule=schedule||'{"intervalSeconds":86400}'::jsonb WHERE id=$1`, [id]);
    await runUntil(2);
    assert.equal(feedChecks, 2);
    const { rows: [last] } = await db.pool.query(`
      SELECT status,records_inserted,request_count,to_at-from_at >= interval '24 hours' AS covered FROM source_collection_job
      WHERE collection_source_id=$1 ORDER BY created_at DESC LIMIT 1`, [id]);
    assert.deepEqual(last, { status: "succeeded", records_inserted: 0, request_count: 1, covered: true });
    overflowingFeed = true;
    try {
      await db.pool.query(`UPDATE collection_source SET next_due_at=now(),
        schedule=schedule||'{"cadenceSeconds":7200,"intervalSeconds":7200,"pageSize":1}'::jsonb WHERE id=$1`, [id]);
      await runUntil(3);
      const { rows: [truncated] } = await db.pool.query(`SELECT job.exhausted,cs.schedule->>'intervalSeconds' AS interval
        FROM source_collection_job job JOIN collection_source cs ON cs.id=job.collection_source_id
        WHERE job.collection_source_id=$1 ORDER BY job.created_at DESC LIMIT 1`, [id]);
      // The overlap contains one committed link and one new link; only the new link consumes the slot.
      assert.deepEqual(truncated, { exhausted: true, interval: "7200" });
    } finally {
      overflowingFeed = false;
    }
    const { rows: [heartbeat] } = await db.pool.query("SELECT state FROM source_worker_heartbeat WHERE id='unified-collection'");
    assert.equal(heartbeat?.state, "stopped");
  });
  await t.test("source preview shares creation validation, parses public lists and never starts paid runs", async () => {
    const snapshot = async () => (await db.pool.query(`SELECT
      (SELECT count(*) FROM collection_source) AS sources, (SELECT count(*) FROM source_collection_job) AS jobs,
      (SELECT count(*) FROM content) AS content, (SELECT count(*) FROM source_provider_usage) AS usage`)).rows[0];
    const before = await snapshot();
    const paidStarts = posts;
    const web = { platform: "web", primaryProvider: "feed", contentKind: "article", deliveryMode: "pull", label: "Fixture list" };
    const html = { ...web, target: { type: "feed", url: listUrl, list: {
      format: "web_list", items: "article.release", title: "h2 > a", link: "a", summary: "p", publishedAt: "time",
    } } };
    const json = { ...web, target: { type: "feed", url: jsonUrl, list: {
      format: "json_list", items: "data.releases", title: "title", link: "ref.url", summary: "description", publishedAt: "time",
    } } };
    const preview = (payload: object) => app.inject({ method: "POST", url: "/v1/sources/preview", headers, payload });
    const result = await preview(html);
    assert.equal(result.statusCode, 200, result.body);
    assert.deepEqual(result.json().items, [{
      url: "https://fixture.example/tool", title: "Web result", summary: "Summary", publishedAt: "2026-11-16T10:00:00.000Z",
    }]);
    assert.deepEqual(result.json().feeds, [feedUrl]);
    const parsed = await preview(json);
    assert.equal(parsed.statusCode, 200, parsed.body);
    assert.deepEqual(parsed.json().items[1], { url: "https://fixture.example/tool", title: "JSON result", summary: "Summary", publishedAt: null });
    assert.equal((await preview({ ...json, target: { ...json.target, list: { ...json.target.list, items: "missing" } } })).statusCode, 422);
    assert.equal((await preview({ ...html, target: { ...html.target, url: "https://unapproved.example/releases" } })).statusCode, 422);
    const paid = await preview({ platform: "reddit", primaryProvider: "kaix", contentKind: "post", deliveryMode: "pull",
      label: "Paid dry run", target: { type: "search", query: "Fixture" } });
    assert.equal(paid.statusCode, 200, paid.body);
    assert.equal(paid.json().mode, "validated");
    assert.equal(posts, paidStarts);
    assert.deepEqual(await snapshot(), before);
    const saved = await app.inject({ method: "POST", url: "/v1/sources", headers, payload: json });
    assert.equal(saved.statusCode, 200, saved.body);
    assert.deepEqual(saved.json().source.target, parsed.json().target);
    const id = saved.json().source.id;
    const job = await app.inject({ method: "POST", url: `/v1/sources/${id}/collect`,
      headers: { ...headers, "idempotency-key": randomUUID() },
      payload: { from: new Date(Date.now() - 86400000).toISOString(), to: new Date().toISOString(), limit: 2 },
    });
    assert.equal(job.statusCode, 200, job.body);
    assert.equal(await workOnce(db.pool, [connector, feed]), true);
    const stored = await app.inject({ url: `/v1/content?sourceId=${id}`, headers });
    assert.equal(stored.statusCode, 200, stored.body);
    assert.deepEqual(stored.json().items.map(({ title }: { title: string }) => title), ["开源算力工具", "JSON result"]);
  });

  await t.test("tracks source metadata, HTTP ETag/health/duration, OPML/JSON import, and enforces rate limit before DB auth", async () => {
    const opml = `<?xml version="1.0" encoding="UTF-8"?><opml version="2.0"><body>
      <outline text="ai-firsthand" title="ai-firsthand">
        <outline type="rss" text="Imported Feed" xmlUrl="https://fixture.example/atom" />
        <outline type="rss" text="New List Feed" xmlUrl="https://fixture.example/releases" />
        <outline type="rss" text="Blocked Local" xmlUrl="http://127.0.0.1/bad" />
      </outline>
    </body></opml>`;
    const imp = await app.inject({
      method: "POST", url: "/v1/sources/import", headers,
      payload: { format: "opml", opml, defaults: { tier: "T1", locale: "en", fetchPolicy: { maxItems: 50 } } },
    });
    assert.equal(imp.statusCode, 200, imp.body);
    assert.equal(imp.json().created, 1);
    assert.equal(imp.json().skipped, 1);
    assert.equal(imp.json().errors.length, 1);

    const sourcesRes = await app.inject({ url: "/v1/sources?sourceGroup=ai-firsthand", headers });
    assert.equal(sourcesRes.statusCode, 200, sourcesRes.body);
    const imported = sourcesRes.json().sources.find((s: { label: string }) => s.label === "New List Feed");
    assert.ok(imported);
    assert.equal(imported.locale, "en");
    assert.equal(imported.fetchPolicy.maxItems, 50);

    const jobStats = await db.pool.query(
      "SELECT max(request_duration_ms) AS max_ms FROM source_collection_job WHERE provider='feed' AND status='succeeded'",
    );
    assert.ok(Number(jobStats.rows[0].max_ms) > 0);
    const cachedSources = await db.pool.query(
      "SELECT http_etag, health FROM collection_source WHERE primary_provider='feed' AND http_etag IS NOT NULL",
    );
    assert.ok(cachedSources.rowCount && cachedSources.rowCount >= 1);
    assert.equal(cachedSources.rows[0].health.lastStatus, "succeeded");
    assert.ok(cachedSources.rows[0].health.totalRuns >= 1);

    // Rate limit runs before preParsing DB actor lookup
    let dbQueries = 0;
    const origQuery = db.pool.query.bind(db.pool);
    const spyPool = Object.create(db.pool);
    spyPool.query = (...args: unknown[]) => {
      if (!(typeof args[0] === "string" && args[0].includes("UPDATE intel_research_task task") && args[0].includes("FOR UPDATE SKIP LOCKED"))) dbQueries++;
      return origQuery(...(args as [string]));
    };
    const limited = await buildApp({
      pool: spyPool, sessionSecret: "rate-limit-secret-".repeat(3), origin, secureCookies: false, rateLimitMax: 1,
    });
    await limited.ready();
    try {
      const badBearer = { authorization: "Bearer " + "a".repeat(43) };
      assert.equal((await limited.inject({ url: "/v1/sources", headers: badBearer })).statusCode, 401);
      const afterFirst = dbQueries;
      assert.equal(afterFirst, 1);
      assert.equal((await limited.inject({ url: "/v1/sources", headers: badBearer })).statusCode, 429);
      assert.equal(dbQueries, afterFirst, "429 must not hit DB auth lookup");
    } finally {
      await limited.close();
    }
  });
  await t.test("job retention keeps keyed and unresolved receipts while removing old unkeyed jobs", async () => {
    const { rows } = await db.pool.query(`
      INSERT INTO source_collection_job(
        id,collection_source_id,status,purpose,operation,provider,from_at,to_at,page_size,max_pages,
        next_run_at,created_at,finished_at,request_key,ingest_key,provider_state
      )
      SELECT gen_random_uuid(),cs.id,'succeeded',CASE WHEN kind='push' THEN 'ingest' ELSE 'manual' END,
        CASE WHEN kind='push' THEN 'ingest' ELSE 'radar' END,'feed',now()-interval '2 days',now()-interval '1 day',1,1,
        now(),now()-age,now()-age,request_key,ingest_key,provider_state
      FROM collection_source cs CROSS JOIN (
        VALUES ('expired', interval '100 days', NULL, NULL, '{}'::jsonb),
               ('manual', interval '100 days', 'old-manual-key', NULL, '{}'::jsonb),
               ('push', interval '100 days', NULL, 'old-ingest-key', '{}'::jsonb),
               ('unknown', interval '100 days', NULL, NULL, '{"phase":"unknown"}'::jsonb),
               ('resolved', interval '100 days', NULL, NULL, '{"phase":"resolved"}'::jsonb),
               ('paid', interval '100 days', NULL, NULL, '{"phase":"committed","runId":"paidRun"}'::jsonb),
               ('staged', interval '100 days', NULL, NULL, '{"completedRuns":[{"runId":"stageRun"}]}'::jsonb)
        UNION ALL
        SELECT 'new',make_interval(hours=>age),NULL,NULL,'{}'::jsonb FROM generate_series(1,5) age
      ) jobs(kind,age,request_key,ingest_key,provider_state)
      WHERE cs.label='Fixture feed'
      RETURNING id,request_key,ingest_key,provider_state->>'phase' AS phase,finished_at < now()-interval '90 days' AS aged`);
    const aged = rows.filter(row => row.aged);
    assert.equal(aged.length, 7);
    const expired = aged.find(row => !row.request_key && !row.ingest_key && !row.phase);
    assert.equal(await pruneCollectionJobs(db.pool), 1);
    const kept = await db.pool.query("SELECT id FROM source_collection_job WHERE id=ANY($1::uuid[])", [aged.map(row => row.id)]);
    assert.deepEqual(new Set(kept.rows.map(row => row.id)), new Set(aged.filter(row => row !== expired).map(row => row.id)));
  });

});

test("PG16 Apify slot accounting, authorized capacity retries, and read-only recovery", async (t) => {
  const previous = process.env.KAIX_MAX_CONCURRENT_JOBS;
  process.env.KAIX_MAX_CONCURRENT_JOBS = "2";
  t.after(() => {
    if (previous === undefined) delete process.env.KAIX_MAX_CONCURRENT_JOBS;
    else process.env.KAIX_MAX_CONCURRENT_JOBS = previous;
  });
  const db = await testDatabase();
  await bootstrapOwner(db.pool, "fixture-password-123", "owner@example.test");
  await db.pool.query(`UPDATE source_provider_budget SET enabled=true, daily_requests=40, monthly_requests=40,
    daily_resources=2000, monthly_resources=2000, minimum_interval_ms=0 WHERE provider IN ('kaix','feed')`);

  const starts: string[] = [];
  const polls: string[] = [];
  let startFailure: (() => Response) | undefined;
  let terminalStatus = "SUCCEEDED";
  let failReads = false;
  let holdStart: Promise<void> | undefined;
  let onStart: (() => void) | undefined;
  let datasetRows: unknown[] | undefined;
  const offsets: number[] = [];
  const receipt = (id: string, status: string) => Response.json({ data: { id, status, defaultDatasetId: "fixtureDataset" } });
  const kaix = new KaixContentConnector({ networkEnabled: true, apiToken: "synthetic-token" }, async (input, init) => {
    if (init?.method === "POST") {
      starts.push(JSON.parse(String(init.body)).keyword);
      onStart?.();
      if (holdStart) await holdStart;
      return startFailure?.() ?? receipt(`run${starts.length}`, "RUNNING");
    }
    const path = new URL(String(input)).pathname;
    if (path.startsWith("/v2/actor-runs/")) {
      const id = path.split("/").at(-1)!;
      polls.push(id);
      return receipt(id, terminalStatus);
    }
    if (failReads) return new Response(null, { status: 502 });
    const url = new URL(String(input));
    const offset = Number(url.searchParams.get("offset") ?? 0);
    offsets.push(offset);
    return Response.json(datasetRows?.slice(offset, offset + Number(url.searchParams.get("limit"))) ?? []);
  });
  const feedUrl = "https://pool.example.test/rss";
  let feedChecks = 0;
  const feed = webSource("feed", { SOURCE_NETWORK_ENABLED: "true", FEED_ALLOWED_URLS: feedUrl }, async () => {
    feedChecks++;
    return { status: 200, body: `<rss version="2.0"><channel><title>Pool feed</title>
      <item><title>Independent feed</title><link>https://pool.example.test/item</link>
      <pubDate>${new Date(Date.now() - 60_000).toUTCString()}</pubDate></item></channel></rss>` };
  });
  const providers = [kaix, feed];
  const app = await buildApp({ pool: db.pool, sessionSecret: "pool-fixture-".repeat(3), origin, secureCookies: false, providers });
  t.after(() => app.close());
  t.after(db.close);
  const login = await app.inject({ method: "POST", url: "/v1/auth/login", headers: { origin },
    payload: { email: "owner@example.test", password: "fixture-password-123" } });
  assert.equal(login.statusCode, 200, login.body);
  const headers = { cookie: login.headers["set-cookie"]!.toString().split(";")[0], origin };
  const createSource = async (label: string, { scheduled = false, isFeed = false } = {}) => {
    const response = await app.inject({ method: "POST", url: "/v1/sources", headers, payload: {
      label, deliveryMode: "pull",
      ...(isFeed ? { platform: "web", primaryProvider: "feed", contentKind: "article", target: { type: "feed", url: feedUrl } }
        : { platform: "reddit", primaryProvider: "kaix", contentKind: "post", target: { type: "search", query: label } }),
      ...(scheduled ? { schedule: { enabled: true, cadenceSeconds: 3600, pageSize: 5 } } : {}),
    } });
    assert.equal(response.statusCode, 200, response.body);
    return response.json().source.id as string;
  };
  const enqueue = async (sourceId: string, limit = 5) => {
    const result = await app.inject({ method: "POST", url: `/v1/sources/${sourceId}/collect`,
      headers: { ...headers, "idempotency-key": randomUUID() }, payload: {
        from: new Date(Date.now() - 3_600_000).toISOString(), to: new Date().toISOString(), limit,
      } });
    assert.equal(result.statusCode, 200, result.body);
    return result.json().jobId as string;
  };
  const job = async (id: string) => (await db.pool.query(`SELECT j.*,cs.automatic_collection_blocked,
    EXTRACT(EPOCH FROM next_run_at - NOW())::float8 AS wait_seconds
    FROM source_collection_job j JOIN collection_source cs ON cs.id=j.collection_source_id WHERE j.id=$1`, [id])).rows[0];
  const wake = (id: string) => db.pool.query("UPDATE source_collection_job SET next_run_at=NOW() WHERE id=$1", [id]);
  const tick = () => workOnce(db.pool, providers, undefined, undefined, { authorizeScheduledSourceDispatch });

  await t.test("three Kaix jobs and a feed compete; overdue remote runs occupy the shared pool until GET reconciliation", async () => {
    const kaixIds: string[] = [];
    for (let i = 0; i < 3; i++) kaixIds.push(await enqueue(await createSource(`Slot ${i}`)));
    const feedId = await enqueue(await createSource("Independent feed", { isFeed: true }));
    // Only poll a paid run when the test explicitly wakes it, even on a slow worker.
    const deferPolls = () => db.pool.query(`UPDATE source_collection_job SET next_run_at=NOW()+interval '1 day'
      WHERE id=ANY($1::uuid[]) AND provider_run_id IS NOT NULL AND status='queued'`, [kaixIds]);
    await Promise.all(Array.from({ length: 4 }, tick));
    // Concurrent transactions can defer briefly when a peer's reservation is newer than their start time.
    for (let attempt = 0; attempt < 20 && (starts.length < 2 || !feedChecks); attempt++) {
      await deferPolls();
      await new Promise(resolve => setTimeout(resolve, 50));
      await tick();
    }
    assert.equal(starts.length, 2);
    assert.deepEqual(polls, []);
    assert.equal(feedChecks, 1);
    assert.equal((await job(feedId)).status, "succeeded");
    const jobs = await Promise.all(kaixIds.map(job));
    const occupied = jobs.filter((row) => row.provider_run_id);
    const waiting = jobs.find((row) => !row.provider_run_id);
    assert.equal(occupied.length, 2);
    assert.equal(waiting.status, "queued");
    assert.equal(waiting.request_count, 0);
    const [expired, peer] = occupied;
    await db.pool.query(`UPDATE source_collection_job SET status='running',lease_token=$2,
      lease_until=NOW()-interval '1 second', next_run_at=NOW()+interval '1 day' WHERE id=$1`, [expired.id, randomUUID()]);
    // An already-paid peer from the other actor consumes a slot in the same account.
    await db.pool.query("UPDATE source_collection_job SET provider='red_crawler',next_run_at=NOW()+interval '1 day' WHERE id=$1", [peer.id]);
    await wake(waiting.id);
    assert.equal(await tick(), false);
    assert.equal(starts.length, 2);
    await db.pool.query("UPDATE collection_source SET state='paused' WHERE id=$1", [expired.collection_source_id]);
    await wake(expired.id);
    assert.equal(await tick(), true);
    assert.deepEqual(polls, [expired.provider_run_id]);
    assert.equal((await job(expired.id)).provider_state.phase, "reading");
    assert.equal(starts.length, 2, "paused source only reconciles its existing run");
    await deferPolls();
    assert.equal(await tick(), true);
    assert.equal(starts.length, 3, "a confirmed terminal run releases its remote slot before recovery");
    await deferPolls();
    await wake(expired.id);
    assert.equal(await tick(), true);
    assert.equal((await job(expired.id)).status, "succeeded");
    await db.pool.query("UPDATE source_collection_job SET provider='kaix' WHERE id=$1", [peer.id]);
    for (const id of [peer.id, waiting.id]) {
      await wake(id);
      assert.equal(await tick(), true);
      assert.equal((await job(id)).provider_state.phase, "reading");
      await wake(id);
      assert.equal(await tick(), true);
      assert.equal((await job(id)).status, "succeeded");
    }
  });

  await t.test("scheduled capacity 402 backs off, charges the monitor once, and stops after six POSTs", async () => {
    const sourceId = await createSource("Scheduled capacity", { scheduled: true });
    const monitorId = randomUUID();
    await db.pool.query(`INSERT INTO intel_monitor(id,owner_user_id,automatic_authorized,kind,name,next_due_at)
      SELECT $1,id,true,'keyword','Capacity fixture',NOW()-interval '1 minute' FROM app_user WHERE email='owner@example.test'`, [monitorId]);
    await db.pool.query(`INSERT INTO intel_monitor_source(monitor_id,collection_source_id,authorization_scope)
    SELECT $1,id,jsonb_build_object('target',target,'provider',primary_provider) FROM collection_source WHERE id=$2`, [monitorId, sourceId]);
    assert.equal((await scheduleDueSourcesOnce(db.pool, [kaix])).enqueuedCount, 1);
    const { rows: [{ id }] } = await db.pool.query("SELECT id FROM source_collection_job WHERE collection_source_id=$1", [sourceId]);
    startFailure = () => Response.json({ error: { type: "actor-memory-limit-exceeded" } }, { status: 402 });
    const before = starts.length;
    for (let attempt = 1; attempt <= 6; attempt++) {
      assert.equal(await tick(), true);
      const row = await job(id);
      assert.equal(row.request_count, attempt);
      assert.equal(row.page_request_attempts, attempt);
      assert.equal(row.automatic_collection_blocked, false);
      assert.equal(row.status, attempt < 6 ? "retrying" : "failed");
      if (attempt < 6) {
        assert.deepEqual(row.provider_state, { monitorAuthorized: true });
        const base = Math.min(175, 25 * 2 ** (attempt - 1));
        assert.ok(row.wait_seconds > base - 5 && row.wait_seconds <= base + 5, `unexpected backoff: ${row.wait_seconds}`);
        await wake(id);
      }
    }
    assert.equal(await tick(), false);
    assert.equal(starts.length - before, 6);
    const { rows: [monitor] } = await db.pool.query(`SELECT u.requests,m.next_due_at>NOW() AS advanced
      FROM intel_monitor m JOIN intel_monitor_usage u ON u.monitor_id=m.id WHERE m.id=$1`, [monitorId]);
    assert.deepEqual(monitor, { requests: 1, advanced: true });
  });

  await t.test("ordinary 402 and gateway failures never replay, and a broken 402 opens the source circuit", async () => {
    for (const [label, expected, response] of [
      ["Billing 402", "failed", () => Response.json({ error: { type: "monthly-usage-exceeded" } }, { status: 402 })],
      ["Opaque 402", "unknown", () => Response.json({}, { status: 402 })],
      ["Gateway 502", "unknown", () => new Response(null, { status: 502 })],
      ["Broken 402", "unknown", () => new Response(new ReadableStream({ start(controller) { controller.error(Error("fixture")); } }), { status: 402 })],
    ] as const) {
      const id = await enqueue(await createSource(label));
      startFailure = response;
      const before = starts.length;
      assert.equal(await tick(), true);
      const row = await job(id);
      assert.equal(row.status, "failed");
      assert.equal(row.provider_state.phase, expected);
      assert.equal(row.automatic_collection_blocked, expected === "unknown");
      assert.equal(await tick(), false);
      assert.equal(starts.length - before, 1);
      if (label === 'Billing 402') {
        const budgets=await db.pool.query("SELECT enabled FROM source_provider_budget WHERE provider IN ('kaix','red_crawler')");
        assert.deepEqual(budgets.rows.map(r=>r.enabled),[false,false]);
        // Operator confirms billing was restored before the next independent scenario.
        await db.pool.query("UPDATE source_provider_budget SET enabled=true WHERE provider IN ('kaix','red_crawler')");
      }
      if (expected === "unknown") {
        const resolved = await app.inject({ method: "POST", url: `/v1/source-jobs/${id}/reconcile`,
          headers, payload: { confirmedRemoteTerminal: true } });
        assert.equal(resolved.statusCode, 200, resolved.body);
        const again = await app.inject({ method: "POST", url: `/v1/source-jobs/${id}/retry`, headers, payload: {} });
        assert.equal(again.statusCode, 409, "a reconciled receipt cannot be reused for a new paid run");
      }
    }
  });

  await t.test("unknown starts retain capacity until an administrator reconciles the original run", async () => {
    process.env.KAIX_MAX_CONCURRENT_JOBS = "1";
    startFailure = () => new Response(null, { status: 502 });
    const sourceId = await createSource("Reconcile unknown");
    const id = await enqueue(sourceId);
    const before = starts.length;
    assert.equal(await tick(), true);
    assert.equal((await job(id)).provider_state.phase, "unknown");
    const retry = await app.inject({ method: "POST", url: `/v1/source-jobs/${id}/retry`,
      headers, payload: { acknowledgePotentialCharge: true } });
    assert.equal(retry.statusCode, 409);
    const unblock = await app.inject({ method: "POST", url: `/v1/sources/${sourceId}/unblock`,
      headers, payload: { acknowledgePotentialCharge: true } });
    assert.equal(unblock.statusCode, 409);
    const fresh = await enqueue(await createSource("Waiting for reconciliation"));
    assert.equal(await tick(), false);
    assert.equal(starts.length, before + 1);
    const invalid = await app.inject({ method: "POST", url: `/v1/source-jobs/${id}/reconcile`,
      headers, payload: { runId: "recoveredRun" } });
    assert.equal(invalid.statusCode, 400);
    const recovered = await app.inject({ method: "POST", url: `/v1/source-jobs/${id}/reconcile`,
      headers, payload: { runId: "recoveredRun", verifiedRunBelongsToJob: true } });
    assert.equal(recovered.statusCode, 200, recovered.body);
    assert.equal((await job(id)).automatic_collection_blocked, true);
    assert.equal(await tick(), true);
    assert.equal((await job(id)).provider_state.phase, "reading");
    assert.equal(starts.length, before + 1, "reconciliation only polls the original run");
    startFailure = undefined;
    assert.equal(await tick(), true);
    assert.equal(starts.length, before + 2);
    await wake(id);
    assert.equal(await tick(), true);
    assert.equal((await job(id)).status, "succeeded");
    await wake(fresh);
    assert.equal(await tick(), true);
    await wake(fresh);
    assert.equal(await tick(), true);
    process.env.KAIX_MAX_CONCURRENT_JOBS = "2";
  });

  await t.test("cancellation and lease expiry cannot settle a paused paid dispatch", async () => {
    const id = await enqueue(await createSource("Paused before provider"));
    const original = kaix.collectPage;
    let release!: () => void;
    let entered!: () => void;
    const paused = new Promise<void>(resolve => { release = resolve; });
    const ready = new Promise<void>(resolve => { entered = resolve; });
    kaix.collectPage = async (request) => original.call(kaix, {
      ...request,
      execution: request.execution && {
        ...request.execution,
        saveState: async (state) => {
          await request.execution!.saveState(state);
          entered();
          await paused;
        },
      },
    });
    startFailure = () => new Response(null, { status: 502 });
    const before = starts.length;
    const work = tick();
    try {
      const enteredDispatch = await Promise.race([ready.then(() => true), work.then(() => false)]);
      assert.equal(enteredDispatch, true, "worker finished without entering the paused dispatch");
      assert.equal((await job(id)).provider_state.phase, "starting");
      assert.equal((await app.inject({ method: "POST", url: `/v1/source-jobs/${id}/cancel`, headers, payload: {} })).statusCode, 200);
      await db.pool.query("UPDATE source_collection_job SET lease_until=now()-interval '1 day' WHERE id=$1", [id]);
      const response = await app.inject({ method: "POST", url: `/v1/source-jobs/${id}/reconcile`, headers,
        payload: { confirmedRemoteRunAbsent: true } });
      assert.equal(response.statusCode, 409);
      assert.equal(starts.length, before);
    } finally {
      release();
      await work;
      kaix.collectPage = original;
      startFailure = undefined;
    }
    assert.equal(starts.length, before + 1, "a suspended connector can issue its POST after cancellation");
    assert.equal((await job(id)).provider_state.dispatchSettled, true);
    const resolved = await app.inject({ method: "POST", url: `/v1/source-jobs/${id}/reconcile`, headers,
      payload: { confirmedRemoteRunAbsent: true } });
    assert.equal(resolved.statusCode, 200, resolved.body);
  });

  await t.test("expired running unknown receipt on blocked paused source retains existing reconciliation", async () => {
    const sourceId = await createSource("Expired paused unknown");
    const id = await enqueue(sourceId);
    await db.pool.query("UPDATE collection_source SET state='paused',automatic_collection_blocked=true WHERE id=$1", [sourceId]);
    await db.pool.query(`UPDATE source_collection_job SET status='running',lease_token=$2,
      lease_until=now()-interval '1 minute',provider_state='{"phase":"unknown"}' WHERE id=$1`, [id, randomUUID()]);
    assert.equal(await tick(), false);
    const response = await app.inject({ method: "POST", url: `/v1/source-jobs/${id}/reconcile`, headers,
      payload: { confirmedRemoteTerminal: true } });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal((await job(id)).provider_state.resolution, "remote_terminal_confirmed");
  });

  await t.test("explicit absent and known terminal receipts resolve without replay or receipt loss", async () => {
    const absentId = await enqueue(await createSource("Absent receipt"));
    const knownId = await enqueue(await createSource("Known terminal receipt"));
    const reconcile = (id: string, payload: object, requestHeaders = headers) => app.inject({
      method: "POST", url: `/v1/source-jobs/${id}/reconcile`, headers: requestHeaders, payload,
    });
    const before = starts.length;
    const receipt = { phase: "unknown", dispatchSettled: true, executionSpec: { inputHash: "fixture" }, completedRuns: [{ runId: "earlier" }] };
    await db.pool.query("UPDATE source_collection_job SET status='failed',provider_state=$2 WHERE id=$1", [absentId, receipt]);
    assert.equal((await reconcile(absentId, { confirmedRemoteRunAbsent: true }, { cookie: "", origin })).statusCode, 401);
    const machine = await app.inject({ method: "POST", url: "/v1/access/keys", headers,
      payload: { label: "Reconcile forbidden", scopes: ["read", "collect"], allowedSourceIds: [(await job(absentId)).collection_source_id], expiresInDays: 7 } });
    assert.equal(machine.statusCode, 200, machine.body);
    const machineResponse = await app.inject({ method: "POST", url: `/v1/source-jobs/${absentId}/reconcile`,
      headers: { authorization: `Bearer ${machine.json().token}` }, payload: { confirmedRemoteRunAbsent: true } });
    assert.equal(machineResponse.statusCode, 403);
    assert.equal((await reconcile(absentId, { confirmedRemoteRunAbsent: true, confirmedRemoteTerminal: true })).statusCode, 400);
    await db.pool.query("UPDATE source_collection_job SET lease_until=now()+interval '1 minute' WHERE id=$1", [absentId]);
    assert.equal((await reconcile(absentId, { confirmedRemoteRunAbsent: true })).statusCode, 409);
    await db.pool.query("UPDATE source_collection_job SET lease_until=NULL,status='failed',provider_state=provider_state-'dispatchSettled' WHERE id=$1", [absentId]);
    assert.equal((await reconcile(absentId, { confirmedRemoteRunAbsent: true })).statusCode, 409, "legacy receipts do not prove dispatch settled");
    await db.pool.query("UPDATE source_collection_job SET provider_state=$2 WHERE id=$1", [absentId, receipt]);
    assert.equal((await reconcile(absentId, { confirmedRemoteRunAbsent: true })).statusCode, 200);
    let row = await job(absentId);
    assert.equal(row.provider_state.resolution, "remote_run_absent_confirmed");
    assert.deepEqual(row.provider_state.completedRuns, receipt.completedRuns);
    assert.deepEqual(row.provider_state.executionSpec, receipt.executionSpec);
    assert.equal((await reconcile(absentId, { confirmedRemoteRunAbsent: true })).statusCode, 409);
    assert.equal((await app.inject({ method: "POST", url: `/v1/source-jobs/${absentId}/retry`, headers, payload: {} })).statusCode, 409);

    const knownReceipt = { phase: "running", runId: "knownRun", datasetId: "knownDataset", completedRuns: receipt.completedRuns };
    await db.pool.query("UPDATE source_collection_job SET status='cancelled',provider_run_id='knownRun',provider_state=$2 WHERE id=$1", [knownId, knownReceipt]);
    assert.equal((await reconcile(knownId, { confirmedRemoteRunAbsent: true })).statusCode, 409);
    assert.equal((await reconcile(knownId, { runId: "replacement", verifiedRunBelongsToJob: true })).statusCode, 409);
    await db.pool.query("UPDATE source_collection_job SET provider_state=jsonb_set(provider_state,'{phase}', '\"reading\"') WHERE id=$1", [knownId]);
    assert.equal((await reconcile(knownId, { confirmedRemoteTerminal: true })).statusCode, 409);
    await db.pool.query("UPDATE source_collection_job SET provider_state=$2,status='queued' WHERE id=$1", [knownId, knownReceipt]);
    assert.equal((await reconcile(knownId, { confirmedRemoteTerminal: true })).statusCode, 409);
    await db.pool.query("UPDATE source_collection_job SET status='cancelled' WHERE id=$1", [knownId]);
    assert.equal((await reconcile(knownId, { confirmedRemoteTerminal: true })).statusCode, 200);
    row = await job(knownId);
    assert.equal(row.status, "cancelled");
    assert.equal(row.provider_run_id, "knownRun");
    assert.equal(row.provider_state.runId, "knownRun");
    assert.equal(row.provider_state.datasetId, "knownDataset");
    assert.deepEqual(row.provider_state.completedRuns, receipt.completedRuns);
    assert.equal(row.provider_state.resolution, "remote_terminal_confirmed");
    assert.equal((await reconcile(knownId, { confirmedRemoteTerminal: true })).statusCode, 409);
    assert.equal((await app.inject({ method: "POST", url: `/v1/source-jobs/${knownId}/retry`, headers, payload: {} })).statusCode, 409);
    assert.equal(await tick(), false);
    assert.equal(starts.length, before);
    const audits = await db.pool.query("SELECT action,resource_id FROM app_audit_log WHERE resource_id=ANY($1::text[]) AND action LIKE 'collection.reconcile_%' ORDER BY action", [[absentId, knownId]]);
    assert.deepEqual(audits.rows, [
      { action: "collection.reconcile_absent", resource_id: absentId },
      { action: "collection.reconcile_terminal", resource_id: knownId },
    ]);

    process.env.KAIX_MAX_CONCURRENT_JOBS = "1";
    const failedId = await enqueue(await createSource("Failed terminal slot"));
    await db.pool.query("UPDATE source_collection_job SET status='failed',provider_run_id='failedRun',provider_state=$2 WHERE id=$1",
      [failedId, { ...knownReceipt, runId: "failedRun" }]);
    const waitingId = await enqueue(await createSource("Waiting for terminal slot"));
    assert.equal(await tick(), false);
    assert.equal((await reconcile(failedId, { confirmedRemoteTerminal: true })).statusCode, 200);
    assert.equal((await job(failedId)).status, "failed");
    assert.equal(await tick(), true);
    assert.equal(starts.length, before + 1, "only the separately authorized waiting job starts");
    await wake(waitingId);
    assert.equal(await tick(), true);
    await wake(waitingId);
    assert.equal(await tick(), true);
    process.env.KAIX_MAX_CONCURRENT_JOBS = "2";
  });

  await t.test("raw offsets and content memberships commit together and resume the same paid run", async () => {
    startFailure = undefined;
    datasetRows = Array.from({ length: 501 }, (_, i) => ({
      type: "post", id: `item${i}`, fullName: `t3_item${i}`, subreddit: "fixture",
      title: `Item ${i}`, createdUtc: Math.floor(Date.now() / 1000) - 60,
    }));
    const id = await enqueue(await createSource("Chunked fixture"), 501);
    await db.pool.query("UPDATE source_collection_job SET request_json=request_json||$2::jsonb WHERE id=$1", [id,
      JSON.stringify({ projectId: randomUUID() })]);
    const before = starts.length;
    const initialOffsetCount = offsets.length;
    assert.equal(await tick(), true);
    await wake(id);
    assert.equal(await tick(), true);
    assert.equal((await job(id)).provider_state.phase, "reading");
    await wake(id);
    const failingHook = { onProjectBatchCommitted: async () => { throw new Error("fixture rollback"); } };
    assert.equal(await workOnce(db.pool, providers, undefined, undefined, failingHook), true);
    let row = await job(id);
    assert.equal(row.status, "failed");
    assert.equal(row.provider_state.phase, "reading");
    assert.equal(row.provider_state.datasetOffset ?? 0, 0);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM collection_batch WHERE job_id=$1", [id])).rows[0].n, 0);
    await db.pool.query("UPDATE source_collection_job SET status='queued',next_run_at=now() WHERE id=$1", [id]);
    const hooks = { onProjectBatchCommitted: async () => {} };
    assert.equal(await workOnce(db.pool, providers, undefined, undefined, hooks), true);
    row = await job(id);
    assert.equal(row.status, "queued");
    assert.equal(row.provider_state.datasetOffset, 500);
    assert.equal(row.provider_state.datasetChunksCommitted, 1);
    assert.equal(row.pages_committed, 0);
    assert.equal(row.records_processed, 500);
    assert.equal(await workOnce(db.pool, providers, undefined, undefined, hooks), true);
    row = await job(id);
    assert.equal(row.status, "succeeded");
    assert.equal(row.provider_state.datasetOffset, 501);
    assert.equal(row.provider_state.datasetChunksCommitted, 2);
    assert.equal(row.pages_committed, 1);
    assert.equal(row.records_processed, 501);
    assert.equal(row.request_count, 1);
    assert.equal(starts.length - before, 1);
    assert.deepEqual(offsets.slice(initialOffsetCount), [0, 0, 500]);
    const batch = await db.pool.query(`SELECT b.item_count,cs.health->>'lastFetchedCount' AS fetched
      FROM collection_batch b JOIN collection_source cs ON cs.id=b.collection_source_id WHERE b.job_id=$1`, [id]);
    assert.equal(batch.rows[0].item_count, 501);
    assert.equal(batch.rows[0].fetched, "501");
    datasetRows = undefined;
  });

  await t.test("failed remote runs retain recovered partial content without reporting success", async () => {
    terminalStatus = "FAILED";
    datasetRows = [{ type: "post", id: "partial1", fullName: "t3_partial1", subreddit: "fixture",
      title: "Partial result", createdUtc: Math.floor(Date.now() / 1000) - 60 }];
    const sourceId = await createSource("Partial remote failure");
    const id = await enqueue(sourceId);
    const before = starts.length;
    assert.equal(await tick(), true);
    await wake(id);
    assert.equal(await tick(), true);
    assert.equal((await job(id)).provider_state.remoteStatus, "FAILED");
    await wake(id);
    assert.equal(await tick(), true);
    const row = await job(id);
    assert.equal(row.status, "failed");
    assert.equal(row.provider_state.phase, "committed");
    assert.equal(row.provider_state.remoteStatus, "FAILED");
    assert.match(row.error, /partial dataset recovered/);
    assert.equal(row.coverage, "partial");
    assert.equal(row.exhausted, false);
    assert.equal(row.records_processed, 1);
    assert.equal(starts.length, before + 1);
    const retry = await app.inject({ method: "POST", url: `/v1/source-jobs/${id}/retry`, headers, payload: {} });
    assert.equal(retry.statusCode, 409, "a completed paid receipt cannot be reused for a new POST");
    const result = await db.pool.query(`SELECT b.item_count,cs.health->>'lastStatus' AS health
      FROM collection_batch b JOIN collection_source cs ON cs.id=b.collection_source_id WHERE b.job_id=$1`, [id]);
    assert.deepEqual(result.rows[0], { item_count: 1, health: "failed" });
    terminalStatus = "SUCCEEDED";
    datasetRows = undefined;
  });

  await t.test("local recovery is separately bounded and backlog stops new starts", async () => {
    process.env.KAIX_MAX_CONCURRENT_JOBS = "1";
    const active = await enqueue(await createSource("Active recovery"));
    const queued = await enqueue(await createSource("Waiting recovery"));
    const fresh = await enqueue(await createSource("Backpressure start"));
    await db.pool.query(`UPDATE source_collection_job SET status='running',lease_token=$2,
      lease_until=now()+interval '2 minutes',next_run_at=now()+interval '1 day',
      provider_state='{"phase":"reading","runId":"activeRun","datasetId":"fixtureDataset"}' WHERE id=$1`, [active, randomUUID()]);
    await db.pool.query(`UPDATE source_collection_job SET provider_state=
      '{"phase":"reading","runId":"queuedRun","datasetId":"fixtureDataset"}' WHERE id=$1`, [queued]);
    const before = starts.length;
    assert.equal(await tick(), false, "a full read slot and recovery backlog prevent both claims");
    assert.equal(starts.length, before);
    await db.pool.query(`UPDATE source_collection_job SET status='succeeded',lease_token=NULL,lease_until=NULL,
      provider_state='{"phase":"committed"}' WHERE id=$1`, [active]);
    assert.equal(await tick(), true);
    assert.equal((await job(queued)).status, "succeeded");
    assert.equal(await tick(), true);
    assert.equal(starts.length, before + 1);
    await wake(fresh);
    assert.equal(await tick(), true);
    await wake(fresh);
    assert.equal(await tick(), true);
    assert.equal((await job(fresh)).status, "succeeded");
    process.env.KAIX_MAX_CONCURRENT_JOBS = "2";
  });

  await t.test("cancelling locally does not release an unconfirmed remote run slot", async () => {
    process.env.KAIX_MAX_CONCURRENT_JOBS = "1";
    const cancelled = await enqueue(await createSource("Cancelled remote"));
    assert.equal(await tick(), true);
    const cancel = await app.inject({ method: "POST", url: `/v1/source-jobs/${cancelled}/cancel`, headers, payload: {} });
    assert.equal(cancel.statusCode, 200, cancel.body);
    const fresh = await enqueue(await createSource("After cancellation"));
    const before = starts.length;
    assert.equal(await tick(), false);
    assert.equal(starts.length, before);
    const resume = await app.inject({ method: "POST", url: `/v1/source-jobs/${cancelled}/continue`, headers, payload: {} });
    assert.equal(resume.statusCode, 200, resume.body);
    assert.equal(await tick(), true);
    assert.equal((await job(cancelled)).provider_state.phase, "reading");
    assert.equal(await tick(), true);
    assert.equal(starts.length, before + 1);
    await wake(cancelled);
    assert.equal(await tick(), true);
    await wake(fresh);
    assert.equal(await tick(), true);
    await wake(fresh);
    assert.equal(await tick(), true);
    process.env.KAIX_MAX_CONCURRENT_JOBS = "2";
  });

  await t.test("disabling the provider budget stops starts but not known-run recovery", async () => {
    const id = await enqueue(await createSource("Budget disabled after start"));
    const before = starts.length;
    assert.equal(await tick(), true);
    await db.pool.query("UPDATE source_provider_budget SET enabled=false WHERE provider='kaix'");
    await wake(id);
    assert.equal(await tick(), true);
    await wake(id);
    assert.equal(await tick(), true);
    assert.equal((await job(id)).status, "succeeded");
    assert.equal(starts.length, before + 1);
    await db.pool.query("UPDATE source_provider_budget SET enabled=true WHERE provider='kaix'");
  });

  await t.test("a missing adapter cannot erase an unresolved paid start", async () => {
    const id = await enqueue(await createSource("Missing adapter"));
    await db.pool.query(`UPDATE source_collection_job SET status='running',lease_until=now()-interval '1 second',
      provider_state='{"phase":"starting"}',request_count=1 WHERE id=$1`, [id]);
    assert.equal(await workOnce(db.pool, []), true);
    const row = await job(id);
    assert.equal(row.status, "failed");
    assert.equal(row.provider_state.phase, "unknown");
    assert.equal(row.automatic_collection_blocked, true);
    const resolved = await app.inject({ method: "POST", url: `/v1/source-jobs/${id}/reconcile`,
      headers, payload: { confirmedRemoteTerminal: true } });
    assert.equal(resolved.statusCode, 200, resolved.body);
  });

  await t.test("an expired lease cannot persist a late paid receipt or replay the start", async () => {
    const id = await enqueue(await createSource("Expired start lease"));
    let release!: () => void;
    holdStart = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { onStart = resolve; });
    const before = starts.length;
    const work = tick();
    try {
      const entered = await Promise.race([started.then(() => true), work.then(() => false)]);
      assert.equal(entered, true, "worker finished without starting the simulated run");
      await db.pool.query("UPDATE source_collection_job SET lease_until=now()-interval '1 second' WHERE id=$1", [id]);
    } finally {
      release();
      holdStart = undefined;
      onStart = undefined;
      await work;
    }
    let row = await job(id);
    assert.equal(row.provider_state.phase, "starting");
    assert.equal(row.provider_run_id, null);
    assert.equal(await tick(), true);
    row = await job(id);
    assert.equal(row.status, "failed");
    assert.equal(row.provider_state.phase, "unknown");
    assert.equal(starts.length, before + 1);
    const resolved = await app.inject({ method: "POST", url: `/v1/source-jobs/${id}/reconcile`,
      headers, payload: { confirmedRemoteTerminal: true } });
    assert.equal(resolved.statusCode, 200, resolved.body);
  });

  await t.test("read retries survive state saves and terminate while retaining the paid run ID", async () => {
    startFailure = undefined;
    failReads = true;
    const id = await enqueue(await createSource("Bounded GET retries"));
    const before = starts.length;
    assert.equal(await tick(), true);
    const runId = (await job(id)).provider_run_id;
    assert.ok(runId);
    await wake(id);
    assert.equal(await tick(), true);
    assert.equal((await job(id)).provider_state.phase, "reading");
    for (let retry = 1; retry <= 13; retry++) {
      await wake(id);
      assert.equal(await tick(), true);
      const row = await job(id);
      assert.equal(row.status, retry <= 12 ? "retrying" : "failed");
      assert.equal(row.provider_state.phase, "reading");
      assert.equal(row.provider_state.runId, runId);
      assert.equal(row.provider_state.datasetId, "fixtureDataset");
      assert.equal(row.provider_state.readRetries, Math.min(retry, 12));
      assert.equal(row.provider_state.executionSpec.actor, "kaix~reddit-scraper");
      assert.match(row.provider_state.executionSpec.inputHash, /^[a-f0-9]{64}$/);
      assert.equal(row.provider_run_id, runId);
    }
    assert.equal(await tick(), false);
    assert.equal(starts.length - before, 1);
  });
});

test("PG16 auto-settles Kaix usageTotalUsd and X fixed receipts, retries X 503 pre-start, reconciles X unknown, and gates batch_only schedules", async (t) => {
  const db = await testDatabase();
  await bootstrapOwner(db.pool, "fixture-password-123", "owner@auto-settle.test");
  await db.pool.query(`
    UPDATE source_provider_budget SET enabled=true, daily_requests=100, monthly_requests=1000, minimum_interval_ms=0 WHERE provider IN ('kaix','twitterapis');
    UPDATE source_billing_price SET fixed_upper=1.25, platform_overhead_upper=0.25, batch_only=true WHERE provider='kaix';
    UPDATE source_billing_price SET fixed_upper=0.0008, resource_upper=0, batch_only=false WHERE provider='twitterapis';
  `);

  const kaix = new KaixContentConnector({ networkEnabled: true, apiToken: "synthetic-token" }, async (_url, init) => {
    if (init?.method === "POST") {
      return Response.json({ data: { id: "autoRun1", defaultDatasetId: "autoDs1", status: "SUCCEEDED", usageTotalUsd: 0.0725 } });
    }
    return Response.json([{ type: "post", id: "settled1", subreddit: "space", createdUtc: Date.now() / 1000 - 300, title: "Settled post", numComments: 0 }]);
  });

  let xCall = 0;
  let forceAmbiguous500 = false;
  const x = twitterApis({ SOURCE_NETWORK_ENABLED: "true", TWITTERAPIS_API_KEY: "fixture" }, async () => {
    xCall++;
    if (forceAmbiguous500) return new Response("upstream crash", { status: 500 });
    if (xCall === 1) return new Response("gateway unavailable", { status: 503, headers: { "retry-after": "1" } });
    return Response.json({
      tweets: [{ id: "1900000000000000123", text: "resilient x post", created_at: new Date(Date.now() - 300_000).toISOString(), author: { username: "alice" } }],
      has_more: false,
    });
  });

  const providers = [kaix, x];
  const app = await buildApp({ pool: db.pool, sessionSecret: "auto-settle-secret-".repeat(3), origin, secureCookies: false, providers });
  t.after(() => app.close());
  t.after(db.close);

  const login = await app.inject({ method: "POST", url: "/v1/auth/login", headers: { origin }, payload: { email: "owner@auto-settle.test", password: "fixture-password-123" } });
  const headers = { origin, cookie: login.headers["set-cookie"]!.toString().split(";")[0] };
  const ownerId = (await db.pool.query<{ id: string }>("SELECT id FROM app_user WHERE email='owner@auto-settle.test'")).rows[0]!.id;

  // 1. Schedule gate: batch_only Kaix monitor without schedule_purchase_batch_id records 1 diagnostic cancel then stops spinning
  const kaixSrcRes = await app.inject({
    method: "POST", url: "/v1/sources", headers,
    payload: { platform: "reddit", primaryProvider: "kaix", deliveryMode: "pull", contentKind: "post", label: "r/space", target: { type: "community", community: "space" } },
  });
  assert.equal(kaixSrcRes.statusCode, 200, kaixSrcRes.body);
  const kaixSrc = kaixSrcRes.json().source;
  const monId = randomUUID();
  await db.pool.query(
    "INSERT INTO intel_monitor(id,owner_user_id,automatic_authorized,enabled,kind,name,next_due_at) VALUES ($1,$2,true,true,'community_bundle','Gated',now())",
    [monId, ownerId],
  );
  await db.pool.query(
    "INSERT INTO intel_monitor_source(monitor_id,collection_source_id,authorization_scope) VALUES ($1,$2,jsonb_build_object('target',$3::jsonb,'provider','kaix'))",
    [monId, kaixSrc.id, JSON.stringify(kaixSrc.target)],
  );
  await db.pool.query(`UPDATE collection_source SET schedule='{"enabled":true,"maxPages":1}', next_due_at=now() WHERE id=$1`, [kaixSrc.id]);
  assert.equal((await scheduleDueSourcesOnce(db.pool, providers, [])).enqueuedCount, 1);
  assert.equal(await workOnce(db.pool, providers, undefined, undefined, { automaticCollectionEnabled: true, automaticSourceIds: [], authorizeScheduledSourceDispatch }), true);
  await db.pool.query("UPDATE collection_source SET next_due_at=now() WHERE id=$1", [kaixSrc.id]);
  assert.equal((await scheduleDueSourcesOnce(db.pool, providers, [])).enqueuedCount, 0, "batch_only monitor without purchase batch must not spin repeated cancelled jobs");

  // Authorize $5.00 batch -> now scheduleDueSourcesOnce enqueues and auto-settles $0.0725 instead of holding $1.25!
  await db.pool.query("INSERT INTO source_purchase_batch(id,provider,limit_usd) VALUES ($1,'kaix',5.00)", [monId]);
  await db.pool.query("UPDATE intel_monitor SET schedule_purchase_batch_id=$1, updated_at=now() WHERE id=$1", [monId]);
  assert.equal((await scheduleDueSourcesOnce(db.pool, providers, [])).enqueuedCount, 1);
  assert.equal(await workOnce(db.pool, providers, undefined, undefined, { automaticCollectionEnabled: true, automaticSourceIds: [], authorizeScheduledSourceDispatch }), true);
  await db.pool.query("UPDATE source_collection_job SET next_run_at=now() WHERE collection_source_id=$1", [kaixSrc.id]);
  assert.equal(await workOnce(db.pool, providers, undefined, undefined, { automaticCollectionEnabled: true, automaticSourceIds: [], authorizeScheduledSourceDispatch }), true);
  const kaixReceipt = (await db.pool.query("SELECT actual::text, settlement_reference FROM source_purchase_receipt WHERE provider='kaix'")).rows[0];
  assert.deepEqual(kaixReceipt, { actual: "0.072500", settlement_reference: "apify:run:autoRun1:usageTotalUsd" });
  const relay = { SOURCE_NETWORK_ENABLED: "true", APIFY_RELAY_ORIGIN: "http://relay:8080" };
  const readUsage = (id: string): typeof fetch => async (url, init) => {
    assert.equal(init?.method, "GET");
    assert.equal(String(url), "http://relay:8080/v2/actor-runs/autoRun1");
    return Response.json({ data: { id, status: "SUCCEEDED", usageTotalUsd: 1.3000007 } });
  };
  assert.equal(await refreshApifySettlements(db.pool, relay, readUsage("autoRun1")), 0);
  await db.pool.query("UPDATE source_collection_job SET finished_at=now()-interval '11 minutes' WHERE provider_run_id='autoRun1'");
  assert.equal(await refreshApifySettlements(db.pool, relay, readUsage("wrongRun")), 0);
  assert.equal(await refreshApifySettlements(db.pool, relay, readUsage("autoRun1")), 1);
  assert.equal(await refreshApifySettlements(db.pool, relay, async () => assert.fail("already checked")), 0);
  assert.equal((await db.pool.query("SELECT actual::text FROM source_purchase_receipt WHERE provider='kaix'")).rows[0].actual, "1.300001");

  // 2. X 503 pre-start gateway rejection settles 0, retries automatically, and HTTP 200 settles fixed tariff
  const xSrcRes = await app.inject({
    method: "POST", url: "/v1/sources", headers,
    payload: { platform: "x", primaryProvider: "twitterapis", deliveryMode: "pull", contentKind: "post", label: "X resilient", target: { type: "search", query: "resilient" } },
  });
  assert.equal(xSrcRes.statusCode, 200, xSrcRes.body);
  const xSrc = xSrcRes.json().source;
  const xCollect = await app.inject({
    method: "POST", url: `/v1/sources/${xSrc.id}/collect`,
    headers: { ...headers, "idempotency-key": randomUUID() },
    payload: { from: new Date(Date.now() - 3600_000).toISOString(), to: new Date().toISOString(), limit: 20 },
  });
  assert.equal(xCollect.statusCode, 200, xCollect.body);
  const xJobId = xCollect.json().jobId as string;
  assert.equal(await workOnce(db.pool, providers), true); // 503 -> retrying (not unknown!)
  const after503 = (await db.pool.query("SELECT status, provider_state FROM source_collection_job WHERE id=$1", [xJobId])).rows[0];
  assert.equal(after503.status, "retrying");
  await db.pool.query("UPDATE source_collection_job SET next_run_at=now() WHERE id=$1", [xJobId]);
  assert.equal(await workOnce(db.pool, providers), true); // 200 OK -> succeeded & receipt settled!
  const xReceipts = (await db.pool.query("SELECT actual::text, settlement_reference FROM source_purchase_receipt WHERE job_id=$1 ORDER BY settlement_reference", [xJobId])).rows;
  assert.deepEqual(xReceipts, [
    { actual: "0.000000", settlement_reference: "confirmed-prestart-rejection" },
    { actual: "0.000800", settlement_reference: "http-200-fixed-tariff" },
  ]);

  // 3. Ambiguous X 500 enters unknown (INV-003) and is reconcilable via /v1/source-jobs/:id/reconcile to unblock the source
  forceAmbiguous500 = true;
  const xAmb = await app.inject({
    method: "POST", url: `/v1/sources/${xSrc.id}/collect`,
    headers: { ...headers, "idempotency-key": randomUUID() },
    payload: { from: new Date(Date.now() - 7200_000).toISOString(), to: new Date().toISOString(), limit: 20 },
  });
  const xAmbId = xAmb.json().jobId as string;
  assert.equal(await workOnce(db.pool, providers), true);
  assert.equal((await db.pool.query("SELECT automatic_collection_blocked FROM collection_source WHERE id=$1", [xSrc.id])).rows[0].automatic_collection_blocked, true);
  const rec = await app.inject({
    method: "POST", url: `/v1/source-jobs/${xAmbId}/reconcile`, headers,
    payload: { confirmedRemoteRunAbsent: true },
  });
  assert.equal(rec.statusCode, 200, rec.body);
  assert.equal((await db.pool.query("SELECT automatic_collection_blocked FROM collection_source WHERE id=$1", [xSrc.id])).rows[0].automatic_collection_blocked, false);
});
