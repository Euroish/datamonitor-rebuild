import { createHash } from "node:crypto";
import type { Static } from "@sinclair/typebox";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import { ReadingTopics, StoryFeed, StoryInsights, StoryInsightsPending, StoryInsightsQuery, StoryQuery } from "../../../packages/contracts/src/content-stories";
import { CpuExecutorBusyError, type CpuExecutor } from "../../platform/cpu-executor";
import { fail } from "../../shared/errors";
import type { ContentVisibilityResolver } from "../content/index";
import { readStoryWindow, selectStoryFeed, type StoryDrilldownFilter, type StoryWindowCache } from "./stories";
import type { ComputedStoryInsights } from "./story-insights";
import type { StoryInsightsJob } from "./story-insights-worker";

const INSIGHT_SLOT_MS = 30_000;
const MAX_INSIGHT_INPUT_BYTES = 4 * 1024 * 1024;
const MAX_INSIGHT_RESULTS = 32;
const MAX_STORY_WINDOWS = 32;
const pendingResponse = { status: "pending" as const, retryAfterMs: 1000 };

type InsightState =
  | { status: "pending" }
  | { status: "ready"; result: ComputedStoryInsights }
  | { status: "failed" };

export async function storyRoutes(
  app: FastifyInstance,
  pool: Pool,
  cpuExecutor: CpuExecutor,
  shutdown: AbortSignal,
  resolveContentVisibility?: ContentVisibilityResolver,
) {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const insights = new Map<string, InsightState>();
  const windows = new Map<string, StoryWindowCache & { slot: number; now: number }>();
  let activeReads = 0;

  const loadWindow = async (actor: Actor, query: Static<typeof StoryQuery>, forInsights = false) => {
    if (activeReads >= 3) fail(503, "Story ranking is busy; retry shortly");
    const current = Date.now();
    const slot = Math.floor(current / INSIGHT_SLOT_MS);
    let now = forInsights ? slot * INSIGHT_SLOT_MS : current;
    let cache: (StoryWindowCache & { slot: number; now: number }) | undefined;
    if (actor.allowedSourceIds === null && !query.sourceId) {
      const key = JSON.stringify([query.view, query.date, query.sourceGroup, query.platform,
        query.channelScope, query.tier, query.language, query.includeTrends, (query as Static<typeof StoryQuery>).crossSource, actor.userId, actor.role]);
      cache = windows.get(key);
      if (!cache || cache.slot !== slot) cache = { slot, now: current };
      now = cache.now;
      windows.delete(key);
      windows.set(key, cache);
      if (windows.size > MAX_STORY_WINDOWS) windows.delete(windows.keys().next().value!);
    }
    activeReads++;
    try {
      return { window: await readStoryWindow(pool, actor, query, now, resolveContentVisibility, cache), now };
    } finally {
      activeReads--;
    }
  };

  const resolveInsights = (
    actor: Actor,
    query: Static<typeof StoryInsightsQuery>,
    window: Awaited<ReturnType<typeof readStoryWindow>>,
    now: number,
  ): ComputedStoryInsights | null => {
    const keys = new Set([...window.latest, ...window.hottest].map((story) => story.storyKey));
    const input = {
      ...window,
      metaByStoryKey: new Map([...window.metaByStoryKey].filter(([key]) => keys.has(key))),
    };
    const lang = query.lang === "en" ? "en" : "zh";
    // A cached result is usable only after a fresh visibility-filtered window has
    // produced the same input. Restricted keys never reuse the public entry.
    const scope = actor.allowedSourceIds === null && !query.sourceId
      ? "public"
      : JSON.stringify([actor.userId, actor.sessionId, actor.allowedSourceIds, query.sourceId]);
    const serialized = JSON.stringify([scope, lang, query.view, query.sourceGroup, input], (_key, value) =>
      value instanceof Map ? [...value] : value instanceof Set ? [...value] : value,
    );
    if (Buffer.byteLength(serialized) > MAX_INSIGHT_INPUT_BYTES) fail(503, "Story insight input is too large; narrow the filter");
    const key = createHash("sha256").update(serialized).digest("hex");
    const state = insights.get(key);
    if (state?.status === "ready") {
      insights.delete(key);
      insights.set(key, state);
      return state.result;
    }
    if (state?.status === "pending") return null;
    if (state?.status === "failed") {
      insights.delete(key);
      fail(503, "Story insights are temporarily unavailable; retry shortly");
    }
    if (shutdown.aborted) fail(503, "Story insights are stopping");
    if (insights.size >= MAX_INSIGHT_RESULTS) {
      const oldest = [...insights].find(([, value]) => value.status !== "pending")?.[0];
      if (oldest === undefined) fail(503, "Story insights are busy; retry shortly");
      insights.delete(oldest);
    }
    const pending: InsightState = { status: "pending" };
    insights.set(key, pending);
    const job: StoryInsightsJob = { window: input, query: { view: query.view, sourceGroup: query.sourceGroup, lang }, now };
    void cpuExecutor.run<ComputedStoryInsights>({
      sourceEntry: "src/modules/feed/story-insights-worker.ts",
      compiledEntry: "dist/src/modules/feed/story-insights-worker.js",
      workerData: job,
      timeoutMs: 30_000,
      signal: shutdown,
    }).then((result) => {
      if (insights.get(key) !== pending) return;
      insights.set(key, { status: "ready", result });
    }, (error: unknown) => {
      if (insights.get(key) !== pending) return;
      if (error instanceof CpuExecutorBusyError) insights.delete(key);
      else insights.set(key, { status: "failed" });
    });
    return null;
  };

  const publicReadAuth = { auth: { access: "public_read" as const, machineScope: "read" as const } };
  api.get("/v1/content/stories/topics", {
    config:publicReadAuth, schema:{response:{200:ReadingTopics}},
  }, async request=>{
    const {window}=await loadWindow(request.actor!,{view:"latest",channelScope:"info"});
    const topics:Record<string,string>={"ai-frontier":"人工智能","dev-craft":"软件开发","humanities-essays":"人文随笔","tech-society":"技术与社会","life-craft":"生活实践","design-visual":"视觉设计","science-wonder":"科学发现","culture-pulse":"文化观察"};
    return {items:Object.entries(topics).flatMap(([domain,label])=>{
      const story=window.latest.find(s=>s.representative.url && window.metaByStoryKey.get(s.storyKey)?.sourceGroup===domain);
      return story?[{domain,label,evidence:story.representative}]:[];
    })};
  });

  api.get("/v1/content/stories/insights", {
    config: publicReadAuth,
    schema: { querystring: StoryInsightsQuery, response: { 200: StoryInsights, 202: StoryInsightsPending } },
  }, async (request, reply) => {
    const { window, now } = await loadWindow(request.actor!, request.query, true);
    const result = resolveInsights(request.actor!, request.query, window, now);
    if (!result) return reply.code(202).header("Retry-After", "1").send(pendingResponse);
    return result.insights;
  });

  api.get("/v1/content/stories", {
    config: publicReadAuth,
    schema: { querystring: StoryQuery, response: { 200: StoryFeed, 202: StoryInsightsPending } },
  }, async (request, reply) => {
    const actor = request.actor!;
    const { view = "latest", limit = 30, offset = 0, sourceId, diverse, term, topicId,
      bucketFrom, bucketTo, insightTier, insightSourceGroup, insightLanguage, insightSourceId } = request.query;
    const { window, now } = await loadWindow(actor, request.query, Boolean(topicId));
    let topicStoryKeys: Set<string> | undefined;
    if (topicId) {
      const result = resolveInsights(actor, request.query, window, now);
      if (!result) return reply.code(202).header("Retry-After", "1").send(pendingResponse);
      topicStoryKeys = result.topicStoryKeys.get(topicId) ?? new Set<string>();
    }
    let drilldown: StoryDrilldownFilter | undefined;
    if (term || topicId || bucketFrom || bucketTo || insightTier || insightSourceGroup || insightLanguage || insightSourceId) {
      const parsedFrom = bucketFrom ? Date.parse(bucketFrom) : NaN;
      const parsedTo = bucketTo ? Date.parse(bucketTo) : NaN;
      drilldown = {
        term, topicId, topicStoryKeys,
        bucketFrom: Number.isFinite(parsedFrom) ? parsedFrom : undefined,
        bucketTo: Number.isFinite(parsedTo) ? parsedTo : undefined,
        insightTier, insightSourceGroup, insightLanguage, insightSourceId,
      };
    }
    return selectStoryFeed(window, view, limit, offset, diverse !== false && !sourceId, drilldown);
  });
}
