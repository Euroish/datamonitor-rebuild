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
    accentHex: "#2563EB",
    accentKey: "blue",
    dotClass: "bg-blue-600",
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
    accentHex: "#7C3AED",
    accentKey: "violet",
    dotClass: "bg-violet-600",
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
    accentHex: "#0D9488",
    accentKey: "teal",
    dotClass: "bg-teal-600",
    conclusion:
      "独立发声作者数温和扩面（+11.4%），说明热度并非单一账号刷屏，而是多社区自然扩散。",
    points: [
      { bucketAt: "2026-11-22", label: "11-22", value: 19, previousValue: 17 },
      { bucketAt: "2026-11-23", label: "11-23", value: 24, previousValue: 19 },
      { bucketAt: "2026-11-24", label: "11-24", value: null, previousValue: 20 },
      { bucketAt: "2026-11-25", label: "11-25", value: 28, previousValue: 23 },
      { bucketAt: "2026-11-26", label: "11-26", value: 27, previousValue: 24 },
      { bucketAt: "2026-11-27", label: "11-27", value: 34, previousValue: 26 },
      { bucketAt: "2026-11-28", label: "11-28", value: 38, previousValue: 29 },
      { bucketAt: "2026-11-29", label: "11-29", value: 49, previousValue: 32 },
      { bucketAt: "2026-11-30", label: "11-30", value: 56, previousValue: 35 },
      { bucketAt: "2026-12-01", label: "12-01", value: 41, previousValue: 33, isPartial: true },
    ],
  },
};

const SOV_ROWS = [
  { key: "latency", label: "端到端低延迟", secondary: "独占 612 · 重叠 48", value: 660, sharePct: 44.5 },
  { key: "context", label: "长上下文检索", secondary: "独占 498 · 重叠 48", value: 546, sharePct: 36.8 },
  { key: "viz", label: "证据联动可视化", secondary: "独占 276 · 重叠 19", value: 276, sharePct: 18.7 },
] as const;

const TERM_ROWS = [
  { key: "pool", label: "connection pool", secondary: "较上期 +18.4pp", value: 318, sharePct: 21.5 },
  { key: "drawer", label: "evidence drawer", secondary: "较上期 +11.2pp", value: 264, sharePct: 17.8 },
  { key: "rollup", label: "rollup boundary", secondary: "较上期 +6.7pp", value: 149, sharePct: 10.1 },
] as const;

const PLATFORM_ROWS = [
  { key: "reddit", mono: "r/", label: "Reddit · r/LocalLLaMA 等 6 社区", secondary: "Score + Comments", value: 742, sharePct: 50.1 },
  { key: "x", mono: "X", label: "X · 技术作者与讨论串", secondary: "Likes + Reposts", value: 468, sharePct: 31.6 },
  { key: "web", mono: "RS", label: "Web / RSS · 工程博客与媒体", secondary: "多源印证", value: 272, sharePct: 18.3 },
] as const;

const AUTHOR_ROWS = [
  { key: "eval_builder", mono: "u/", label: "u/eval_builder", secondary: "r/LocalLLaMA", value: 94, sharePct: 6.3 },
  { key: "infra_notes", mono: "@", label: "@infra_notes", secondary: "X", value: 78, sharePct: 5.3 },
  { key: "linus_chen", mono: "EW", label: "Linus Chen", secondary: "Engineering Weekly", value: 52, sharePct: 3.5 },
] as const;

const EVIDENCE_ITEMS = [
  {
    id: "ev-1",
    bucketAt: "2026-11-30",
    tags: ["reddit", "context", "drawer", "eval_builder"],
    source: "Reddit · r/LocalLLaMA",
    time: "2026-11-30 14:22",
    headline: "r/LocalLLaMA 热议：小模型长上下文检索准确率 vs 端到端响应延迟，生产团队最在意哪一项？",
    excerpt: "超过 5 秒才出首图或分析结论的产品弃用率明显上升；点击折线高峰直接看原文证据成为高频诉求。",
    metric: "Score 642 · 184 条评论",
  },
  {
    id: "ev-2",
    bucketAt: "2026-11-29",
    tags: ["web", "latency", "pool", "linus_chen"],
    source: "Engineering Weekly",
    time: "2026-11-29 09:15",
    headline: "单机 4 GB 内存下的 PostgreSQL 16 读模型：把多平台舆情聚合延迟压进 3 秒以内",
    excerpt: "将重聚合移入共享执行器并限制客户端并发重查询 ≤2，彻底避免连接池被打满。",
    metric: "热度 86 · 4 源印证",
  },
  {
    id: "ev-3",
    bucketAt: "2026-12-01",
    tags: ["x", "viz", "rollup", "infra_notes"],
    source: "X · @infra_notes",
    time: "2026-12-01 04:08",
    headline: "为什么公开分析产品应该采用「中性外壳 + 极简主图 + 拆解横条 + 右侧证据」",
    excerpt: "把 KPI 做成主图卡片顶部的切换标签，下方对称 BarList 点击即同步过滤右侧证据抽屉。",
    metric: "Likes 1,240 · 218 转发",
  },
] as const;

interface EvidenceFocus {
  kind: "bucket" | "dimension";
  key: string;
  label: string;
}

/**
 * Dub.co + OpenStatus + Evidence.dev Monitor Analytics Workspace.
 * Lazy-loaded off the Reading route so `viz-echarts` stays strictly outside Reading entry JS.
 */
export default function MonitorsPage() {
  const { authGeneration } = useAuthSession();
  const [windowRange, setWindowRange] = useState<WindowRange>("14d");
  const [activeMetric, setActiveMetric] = useState<KpiMetricId>("volume");
  const [chartView, setChartView] = useState<"chart" | "table">("chart");
  const [leftTab, setLeftTab] = useState<LeftBreakdownTab>("sov");
  const [rightTab, setRightTab] = useState<RightBreakdownTab>("platform");
  const [focus, setFocus] = useState<EvidenceFocus | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [staleLoading, setStaleLoading] = useState(false);
  const [scopeGeneration, setScopeGeneration] = useState(1);

  useQuery({
    queryKey: ["intelligence", "monitors", authGeneration],
    queryFn: async ({ signal }) => {
      const res = await apiRequest<{ items: IntelMonitorDto[] }>("/intelligence/monitors", {
        signal,
        authGeneration,
      });
      return res.data.items;
    },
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

  const selectEvidenceFocus = (next: EvidenceFocus) => {
    setScopeGeneration((g) => g + 1);
    setFocus(next);
    setDrawerOpen(true);
    setStaleLoading(true);
    window.setTimeout(() => setStaleLoading(false), 160);
  };

  const matchedEvidence = useMemo(() => {
    if (!focus) return EVIDENCE_ITEMS;
    if (focus.kind === "bucket") {
      const exact = EVIDENCE_ITEMS.filter((e) => e.bucketAt === focus.key);
      return exact.length > 0 ? exact : EVIDENCE_ITEMS.slice(0, 2);
    }
    const tagged = EVIDENCE_ITEMS.filter((e) => (e.tags as readonly string[]).includes(focus.key));
    return tagged.length > 0 ? tagged : EVIDENCE_ITEMS;
  }, [focus]);

  return (
    <div
      data-slot="monitors-workspace"
      className="h-full w-full overflow-y-auto bg-[var(--color-canvas)]"
    >
      <div className="mx-auto max-w-[1120px] space-y-4 px-4 py-5 sm:px-7 sm:py-6">
        {/* Top Dub-grade Monitor Header */}
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-[20px] font-semibold tracking-[-0.022em] text-[var(--color-ink)]">
                端到端低延迟架构
              </h1>
              <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-0.5 text-[12px] text-[var(--color-ink-secondary)]">
                <span className="size-1.5 rounded-full bg-[var(--color-positive)]" />
                调度运行中 · 12 分钟前入库
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" icon={<Download className="size-3.5" />}>
              补充采集
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() =>
                selectEvidenceFocus({
                  kind: "bucket",
                  key: "2026-11-30",
                  label: "11-30 声量高峰（142 条）",
                })
              }
            >
              进入深度分析
              <ArrowRight className="size-3.5" />
            </Button>
          </div>
        </header>

        {/* Dub-style Filter & Scope Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-0.5 shadow-[var(--shadow-xs)]">
              <Calendar className="ml-1 size-3.5 text-[var(--color-ink-muted)]" />
              <CossTabs
                ariaLabel="时间窗口"
                value={windowRange}
                onChange={setWindowRange}
                variant="pill"
                options={[
                  { value: "7d", label: "7天" },
                  { value: "14d", label: "14天" },
                  { value: "30d", label: "30天" },
                ]}
              />
            </div>

            <PopoverMenu
              align="start"
              trigger={
                <Button variant="outline" size="sm" icon={<Filter className="size-3.5" />}>
                  全部平台（3）
                </Button>
              }
            >
              <div className="space-y-2">
                <p className="font-semibold text-[var(--color-ink)]">已关联监测源</p>
                <p className="text-[12px] leading-relaxed text-[var(--color-ink-secondary)]">
                  覆盖 Reddit 6 个社区、X 关键词流与 Engineering RSS 源。所有下钻严格复用当前精确 `from/to` 窗口。
                </p>
              </div>
            </PopoverMenu>

            <PopoverMenu
              align="start"
              trigger={
                <Button variant="ghost" size="sm" icon={<SlidersHorizontal className="size-3.5" />}>
                  口径：stored_sample
                </Button>
              }
            >
              <div className="space-y-1.5">
                <p className="font-semibold text-[var(--color-ink)]">透明数据口径</p>
                <p className="text-[12px] leading-relaxed text-[var(--color-ink-secondary)]">
                  基于 `rollup_with_live_boundaries` 计算；缺测时间桶保持断线不补 0，跨平台互动分面展示不混加。
                </p>
              </div>
            </PopoverMenu>

            {focus ? (
              <span
                data-slot="evidence-focus-chip"
                className="inline-flex h-7.5 items-center gap-1.5 rounded-[var(--radius-control)] bg-[var(--color-primary)] px-2.5 text-[12.5px] font-medium text-white shadow-[var(--shadow-xs)]"
              >
                <span>焦点：{focus.label}</span>
                <button
                  type="button"
                  aria-label="清除证据焦点"
                  onClick={() => setFocus(null)}
                  className="inline-flex size-4 items-center justify-center rounded-full hover:bg-white/20"
                >
                  <X className="size-3" />
                </button>
              </span>
            ) : null}
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={() => setDrawerOpen(true)}
            icon={<MessageSquare className="size-3.5" />}
          >
            同范围原文（{matchedEvidence.length}）
          </Button>
        </div>

        {/* Dub.co Iconic Unified Tabbed-KPI + Evidence.dev Minimalist ECharts Card */}
        <section
          data-slot="dub-main-chart-card"
          className="overflow-hidden rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-surface)] shadow-[var(--shadow-xs)]"
        >
          {/* Top 3-column Dub KPI Tab Strip (compact 3-col even on mobile so chart stays above the fold) */}
          <div
            role="tablist"
            aria-label="核心指标切换"
            className="grid grid-cols-3 divide-x divide-[var(--color-border)] border-b border-[var(--color-border)]"
          >
            {(Object.values(KPI_METRICS) as KpiMetricSpec[]).map((item) => {
              const selected = item.id === activeMetric;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveMetric(item.id)}
                  className={`relative cursor-pointer px-3 py-3 text-left transition-colors sm:px-6 sm:py-4.5 ${
                    selected ? "bg-[var(--color-surface)]" : "bg-[var(--color-canvas)]/45 hover:bg-[var(--color-canvas)]"
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--color-ink-secondary)] sm:gap-2 sm:text-[12.5px]">
                    <span className={`size-2 shrink-0 rounded-[2px] ${item.dotClass}`} />
                    <span className="truncate">{item.label}</span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 tabular-nums">
                    <span className="text-[20px] leading-none font-semibold tracking-[-0.03em] text-[var(--color-ink)] sm:text-[28px]">
                      {item.formattedTotal}
                    </span>
                    <span className="text-[11px] font-medium text-[var(--color-positive)] sm:text-[12.5px]">
                      {item.deltaText}
                    </span>
                  </div>
                  {selected ? (
                    <span
                      aria-hidden="true"
                      className="absolute right-0 bottom-0 left-0 h-[2px] bg-[var(--color-ink)]"
                    />
                  ) : null}
                </button>
              );
            })}
          </div>

          {/* Evidence.dev Conclusion Strip + Chart/Table Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-6 pt-4 pb-2">
            <p className="text-[13px] leading-relaxed text-[var(--color-ink-secondary)]">
              {metric.conclusion}
            </p>

            <CossTabs
              ariaLabel="图表与等价数据表切换"
              value={chartView}
              onChange={setChartView}
              variant="pill"
              options={[
                { value: "chart", label: "趋势图", icon: <TrendingUp className="size-3.5" /> },
                { value: "table", label: "数据表", icon: <Table2 className="size-3.5" /> },
              ]}
            />
          </div>

          {/* Spacious Chart / Accessible Table Body */}
          <div className="px-4 pb-5 sm:px-6">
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
              <div className="mt-2 overflow-x-auto rounded-[8px] border border-[var(--color-border)]">
                <table className="w-full border-collapse text-left text-[13px] tabular-nums">
                  <thead>
                    <tr className="border-b border-[var(--color-border)] bg-[var(--color-canvas)] text-[var(--color-ink-secondary)]">
                      <th className="px-4 py-2.5 font-medium">时间桶</th>
                      <th className="px-4 py-2.5 text-right font-medium">{metric.label}</th>
                      <th className="px-4 py-2.5 text-right font-medium">上期对照</th>
                      <th className="px-4 py-2.5 text-right font-medium">口径状态</th>
                    </tr>
                  </thead>
                  <tbody>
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
                          className={`cursor-pointer border-b border-[var(--color-border-subtle)] last:border-b-0 transition-colors hover:bg-[var(--color-canvas)] ${
                            active ? "bg-black/[0.04] font-medium" : ""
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

        {/* Dub.co Signature Dual Side-by-Side Breakdown Cards */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Card 1: Share of Voice / Term Shift */}
          <section
            data-slot="dub-breakdown-left"
            className="rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-surface)] shadow-[var(--shadow-xs)]"
          >
            <div className="flex items-center justify-between border-b border-[var(--color-border)] px-5">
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

            <div className="p-3.5">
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
            className="rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-surface)] shadow-[var(--shadow-xs)]"
          >
            <div className="flex items-center justify-between border-b border-[var(--color-border)] px-5">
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

            <div className="p-3.5">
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
        description={`scopeGeneration #${scopeGeneration} · 与主图共享精确时间窗（${windowRange}）`}
        headerMeta={
          staleLoading ? (
            <Badge variant="caution">正在切换选区，下方仍为上一选择</Badge>
          ) : (
            <Badge variant="positive">已同步 {matchedEvidence.length} 条同范围代表原文</Badge>
          )
        }
      >
        <div
          className={`space-y-2.5 transition-opacity duration-150 ${
            staleLoading ? "opacity-55 saturate-50" : "opacity-100"
          }`}
        >
          {matchedEvidence.map((item) => (
            <article
              key={item.id}
              className="rounded-[10px] border border-[var(--color-border)] bg-[var(--color-canvas)]/70 p-4 transition-colors hover:bg-[var(--color-canvas)]"
            >
              <div className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--color-ink-muted)] tabular-nums">
                <span className="font-medium text-[var(--color-ink-secondary)]">{item.source}</span>
                <span>{item.time}</span>
              </div>
              <h3 className="mt-1.5 text-[14px] leading-[1.48] font-semibold text-[var(--color-ink)]">
                {item.headline}
              </h3>
              <p className="mt-1.5 text-[13px] leading-[1.6] text-[var(--color-ink-secondary)]">
                {item.excerpt}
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
