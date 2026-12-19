import type {
  AnalyticsOutlierSummary,
  AnalyticsSentimentOscillatorPoint,
  AnalyticsTrendPoint,
  CandidateMatrixCell,
  MonroeTerm,
  NeedBucket,
  OpportunityDisposition,
  ProductSelectionRole,
  SwitchingGraph,
  XPropagationSummary,
} from "@/api/contracts";

interface NeedBucketMeta {
  bucket: NeedBucket;
  label: string;
  shortLabel: string;
  colorHex: string;
}

export const NEED_BUCKET_META: readonly NeedBucketMeta[] = [
  { bucket: "switching", label: "想换掉 / 寻找替代", shortLabel: "想换掉", colorHex: "#C85A32" },
  { bucket: "solution_seeking", label: "求推荐 / 找方案", shortLabel: "求推荐", colorHex: "#2557D6" },
  { bucket: "workflow_friction", label: "流程卡点 / 使用受阻", shortLabel: "流程卡点", colorHex: "#6D4AFF" },
  { bucket: "pricing_friction", label: "定价摩擦 / 收费不满", shortLabel: "定价摩擦", colorHex: "#C26D1C" },
  { bucket: "comparison", label: "对比纠结 / 选型权衡", shortLabel: "选型对比", colorHex: "#0F766E" },
] as const;

export function getNeedBucketMeta(bucket: NeedBucket): NeedBucketMeta {
  return NEED_BUCKET_META.find((m) => m.bucket === bucket) ?? NEED_BUCKET_META[0]!;
}
export const moduleInfo = {
  trends: ["收录趋势", "比较前后窗口，定位变化发生的日期。"],
  facets: ["内容分布", "按平台、社区或内容类型拆开计数。"],
  topics: ["讨论主题", "从样本中找出反复出现的话题。"],
  sentiment: ["情绪与立场", "查看情绪分布和指定对象的立场。"],
  pain_points: ["需求与问题", "从重复出现的困难回到具体表达。"],
  comparison: ["对象对照", "比较不同对象与同一属性的共现。"],
  evidence: ["原文索引", "按发布时间或互动量查阅入样内容。"],
} as const;
export type ModuleId = keyof typeof moduleInfo;
export type Ref = {
  runId: string;
  resultId: string;
  moduleId: ModuleId;
  nodeId: string;
};
type RunModule = {
  moduleId: ModuleId;
  status: string;
  resultId: string | null;
  methodVersion: string;
};
export type Run = {
  runId: string;
  status: string;
  createdAt: string;
  expiresAt: string;
  errorMessage: string | null;
  modules: [RunModule, ...RunModule[]];
};
export const states: Record<string, string> = {
  queued: "等待分析",
  running: "分析中",
  partial: "部分完成",
  succeeded: "已完成",
  failed: "分析失败",
  cancelled: "已取消",
};
export const dimensions: Record<string, string> = {
  platform: "平台",
  community: "社区",
  kind: "内容类型",
  language: "语言",
  author: "作者",
  domain: "域名",
  intent: "意图",
};
export const stamp = (s: string) => s.slice(0, 16).replace("T", " ");
type Row = {
  label: string;
  count: number;
  node?: string;
  unit?: string;
  note?: string;
  group?: string;
  evidenceLabel?: string;
  partial?: boolean;
  anomaly?: boolean;
};
type Series = (AnalyticsTrendPoint & { isAnomaly: boolean })[];
export type Data = {
  trends: {
    points: Series;
    previous: number | null;
    current: number;
    deltaRatio: number | null;
    baselineState: string;
    outlierSummary?: AnalyticsOutlierSummary | null;
    xPropagation?: XPropagationSummary | null;
  };
  facets: Record<
    string,
    { items: { value: string | null; count: number }[]; otherCount: number }
  >;
  topics: {
    topics: {
      topicIndex: number;
      label: string;
      cleanTitle?: string | null;
      docCount: number;
      sharePct: number;
      topTerms: { term: string; logOdds?: number }[];
      distinctiveTerms?: MonroeTerm[];
      momentum?: {
        status: "hot" | "rising" | "emerging" | "steady" | "fading";
        growthPct?: number | null;
        sparkline?: number[];
      } | null;
    }[];
    assignedPopulation: number;
    unassignedCount: number;
    solver?: { converged: boolean; nIter: number };
    fitPopulation: number;
    timeSeries: { bucket: string; topicIndex: number; count: number }[];
  };
  sentiment: {
    counts: { label: string; count: number }[];
    stance: { target: string; counts: Record<string, number> }[];
    filteredPopulation: number;
    eligibleLanguageCount: number;
    trend: {
      bucket: string;
      positive?: number;
      neutral?: number;
      negative?: number;
      unclassified?: number;
    }[];
    oscillator?: AnalyticsSentimentOscillatorPoint[];
  };
  pain_points: {
    clusters: {
      id: string;
      label: string;
      contentCount: number;
      bucket: NeedBucket;
      productRole?: ProductSelectionRole;
      disposition?: OpportunityDisposition;
      communities: string[];
      uniqueAuthorCount: number;
      examples: { text: string }[];
      expectation: { text: string } | null;
      constraint: { text: string } | null;
      alternative: { text: string } | null;
    }[];
    rawMatchedCount: number;
    duplicateCount: number;
    deduplicatedMatchedCount: number;
    switchingGraph?: SwitchingGraph | null;
    candidateMatrix?: CandidateMatrixCell[];
  };
  comparison: {
    cells: {
      groupId: string;
      attributeId: string;
      count: number;
      unit: "sentence" | "document";
    }[];
    candidateMatrix?: CandidateMatrixCell[];
    groupsExact?: { id: string; count: number }[];
    overlaps?: { row: string; column: string; count: number }[];
    groups: {
      id: string;
      label: string;
      selectedCount: number;
      distinctiveTerms?: {
        term: string;
        inGroupPct: number;
        docCount: number;
      }[];
    }[];
  };
  evidence: {
    items: {
      id: string;
      title: string | null;
      body: string | null;
      platform: string;
      ts: string | null;
      community: string | null;
      kind: string;
    }[];
    total: number;
  };
};
export type ResultModule = {
  [M in ModuleId]: { moduleId: M; data: Data[M] };
}[ModuleId] & {
  parameters?: { bucket?: "6h" | "1d" };
  methodVersion: string;
  coverage: {
    complete?: boolean;
    fullText?: boolean;
    selectedCount: number;
    eligibleTextCount: number;
    truncatedByByteBudget?: boolean;
  };
  evidenceRefs: Ref[];
};
export type Result = {
  execution: {coverage:"all"|"sampled"};
  modules: [ResultModule, ...ResultModule[]];
  window: { from: string; to: string };
  snapshotAt: string;
  inputSnapshotId: string;
  freshness: { state: string };
  scopeCoverage: {
    totalScopedCount: number;
    storedPosts: number;
    storedComments: number;
    storedArticles: number;
    otherStoredCount: number;
    supplement: { matchedCount: number; selectedCount: number } | null;
  };
  resolvedScope: {
    communities?: string[];
    platforms?: string[];
    universe: string;
    timeBasis: string;
  };
};
const emotions: Record<string, string> = {
  positive: "正向",
  negative: "负向",
  neutral: "中性",
  unclassified: "未分类",
  support: "支持",
  oppose: "反对",
  mixed: "混合",
};
const num = (v: number) => v.toLocaleString("zh-CN");
export function reportRows(
  m: ResultModule,
  window?: Result["window"],
): { summary: string; rows: Row[] } {
  switch (m.moduleId) {
    case "trends": {
      const d = m.data,
        step = m.parameters?.bucket === "6h" ? 21600000 : 86400000;
      const baseline =
        d.previous === null || d.baselineState === "unavailable"
          ? "无可比前窗"
          : `前窗 ${num(d.previous)} 条`;
      const change =
        d.previous === null || d.baselineState === "unavailable"
          ? ""
          : d.previous === 0 && d.current > 0
            ? " · 本期首次出现"
            : d.deltaRatio === null
              ? ""
              : ` · ${d.deltaRatio > 0 ? "+" : ""}${(100 * d.deltaRatio).toFixed(1)}%`;
      return {
        summary: `本期收录 ${num(d.current)} 条 · ${baseline}${change}`,
        rows: d.points.map((p) => {
          const at = Date.parse(p.bucket),
            partial =
              !!window &&
              (at < Date.parse(window.from) ||
                at + step > Date.parse(window.to));
          return {
            label: step === 86400000 ? p.bucket.slice(0, 10) : stamp(p.bucket),
            count: p.count,
            node: "bucket:" + p.bucket,
            partial,
            anomaly: p.isAnomaly,
            note: [partial && "部分时段", p.isAnomaly && "异动"]
              .filter(Boolean)
              .join(" · "),
          };
        }),
      };
    }
    case "facets": {
      const facets = Object.entries(m.data).filter(([dim]) =>
        Object.hasOwn(dimensions, dim),
      );
      return {
        summary: `${facets.length} 个维度分别计数${m.data.intent ? " · 同一条内容可命中多个意图" : ""}`,
        rows: facets.flatMap(([dim, d]) => [
          ...d.items.map((i) => ({
            group: dimensions[dim],
            label: i.value ?? "未标注",
            count: i.count,
            node: `facet:${dim}:${i.value ?? "unknown"}`,
          })),
          ...(d.otherCount
            ? [
                {
                  group: dimensions[dim],
                  label: "其余分组",
                  count: d.otherCount,
                },
              ]
            : []),
        ]),
      };
    }
    case "topics":
      return {
        summary: `${num(m.data.fitPopulation)} 条参与建模 · 已分配 ${num(m.data.assignedPopulation)} 条 · 未分配 ${num(m.data.unassignedCount)} 条`,
        rows: m.data.topics.map((t) => ({
          label: t.label,
          count: t.docCount,
          node: `topic:${t.topicIndex}`,
          note: `占建模文本 ${t.sharePct}%`,
        })),
      };
    case "sentiment":
      return {
        summary: `筛选后 ${num(m.data.filteredPopulation)} 条 · 符合语言条件 ${num(m.data.eligibleLanguageCount)} 条`,
        rows: [
          ...m.data.counts.map((i) => ({
            group: "情绪",
            label: emotions[i.label] ?? i.label,
            count: i.count,
            node: `sentiment:${i.label}`,
          })),
          ...m.data.stance.flatMap((s) =>
            Object.entries(s.counts).map(([k, count]) => ({
              group: `立场 · ${s.target}`,
              label: emotions[k] ?? k,
              count,
              note: "原文涵盖该对象的全部立场",
              node: `stance:${s.target}`,
              evidenceLabel: `${s.target} · 全部立场`,
            })),
          ),
        ],
      };
    case "pain_points":
      return {
        summary: `命中 ${num(m.data.rawMatchedCount)} 条 · 去重后 ${num(m.data.deduplicatedMatchedCount)} 条 · ${m.data.clusters.length} 组问题`,
        rows: m.data.clusters.map((c) => ({
          label: c.label,
          count: c.contentCount,
          node: `pain:${c.id}`,
          note: `${getNeedBucketMeta(c.bucket).shortLabel} · ${c.uniqueAuthorCount} 位已知作者 · ${c.communities.length} 个社区标记`,
        })),
      };
    case "comparison": {
      const groupLabel = (id: string) =>
        m.data.groups.find((g) => g.id === id)?.label ?? id;
      return {
        summary: `${m.data.groups.length} 个对象 · 各组可重叠，共现仅统计入样文本`,
        rows: [
          ...m.data.groups.map((g) => ({
            label: g.label,
            count: g.selectedCount,
            group: "入样",
            node: `group:${g.id}`,
          })),
          ...m.data.cells.map((c) => ({
            group: c.unit === "sentence" ? "同句共现" : "同文共现",
            label: `${groupLabel(c.groupId)} × ${c.attributeId}`,
            count: c.count,
            unit: c.unit === "sentence" ? "句" : "条内容",
            node: `cell:${c.groupId}:${c.attributeId}`,
          })),
          ...(m.data.groupsExact ?? []).map((g) => ({
            group: "范围内收录",
            label: groupLabel(g.id),
            count: g.count,
          })),
          ...(m.data.overlaps ?? []).map((o) => ({
            group: "样本重叠",
            label: `${groupLabel(o.row)} × ${groupLabel(o.column)}`,
            count: o.count,
          })),
        ],
      };
    }
    case "evidence":
      return {
        summary: `符合索引条件 ${num(m.data.total)} 条 · 本页 ${m.data.items.length} 条`,
        rows: [],
      };
  }
}
export function completeTail(format: "json" | "markdown", tail: string) {
  return format === "json"
    ? tail.trimEnd().endsWith('],"complete":true}')
    : tail.trimEnd().endsWith("<!-- siftline-evidence-export:complete -->");
}
