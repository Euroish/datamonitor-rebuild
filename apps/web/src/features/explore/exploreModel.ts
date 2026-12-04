import type { DeepDiscoverySummary, NeedBucket } from "@/api/contracts";

interface NeedBucketMeta {
  bucket: NeedBucket;
  label: string;
  shortLabel: string;
  description: string;
  colorHex: string;
}

export const NEED_BUCKET_META: readonly NeedBucketMeta[] = [
  {
    bucket: "switching",
    label: "想换掉 / 寻找替代",
    shortLabel: "想换掉",
    description: "明确表达放弃当前产品、迁移或寻找替代品",
    colorHex: "#C85A32",
  },
  {
    bucket: "solution_seeking",
    label: "求推荐 / 找方案",
    shortLabel: "求推荐",
    description: "主动提问“有没有好用的工具/办法解决某问题”",
    colorHex: "#2557D6",
  },
  {
    bucket: "workflow_friction",
    label: "流程卡点 / 使用受阻",
    shortLabel: "流程卡点",
    description: "具体步骤报错、慢、割裂或缺失关键能力",
    colorHex: "#6D4AFF",
  },
  {
    bucket: "pricing_friction",
    label: "定价摩擦 / 收费不满",
    shortLabel: "定价摩擦",
    description: "涨价、额度限制、强制升级或性价比争议",
    colorHex: "#C26D1C",
  },
  {
    bucket: "comparison",
    label: "对比纠结 / 选型权衡",
    shortLabel: "选型对比",
    description: "在两个或多个具体产品/方案之间反复比较",
    colorHex: "#0F766E",
  },
] as const;

export function getNeedBucketMeta(bucket: NeedBucket): NeedBucketMeta {
  return NEED_BUCKET_META.find((m) => m.bucket === bucket) ?? NEED_BUCKET_META[0]!;
}

export function formatPlatformName(platform: string): string {
  if (platform === "reddit") return "Reddit";
  if (platform === "x") return "X";
  if (platform === "web") return "文章 / RSS";
  if (platform === "bluesky") return "Bluesky";
  return platform;
}

export const CURIOSITY_STARTERS: ReadonlyArray<{
  label: string;
  query: string;
  hint: string;
}> = [
  { label: "AI 编程工具收费争议", query: "cursor pricing", hint: "定价摩擦与替代品" },
  { label: "本地部署大模型痛点", query: "ollama local llm", hint: "流程卡点与硬件选型" },
  { label: "笔记软件迁移潮", query: "obsidian notion alternative", hint: "想换掉与数据锁定" },
  { label: "开源工作流自动化", query: "n8n zapier", hint: "求推荐与成本对比" },
];

/**
 * Explicit opt-in sample report ONLY shown when the user clicks「体验示例报告」.
 * Never rendered silently on API error or empty state.
 */
export const SAMPLE_DISCOVERY_SUMMARY: DeepDiscoverySummary = {
  taskType: "discovery",
  methodVersion: "unified-discovery-needs-v1",
  totalScopedCount: 2480,
  selectedCount: 1620,
  uniqueAuthorCount: 914,
  freshness: {
    snapshotAt: "2026-12-04T02:00:00.000Z",
    dataVersion: "sample-preview-v1",
  },
  sampling: {
    methodVersion: "stratified-sample-v1",
    limit: 5000,
    truncatedByByteBudget: false,
    isPopulationEstimate: false,
  },
  needs: {
    rawMatchedCount: 412,
    deduplicatedMatchedCount: 368,
    duplicateCount: 44,
    buckets: [
      {
        bucket: "pricing_friction",
        contentCount: 118,
        rawContentCount: 132,
        uniqueAuthorCount: 94,
        unknownAuthorCount: 4,
        communityCount: 11,
        distinctiveTerms: [
          { term: "fast requests", foregroundCount: 46, backgroundCount: 9, priorCount: 1, logOdds: 2.84, zScore: 6.12 },
          { term: "usage limit", foregroundCount: 39, backgroundCount: 11, priorCount: 1, logOdds: 2.31, zScore: 5.04 },
          { term: "downgrade", foregroundCount: 24, backgroundCount: 6, priorCount: 1, logOdds: 2.15, zScore: 4.18 },
        ],
        examples: [
          {
            bucket: "pricing_friction",
            contentId: "sample-1",
            platform: "reddit",
            authorHandle: "dev_kestrel",
            community: "r/cursor",
            match: {
              contentId: "sample-1",
              field: "body_text",
              projectionSha256: "sample-sha-1",
              start: 18,
              end: 64,
              text: "burned through the monthly quota in four days",
            },
            excerpt: {
              contentId: "sample-1",
              field: "body_text",
              projectionSha256: "sample-sha-1",
              start: 0,
              end: 146,
              text: "Our small team burned through the monthly quota in four days after the billing tier switch. Nobody knows what a single agent run will cost anymore.",
            },
            context: {
              post: {
                contentId: "sample-post-1",
                platform: "reddit",
                authorHandle: "mod_thread",
                community: "r/cursor",
                title: "Megathread: New Pro billing tiers and token quota changes",
                body: "Share concrete numbers on how the updated usage caps affect daily coding.",
              },
              parent: null,
              contextMissing: false,
            },
            duplicateOf: null,
          },
        ],
      },
      {
        bucket: "switching",
        contentCount: 96,
        rawContentCount: 109,
        uniqueAuthorCount: 81,
        unknownAuthorCount: 2,
        communityCount: 9,
        distinctiveTerms: [
          { term: "switched to", foregroundCount: 52, backgroundCount: 14, priorCount: 1, logOdds: 2.42, zScore: 5.61 },
          { term: "claude code", foregroundCount: 41, backgroundCount: 18, priorCount: 1, logOdds: 1.96, zScore: 4.43 },
          { term: "zed", foregroundCount: 27, backgroundCount: 11, priorCount: 1, logOdds: 1.72, zScore: 3.62 },
        ],
        examples: [
          {
            bucket: "switching",
            contentId: "sample-2",
            platform: "reddit",
            authorHandle: "marcus_builds",
            community: "r/LocalLLaMA",
            match: {
              contentId: "sample-2",
              field: "body_text",
              projectionSha256: "sample-sha-2",
              start: 0,
              end: 34,
              text: "Moved my monorepo workflow over to",
            },
            excerpt: {
              contentId: "sample-2",
              field: "body_text",
              projectionSha256: "sample-sha-2",
              start: 0,
              end: 138,
              text: "Moved my monorepo workflow over to terminal agents + Zed last week. Less magic UI, but predictable diffs and zero surprise rate throttling.",
            },
            context: {
              post: {
                contentId: "sample-post-2",
                platform: "reddit",
                authorHandle: "ops_lead",
                community: "r/LocalLLaMA",
                title: "What actually replaced your paid AI IDE in production?",
                body: null,
              },
              parent: null,
              contextMissing: false,
            },
            duplicateOf: null,
          },
        ],
      },
      {
        bucket: "workflow_friction",
        contentCount: 74,
        rawContentCount: 83,
        uniqueAuthorCount: 66,
        unknownAuthorCount: 3,
        communityCount: 8,
        distinctiveTerms: [
          { term: "context drift", foregroundCount: 31, backgroundCount: 5, priorCount: 1, logOdds: 2.66, zScore: 4.88 },
          { term: "hallucinated import", foregroundCount: 19, backgroundCount: 3, priorCount: 1, logOdds: 2.34, zScore: 3.91 },
        ],
        examples: [],
      },
      {
        bucket: "solution_seeking",
        contentCount: 47,
        rawContentCount: 52,
        uniqueAuthorCount: 45,
        unknownAuthorCount: 1,
        communityCount: 7,
        distinctiveTerms: [
          { term: "byok", foregroundCount: 28, backgroundCount: 7, priorCount: 1, logOdds: 2.18, zScore: 4.05 },
          { term: "self-hosted", foregroundCount: 22, backgroundCount: 9, priorCount: 1, logOdds: 1.68, zScore: 3.21 },
        ],
        examples: [],
      },
      {
        bucket: "comparison",
        contentCount: 33,
        rawContentCount: 36,
        uniqueAuthorCount: 31,
        unknownAuthorCount: 0,
        communityCount: 6,
        distinctiveTerms: [
          { term: "diff accuracy", foregroundCount: 16, backgroundCount: 4, priorCount: 1, logOdds: 1.94, zScore: 3.12 },
          { term: "latency", foregroundCount: 19, backgroundCount: 8, priorCount: 1, logOdds: 1.49, zScore: 2.84 },
        ],
        examples: [],
      },
    ],
  },
  exploration: {
    what: {
      earliestVisibleAt: "2026-11-04T00:00:00.000Z",
      latestVisibleAt: "2026-12-04T01:45:00.000Z",
      windows: [
        {
          platform: "reddit",
          comparable: true,
          beforeCount: 510,
          afterCount: 842,
          deltaPct: 65.1,
          beforeAvgEngagement: 42.3,
          afterAvgEngagement: 68.7,
        },
        {
          platform: "x",
          comparable: true,
          beforeCount: 128,
          afterCount: 140,
          deltaPct: 9.4,
          beforeAvgEngagement: 31.0,
          afterAvgEngagement: 29.5,
        },
      ],
    },
    voices: [
      {
        platform: "reddit",
        highResonance: [
          {
            contentId: "sample-1",
            field: "body_text",
            projectionSha256: "sample-sha-1",
            start: 0,
            end: 146,
            text: "Predictable per-task cost matters more to engineering teams than shaving 200ms off autocomplete.",
          },
        ],
        controversyOrNegative: [
          {
            contentId: "sample-2",
            field: "body_text",
            projectionSha256: "sample-sha-2",
            start: 0,
            end: 138,
            text: "Half the complaints are from people leaving 40-file agent loops running unattended; transparent token meters would solve 80% of this.",
          },
        ],
      },
    ],
    adjacent: {
      terms: [
        { term: "byok", foregroundCount: 64, backgroundCount: 14, priorCount: 1, logOdds: 2.61, zScore: 5.84 },
        { term: "token meter", foregroundCount: 48, backgroundCount: 7, priorCount: 1, logOdds: 2.89, zScore: 5.62 },
        { term: "zed editor", foregroundCount: 39, backgroundCount: 11, priorCount: 1, logOdds: 2.12, zScore: 4.39 },
        { term: "cline", foregroundCount: 35, backgroundCount: 13, priorCount: 1, logOdds: 1.88, zScore: 3.92 },
        { term: "local qwen", foregroundCount: 29, backgroundCount: 10, priorCount: 1, logOdds: 1.79, zScore: 3.51 },
      ],
      communities: [
        { name: "r/cursor", contentCount: 412 },
        { name: "r/LocalLLaMA", contentCount: 268 },
        { name: "r/ClaudeAI", contentCount: 215 },
        { name: "r/programming", contentCount: 144 },
      ],
      domains: [
        {
          domain: "zed.dev",
          contentCount: 42,
          uniqueAuthorCount: 35,
          unknownAuthorCount: 1,
          communityCount: 4,
          evidence: [],
        },
        {
          domain: "openrouter.ai",
          contentCount: 31,
          uniqueAuthorCount: 27,
          unknownAuthorCount: 0,
          communityCount: 5,
          evidence: [],
        },
        {
          domain: "github.com",
          contentCount: 89,
          uniqueAuthorCount: 64,
          unknownAuthorCount: 2,
          communityCount: 7,
          evidence: [],
        },
      ],
    },
    confidence: {
      unknownAuthorCount: 21,
      largestAuthorSharePct: 2.4,
      unknownAccountAgeCount: 184,
      newAccountContentCount: 38,
      contextMissingCount: 14,
      platforms: [
        { platform: "reddit", count: 1352 },
        { platform: "x", count: 268 },
      ],
    },
  },
  radar: [
    {
      contentId: "sample-1",
      platform: "reddit",
      controversy: 0.34,
      bookmarkRatio: 0.19,
      growth: [
        {
          provider: "reddit",
          metric: "comments",
          from: "2026-12-03T12:00:00.000Z",
          to: "2026-12-04T00:00:00.000Z",
          delta: 184,
          perHour: 15.3,
          growthPct: 142.0,
        },
      ],
    },
  ],
  drift: {
    splitAt: "2026-11-19T00:00:00.000Z",
    beforeSampleCount: 638,
    afterSampleCount: 982,
    rising: [
      { term: "token meter", beforeCount: 6, afterCount: 42, deltaPctPoints: 3.3, beforeEvidenceIds: [], afterEvidenceIds: ["sample-1"] },
      { term: "byok", beforeCount: 14, afterCount: 50, deltaPctPoints: 2.9, beforeEvidenceIds: [], afterEvidenceIds: ["sample-2"] },
      { term: "zed", beforeCount: 9, afterCount: 30, deltaPctPoints: 1.6, beforeEvidenceIds: [], afterEvidenceIds: ["sample-2"] },
    ],
    falling: [
      { term: "tab completion", beforeCount: 44, afterCount: 19, deltaPctPoints: -4.9, beforeEvidenceIds: [], afterEvidenceIds: [] },
    ],
  },
  termTrends: {
    buckets: ["2026-11-10", "2026-11-15", "2026-11-20", "2026-11-25", "2026-11-30", "2026-12-04"],
    missingBucketCount: 0,
    series: [
      {
        term: "token meter",
        totalDocCount: 48,
        growthPct: 240,
        points: [
          { bucket: "2026-11-10", count: 2 },
          { bucket: "2026-11-15", count: 4 },
          { bucket: "2026-11-20", count: 9 },
          { bucket: "2026-11-25", count: 14 },
          { bucket: "2026-11-30", count: 19 },
          { bucket: "2026-12-04", count: 24 },
        ],
      },
      {
        term: "byok",
        totalDocCount: 64,
        growthPct: 145,
        points: [
          { bucket: "2026-11-10", count: 5 },
          { bucket: "2026-11-15", count: 7 },
          { bucket: "2026-11-20", count: 11 },
          { bucket: "2026-11-25", count: 13 },
          { bucket: "2026-11-30", count: 15 },
          { bucket: "2026-12-04", count: 18 },
        ],
      },
      {
        term: "zed",
        totalDocCount: 39,
        growthPct: 92,
        points: [
          { bucket: "2026-11-10", count: 4 },
          { bucket: "2026-11-15", count: 5 },
          { bucket: "2026-11-20", count: 6 },
          { bucket: "2026-11-25", count: 8 },
          { bucket: "2026-11-30", count: 9 },
          { bucket: "2026-12-04", count: 11 },
        ],
      },
    ],
  },
  overlap: [],
  keywords: [
    { term: "pricing", contentCount: 312, sampleSharePct: 19.3 },
    { term: "byok", contentCount: 64, sampleSharePct: 4.0 },
  ],
  caveats: [
    "这是前端静态示例报告，仅用于展示交互结构；点击顶部「返回真实探索」即可查询你的实际存量数据。",
  ],
};
