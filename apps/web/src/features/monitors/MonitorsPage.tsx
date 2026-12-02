import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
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
import * as m from "motion/react-m";
import { Suspense, lazy, useMemo, useState } from "react";
import { monitorsListQueryOptions } from "@/api/queries";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Badge } from "@/ui/Badge";
import { BarList } from "@/ui/BarList";
import { Button } from "@/ui/Button";
import { DataTable, type EditorialColumnDef } from "@/ui/DataTable";
import { Drawer } from "@/ui/Drawer";
import { SPRING_SNAPPY } from "@/ui/MotionShell";
import { PopoverMenu } from "@/ui/PopoverMenu";
import { StateNotice } from "@/ui/StateNotice";
import { CossTabs } from "@/ui/Tabs";
import { EChartView } from "@/viz/EChartView";
import type { TrendBucketPoint } from "@/viz/charts/trendChart";
import { buildChartOption } from "@/viz/registry";
import {
  DEMO_AUTHOR_ROWS,
  DEMO_EVIDENCE_ITEMS,
  DEMO_KPI_METRICS,
  DEMO_PLATFORM_ROWS,
  DEMO_SOV_ROWS,
  DEMO_TERM_ROWS,
  type KpiMetricId,
} from "./demoMetrics";
import type { MonitorWizardTab } from "./MonitorWizardDrawer";
import { R6DiscoveryMatrixView } from "./R6DiscoveryMatrixView";

const LazyMonitorWizardDrawer = lazy(() => import("./MonitorWizardDrawer"));

type WindowRange = "7d" | "14d" | "30d";
type LeftBreakdownTab = "sov" | "terms";
type RightBreakdownTab = "platform" | "authors";

interface EvidenceFocus {
  kind: "bucket" | "dimension";
  key: string;
  label: string;
  scopeGeneration: number;
}

/**
 * Lazy-loaded Monitors & Topic Comparison Workspace.
 * - Sole owner of monitor ECharts canvas chunks (Reading stays 0 KB ECharts).
 * - Plain Chinese copy: 帖子就是帖子，评论就是评论.
 */
export default function MonitorsPage() {
  const { isAuthenticated, authGeneration } = useAuthSession();
  const [workspaceView, setWorkspaceView] = useState<"overview" | "compare">("overview");
  const [activeMetric, setActiveMetric] = useState<KpiMetricId>("volume");
  const [windowRange, setWindowRange] = useState<WindowRange>("14d");
  const [chartView, setChartView] = useState<"chart" | "table">("chart");
  const [leftTab, setLeftTab] = useState<LeftBreakdownTab>("sov");
  const [rightTab, setRightTab] = useState<RightBreakdownTab>("platform");
  const [focus, setFocus] = useState<EvidenceFocus | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [scopeGeneration, setScopeGeneration] = useState(1);
  const [wizardState, setWizardState] = useState<{ open: boolean; tab: MonitorWizardTab }>({
    open: false,
    tab: "collect",
  });

  const monitorsQuery = useQuery(monitorsListQueryOptions(authGeneration, isAuthenticated));
  const liveMonitors = monitorsQuery.data?.monitors ?? [];
  const liveMonitorCount = liveMonitors.length;
  const activeLiveMonitor = liveMonitors[0] ?? null;

  const metric = DEMO_KPI_METRICS[activeMetric];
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
    if (!focus) return DEMO_EVIDENCE_ITEMS;
    return DEMO_EVIDENCE_ITEMS.filter((item) =>
      focus.kind === "bucket"
        ? item.bucketAt === focus.key
        : item.dimensionKeys.includes(focus.key),
    );
  }, [focus]);

  const tableColumns = useMemo<EditorialColumnDef<TrendBucketPoint>[]>(
    () => [
      {
        accessorKey: "label",
        header: "日期",
        cell: ({ row }) => (
          <span className="font-medium text-[var(--color-ink)]">
            {row.original.label}
            {row.original.isPartial ? (
              <span className="ml-2 rounded-full bg-[var(--color-caution-soft)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--color-caution)]">
                统计中
              </span>
            ) : null}
          </span>
        ),
      },
      {
        accessorKey: "value",
        header: `${metric.label}（${metric.unitLabel}）`,
        meta: { align: "right" },
        cell: ({ row }) =>
          row.original.value === null ? (
            <span className="text-[var(--color-ink-muted)]">当天无记录</span>
          ) : (
            <span className="font-semibold text-[var(--color-ink)]">
              {row.original.value.toLocaleString("zh-CN")}
            </span>
          ),
      },
      {
        accessorKey: "previousValue",
        header: "上一周期",
        meta: { align: "right" },
        cell: ({ row }) =>
          row.original.previousValue !== undefined && row.original.previousValue !== null ? (
            <span className="text-[var(--color-ink-secondary)]">
              {row.original.previousValue.toLocaleString("zh-CN")}
            </span>
          ) : (
            <span className="text-[var(--color-ink-muted)]">—</span>
          ),
      },
      {
        id: "delta",
        header: "变化",
        meta: { align: "right" },
        enableSorting: false,
        cell: ({ row }) => {
          const cur = row.original.value;
          const prev = row.original.previousValue;
          if (cur === null || prev === undefined || prev === null || prev === 0) {
            return <span className="text-[var(--color-ink-muted)]">—</span>;
          }
          const pct = ((cur - prev) / prev) * 100;
          const positive = pct >= 0;
          return (
            <span
              className={
                positive
                  ? "font-medium text-[var(--color-positive)]"
                  : "font-medium text-[var(--color-danger)]"
              }
            >
              {positive ? "+" : ""}
              {pct.toFixed(1)}%
            </span>
          );
        },
      },
    ],
    [metric],
  );

  const handleWindowChange = (next: WindowRange) => {
    setWindowRange(next);
    setFocus(null);
    setScopeGeneration((g) => g + 1);
  };

  const handleSelectBucket = (bucketAt: string, label: string) => {
    setFocus({ kind: "bucket", key: bucketAt, label, scopeGeneration });
    setDrawerOpen(true);
  };

  const handleSelectDimension = (key: string, label: string) => {
    setFocus((prev) =>
      prev?.kind === "dimension" && prev.key === key
        ? null
        : { kind: "dimension", key, label, scopeGeneration },
    );
  };

  const clearFocus = () => setFocus(null);

  const leftItems =
    leftTab === "sov"
      ? DEMO_SOV_ROWS.map((r) => ({ ...r, icon: <Hash className="size-3.5" /> }))
      : DEMO_TERM_ROWS.map((r) => ({ ...r, icon: <TrendingUp className="size-3.5" /> }));

  const rightItems =
    rightTab === "platform"
      ? DEMO_PLATFORM_ROWS.map((r) => ({ ...r, icon: <Globe className="size-3.5" /> }))
      : DEMO_AUTHOR_ROWS.map((r) => ({ ...r, icon: <Users className="size-3.5" /> }));

  return (
    <div
      data-slot="monitors-workspace"
      className="h-full w-full overflow-y-auto bg-[var(--color-canvas)]"
    >
      <div className="mx-auto max-w-[1160px] space-y-5 px-5 pt-6 pb-16 sm:px-8">
        {/* Clean Editorial Header */}
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-[var(--color-ink)]">
                {activeLiveMonitor ? activeLiveMonitor.name : "大模型低延迟推理"}
              </h1>
              <Badge variant="positive">
                <span className="size-1.5 rounded-full bg-[var(--color-positive)]" />
                {activeLiveMonitor
                  ? activeLiveMonitor.enabled
                    ? "自动追踪中"
                    : "已暂停抓取"
                  : "运行中 · 12 分钟前更新"}
              </Badge>
              {isAuthenticated && liveMonitorCount > 0 ? (
                <Badge variant="neutral">已关联 {liveMonitorCount} 个监测</Badge>
              ) : (
                <Badge variant="accent">演示数据</Badge>
              )}
            </div>
            <p className="text-[13px] text-[var(--color-ink-secondary)]">
              {workspaceView === "compare"
                ? "把热议词加进矩阵，点任意格子查看原帖并做人工标记。"
                : "点曲线上任意一天或下方来源条，右侧抽屉直接打开对应原帖。"}
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setWizardState({ open: true, tab: "collect" })}
              icon={<Download className="size-3.5" />}
            >
              补抓历史帖子
            </Button>
            {workspaceView === "compare" ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setWorkspaceView("overview")}
                icon={<ArrowLeft className="size-3.5" />}
              >
                返回趋势总览
              </Button>
            ) : (
              <Button
                variant="primary"
                size="sm"
                onClick={() => setWorkspaceView("compare")}
                icon={<ArrowRight className="size-3.5" />}
              >
                话题对比
              </Button>
            )}
          </div>
        </header>

        {workspaceView === "compare" ? (
          <R6DiscoveryMatrixView
            monitorId={activeLiveMonitor?.id ?? null}
            windowRange={windowRange}
          />
        ) : (
          <>
            {/* Compact Filter Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <div
                  role="group"
                  aria-label="选择统计天数"
                  className="inline-flex h-8.5 items-center rounded-[var(--radius-control)] bg-[var(--color-paper)] p-0.5 shadow-[var(--shadow-xs)] ring-1 ring-[var(--color-border)]"
                >
                  <Calendar className="mx-2 size-3.5 text-[var(--color-ink-muted)]" />
                  {(["7d", "14d", "30d"] as const).map((range) => (
                    <button
                      key={range}
                      type="button"
                      onClick={() => handleWindowChange(range)}
                      className={`h-7 cursor-pointer rounded-[7px] px-2.5 text-[12.5px] font-medium transition-colors ${
                        windowRange === range
                          ? "bg-[var(--color-inset)] text-[var(--color-ink)] shadow-[var(--shadow-xs)]"
                          : "text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]"
                      }`}
                    >
                      {range === "7d" ? "近 7 天" : range === "14d" ? "近 14 天" : "近 30 天"}
                    </button>
                  ))}
                </div>

                <PopoverMenu
                  align="start"
                  trigger={
                    <Button variant="secondary" size="sm" icon={<Filter className="size-3.5" />}>
                      全部平台 (3)
                    </Button>
                  }
                >
                  <div className="space-y-2">
                    <p className="font-semibold text-[var(--color-ink)]">统计范围说明</p>
                    <p className="text-[12px] leading-relaxed text-[var(--color-ink-secondary)]">
                      不同平台的点赞和评论数在下方分开展示，不做混算；上方时间范围与图表、来源分布和原帖抽屉保持完全一致。
                    </p>
                  </div>
                </PopoverMenu>

                <span className="hidden items-center gap-1.5 px-1.5 text-[12px] text-[var(--color-ink-muted)] sm:inline-flex">
                  <SlidersHorizontal className="size-3" />
                  仅统计已收录帖子
                </span>

                {focus ? (
                  <span
                    data-slot="evidence-focus-chip"
                    className="inline-flex h-7.5 items-center gap-1.5 rounded-full bg-[var(--color-primary)] px-3 text-[12px] font-medium text-[var(--color-primary-foreground)] shadow-[var(--shadow-xs)]"
                  >
                    <span>已筛选：{focus.label}</span>
                    <button
                      type="button"
                      onClick={clearFocus}
                      aria-label="清除当前筛选"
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
                相关帖子 ({scopedEvidence.length})
              </Button>
            </div>

            {/* Unified Primary Analytics Sheet */}
            <section
              data-slot="dub-primary-chart-card"
              className="overflow-hidden rounded-[var(--radius-sheet)] bg-[var(--color-paper)] shadow-[var(--shadow-sheet)] ring-1 ring-[var(--color-border)]"
            >
              <div
                role="tablist"
                aria-label="切换查看的指标"
                className="grid grid-cols-3 divide-x divide-[var(--color-border-subtle)] border-b border-[var(--color-border-subtle)]"
              >
                {(["volume", "engagement", "authors"] as const).map((id) => {
                  const spec = DEMO_KPI_METRICS[id];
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
                          ? "bg-[var(--color-paper)]"
                          : "bg-[var(--color-inset)]/45 hover:bg-[var(--color-inset)]/75"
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
                        <m.span
                          layoutId="kpi-tab-underline"
                          transition={SPRING_SNAPPY}
                          aria-hidden="true"
                          style={{ backgroundColor: spec.accentHex }}
                          className="absolute right-0 bottom-0 left-0 h-[2.5px]"
                        />
                      ) : null}
                    </button>
                  );
                })}
              </div>

              <div className="px-6 pt-5 pb-5">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                  <p className="max-w-[66ch] text-[13.5px] leading-[1.6] text-[var(--color-ink-body)]">
                    {metric.conclusion}
                  </p>
                  <CossTabs
                    ariaLabel="图表与明细表切换"
                    value={chartView}
                    onChange={setChartView}
                    options={[
                      { value: "chart", label: "趋势图", icon: <TrendingUp className="size-3.5" /> },
                      { value: "table", label: "明细表", icon: <Table2 className="size-3.5" /> },
                    ]}
                  />
                </div>

                {chartView === "chart" ? (
                  <EChartView
                    option={trendOption}
                    height={276}
                    ariaLabel={`${metric.label}趋势图`}
                    onPointClick={(event) => {
                      const pt = metric.points[event.dataIndex];
                      if (pt && pt.value !== null) {
                        handleSelectBucket(pt.bucketAt, pt.label);
                      }
                    }}
                  />
                ) : (
                  <DataTable
                    data={metric.points}
                    columns={tableColumns}
                    ariaLabel={`${metric.label}每日明细表`}
                    getRowId={(row) => row.bucketAt}
                    activeRowId={focusedBucketAt}
                    onRowActivate={(row) => {
                      if (row.value !== null) {
                        handleSelectBucket(row.bucketAt, row.label);
                      }
                    }}
                  />
                )}

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border-subtle)] pt-3 text-[11.5px] text-[var(--color-ink-muted)]">
                  <span>实线：本期数据 · 虚线：上一周期 · 空心点：当天仍在更新 · 断点：当天无记录</span>
                  <span>点任意一天打开当天原帖</span>
                </div>
              </div>
            </section>

            {/* 2-Column Editorial Breakdown Sheet */}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <section
                aria-label="话题与热词分布"
                className="rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-5 shadow-[var(--shadow-sheet)] ring-1 ring-[var(--color-border)]"
              >
                <div className="mb-4 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-4 text-[13.5px]">
                    <button
                      type="button"
                      onClick={() => setLeftTab("sov")}
                      className={`cursor-pointer pb-1.5 font-medium transition-colors ${
                        leftTab === "sov"
                          ? "border-b-2 border-[var(--color-ink)] text-[var(--color-ink)]"
                          : "text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]"
                      }`}
                    >
                      子话题分布
                    </button>
                    <button
                      type="button"
                      onClick={() => setLeftTab("terms")}
                      className={`cursor-pointer pb-1.5 font-medium transition-colors ${
                        leftTab === "terms"
                          ? "border-b-2 border-[var(--color-ink)] text-[var(--color-ink)]"
                          : "text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]"
                      }`}
                    >
                      上升热词
                    </button>
                  </div>
                  <span className="text-[11.5px] text-[var(--color-ink-muted)]">帖子数 / 占比</span>
                </div>

                <BarList
                  items={leftItems}
                  accentColor={metric.accentKey}
                  focusedKey={focusedDimension}
                  onSelect={(key) => {
                    const hit = leftItems.find((i) => i.key === key);
                    if (hit) handleSelectDimension(hit.key, hit.label);
                  }}
                />
              </section>

              <section
                aria-label="平台与作者分布"
                data-slot="dub-breakdown-right"
                className="rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-5 shadow-[var(--shadow-sheet)] ring-1 ring-[var(--color-border)]"
              >
                <div className="mb-4 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-4 text-[13.5px]">
                    <button
                      type="button"
                      onClick={() => setRightTab("platform")}
                      className={`cursor-pointer pb-1.5 font-medium transition-colors ${
                        rightTab === "platform"
                          ? "border-b-2 border-[var(--color-ink)] text-[var(--color-ink)]"
                          : "text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]"
                      }`}
                    >
                      来源平台
                    </button>
                    <button
                      type="button"
                      onClick={() => setRightTab("authors")}
                      className={`cursor-pointer pb-1.5 font-medium transition-colors ${
                        rightTab === "authors"
                          ? "border-b-2 border-[var(--color-ink)] text-[var(--color-ink)]"
                          : "text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]"
                      }`}
                    >
                      活跃作者
                    </button>
                  </div>
                  <span className="text-[11.5px] text-[var(--color-ink-muted)]">帖子数 / 占比</span>
                </div>

                <BarList
                  items={rightItems}
                  accentColor="violet"
                  focusedKey={focusedDimension}
                  onSelect={(key) => {
                    const hit = rightItems.find((i) => i.key === key);
                    if (hit) handleSelectDimension(hit.key, hit.label);
                  }}
                />
              </section>
            </div>
          </>
        )}
      </div>

      {/* Related Posts Drawer */}
      <Drawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        title={focus ? `${focus.label} · 相关帖子` : "当前时间范围内的帖子"}
        description="按时间范围与点击的图表条件同步筛选，可直接打开原帖核对。"
        headerMeta={
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="neutral">
              {windowRange === "7d" ? "近 7 天" : windowRange === "14d" ? "近 14 天" : "近 30 天"}
            </Badge>
            <Badge variant="neutral">{scopedEvidence.length} 篇帖子</Badge>
            {focus ? (
              <button
                type="button"
                onClick={clearFocus}
                className="cursor-pointer rounded-full bg-[var(--color-accent-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--color-accent)]"
              >
                清除「{focus.label}」×
              </button>
            ) : null}
          </div>
        }
      >
        {scopedEvidence.length === 0 ? (
          <StateNotice
            kind="empty"
            title="这个条件下没有找到帖子"
            description="可以清除筛选，回到当前时间范围查看全部已收录帖子。"
            action={
              <Button size="sm" variant="primary" onClick={clearFocus}>
                查看全部帖子
              </Button>
            }
          />
        ) : (
          <div className="divide-y divide-[var(--color-border-subtle)]">
            {scopedEvidence.map((item) => (
              <article key={item.id} className="space-y-2 py-4 first:pt-0">
                <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--color-ink-muted)]">
                  <span className="font-medium text-[var(--color-ink-secondary)]">
                    {item.platform}
                  </span>
                  <span className="tabular-nums">{item.publishedAt}</span>
                </div>
                <h3 className="text-[14.5px] font-semibold leading-[1.45] text-[var(--color-ink)]">
                  {item.title}
                </h3>
                <p className="text-[13px] leading-[1.6] text-[var(--color-ink-secondary)]">
                  {item.snippet}
                </p>
                <div className="flex items-center justify-between pt-1 text-[12px]">
                  <span className="text-[var(--color-ink-muted)] tabular-nums">
                    {item.metric}
                  </span>
                  <span className="inline-flex items-center gap-1 font-medium text-[var(--color-accent)]">
                    <span>已同步当前范围</span>
                    <ArrowUpRight className="size-3.5" />
                  </span>
                </div>
              </article>
            ))}
          </div>
        )}
      </Drawer>

      {wizardState.open ? (
        <Suspense fallback={null}>
          <LazyMonitorWizardDrawer
            open={wizardState.open}
            initialTab={wizardState.tab}
            onOpenChange={(open) => setWizardState((prev) => ({ ...prev, open }))}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
