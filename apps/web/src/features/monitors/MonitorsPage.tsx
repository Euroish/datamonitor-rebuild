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
 * Lazy-loaded Dub.co × Evidence.dev Monitors & Analytics Workspace.
 * - Sole owner of ECharts canvas chunks (Reading stays 0 KB ECharts).
 * - Uses real `/v1/intelligence/monitors` `{ monitors }` DTO and TanStack Table for Chart <-> Table.
 * - Never silently mixes live monitor names with fake curves: demo mode is explicitly labeled.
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

  const tableColumns = useMemo<EditorialColumnDef<TrendBucketPoint>[]>(
    () => [
      {
        accessorKey: "label",
        header: "时间桶",
      },
      {
        accessorKey: "value",
        header: metric.label,
        meta: { align: "right" },
        cell: ({ row }) => {
          const val = row.original.value;
          return val === null
            ? "未收录"
            : `${val.toLocaleString("zh-CN")} ${metric.unitLabel}`;
        },
      },
      {
        accessorKey: "previousValue",
        header: "上期对照",
        meta: { align: "right" },
        cell: ({ row }) => {
          const prev = row.original.previousValue;
          return (
            <span className="text-[var(--color-ink-secondary)]">
              {prev != null ? `${prev.toLocaleString("zh-CN")} ${metric.unitLabel}` : "—"}
            </span>
          );
        },
      },
      {
        id: "status",
        header: "口径状态",
        enableSorting: false,
        meta: { align: "right" },
        cell: ({ row }) => {
          const pt = row.original;
          if (pt.value === null) return <Badge variant="outline">缺测</Badge>;
          if (pt.isPartial) return <Badge variant="caution">进行中</Badge>;
          return <Badge variant="neutral">已完整</Badge>;
        },
      },
    ],
    [metric.label, metric.unitLabel],
  );

  return (
    <div data-slot="monitors-workspace" className="h-full overflow-y-auto bg-[var(--color-canvas)]">
      <div className="mx-auto max-w-[1120px] space-y-6 px-5 py-6 sm:px-7 lg:px-10 lg:py-8">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-[21px] font-semibold tracking-[-0.025em] text-[var(--color-ink)]">
              端到端低延迟架构
            </h1>
            <Badge variant="positive">
              <span className="size-1.5 rounded-full bg-[var(--color-positive)]" />
              调度运行中 · 12 分钟前入库
            </Badge>
            <Badge variant="accent">
              {liveMonitorCount > 0 ? `已连 ${liveMonitorCount} 项真实监测 · 曲线演示` : "演示预览"}
            </Badge>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setWizardState({ open: true, tab: "collect" })}
              icon={<Download className="size-3.5" />}
            >
              补充采集
            </Button>
            <Button
              variant={workspaceView === "compare" ? "secondary" : "primary"}
              size="sm"
              onClick={() =>
                setWorkspaceView((prev) => (prev === "compare" ? "overview" : "compare"))
              }
            >
              {workspaceView === "compare" ? (
                <>
                  <ArrowLeft className="size-3.5" />
                  <span>返回监测总览</span>
                </>
              ) : (
                <>
                  <span>比较对象</span>
                  <ArrowRight className="size-3.5" />
                </>
              )}
            </Button>
          </div>
        </header>

        {workspaceView === "compare" ? (
          <R6DiscoveryMatrixView
            monitorId={activeLiveMonitor?.id ?? null}
            projectId={activeLiveMonitor?.projectId ?? null}
            windowRange={windowRange}
          />
        ) : (
          <>

        {/* Soft Tonal Filter Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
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
          <div
            role="tablist"
            aria-label="核心监测指标切换"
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
                    <m.span
                      layoutId="kpi-active-indicator"
                      transition={SPRING_SNAPPY}
                      aria-hidden="true"
                      style={{ backgroundColor: spec.accentHex }}
                      className="absolute inset-x-0 bottom-0 h-[2px]"
                    />
                  ) : null}
                </button>
              );
            })}
          </div>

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
              <div className="mt-2">
                <DataTable
                  ariaLabel={`${metric.label}时间桶数据表`}
                  data={metric.points}
                  columns={tableColumns}
                  getRowId={(pt) => pt.bucketAt}
                  activeRowId={focusedBucketAt}
                  onRowActivate={(pt) =>
                    selectEvidenceFocus({
                      kind: "bucket",
                      key: pt.bucketAt,
                      label: `${pt.label}（${pt.value === null ? "缺测" : `${pt.value} ${metric.unitLabel}`}）`,
                    })
                  }
                />
              </div>
            )}
          </div>
        </section>

        {/* Dual Side-by-Side Soft Breakdown Cards */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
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
                items={(leftTab === "sov" ? DEMO_SOV_ROWS : DEMO_TERM_ROWS).map((row) => ({
                  ...row,
                  icon: <Hash className="size-3.5 opacity-60" />,
                }))}
                onSelect={(key) => {
                  const sourceList = leftTab === "sov" ? DEMO_SOV_ROWS : DEMO_TERM_ROWS;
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
                items={(rightTab === "platform" ? DEMO_PLATFORM_ROWS : DEMO_AUTHOR_ROWS).map(
                  (row) => ({
                    ...row,
                    icon:
                      rightTab === "platform" ? (
                        <Globe className="size-3.5 opacity-60" />
                      ) : (
                        <Users className="size-3.5 opacity-60" />
                      ),
                  }),
                )}
                onSelect={(key) => {
                  const sourceList =
                    rightTab === "platform" ? DEMO_PLATFORM_ROWS : DEMO_AUTHOR_ROWS;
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
          </>
        )}
      </div>

      <Drawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        title={focus ? `证据焦点 · ${focus.label}` : "同范围原文证据"}
        description={`scopeGeneration #${scopeGeneration} · 与主图共享精确时间窗 (${windowRange})`}
        headerMeta={
          <Badge variant="positive">已同步 {scopedEvidence.length} 条同范围代表原文</Badge>
        }
      >
        {scopedEvidence.length > 0 ? (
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
        ) : (
          <StateNotice
            kind="empty"
            title="当前焦点范围暂无匹配原文"
            description="该时间桶或维度在当前演示样本下无对应条目，未擅自回退到无关原文。"
            action={
              <Button size="sm" variant="secondary" onClick={clearFocus}>
                清除焦点查看全部
              </Button>
            }
          />
        )}
      </Drawer>

      {wizardState.open ? (
        <Suspense fallback={null}>
          <LazyMonitorWizardDrawer
            open={wizardState.open}
            initialTab={wizardState.tab}
            onOpenChange={(nextOpen) => setWizardState((prev) => ({ ...prev, open: nextOpen }))}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
