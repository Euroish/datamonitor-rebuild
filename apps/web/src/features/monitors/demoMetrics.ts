import type { TrendBucketPoint } from "@/viz/charts/trendChart";

export type KpiMetricId = "volume" | "engagement" | "authors";

interface KpiMetricSpec {
  id: KpiMetricId;
  label: string;
  formattedTotal: string;
  deltaText: string;
  unitLabel: string;
  accentHex: string;
  accentKey: "blue" | "violet" | "teal";
  dotClass: string;
  conclusion: string;
  points: TrendBucketPoint[];
}

export const DEMO_KPI_METRICS: Record<KpiMetricId, KpiMetricSpec> = {
  volume: {
    id: "volume",
    label: "讨论声量",
    formattedTotal: "1,482",
    deltaText: "+42.8%",
    unitLabel: "条",
    accentHex: "#2557D6",
    accentKey: "blue",
    dotClass: "bg-[#2557D6]",
    conclusion:
      "11-29 起讨论声量连续两日抬升（+42.8%）；11-24 为上游未收录缺测桶已诚实断线，12-01 当前桶尚未结束。",
    points: [
      { bucketAt: "2026-11-22", label: "11-22", value: 44, previousValue: 38 },
      { bucketAt: "2026-11-23", label: "11-23", value: 52, previousValue: 41 },
      { bucketAt: "2026-11-24", label: "11-24", value: null, previousValue: 43 },
      { bucketAt: "2026-11-25", label: "11-25", value: 61, previousValue: 47 },
      { bucketAt: "2026-11-26", label: "11-26", value: 58, previousValue: 49 },
      { bucketAt: "2026-11-27", label: "11-27", value: 73, previousValue: 51 },
      { bucketAt: "2026-11-28", label: "11-28", value: 86, previousValue: 55 },
      { bucketAt: "2026-11-29", label: "11-29", value: 118, previousValue: 62 },
      { bucketAt: "2026-11-30", label: "11-30", value: 142, previousValue: 68 },
      { bucketAt: "2026-12-01", label: "12-01", value: 96, previousValue: 64, isPartial: true },
    ],
  },
  engagement: {
    id: "engagement",
    label: "总互动量",
    formattedTotal: "38.4K",
    deltaText: "+19.2%",
    unitLabel: "次",
    accentHex: "#6D4AFF",
    accentKey: "violet",
    dotClass: "bg-[#6D4AFF]",
    conclusion:
      "互动高峰与 11-30 的 Reddit 长讨论帖高度重合，跨平台互动在右侧拆解中按各自口径分面展示。",
    points: [
      { bucketAt: "2026-11-22", label: "11-22", value: 2100, previousValue: 1850 },
      { bucketAt: "2026-11-23", label: "11-23", value: 2480, previousValue: 2010 },
      { bucketAt: "2026-11-24", label: "11-24", value: null, previousValue: 2150 },
      { bucketAt: "2026-11-25", label: "11-25", value: 3120, previousValue: 2400 },
      { bucketAt: "2026-11-26", label: "11-26", value: 2940, previousValue: 2520 },
      { bucketAt: "2026-11-27", label: "11-27", value: 3650, previousValue: 2680 },
      { bucketAt: "2026-11-28", label: "11-28", value: 4210, previousValue: 2910 },
      { bucketAt: "2026-11-29", label: "11-29", value: 5890, previousValue: 3240 },
      { bucketAt: "2026-11-30", label: "11-30", value: 7420, previousValue: 3560 },
      { bucketAt: "2026-12-01", label: "12-01", value: 4680, previousValue: 3390, isPartial: true },
    ],
  },
  authors: {
    id: "authors",
    label: "活跃作者",
    formattedTotal: "316",
    deltaText: "+11.4%",
    unitLabel: "人",
    accentHex: "#0F766E",
    accentKey: "teal",
    dotClass: "bg-[#0F766E]",
    conclusion:
      "独立发声作者数同步扩张，前 3 位核心作者贡献占比保持在 19% 以下，讨论非单一账号刷屏驱动。",
    points: [
      { bucketAt: "2026-11-22", label: "11-22", value: 24, previousValue: 21 },
      { bucketAt: "2026-11-23", label: "11-23", value: 28, previousValue: 23 },
      { bucketAt: "2026-11-24", label: "11-24", value: null, previousValue: 24 },
      { bucketAt: "2026-11-25", label: "11-25", value: 32, previousValue: 26 },
      { bucketAt: "2026-11-26", label: "11-26", value: 31, previousValue: 27 },
      { bucketAt: "2026-11-27", label: "11-27", value: 37, previousValue: 29 },
      { bucketAt: "2026-11-28", label: "11-28", value: 41, previousValue: 31 },
      { bucketAt: "2026-11-29", label: "11-29", value: 52, previousValue: 34 },
      { bucketAt: "2026-11-30", label: "11-30", value: 64, previousValue: 38 },
      { bucketAt: "2026-12-01", label: "12-01", value: 45, previousValue: 36, isPartial: true },
    ],
  },
};

export const DEMO_SOV_ROWS = [
  { key: "latency", label: "端到端低延迟", secondary: "独占 612 · 重叠 48", value: 660, sharePct: 44.5 },
  { key: "context", label: "长上下文检索", secondary: "独占 498 · 重叠 48", value: 546, sharePct: 36.8 },
  { key: "viz", label: "证据联动可视化", secondary: "独占 276 · 重叠 19", value: 276, sharePct: 18.7 },
] as const;

export const DEMO_TERM_ROWS = [
  { key: "read-model", label: "read model / 读模型", secondary: "+186% 较上期", value: 412, sharePct: 27.8 },
  { key: "evidence-drawer", label: "evidence drawer", secondary: "+94% 较上期", value: 318, sharePct: 21.5 },
  { key: "retry-after", label: "202 Retry-After", secondary: "+61% 较上期", value: 229, sharePct: 15.4 },
] as const;

export const DEMO_PLATFORM_ROWS = [
  { key: "reddit", label: "Reddit · r/LocalLLaMA 等 6 社区", secondary: "Score + Comments", value: 742, sharePct: 50.1 },
  { key: "x", label: "X · 技术作者与讨论串", secondary: "Likes + Reposts", value: 468, sharePct: 31.6 },
  { key: "web", label: "Web / RSS · 工程博客与媒体", secondary: "多源印证", value: 272, sharePct: 18.3 },
] as const;

export const DEMO_AUTHOR_ROWS = [
  { key: "quant_builder", label: "u/quant_builder", secondary: "Reddit · 14 帖", value: 184, sharePct: 12.4 },
  { key: "infra_notes", label: "@infra_notes", secondary: "X · 9 讨论串", value: 146, sharePct: 9.8 },
  { key: "linus_chen", label: "Linus Chen", secondary: "Engineering Weekly", value: 112, sharePct: 7.5 },
] as const;

interface DemoEvidenceItem {
  id: string;
  bucketAt: string;
  dimensionKeys: string[];
  platform: string;
  title: string;
  snippet: string;
  metric: string;
  publishedAt: string;
}

export const DEMO_EVIDENCE_ITEMS: readonly DemoEvidenceItem[] = [
  {
    id: "ev-1",
    bucketAt: "2026-11-30",
    dimensionKeys: ["reddit", "latency", "context", "quant_builder", "read-model"],
    platform: "Reddit · r/LocalLLaMA",
    title: "r/LocalLLaMA 热议：小模型长上下文检索准确率 vs 端到端响应延迟，生产团队最在意哪一项？",
    snippet: "超过 5 秒才出首图或分析结论的产品弃用率明显上升；点击折线高峰直接看原文证据成为高频诉求。",
    metric: "Score 642 · 184 条评论",
    publishedAt: "2026-11-30 14:22",
  },
  {
    id: "ev-2",
    bucketAt: "2026-11-29",
    dimensionKeys: ["web", "latency", "read-model", "linus_chen"],
    platform: "Web / RSS · Engineering Weekly",
    title: "单机 4 GB 内存下的 PostgreSQL 16 读模型：把多平台舆情聚合延迟压进 3 秒以内",
    snippet: "严格约束首屏 2 个并行请求，将重聚合下沉到共享读模型，低配单机保持 2–5 秒端到端可用。",
    metric: "热度 86 · 4 源印证",
    publishedAt: "2026-11-29 18:10",
  },
  {
    id: "ev-3",
    bucketAt: "2026-11-30",
    dimensionKeys: ["x", "viz", "evidence-drawer", "infra_notes", "retry-after"],
    platform: "X · @infra_notes",
    title: "为什么我们在公开分析产品里放弃了重网格后台，改用「温润纸面 + 极简主图 + 拆解横条 + 右侧证据抽屉」",
    snippet: "把 UI 外壳保持在温润克制的中性层，只把色彩留给真实曲线、状态微点与原文封面，反而一眼清晰。",
    metric: "Likes 1,240 · 218 转发",
    publishedAt: "2026-11-30 09:45",
  },
];
