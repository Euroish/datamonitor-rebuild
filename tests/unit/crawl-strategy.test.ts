import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { parseRetryAfterSeconds, buildXTimeSlices, twitterApis, validateXCompiledQuery, X_MAX_QUERY_BYTES } from "../../src/connectors/x/twitterapis";
import { ContentProviderError } from "../../src/connectors/shared/content-provider.interface";
import { assertProviderReadyForJob, classifyJobFailure, retryDelaySeconds, readFeedWithDeadline } from "../../src/modules/collection/runner";
import { computePlanCoverageGuidance } from "../../src/modules/collection/config";
import { delayedScanEnd } from "../../src/modules/collection/schedule";
import { uncappedMonitor } from "../../src/modules/collection/purchase-budget";
import { KaixContentConnector } from "../../src/connectors/reddit/kaix-content.connector";
import type { CollectionSource, JsonValue } from "../../packages/contracts/src/source-content";

const now = "2026-11-25T00:00:00.000Z";

function xSource(): CollectionSource {
  return {
    id: randomUUID(),
    platform: "x",
    primaryProvider: "twitterapis",
    fallbackProvider: null,
    tier: "T2",
    ownerEntityId: null,
    sourceGroup: null,
    tags: [],
    locale: null,
    fetchPolicy: {},
    health: {},
    deliveryMode: "pull",
    label: "X: tiktok",
    target: { type: "search", query: "tiktok" },
    contentKind: "post",
    state: "active",
    createdAt: now,
    updatedAt: now,
    revision: 1,
    coverage: "partial",
  };
}

function kaixSource(target: CollectionSource["target"]): CollectionSource {
  return {
    id: randomUUID(),
    platform: "reddit",
    primaryProvider: "kaix",
    fallbackProvider: null,
    tier: "T2",
    ownerEntityId: null,
    sourceGroup: null,
    tags: [],
    locale: null,
    fetchPolicy: {},
    health: {},
    deliveryMode: "pull",
    label: "REDDIT: tiktok",
    target,
    contentKind: "post",
    state: "active",
    createdAt: now,
    updatedAt: now,
    revision: 1,
    coverage: "partial",
  };
}

test("buildXTimeSlices keeps <=7d as 1 slice and splits 30d into 5 7-day slices", () => {
  const to = Date.parse("2026-11-25T00:00:00.000Z");
  const from7 = to - 7 * 86_400_000;
  const from30 = to - 30 * 86_400_000;
  assert.equal(buildXTimeSlices(from7, to).length, 1);
  const slices30 = buildXTimeSlices(from30, to);
  assert.equal(slices30.length, 5);
  assert.equal(slices30[0]!.to, to);
  assert.equal(slices30[slices30.length - 1]!.from, from30);
});

test("twitterApis high-volume short jobs round-robin contiguous daily slices, preserving legacy cursors", async () => {
  const end = Date.parse(now) + 817, day = 86_400_000;
  const from = new Date(end - 7 * day).toISOString(), to = new Date(end).toISOString();
  assert.equal(buildXTimeSlices(end - 7 * day, end, 49).length, 1);
  assert.equal(buildXTimeSlices(end - 14 * day, end, 50).length, 14);
  assert.equal(buildXTimeSlices(end - 14 * day - 1, end, 2500).length, 3);
  const maxPages = 2500;
  assert.equal(computePlanCoverageGuidance({ provider: "twitterapis", fromIso: from, toIso: to, maxPages }).sliceCount, 7);
  const cursors: Array<string | null> = [];
  const provider = twitterApis({ SOURCE_NETWORK_ENABLED: "true", TWITTERAPIS_API_KEY: "fixture" }, async raw => {
    cursors.push(new URL(String(raw)).searchParams.get("cursor"));
    return Response.json({ tweets: [], has_more: true, next_cursor: `cursor${cursors.length}` });
  });
  const request = { source: xSource(), from, to, limit: 20, maxPages };
  let checkpoint: JsonValue | null = null;
  for (let n = 0; n <= 7; n++) {
    const page = await provider.collectPage({ ...request, checkpoint });
    assert.equal(page.diagnostics?.sliceTo, new Date(end - n % 7 * day).toISOString());
    assert.equal(page.diagnostics?.sliceFrom, new Date(end - (n % 7 + 1) * day).toISOString());
    checkpoint = page.nextCheckpoint;
  }
  assert.deepEqual(cursors, [...Array(7).fill(null), "cursor1"]);
  const resumed = await provider.collectPage({ ...request, checkpoint: { cursor: "weekly" } });
  assert.equal(resumed.diagnostics?.sliceCount, 1);
  assert.equal(cursors.at(-1), "weekly");
  await assert.rejects(provider.collectPage({ ...request, checkpoint, signal: AbortSignal.abort() }), { name: "AbortError" });
  assert.equal(cursors.length, 9);
});

test("twitterApis round-robins >7d windows across 7-day slices even when newest slice has continuous cursors", async () => {
  const seenQueries: string[] = [];
  const sliceDates = [
    "2026-11-18T12:00:00.000Z", // slice 0: Nov 15..22
    "2026-11-11T12:00:00.000Z", // slice 1: Nov 8..15
    "2026-11-04T12:00:00.000Z", // slice 2: Nov 1..8
  ];
  const provider = twitterApis(
    { SOURCE_NETWORK_ENABLED: "true", TWITTERAPIS_API_KEY: "test-key" },
    async (raw) => {
      const url = new URL(String(raw));
      const idx = seenQueries.length;
      seenQueries.push(url.searchParams.get("query") ?? "");
      return Response.json({
        tweets: [
          {
            id: String(1900000000000000000 + idx),
            text: `tiktok update slice ${idx % 3}`,
            created_at: sliceDates[idx % 3],
            author: { username: "alice" },
            favorite_count: 100,
          },
        ],
        has_more: true,
        next_cursor: `cur_${idx + 1}`,
      });
    },
  );

  const src = xSource();
  const from = "2026-11-01T00:00:00.000Z";
  const to = "2026-11-22T00:00:00.000Z"; // 21 days => 3 slices

  const p1 = await provider.collectPage({ source: src, from, to, limit: 20, maxPages: 3, checkpoint: null });
  assert.equal(p1.exhausted, false);
  assert.equal(p1.items.length, 1);
  assert.equal(p1.items[0]?.author?.handle, "alice");
  assert.equal(p1.items[0]?.observation.metrics["x.likes"], 100);
  assert.equal(p1.diagnostics?.activeSliceIndex, 0);
  assert.equal(p1.diagnostics?.sliceCount, 3);
  assert.equal(p1.rawCapture?.kind, "x_page");
  assert.equal((p1.nextCheckpoint as { mode: string; sliceIndex: number }).mode, "round_robin");
  assert.equal((p1.nextCheckpoint as { sliceIndex: number }).sliceIndex, 1);

  const p2 = await provider.collectPage({ source: src, from, to, limit: 20, maxPages: 3, checkpoint: p1.nextCheckpoint });
  assert.equal(p2.exhausted, false);
  assert.equal(p2.diagnostics?.activeSliceIndex, 1);
  assert.equal((p2.nextCheckpoint as { sliceIndex: number }).sliceIndex, 2);

  const p3 = await provider.collectPage({ source: src, from, to, limit: 20, maxPages: 3, checkpoint: p2.nextCheckpoint });
  assert.equal(p3.diagnostics?.activeSliceIndex, 2);

  // All 3 distinct 7-day slices were queried despite continuous next_cursor on slice 0!
  assert.equal(seenQueries.length, 3);
  assert.notEqual(seenQueries[0], seenQueries[1]);
  assert.notEqual(seenQueries[1], seenQueries[2]);
  assert.notEqual(seenQueries[0], seenQueries[2]);
});

test("twitterApis reuses unused page budget when most 90-day slices are empty", async () => {
  const from = "2026-08-24T00:00:00.000Z";
  const to = "2026-11-22T00:00:00.000Z";
  let densePages = 0;
  const provider = twitterApis(
    { SOURCE_NETWORK_ENABLED: "true", TWITTERAPIS_API_KEY: "test-key" },
    async (raw) => {
      const url = new URL(String(raw));
      const query = url.searchParams.get("query")!;
      const upper = Number(/until_time:(\d+)/.exec(query)![1]) * 1000;
      if (upper !== Date.parse(to)) return Response.json({ tweets: [], has_more: false });
      densePages++;
      return Response.json({
        tweets: [{ id: String(densePages), text: "historical result", created_at: "2026-11-20T12:00:00.000Z" }],
        has_more: densePages < 30,
        next_cursor: densePages < 30 ? `cursor_${densePages}` : null,
      });
    },
  );
  const source = xSource();
  let checkpoint: JsonValue | null = null;
  let pages = 0;
  let last;
  do {
    last = await provider.collectPage({ source, from, to, limit: 20, maxPages: 50, checkpoint });
    checkpoint = last.nextCheckpoint;
    pages++;
  } while (checkpoint && pages < 50);
  assert.equal(densePages, 30, "empty slices must not strand the page budget of a dense slice");
  assert.equal(pages, 42);
  assert.equal(last?.exhausted, true);
});

test("twitterApis spreads a small page budget over the entire historical window", async () => {
  const from = "2026-10-18T00:00:00.000Z";
  const to = "2026-11-22T00:00:00.000Z";
  const queries: string[] = [];
  const provider = twitterApis(
    { SOURCE_NETWORK_ENABLED: "true", TWITTERAPIS_API_KEY: "test-key" },
    async (raw) => {
      queries.push(new URL(String(raw)).searchParams.get("query")!);
      return Response.json({ tweets: [], has_more: false });
    },
  );
  const source = xSource();
  const first = await provider.collectPage({ source, from, to, limit: 20, maxPages: 2, checkpoint: null });
  const second = await provider.collectPage({ source, from, to, limit: 20, maxPages: 2, checkpoint: first.nextCheckpoint });
  assert.equal(first.diagnostics?.activeSliceIndex, 0);
  assert.equal(second.diagnostics?.activeSliceIndex, 4);
  assert.match(queries[1], new RegExp(`since_time:${Date.parse(from) / 1000}\\b`));
  assert.equal(second.exhausted, false, "unqueried slices cannot be marked exhausted");
});

test("twitterApis does not declare exhaustion when the upstream cursor stalls or a page is truncated", async () => {
  const source = xSource();
  const from = "2026-11-01T00:00:00.000Z";
  const to = "2026-11-22T00:00:00.000Z";
  const row = { id: "123", text: "result", created_at: "2026-11-20T12:00:00.000Z" };
  for (const body of [
    { tweets: [row], has_more: true, next_cursor: "same" },
    { tweets: [row], has_more: true, next_cursor: null },
    { tweets: [], has_more: true, next_cursor: null },
    { tweets: [] },
    { tweets: [], has_more: false, next_cursor: "contradictory" },
    { tweets: Array.from({ length: 21 }, () => row), has_more: false },
  ]) {
    const provider = twitterApis({ SOURCE_NETWORK_ENABLED: "true", TWITTERAPIS_API_KEY: "test-key" }, async () => Response.json(body));
    const checkpoint: JsonValue = { mode: "round_robin", sliceIndex: 0, slices: [
      { cursor: "same", exhausted: false, pages: 1 },
      { cursor: null, exhausted: true, pages: 1 },
      { cursor: null, exhausted: true, pages: 1 },
    ] };
    const result = await provider.collectPage({ source, from, to, limit: 20, maxPages: 3, checkpoint });
    assert.equal(result.exhausted, false);
    assert.equal(result.nextCheckpoint, null);
    assert.ok(result.warning);
    if (body.tweets.length === 21) assert.equal(result.rawCapture?.rowCount, 21, "retain the entire purchased page");
  }
});

test("twitterApis follows an advancing cursor on an empty page", async () => {
  const provider = twitterApis(
    { SOURCE_NETWORK_ENABLED: "true", TWITTERAPIS_API_KEY: "test-key" },
    async () => Response.json({ tweets: [], has_more: true, next_cursor: "next" }),
  );
  const page = await provider.collectPage({ source: xSource(), from: "2026-11-15T00:00:00.000Z",
    to: "2026-11-22T00:00:00.000Z", limit: 20, checkpoint: null });
  assert.deepEqual(page.nextCheckpoint, { cursor: "next" });
  assert.equal(page.exhausted, false);
});

test("twitterApis continues other historical slices after an incomplete page without replaying it", async () => {
  const source = xSource();
  const from = "2026-11-01T00:00:00.000Z";
  const to = "2026-11-22T00:00:00.000Z";
  const queries: string[] = [];
  const provider = twitterApis(
    { SOURCE_NETWORK_ENABLED: "true", TWITTERAPIS_API_KEY: "test-key" },
    async (raw) => {
      queries.push(new URL(String(raw)).searchParams.get("query")!);
      if (queries.length === 1) return Response.json({ tweets: [], partial: true, has_more: true });
      return Response.json({ tweets: [], has_more: false });
    },
  );
  let checkpoint: JsonValue | null = null;
  let last;
  do {
    last = await provider.collectPage({ source, from, to, limit: 20, maxPages: 5, checkpoint });
    checkpoint = last.nextCheckpoint;
  } while (checkpoint && queries.length < 5);
  assert.equal(queries.length, 3);
  assert.equal(new Set(queries).size, 3, "the anomalous slice must not be replayed");
  assert.equal(last?.exhausted, false);
  assert.match(last?.warning ?? "", /incomplete|unknown/i);
});

test("twitterApis does not claim old capped checkpoints were exhausted", async () => {
  const source = xSource();
  const provider = twitterApis(
    { SOURCE_NETWORK_ENABLED: "true", TWITTERAPIS_API_KEY: "test-key" },
    async () => Response.json({ tweets: [], has_more: false }),
  );
  const checkpoint: JsonValue = { mode: "round_robin", sliceIndex: 1, slices: [
    { cursor: null, exhausted: true, pages: 1 }, { cursor: null, exhausted: false, pages: 0 },
  ] };
  const result = await provider.collectPage({ source, from: "2026-11-08T00:00:00.000Z", to: "2026-11-22T00:00:00.000Z",
    limit: 20, maxPages: 2, checkpoint });
  assert.equal(result.nextCheckpoint, null);
  assert.equal(result.exhausted, false);
  assert.match(result.warning ?? "", /earlier slice completion is unknown/i);
});

test("twitterApis rejects compiled queries exceeding 511 UTF-8 bytes and oversized streaming responses", async () => {
  const from = "2026-11-15T00:00:00.000Z";
  const to = "2026-11-22T00:00:00.000Z";
  const longQuery = Array.from({ length: 45 }, (_, i) => `keyword_long_${i}`).join(" OR ");
  const check = validateXCompiledQuery({ type: "search", query: longQuery }, Date.parse(from), Date.parse(to));
  assert.ok(check.byteLength > X_MAX_QUERY_BYTES);
  assert.match(check.error ?? "", /511/);

  let fetched = false;
  const provider = twitterApis(
    { SOURCE_NETWORK_ENABLED: "true", TWITTERAPIS_API_KEY: "test-key" },
    async () => {
      fetched = true;
      return Response.json({ tweets: [] });
    },
  );
  const src = { ...xSource(), target: { type: "search" as const, query: longQuery } };
  await assert.rejects(
    () => provider.collectPage({ source: src, from, to, limit: 20, checkpoint: null }),
    /511-byte upstream limit/,
  );
  assert.equal(fetched, false);

  // Oversized response stream rejected before full JSON parse
  const oversized = twitterApis(
    { SOURCE_NETWORK_ENABLED: "true", TWITTERAPIS_API_KEY: "test-key" },
    async () => new Response("x".repeat(4 * 1024 * 1024 + 128), { status: 200 }),
  );
  await assert.rejects(
    () => oversized.collectPage({ source: xSource(), from, to, limit: 20, checkpoint: null }),
    /exceeds 4 MiB/,
  );
});

test("Kaix maps the requested window to Reddit buckets unless time or sort is explicitly set", async () => {
  const captureInput = async (
    target: CollectionSource["target"],
    from: string,
    to: string,
    checkpoint: JsonValue | null = null,
  ): Promise<Record<string, unknown>> => {
    let sent: Record<string, unknown> = {};
    const connector = new KaixContentConnector(
      { networkEnabled: true, apiToken: "tok" },
      async (_url, init) => {
        if (init?.body) sent = JSON.parse(String(init.body));
        return Response.json({
          data: { id: "run1", defaultDatasetId: "ds1", status: "RUNNING" },
        });
      },
      () => to,
    );
    let state: JsonValue = { phase: "starting" };
    await connector.collectPage({
      source: kaixSource(target),
      from,
      to,
      limit: 500,
      checkpoint,
      execution: { state, saveState: async (v) => { state = v; } },
    });
    return sent;
  };

  const search = { type: "search", query: "tiktok" } as const;
  const to = "2026-11-25T13:05:27.817Z";
  for (const [target, from, end, time] of [
    [search, "2026-11-25T12:05:27.817Z", to, "hour"],
    [search, "2026-11-24T13:05:27.817Z", to, "day"],
    [search, "2026-11-18T13:05:27.817Z", to, "week"],
    [search, "2026-10-26T13:05:27.817Z", to, "month"],
    [search, "2026-08-27T13:05:27.817Z", to, "year"],
    [search, "2025-08-27T13:05:27.817Z", to, "all"],
    [search, "2026-09-01T13:05:27.817Z", "2026-09-08T13:05:27.817Z", "week"],
    [{ type: "community", community: "videos", query: "tiktok" }, "2026-08-27T13:05:27.817Z", to, "year"],
  ] as const) {
    const input = await captureInput(target, from, end);
    assert.equal(input.sort, "new");
    assert.equal(input.time, time);
  }

  const from = "2026-10-26T13:05:27.817Z";
  for (const [hints, sort, time] of [
    [{ sort: "top", timeRange: "month" }, "top", "month"],
    [{ sort: "relevance" }, "relevance", "month"],
    [{ timeRange: "week" }, "new", "week"],
  ] as const) {
    const input = await captureInput({ ...search, ...hints }, from, to);
    assert.equal(input.sort, sort);
    assert.equal(input.time, time);
    const fanout = { phase: "fanout", subreddits: ["videos"], subIndex: 0, seenPostIds: ["t3_fixture"], candidates: [] };
    const supplemental = await captureInput({ ...search, ...hints }, "2026-08-27T13:05:27.817Z", to, fanout);
    assert.equal(supplemental.subreddit, "videos");
    assert.equal(supplemental.sort, sort);
    assert.equal(supplemental.time, "timeRange" in hints ? time : "year");
  }
});

test("feed cancellation ends an unresponsive transport without affecting completed reads", async () => {
  const shutdown = new AbortController();
  const stuck = readFeedWithDeadline(() => new Promise<never>(()=>{}), shutdown.signal);
  shutdown.abort();
  await assert.rejects(stuck, { name: "AbortError" });
  assert.equal(await readFeedWithDeadline(async () => 42), 42);
});

test("scheduled spend overrides match only the operator-selected monitor revision", () => {
  const id = randomUUID(), keys = [`${id}@3`];
  assert.ok(uncappedMonitor(id, 3, keys));
  assert.equal(uncappedMonitor(id, 4, keys), false);
  assert.equal(uncappedMonitor(randomUUID(), 3, keys), false);
  assert.equal(uncappedMonitor(id, 3, []), false);
});

test("delayed radar scans extend the original window only before the first request", () => {
  const job = { purpose:"scheduled", operation:"radar", provider:"kaix", request_count:0,
    pages_committed:0, checkpoint:null, from_at:new Date(0), to_at:new Date(3_600_000) };
  const at = 12 * 3_600_000;
  assert.equal(delayedScanEnd(job, undefined, at)?.getTime(), at);
  assert.equal(delayedScanEnd(job, 6, at)?.getTime(), 6 * 3_600_000);
  assert.equal(delayedScanEnd(job, undefined, 5 * 86_400_000)?.getTime(), 48 * 3_600_000);
  for (const patch of [{purpose:"collect"}, {request_count:1}, {operation:"hydrate"},
    {provider:"feed"}, {provider:"twitterapis",checkpoint:{cursor:"next"}}, {pages_committed:1}]) {
    assert.equal(delayedScanEnd({...job,...patch}, undefined, at), null);
  }
});

test("transient dispatch backoff grows, respects Retry-After and bounds jitter", () => {
  assert.equal(parseRetryAfterSeconds("300",429),300);
  assert.equal(parseRetryAfterSeconds("90001",429),90001);
  assert.equal(parseRetryAfterSeconds("Thu, 01 Jan 1970 00:04:00 GMT",503,0),240);
  assert.deepEqual([1,2,3,15].map(n=>retryDelaySeconds(n,0,0)),[5,10,20,300]);
  assert.equal(retryDelaySeconds(1,120,0.8),122);
  assert.equal(retryDelaySeconds(15,0,0.8,true),900);
  assert.equal(retryDelaySeconds(14,3600,0.2,true),3600);
  for(const code of ["40P01","55P03","40001"]) {
    const failure = Object.assign(new Error("aborted"),{code});
    const plan = (attempts:number)=>classifyJobFailure([], {attempts,page_request_attempts:0}, {},undefined,"",false,failure);
    assert.equal(plan(1).failureKind,"transient");
    assert.equal(plan(1).retryStart,true);
    assert.equal(plan(5).retryStart,false);
  }
});

test("twitterApis classifies 502/503 as retryable pre-start rejections, 429 as uncharged non-unknown, and 500 as unknown (INV-003)", async () => {
  const src = xSource();
  const mockDbSrc = { state: "active", primary_provider: "twitterapis", platform: "x", schedule: { enabled: false } };
  for (const status of [502, 503]) {
    const provider = twitterApis(
      { SOURCE_NETWORK_ENABLED: "true", TWITTERAPIS_API_KEY: "test-key" },
      async () => new Response("gateway busy", { status, headers: { "retry-after": "7" } }),
    );
    let caught: unknown;
    await assert.rejects(
      provider.collectPage({ source: src, from: "2026-11-18T00:00:00.000Z", to: now, limit: 20, checkpoint: null }),
      (err) => { caught = err; return true; },
    );
    assert.ok(caught instanceof ContentProviderError);
    assert.equal(caught.retryable, true);
    assert.equal(caught.retryAfterSeconds, 7);
    assert.equal(caught.startOutcome?.confirmedPreStartRejection, true);
    const plan = classifyJobFailure([provider], { provider: "twitterapis", purpose: "collect", pages_committed: 0, page_request_attempts: 1 }, mockDbSrc, provider, "starting", false, caught);
    assert.equal(plan.retryStart, true);
    assert.equal(plan.unknown, false);
  }

  const rateLimited = twitterApis(
    { SOURCE_NETWORK_ENABLED: "true", TWITTERAPIS_API_KEY: "test-key" },
    async () => new Response("rate limited", { status: 429, headers: { "retry-after": "12" } }),
  );
  let err429: unknown;
  await assert.rejects(
    rateLimited.collectPage({ source: src, from: "2026-11-18T00:00:00.000Z", to: now, limit: 20, checkpoint: null }),
    (err) => { err429 = err; return true; },
  );
  const plan429 = classifyJobFailure([rateLimited], { provider: "twitterapis", purpose: "collect", pages_committed: 0, page_request_attempts: 1 }, mockDbSrc, rateLimited, "starting", false, err429);
  assert.equal(plan429.retryStart, true);
  assert.equal(plan429.unknown, false);

  const job = { provider: "twitterapis", purpose: "collect", pages_committed: 1, provider_state: {}, page_request_attempts: 14 };
  assert.doesNotThrow(() => assertProviderReadyForJob(job, rateLimited, [rateLimited]));
  for (const status of [429, 503, 502]) {
    const error = new ContentProviderError("capacity", true, 60, status, { confirmedPreStartRejection: true });
    const plan = (attempts: number) => classifyJobFailure([rateLimited], { ...job, page_request_attempts: attempts },
      mockDbSrc, rateLimited, "starting", false, error);
    assert.equal(plan(14).retryStart, status !== 502);
    assert.equal(plan(15).retryStart, false);
  }
  assert.throws(() => assertProviderReadyForJob({ ...job, page_request_attempts: 15 }, rateLimited, [rateLimited]), /attempt limit/);

  const ambiguous = twitterApis(
    { SOURCE_NETWORK_ENABLED: "true", TWITTERAPIS_API_KEY: "test-key" },
    async () => new Response("internal error", { status: 500 }),
  );
  let err500: unknown;
  await assert.rejects(
    ambiguous.collectPage({ source: src, from: "2026-11-18T00:00:00.000Z", to: now, limit: 20, checkpoint: null }),
    (err) => { err500 = err; return true; },
  );
  const plan500 = classifyJobFailure([ambiguous], { provider: "twitterapis", purpose: "collect", pages_committed: 0, page_request_attempts: 1 }, mockDbSrc, ambiguous, "starting", false, err500);
  assert.equal(plan500.retryStart, false);
  assert.equal(plan500.unknown, true);

  const deadlockErr = Object.assign(new Error("deadlock detected"), { code: "40P01" });
  const preStartDeadlock = classifyJobFailure([ambiguous], { provider: "twitterapis", purpose: "scheduled", attempts: 1, pages_committed: 0, page_request_attempts: 0 }, mockDbSrc, ambiguous, "", false, deadlockErr);
  assert.equal(preStartDeadlock.retryStart, true);
  assert.equal(preStartDeadlock.preStartTransient, true);
  assert.equal(preStartDeadlock.unknown, false);

  const inFlightDeadlock = classifyJobFailure([ambiguous], { provider: "twitterapis", purpose: "scheduled", attempts: 1, pages_committed: 0, page_request_attempts: 1 }, mockDbSrc, ambiguous, "starting", false, deadlockErr);
  assert.equal(inFlightDeadlock.retryStart, false);
  assert.equal(inFlightDeadlock.unknown, true);
});

test("twitterApis adaptively sub-slices stalled slices when page budget remains and hydrates conversation_id replies", async () => {
  const seenQueries: string[] = [];
  const provider = twitterApis(
    { SOURCE_NETWORK_ENABLED: "true", TWITTERAPIS_API_KEY: "test-key" },
    async (raw) => {
      const q = new URL(String(raw)).searchParams.get("query")!;
      seenQueries.push(q);
      if (q.includes("conversation_id:")) {
        return Response.json({
          tweets: [
            { id: "1900000000000000001", conversation_id: "1900000000000000001", text: "root", created_at: "2026-11-20T12:00:00.000Z", author: { username: "alice" } },
            { id: "1900000000000000099", conversation_id: "1900000000000000001", in_reply_to_status_id: "1900000000000000001", is_reply: true, text: "great reply", created_at: "2026-11-20T13:00:00.000Z", author: { username: "bob" } },
          ],
          has_more: false,
        });
      }
      if (seenQueries.length === 1) {
        return Response.json({
          tweets: [{ id: "1900000000000000001", conversation_id: "1900000000000000001", text: "first", created_at: "2026-11-20T12:00:00.000Z", reply_count: 15, favorite_count: 50, author: { username: "alice" } }],
          has_more: true,
          next_cursor: "cur_1",
        });
      }
      if (seenQueries.length === 2) {
        // Stalled cursor on page 2 with plenty of maxPages left -> triggers adaptive sub-slice to 2026-11-19T12:00:00Z!
        return Response.json({
          tweets: [{ id: "1900000000000000002", conversation_id: "1900000000000000002", text: "second", created_at: "2026-11-19T12:00:00.000Z", reply_count: 0, author: { username: "carol" } }],
          has_more: true,
          next_cursor: "cur_1",
        });
      }
      return Response.json({ tweets: [], has_more: false });
    },
  );
  const src = xSource();
  const from = "2026-11-16T00:00:00.000Z";
  const to = "2026-11-22T00:00:00.000Z";
  const req = { source: src, from, to, limit: 20, maxPages: 10, includeComments: true, maxCommentPosts: 5, maxCommentsPerPost: 10 };
  const p1 = await provider.collectPage({ ...req, checkpoint: null });
  const p2 = await provider.collectPage({ ...req, checkpoint: p1.nextCheckpoint });
  assert.equal(p2.warning, null, "adaptive sub-slice resolves cursor stall when budget remains");
  assert.equal((p2.nextCheckpoint as { cursor: string | null }).cursor, null);
  const p3 = await provider.collectPage({ ...req, checkpoint: p2.nextCheckpoint });
  assert.match(seenQueries[2]!, new RegExp(`until_time:${Date.parse("2026-11-19T12:00:00.000Z") / 1000}\\b`));
  assert.equal((p3.nextCheckpoint as { phase?: string })?.phase, "hydrate_replies");
  assert.equal(p3.continueAfterLimit, true);
  const p4 = await provider.collectPage({ ...req, checkpoint: p3.nextCheckpoint });
  assert.equal(p4.items.length, 1);
  assert.equal(p4.items[0]?.externalId, "1900000000000000099");
  assert.ok(p4.items[0]?.references.some((r) => r.relation === "thread_root" && r.externalId === "1900000000000000001"));
  assert.equal(p4.nextCheckpoint, null);
});
