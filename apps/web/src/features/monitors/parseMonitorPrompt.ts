import type { MonitorConfigValue, MonitorCreateRequest, MonitorKindValue } from "@/api/contracts";

export type SocialPlatformChoice = "reddit" | "x";
type BackfillPlatformChoice = "reddit" | "x";

export interface ParsedMonitorIntent {
  kind: MonitorKindValue;
  suggestedName: string;
  platforms: SocialPlatformChoice[];
  keywords: string[];
  competitorKeywords: string[];
  subreddits: string[];
  handles: Array<{ platform: SocialPlatformChoice; handle: string }>;
  redditKeywordScope?: "subreddits";
  summary: string;
}

interface ParsedBackfillTarget {
  platform: BackfillPlatformChoice;
  targetType: "community" | "account" | "search";
  targetValue: string;
}

function dedupe(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function splitList(segment: string): string[] {
  return dedupe(
    segment
      .split(/[,，、;\n]+/)
      .map((part) => part.trim())
      .filter(Boolean),
  );
}

/**
 * Pure single-input intent parser for SIFTLINE monitor creation.
 * Recognizes:
 * - `r/LocalLLaMA, r/MachineLearning` -> community_bundle
 * - `@karpathy @sama` -> author_list
 * - `r/LocalLLaMA: KV cache, speculative decoding` -> keyword scoped to subreddits
 * - `vLLM, SGLang vs TensorRT-LLM` -> keyword with competitorKeywords
 */
export function parseMonitorPrompt(
  rawInput: string,
  preferredPlatforms: SocialPlatformChoice[] = ["reddit", "x"],
): ParsedMonitorIntent | null {
  const input = rawInput.trim();
  if (!input) return null;

  const activePlatforms: SocialPlatformChoice[] =
    preferredPlatforms.length > 0 ? preferredPlatforms : ["reddit", "x"];

  // Pattern 1: Scoped subreddits + keywords (`r/LocalLLaMA, r/ML: KV cache, vLLM`)
  const scopedMatch = input.match(/^((?:\s*r\/[a-zA-Z0-9_]{2,40}\s*[,，、\s]*)+)[:：]\s*(.+)$/);
  if (scopedMatch && scopedMatch[1] && scopedMatch[2]) {
    const subreddits = dedupe(
      [...scopedMatch[1].matchAll(/r\/([a-zA-Z0-9_]{2,40})/gi)]
        .map((m) => m[1])
        .filter((v): v is string => Boolean(v)),
    ).slice(0, 30);
    const rest = scopedMatch[2].trim();
    const [primaryPart, competitorPart] = rest.split(/\s+vs\.?\s+|\s+对比\s+/i);
    const keywords = splitList(primaryPart ?? "").slice(0, 10);
    const competitorKeywords = competitorPart ? splitList(competitorPart).slice(0, 10) : [];

    if (subreddits.length > 0 && keywords.length > 0) {
      return {
        kind: "keyword",
        suggestedName: `${keywords[0]} · r/${subreddits[0]}`.slice(0, 120),
        platforms: ["reddit"],
        keywords,
        competitorKeywords,
        subreddits,
        handles: [],
        redditKeywordScope: "subreddits",
        summary: `在 ${subreddits.map((s) => `r/${s}`).join("、")} 板块内追踪 ${keywords.length} 个主关键词${
          competitorKeywords.length > 0 ? `与 ${competitorKeywords.length} 个对照词` : ""
        }`,
      };
    }
  }

  // Extract explicit @handles and r/subreddits tokens
  const handleMatches = [...input.matchAll(/(?:^|[\s,，、])@([a-zA-Z0-9_.-]{1,64})/g)]
    .map((m) => m[1])
    .filter((v): v is string => Boolean(v));
  const subMatches = [...input.matchAll(/(?:^|[\s,，、])r\/([a-zA-Z0-9_]{2,40})/gi)]
    .map((m) => m[1])
    .filter((v): v is string => Boolean(v));

  const strippedOfTokens = input
    .replace(/(?:^|[\s,，、])@[a-zA-Z0-9_.-]{1,64}/g, " ")
    .replace(/(?:^|[\s,，、])r\/[a-zA-Z0-9_]{2,40}/gi, " ")
    .replace(/[,，、;\s]+/g, "")
    .trim();

  // Pattern 2: Pure community bundle (`r/LocalLLaMA, r/MachineLearning`)
  if (subMatches.length > 0 && handleMatches.length === 0 && strippedOfTokens.length === 0) {
    const subreddits = dedupe(subMatches).slice(0, 30);
    return {
      kind: "community_bundle",
      suggestedName:
        subreddits.length === 1
          ? `r/${subreddits[0]} 社区动态`
          : `社区观察 · ${subreddits.slice(0, 2).map((s) => `r/${s}`).join(" + ")}`.slice(0, 120),
      platforms: ["reddit"],
      keywords: [],
      competitorKeywords: [],
      subreddits,
      handles: [],
      summary: `社区包追踪 ${subreddits.length} 个 Reddit 板块（${subreddits
        .slice(0, 3)
        .map((s) => `r/${s}`)
        .join("、")}${subreddits.length > 3 ? "…" : ""}）`,
    };
  }

  // Pattern 3: Pure author handles (`@karpathy @sama`)
  if (handleMatches.length > 0 && subMatches.length === 0 && strippedOfTokens.length === 0) {
    const uniqueHandles = dedupe(handleMatches).slice(0, 60);
    const authorPlatform: SocialPlatformChoice = activePlatforms.includes("x") ? "x" : "reddit";
    return {
      kind: "author_list",
      suggestedName:
        uniqueHandles.length === 1
          ? `@${uniqueHandles[0]} 作者追踪`
          : `作者组 · @${uniqueHandles[0]} 等 ${uniqueHandles.length} 位`.slice(0, 120),
      platforms: [authorPlatform],
      keywords: [],
      competitorKeywords: [],
      subreddits: [],
      handles: uniqueHandles.map((handle) => ({ platform: authorPlatform, handle })),
      summary: `作者组追踪 ${uniqueHandles.length} 位 ${authorPlatform === "x" ? "X" : "Reddit"} 账号`,
    };
  }

  // Pattern 4: Keyword monitor with optional `vs` competitor keywords
  const [primaryPart, competitorPart] = input.split(/\s+vs\.?\s+|\s+对比\s+/i);
  const keywords = splitList(primaryPart ?? "").slice(0, 10);
  const competitorKeywords = competitorPart ? splitList(competitorPart).slice(0, 10) : [];

  if (keywords.length === 0) return null;

  return {
    kind: "keyword",
    suggestedName: (competitorKeywords.length > 0
      ? `${keywords[0]} vs ${competitorKeywords[0]}`
      : keywords.slice(0, 2).join(" · ")
    ).slice(0, 120),
    platforms: activePlatforms,
    keywords,
    competitorKeywords,
    subreddits: [],
    handles: [],
    summary: `全站关键词追踪 ${keywords.length} 个主词${
      competitorKeywords.length > 0 ? `对照 ${competitorKeywords.length} 个竞品词` : ""
    }（${activePlatforms.map((p) => (p === "x" ? "X" : "Reddit")).join(" + ")}）`,
  };
}

export function monitorBlocker(text: string) {
  if(text.includes("approved purchase batch"))return "付费渠道需要单独批准采集批次。";
  if(text.includes("approved tariff"))return "付费渠道尚未设置价格和预算。";
  if(text.includes("manual-only"))return "当前渠道仅支持手动采集。";
  if(text.includes("Automatic collection worker"))return "自动采集服务暂停或离线。";
  if(text.includes("automatic collection allowlist"))return "来源未加入自动采集范围。";
  if(text.includes("unresolved paid"))return "上次采集费用待核对。";
  if(text.includes("daily monitor budget"))return "每日额度不足，可提高额度或延长间隔。";
  if(text.includes("budget"))return "渠道额度不足或正在等待重置。";
  if(text.includes("disabled")||text.includes("unavailable"))return "采集渠道暂不可用。";
  return text;
}

export function buildMonitorCreateBody(
  intent: ParsedMonitorIntent,
  options: {
    name?: string;
    automatic?: boolean;
    scheduleIntervalHours: number;
    dailyItemBudget?: number | null;
    sort: "new" | "top" | "hot";
    minLikes?: number;
    minComments?: number;
    minCommentScore?: number;
    minCommentReplies?: number;
  },
): MonitorCreateRequest {
  const config: MonitorConfigValue = {
    platforms: intent.platforms,
    scheduleMode: "per_source",
    sort: options.sort,
    ...(options.minLikes !== undefined ? { minLikes: options.minLikes } : {}),
    ...(options.minComments !== undefined ? { minComments: options.minComments } : {}),
    ...(options.minCommentReplies !== undefined ? { minCommentReplies: options.minCommentReplies } : {}),
    ...(options.minCommentScore !== undefined ? { minCommentScore: options.minCommentScore } : {}),
    ...(intent.keywords.length > 0 ? { keywords: intent.keywords } : {}),
    ...(intent.competitorKeywords.length > 0
      ? { competitorKeywords: intent.competitorKeywords }
      : {}),
    ...(intent.subreddits.length > 0 ? { subreddits: intent.subreddits } : {}),
    ...(intent.redditKeywordScope ? { redditKeywordScope: intent.redditKeywordScope } : {}),
    ...(intent.handles.length > 0 ? { handles: intent.handles } : {}),
  };

  return {
    kind: intent.kind,
    name: (options.name?.trim() || intent.suggestedName).slice(0, 120),
    config,
    scheduleIntervalHours: options.scheduleIntervalHours,
    dailyItemBudget: options.dailyItemBudget ?? null,
    enabled: options.automatic ?? false,
  };
}

/**
 * Parses a single-input backfill/follow target for `/v1/research/collection-plans/preview` (projectless `df79752`).
 */
export function parseBackfillTarget(
  rawInput: string,
  fallbackPlatform: BackfillPlatformChoice = "reddit",
): ParsedBackfillTarget | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const subMatch = trimmed.match(/^r\/([a-zA-Z0-9_]{2,40})$/i);
  if (subMatch?.[1]) {
    return {
      platform: "reddit",
      targetType: "community",
      targetValue: subMatch[1],
    };
  }

  const handleMatch = trimmed.match(/^@([a-zA-Z0-9_.-]{1,64})$/);
  if (handleMatch?.[1]) {
    return {
      platform: "x",
      targetType: "account",
      targetValue: handleMatch[1],
    };
  }

  return {
    platform: fallbackPlatform,
    targetType: "search",
    targetValue: trimmed.slice(0, 512),
  };
}

export function createIdempotencyKey(prefix: string): string {
  const uuid =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${uuid}`.slice(0, 128);
}
