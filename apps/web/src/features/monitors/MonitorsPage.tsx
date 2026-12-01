import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  ArrowUpRight,
  Calendar,
  Download,
  Filter,
  Globe,
  Hash,
  MessageSquare,
  SlidersHorizontal,
  Table2,
  TrendingUp,
  Users,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { apiRequest } from "@/api/client";
import type { IntelMonitorDto } from "@/api/contracts";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Badge } from "@/ui/Badge";
import { BarList } from "@/ui/BarList";
import { Button } from "@/ui/Button";
import { Drawer } from "@/ui/Drawer";
import { PopoverMenu } from "@/ui/PopoverMenu";
import { CossTabs } from "@/ui/Tabs";
import { EChartView } from "@/viz/EChartView";
import { buildChartOption } from "@/viz/registry";
import type { TrendBucketPoint } from "@/viz/charts/trendChart";

type KpiMetricId = "volume" | "engagement" | "authors";
type WindowRange = "7d" | "14d" | "30d";
type LeftBreakdownTab = "sov" | "terms";
type RightBreakdownTab = "platform" | "authors";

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

const KPI_METRICS: Record<KpiMetricId, KpiMetricSpec> = {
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

const SOV_ROWS = [
  { key: "latency", label: "端到端低延迟", secondary: "独占 612 · 重叠 48", value: 660, sharePct: 44.5 },
  { key: "context", label: "长上下文检索", secondary: "独占 498 · 重叠 48", value: 546, sharePct: 36.8 },
  { key: "viz", label: "证据联动可视化", secondary: "独占 276 · 重叠 19", value: 276, sharePct: 18.7 },
] as const;

const TERM_ROWS = [
  { key: "read-model", label: "read model / 读模型", secondary: "+186% 较上期", value: 412, sharePct: 27.8 },
  { key: "evidence-drawer", label: "evidence drawer", secondary: "+94% 较上期", value: 318, sharePct: 21.5 },
  { key: "retry-after", label: "202 Retry-After", secondary: "+61% 较上期", value: 229, sharePct: 15.4 },
] as const;

const PLATFORM_ROWS = [
  { key: "reddit", label: "Reddit · r/LocalLLaMA 等 6 社区", secondary: "Score + Comments", value: 742, sharePct: 50.1 },
  { key: "x", label: "X · 技术作者与讨论串", secondary: "Likes + Reposts", value: 468, sharePct: 31.6 },
  { key: "web", label: "Web / RSS · 工程博客与媒体", secondary: "多源印证", value: 272, sharePct: 18.3 },
] as const;

const AUTHOR_ROWS = [
  { key: "quant_builder", label: "u/quant_builder", secondary: "Reddit · 14 帖", value: 184, sharePct: 12.4 },
  { key: "infra_notes", label: "@infra_notes", secondary: "X · 9 讨论串", value: 146, sharePct: 9.8 },
  { key: "linus_chen", label: "Linus Chen", secondary: "Engineering Weekly", value: 112, sharePct: 7.5 },
] as const;

interface EvidenceItem {
  id: string;
  bucketAt: string;
  dimensionKeys: string[];
  platform: string;
  title: string;
  snippet: string;
  metric: string;
  publishedAt: string;
}

const EVIDENCE_ITEMS: readonly EvidenceItem[] = [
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

interface EvidenceFocus {
  kind: "bucket" | "dimension";
  key: string;
  label: string;
  scopeGeneration: number;
}

/**
 * Lazy-loaded Dub.co × Evidence.dev Monitors & Analytics Workspace harmonized with warm paper surfaces.
 * Contains the sole ECharts canvas path (keeps Reading landing bundle 0 KB ECharts).
 */
export default function MonitorsPage() {
  const { session } = useAuthSession();
  const [activeMetric, setActiveMetric] = useState<KpiMetricId>("volume");
  const [windowRange, setWindowRange] = useState<WindowRange>("14d");
  const [chartView, setChartView] = useState<"chart" | "table">("chart");
  const [leftTab, setLeftTab] = useState<LeftBreakdownTab>("sov");
  const [rightTab, setRightTab] = useState<RightBreakdownTab>("platform");
  const [focus, setFocus] = useState<EvidenceFocus | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [scopeGeneration, setScopeGeneration] = useState(1);

  const monitorsQuery = useQuery({
    queryKey: ["intelligence", "monitors"],
    queryFn: async ({ signal }) => {
      const res = await apiRequest<{ items: IntelMonitorDto[] }>("/intelligence/monitors", {
        signal,
      });
      return res.kind === "ok" ? res.data : { items: [] };
    },
    enabled: Boolean(session?.authenticated),
    staleTime: 60_000,
    retry: false,
  });

  const metric = KPI_METRICS[activeMetric];
  const focusedBucketAt = focus?.kind === "bucket" ? focus.key : null;
  const focusedDimension = focus?.kind === "dimension" ? focus.key : null;

  const trendOption = useMemo(
    () =>
      buildChartOption("monitor-trend", {
        seriesName: metric.label,
        unitLabel: metric.unitLabel,
        accentHex: metric.accentHex,
        points: metric.points,
        focusedBucketAt,
      }),
    [metric, focusedBucketAt],
  );

  const scopedEvidence = useMemo(() => {
    if (!focus) return EVIDENCE_ITEMS;
    const filtered = EVIDENCE_ITEMS.filter((item) =>
      focus.kind === "bucket"
        ? item.bucketAt === focus.key
        : item.dimensionKeys.includes(focus.key),
    );
    return filtered.length > 0 ? filtered : EVIDENCE_ITEMS;
  }, [focus]);

  const selectEvidenceFocus = (next: Omit<EvidenceFocus, "scopeGeneration">) => {
    setScopeGeneration((gen) => {
      const nextGen = gen + 1;
      setFocus({ ...next, scopeGeneration: nextGen });
      return nextGen;
    });
    setDrawerOpen(true);
  };

  const clearFocus = () => {
    setFocus(null);
    setScopeGeneration((gen) => gen + 1);
  };

  const activeMonitorName = monitorsQuery.data?.items?.[0]?.name ?? "端到端低延迟架构";

  return (
    <div data-slot="monitors-workspace" className="h-full overflow-y-auto bg-[var(--color-canvas)]">
      <div className="mx-auto max-w-[1120px] space-y-6 px-5 py-6 sm:px-7 lg:px-10 lg:py-8">
        {/* Clean Editorial Header */}
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-[21px] font-semibold tracking-[-0.025em] text-[var(--color-ink)]">
              {activeMonitorName}
            </h1>
            <Badge variant="positive">
              <span className="size-1.5 rounded-full bg-[var(--color-positive)]" />
              调度运行中 · 12 分钟前入库
            </Badge>
          </div>

          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" icon={<Download className="size-3.5" />}>
              补充采集
            </Button>
            <Button variant="primary" size="sm">
              <span>进入深度分析</span>
              <ArrowRight className="size-3.5" />
            </Button>
          </div>
        </header>

        {/* Soft Tonal Filter Toolbar (zero harsh wireframe boxes) */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {/* Soft Tonal Window Switcher */}
            <div className="inline-flex items-center gap-0.5 rounded-[10px] bg-[var(--color-inset)] p-0.5">
              <span className="inline-flex items-center px-2 text-[var(--color-ink-muted)]">
                <Calendar className="size-3.5" />
              </span>
              {(["7d", "14d", "30d"] as const).map((range) => (
                <button
                  key={range}
                  type="button"
                  onClick={() => {
                    setWindowRange(range);
                    clearFocus();
                  }}
                  className={`h-7 cursor-pointer rounded-[8px] px-2.5 text-[12.5px] font-medium transition-all tabular-nums ${
                    windowRange === range
                      ? "bg-[var(--color-surface)] text-[var(--color-ink)] shadow-[var(--shadow-tile)]"
                      : "text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
                  }`}
                >
                  {range === "7d" ? "7天" : range === "14d" ? "14天" : "30天"}
                </button>
              ))}
            </div>

            {/* Platform filter popover */}
            <PopoverMenu
              align="start"
              trigger={
                <Button variant="secondary" size="sm" icon={<Filter className="size-3.5" />}>
                  全部平台 (3)
                </Button>
              }
            >
              <div className="space-y-2.5">
                <p className="font-semibold text-[var(--color-ink)]">样本平台范围</p>
                <p className="text-[12px] leading-relaxed text-[var(--color-ink-secondary)]">
                  跨平台互动数始终分面展示，不做失真简单相加；时间窗与筛选参数与下方主图、拆解条及证据抽屉严格同步。
                </p>
              </div>
            </PopoverMenu>

            <span className="hidden items-center gap-1.5 px-1.5 text-[12px] text-[var(--color-ink-muted)] sm:inline-flex">
              <SlidersHorizontal className="size-3" />
              口径: stored_sample
            </span>

            {focus ? (
              <span
                data-slot="evidence-focus-chip"
                className="inline-flex h-7.5 items-center gap-1.5 rounded-full bg-[var(--color-primary)] px-3 text-[12px] font-medium text-[var(--color-primary-foreground)] shadow-[var(--shadow-xs)]"
              >
                <span>焦点: {focus.label}</span>
                <button
                  type="button"
                  onClick={clearFocus}
                  aria-label="清除证据焦点"
                  className="ml-0.5 cursor-pointer rounded-full p-0.5 hover:bg-white/15"
                >
                  <X className="size-3" />
                </button>
              </span>
            ) : null}
          </div>

          <Button
            variant="secondary"
            size="sm"
            onClick={() => setDrawerOpen(true)}
            icon={<MessageSquare className="size-3.5" />}
          >
            同范围原文 ({scopedEvidence.length})
          </Button>
        </div>

        {/* Dub.co × Evidence.dev Soft Floating Analytics Sheet */}
        <section
          data-slot="dub-primary-chart-card"
          className="overflow-hidden rounded-[var(--radius-sheet)] bg-[var(--color-surface)] shadow-[var(--shadow-sheet)] ring-1 ring-[var(--color-border)]"
        >
          {/* 3-column Unified KPI Tab Strip */}
          <div
            role="tablist"
            aria-label="核心监测指标切换"
            className="grid grid-cols-3 divide-x divide-[var(--color-border-subtle)] border-b border-[var(--color-border-subtle)]"
          >
            {(["volume", "engagement", "authors"] as const).map((id) => {
              const spec = KPI_METRICS[id];
              const isActive = activeMetric === id;
              return (
                <button
                  key={id}
                  role="tab"
                  type="button"
                  aria-selected={isActive}
                  onClick={() => setActiveMetric(id)}
                  className={`relative flex cursor-pointer flex-col gap-1 px-3.5 py-4 text-left transition-colors outline-none sm:px-6 sm:py-5 ${
                    isActive
                      ? "bg-[var(--color-surface)]"
                      : "bg-[var(--color-canvas)]/55 hover:bg-[var(--color-canvas)]/90"
                  }`}
                >
                  <div className="flex items-center gap-2 text-[12px] font-medium text-[var(--color-ink-secondary)] sm:text-[12.5px]">
                    <span className={`size-2 shrink-0 rounded-[3px] ${spec.dotClass}`} />
                    <span className="truncate">{spec.label}</span>
                  </div>
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 tabular-nums">
                    <span className="text-[20px] font-semibold tracking-[-0.03em] text-[var(--color-ink)] sm:text-[27px]">
                      {spec.formattedTotal}
                    </span>
                    <span className="text-[11.5px] font-medium text-[var(--color-positive)] sm:text-[12.5px]">
                      {spec.deltaText}
                    </span>
                  </div>
                  {isActive ? (
                    <span
                      aria-hidden="true"
                      style={{ backgroundColor: spec.accentHex }}
                      className="absolute inset-x-0 bottom-0 h-[2px]"
                    />
                  ) : null}
                </button>
              );
            })}
          </div>

          {/* Evidence.dev Conclusion Strip + Chart/Table Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-6 pt-5 pb-2">
            <p className="max-w-3xl text-[13.5px] leading-relaxed text-[var(--color-ink-secondary)]">
              {metric.conclusion}
            </p>
            <CossTabs
              ariaLabel="图表与数据表切换"
              value={chartView}
              onChange={setChartView}
              options={[
                { value: "chart", label: "趋势图", icon: <TrendingUp className="size-3.5" /> },
                { value: "table", label: "数据表", icon: <Table2 className="size-3.5" /> },
              ]}
            />
          </div>

          {/* Minimalist Evidence.dev Canvas or Keyboard-Accessible Table */}
          <div className="px-4 pt-1 pb-6 sm:px-6">
            {chartView === "chart" ? (
              <EChartView
                option={trendOption}
                height={310}
                ariaLabel={`${metric.label}趋势图`}
                onPointClick={(ev) => {
                  const pt = metric.points[ev.dataIndex];
                  if (!pt) return;
                  selectEvidenceFocus({
                    kind: "bucket",
                    key: pt.bucketAt,
                    label:
                      pt.value === null
                        ? `${pt.label}（缺测桶）`
                        : `${pt.label}（${pt.value.toLocaleString("zh-CN")} ${metric.unitLabel}）`,
                  });
                }}
              />
            ) : (
              <div className="mt-2 overflow-x-auto rounded-[12px] bg-[var(--color-canvas)] ring-1 ring-[var(--color-border-subtle)]">
                <table className="w-full border-collapse text-left text-[13px] tabular-nums">
                  <thead>
                    <tr className="border-b border-[var(--color-border-subtle)] text-[var(--color-ink-muted)]">
                      <th className="px-4 py-2.5 font-medium">时间桶</th>
                      <th className="px-4 py-2.5 text-right font-medium">{metric.label}</th>
                      <th className="px-4 py-2.5 text-right font-medium">上期对照</th>
                      <th className="px-4 py-2.5 text-right font-medium">口径状态</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--color-border-subtle)] bg-[var(--color-surface)]">
                    {metric.points.map((pt) => {
                      const active = pt.bucketAt === focusedBucketAt;
                      return (
                        <tr
                          key={pt.bucketAt}
                          tabIndex={0}
                          onClick={() =>
                            selectEvidenceFocus({
                              kind: "bucket",
                              key: pt.bucketAt,
                              label: `${pt.label}（${pt.value === null ? "缺测" : `${pt.value} ${metric.unitLabel}`}）`,
                            })
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              selectEvidenceFocus({
                                kind: "bucket",
                                key: pt.bucketAt,
                                label: `${pt.label}（${pt.value === null ? "缺测" : `${pt.value} ${metric.unitLabel}`}）`,
                              });
                            }
                          }}
                          className={`cursor-pointer transition-colors hover:bg-[var(--color-canvas)] ${
                            active ? "bg-[var(--color-inset)] font-medium" : ""
                          }`}
                        >
                          <td className="px-4 py-2.5">{pt.label}</td>
                          <td className="px-4 py-2.5 text-right">
                            {pt.value === null
                              ? "未收录"
                              : `${pt.value.toLocaleString("zh-CN")} ${metric.unitLabel}`}
                          </td>
                          <td className="px-4 py-2.5 text-right text-[var(--color-ink-secondary)]">
                            {pt.previousValue != null
                              ? `${pt.previousValue.toLocaleString("zh-CN")} ${metric.unitLabel}`
                              : "—"}
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            {pt.value === null ? (
                              <Badge variant="outline">缺测</Badge>
                            ) : pt.isPartial ? (
                              <Badge variant="caution">进行中</Badge>
                            ) : (
                              <Badge variant="neutral">已完整</Badge>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>

        {/* Dual Side-by-Side Soft Breakdown Cards */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {/* Card 1: Share of Voice / Term Shift */}
          <section
            data-slot="dub-breakdown-left"
            className="rounded-[var(--radius-sheet)] bg-[var(--color-surface)] shadow-[var(--shadow-sheet)] ring-1 ring-[var(--color-border)]"
          >
            <div className="flex items-center justify-between border-b border-[var(--color-border-subtle)] px-5">
              <CossTabs
                ariaLabel="主题与词频拆解"
                value={leftTab}
                onChange={setLeftTab}
                variant="underline"
                options={[
                  { value: "sov", label: "声量对比" },
                  { value: "terms", label: "高频词漂移" },
                ]}
              />
              <span className="text-[11.5px] font-medium text-[var(--color-ink-muted)]">
                讨论数 / 占比
              </span>
            </div>

            <div className="p-4">
              <BarList
                accentColor={metric.accentKey}
                focusedKey={focusedDimension}
                items={(leftTab === "sov" ? SOV_ROWS : TERM_ROWS).map((row) => ({
                  ...row,
                  icon: <Hash className="size-3.5 opacity-60" />,
                }))}
                onSelect={(key) => {
                  const sourceList = leftTab === "sov" ? SOV_ROWS : TERM_ROWS;
                  const found = sourceList.find((r) => r.key === key);
                  if (found) {
                    selectEvidenceFocus({
                      kind: "dimension",
                      key: found.key,
                      label: `${found.label}（${found.value} 条）`,
                    });
                  }
                }}
              />
            </div>
          </section>

          {/* Card 2: Platforms & Communities / Top Authors */}
          <section
            data-slot="dub-breakdown-right"
            className="rounded-[var(--radius-sheet)] bg-[var(--color-surface)] shadow-[var(--shadow-sheet)] ring-1 ring-[var(--color-border)]"
          >
            <div className="flex items-center justify-between border-b border-[var(--color-border-subtle)] px-5">
              <CossTabs
                ariaLabel="来源与作者拆解"
                value={rightTab}
                onChange={setRightTab}
                variant="underline"
                options={[
                  { value: "platform", label: "平台与社区" },
                  { value: "authors", label: "核心作者" },
                ]}
              />
              <span className="text-[11.5px] font-medium text-[var(--color-ink-muted)]">
                讨论数 / 占比
              </span>
            </div>

            <div className="p-4">
              <BarList
                accentColor={metric.accentKey}
                focusedKey={focusedDimension}
                items={(rightTab === "platform" ? PLATFORM_ROWS : AUTHOR_ROWS).map((row) => ({
                  ...row,
                  icon:
                    rightTab === "platform" ? (
                      <Globe className="size-3.5 opacity-60" />
                    ) : (
                      <Users className="size-3.5 opacity-60" />
                    ),
                }))}
                onSelect={(key) => {
                  const sourceList = rightTab === "platform" ? PLATFORM_ROWS : AUTHOR_ROWS;
                  const found = sourceList.find((r) => r.key === key);
                  if (found) {
                    selectEvidenceFocus({
                      kind: "dimension",
                      key: found.key,
                      label: `${found.label}（${found.value} 条）`,
                    });
                  }
                }}
              />
            </div>
          </section>
        </div>
      </div>

      {/* Synchronized Vaul Evidence Drawer */}
      <Drawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        title={focus ? `证据焦点 · ${focus.label}` : "同范围原文证据"}
        description={`scopeGeneration #${scopeGeneration} · 与主图共享精确时间窗 (${windowRange})`}
        headerMeta={
          <Badge variant="positive">已同步 {scopedEvidence.length} 条同范围代表原文</Badge>
        }
      >
        <div className="space-y-3">
          {scopedEvidence.map((item) => (
            <article
              key={item.id}
              className="rounded-[var(--radius-tile)] bg-[var(--color-canvas)] p-4 transition-colors hover:bg-[var(--color-inset)]"
            >
              <div className="mb-1.5 flex items-center justify-between gap-2 text-[11.5px] text-[var(--color-ink-muted)] tabular-nums">
                <span className="font-medium text-[var(--color-ink-secondary)]">
                  {item.platform}
                </span>
                <span>{item.publishedAt}</span>
              </div>
              <h3 className="text-[14px] leading-snug font-semibold text-[var(--color-ink)]">
                {item.title}
              </h3>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--color-ink-secondary)]">
                {item.snippet}
              </p>
              <div className="mt-3 flex items-center justify-between text-[12px] text-[var(--color-ink-muted)] tabular-nums">
                <span>{item.metric}</span>
                <span className="inline-flex items-center gap-1 font-medium text-[var(--color-ink)]">
                  查看完整讨论串
                  <ArrowUpRight className="size-3.5" />
                </span>
              </div>
            </article>
          ))}
        </div>
      </Drawer>
    </div>
  );
}
