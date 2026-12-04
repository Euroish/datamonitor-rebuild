import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Calendar,
  Download,
  Filter,
  Globe,
  Hash,
  Languages,
  MessageSquare,
  SlidersHorizontal,
  Table2,
  TrendingUp,
  Users,
  X,
} from "lucide-react";
import * as m from "motion/react-m";
import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import type { MonitorOverviewDto, MonitorPostItem } from "@/api/contracts";
import {
  monitorOverviewQueryOptions,
  monitorPostsQueryOptions,
  monitorsListQueryOptions,
} from "@/api/queries";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { PostReaderDrawer, type PostReaderDrawerSeed } from "@/features/reading/PostReaderDrawer";
import {
  useContentTranslations,
  useTranslationPreference,
} from "@/features/translation/useContentTranslations";
import { Badge } from "@/ui/Badge";
import { BarList, type BarListItem } from "@/ui/BarList";
import { Button } from "@/ui/Button";
import { DataTable, type EditorialColumnDef } from "@/ui/DataTable";
import { Drawer } from "@/ui/Drawer";
import { SPRING_SNAPPY } from "@/ui/MotionShell";
import { PopoverMenu } from "@/ui/PopoverMenu";
import { SkeletonBlock } from "@/ui/Skeleton";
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
  dimensionType?: "platform" | "author" | "community" | "term";
  key: string;
  label: string;
  scopeGeneration: number;
}

interface UnifiedKpiSpec {
  id: KpiMetricId;
  label: string;
  unitLabel: string;
  accentHex: string;
  formattedTotal: string;
  deltaText: string;
  conclusion: string;
  points: TrendBucketPoint[];
}

function formatNumber(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return Math.round(n).toLocaleString("zh-CN");
}

function formatDeltaStatus(
  deltaPct: number | null,
  status: "up" | "down" | "flat" | "new" | "unknown",
): string {
  if (status === "unknown") return "对比基线未知";
  if (status === "new") return "本周期新增";
  if (deltaPct === null) return "无上期数据";
  const sign = deltaPct > 0 ? "+" : "";
  return `${sign}${Math.round(deltaPct * 10) / 10}%`;
}

function buildLiveKpiMetrics(overview: MonitorOverviewDto): Record<KpiMetricId, UnifiedKpiSpec> {
  // Aggregate daily timeline buckets across platforms
  const byBucket = new Map<
    string,
    { posts: number; engagement: number; comments: number }
  >();
  for (const row of overview.timeline) {
    const key = row.bucketAt.slice(0, 10);
    const cur = byBucket.get(key) ?? { posts: 0, engagement: 0, comments: 0 };
    cur.posts += row.postCount;
    cur.comments += row.commentCount;
    cur.engagement +=
      (row.sumScore ?? 0) + (row.sumLikes ?? 0) + 2 * (row.sumComments ?? 0);
    byBucket.set(key, cur);
  }
  const sortedKeys = [...byBucket.keys()].sort();
  const toPoints = (pick: (v: { posts: number; engagement: number; comments: number }) => number): TrendBucketPoint[] =>
    sortedKeys.map((day) => ({
      bucketAt: day,
      label: day.slice(5),
      value: pick(byBucket.get(day)!),
    }));

  const sampleNote = `按近 ${overview.window.days} 天已收录的 ${overview.coverage.sampleSize} 篇帖子统计`;

  return {
    volume: {
      id: "volume",
      label: "帖子数",
      unitLabel: "篇",
      accentHex: "#C85A32",
      formattedTotal: formatNumber(overview.kpis.posts.current),
      deltaText: formatDeltaStatus(overview.kpis.posts.deltaPct, overview.kpis.posts.status),
      conclusion: `${sampleNote}，点折线任意日期可直接展开当天原帖。`,
      points: toPoints((v) => v.posts),
    },
    engagement: {
      id: "engagement",
      label: "点赞与评论",
      unitLabel: "互动",
      accentHex: "#2557D6",
      formattedTotal: formatNumber(overview.kpis.totalEngagement.current),
      deltaText: formatDeltaStatus(
        overview.kpis.totalEngagement.deltaPct,
        overview.kpis.totalEngagement.status,
      ),
      conclusion: `${sampleNote}，综合点赞、得分与评论数观察讨论热度波峰。`,
      points: toPoints((v) => Math.round(v.engagement)),
    },
    authors: {
      id: "authors",
      label: "评论数",
      unitLabel: "条",
      accentHex: "#0F766E",
      formattedTotal: formatNumber(overview.kpis.comments.current),
      deltaText: formatDeltaStatus(overview.kpis.comments.deltaPct, overview.kpis.comments.status),
      conclusion: `${sampleNote}，评论数越高通常说明争议或实操讨论越密集。`,
      points: toPoints((v) => v.comments),
    },
  };
}

/**
 * Lazy-loaded Monitors & Topic Comparison Workspace.
 * - Sole owner of monitor ECharts canvas chunks (Reading stays 0 KB ECharts).
 * - Syncs `?id=<monitorId>` and `?view=overview|compare` with URL so sidebar & back button never conflict.
 * - Wires live GET /v1/intelligence/monitors/:id/overview & /posts + universal translation + in-app PostReaderDrawer.
 */
export default function MonitorsPage() {
  const { isAuthenticated, authGeneration, openAuthPrompt } = useAuthSession();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [sampleMonitorMode, setSampleMonitorMode] = useState(false);
  const { preferChinese, toggleMode } = useTranslationPreference();

  const routeMonitorId = searchParams.get("m") ?? searchParams.get("id");
  const workspaceView: "overview" | "compare" =
    searchParams.get("view") === "compare" ? "compare" : "overview";

  const [activeMetric, setActiveMetric] = useState<KpiMetricId>("volume");
  const [windowRange, setWindowRange] = useState<WindowRange>("14d");
  const [chartView, setChartView] = useState<"chart" | "table">("chart");
  const [leftTab, setLeftTab] = useState<LeftBreakdownTab>("sov");
  const [rightTab, setRightTab] = useState<RightBreakdownTab>("platform");
  const [focus, setFocus] = useState<EvidenceFocus | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [scopeGeneration, setScopeGeneration] = useState(1);
  const [readerSeed, setReaderSeed] = useState<PostReaderDrawerSeed | null>(null);
  const [wizardState, setWizardState] = useState<{ open: boolean; tab: MonitorWizardTab }>({
    open: false,
    tab: "monitor",
  });

  const windowDays = windowRange === "7d" ? 7 : windowRange === "30d" ? 30 : 14;

  const monitorsQuery = useQuery(monitorsListQueryOptions(authGeneration, isAuthenticated));
  const liveMonitors = monitorsQuery.data?.monitors ?? [];
  const liveMonitorCount = liveMonitors.length;

  const activeLiveMonitor = useMemo(() => {
    if (liveMonitors.length === 0) return null;
    if (routeMonitorId) {
      const matched = liveMonitors.find((mon) => mon.id === routeMonitorId);
      if (matched) return matched;
    }
    return liveMonitors[0] ?? null;
  }, [liveMonitors, routeMonitorId]);

  const isLiveMode = isAuthenticated && activeLiveMonitor !== null;

  // Reset evidence focus when monitor changes
  useEffect(() => {
    setFocus(null);
    setDrawerOpen(false);
  }, [activeLiveMonitor?.id]);

  const overviewQuery = useQuery(
    monitorOverviewQueryOptions(
      activeLiveMonitor?.id ?? null,
      windowDays,
      authGeneration,
      isLiveMode && workspaceView === "overview",
    ),
  );

  // Build exact shared window.from / window.to for Monitor Posts drawer
  const postsFilterParams = useMemo(() => {
    const ov = overviewQuery.data;
    const base: {
      from?: string;
      to?: string;
      platform?: string;
      community?: string;
      author?: string;
      limit: number;
    } = {
      from: ov?.window.from,
      to: ov?.window.to,
      limit: 30,
    };
    if (focus?.kind === "bucket") {
      base.from = `${focus.key}T00:00:00.000Z`;
      base.to = `${focus.key}T23:59:59.999Z`;
    } else if (focus?.kind === "dimension") {
      if (focus.dimensionType === "platform") base.platform = focus.key;
      if (focus.dimensionType === "author") base.author = focus.key.replace(/^[@u/]+/, "");
      if (focus.dimensionType === "community") base.community = focus.key.replace(/^r\//i, "");
    }
    return base;
  }, [overviewQuery.data, focus]);

  const postsQuery = useQuery(
    monitorPostsQueryOptions(
      activeLiveMonitor?.id ?? null,
      postsFilterParams,
      authGeneration,
      isLiveMode && drawerOpen,
    ),
  );

  const liveKpiMetrics = useMemo(
    () => (overviewQuery.data ? buildLiveKpiMetrics(overviewQuery.data) : null),
    [overviewQuery.data],
  );

  const activeMetricsMap: Record<KpiMetricId, UnifiedKpiSpec> = liveKpiMetrics ?? DEMO_KPI_METRICS;
  const metric = activeMetricsMap[activeMetric];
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

  // Live vs Demo breakdown rows
  const liveBreakdown = useMemo(() => {
    const ov = overviewQuery.data;
    if (!ov) return null;

    const sovRows: BarListItem[] = ov.shareOfVoice.map((row) => ({
      key: row.label,
      label: row.label,
      value: row.mentions,
      sharePct: row.volumeShare * 100,
    }));

    const termTotal = ov.cooccurringTerms.reduce((acc, row) => acc + row.count, 0) || 1;
    const termRows: BarListItem[] = ov.cooccurringTerms.slice(0, 8).map((row) => ({
      key: row.term,
      label: row.term,
      value: row.count,
      sharePct: (row.count / termTotal) * 100,
    }));

    const platMap = new Map<string, number>();
    for (const pt of ov.timeline) {
      platMap.set(pt.platform, (platMap.get(pt.platform) ?? 0) + pt.postCount);
    }
    const platTotal = [...platMap.values()].reduce((a, b) => a + b, 0) || 1;
    const platformRows: BarListItem[] = [...platMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([plat, count]) => ({
        key: plat,
        label: plat === "reddit" ? "Reddit" : plat === "x" ? "X" : plat === "web" ? "文章" : plat,
        value: count,
        sharePct: (count / platTotal) * 100,
      }));

    const authorTotal = ov.topAuthors.reduce((acc, a) => acc + a.postCount, 0) || 1;
    const authorRows: BarListItem[] = ov.topAuthors.slice(0, 8).map((a) => ({
      key: a.handle,
      label: a.displayName ? `${a.displayName} (@${a.handle})` : `@${a.handle}`,
      value: a.postCount,
      sharePct: (a.postCount / authorTotal) * 100,
    }));

    return { sovRows, termRows, platformRows, authorRows };
  }, [overviewQuery.data]);

  const leftRows = liveBreakdown
    ? leftTab === "sov"
      ? liveBreakdown.sovRows.length > 0
        ? liveBreakdown.sovRows
        : liveBreakdown.termRows
      : liveBreakdown.termRows
    : leftTab === "sov"
      ? DEMO_SOV_ROWS
      : DEMO_TERM_ROWS;

  const rightRows = liveBreakdown
    ? rightTab === "platform"
      ? liveBreakdown.platformRows
      : liveBreakdown.authorRows
    : rightTab === "platform"
      ? DEMO_PLATFORM_ROWS
      : DEMO_AUTHOR_ROWS;

  const liveEvidencePosts: MonitorPostItem[] = postsQuery.data?.items ?? [];
  const demoScopedEvidence = useMemo(() => {
    if (!focus) return DEMO_EVIDENCE_ITEMS;
    return DEMO_EVIDENCE_ITEMS.filter((item) =>
      focus.kind === "bucket"
        ? item.bucketAt === focus.key
        : item.dimensionKeys.includes(focus.key),
    );
  }, [focus]);

  // Batch translation for Monitor Evidence Drawer posts
  const drawerPostIds = useMemo(
    () => (isLiveMode ? liveEvidencePosts.map((p) => p.id) : []),
    [isLiveMode, liveEvidencePosts],
  );
  const drawerTranslations = useContentTranslations({
    ids: drawerPostIds,
    variant: "card",
    enabled: drawerOpen && preferChinese && drawerPostIds.length > 0,
  });

  const tableColumns = useMemo<EditorialColumnDef<TrendBucketPoint>[]>(
    () => [
      {
        accessorKey: "label",
        header: "日期",
        cell: ({ row }) => (
          <span className="font-medium text-[var(--color-ink)] tabular-nums">
            {row.original.label}
          </span>
        ),
      },
      {
        accessorKey: "value",
        header: `${metric.label}（${metric.unitLabel}）`,
        meta: { numeric: true },
        cell: ({ row }) => (
          <span className="font-medium tabular-nums">
            {row.original.value === null
              ? "—"
              : row.original.value.toLocaleString("zh-CN")}
          </span>
        ),
      },
      {
        id: "status",
        header: "数据状态",
        cell: ({ row }) =>
          row.original.value === null ? (
            <Badge variant="caution">当天暂无数据</Badge>
          ) : (
            <span className="text-[12px] text-[var(--color-ink-muted)]">可点开看帖子</span>
          ),
      },
    ],
    [metric.label, metric.unitLabel],
  );

  const setWorkspaceView = (nextView: "overview" | "compare") => {
    const next = new URLSearchParams(searchParams);
    if (nextView === "compare") next.set("view", "compare");
    else next.delete("view");
    setSearchParams(next, { replace: false });
  };

  const handleSelectMonitor = (id: string) => {
    const next = new URLSearchParams(searchParams);
    next.set("id", id);
    setSearchParams(next, { replace: false });
  };

  const handleWindowChange = (next: WindowRange) => {
    setWindowRange(next);
    setFocus(null);
    setScopeGeneration((g) => g + 1);
  };

  const handleSelectBucket = (bucketAt: string, label: string) => {
    setFocus({ kind: "bucket", key: bucketAt, label: `${label} 的帖子`, scopeGeneration });
    setDrawerOpen(true);
  };

  const handleSelectDimension = (
    key: string,
    label: string,
    dimensionType?: EvidenceFocus["dimensionType"],
  ) => {
    setFocus({ kind: "dimension", dimensionType, key, label, scopeGeneration });
    setDrawerOpen(true);
  };

  const clearFocus = () => setFocus(null);

  const pageTitle = activeLiveMonitor?.name ?? "产品口碑与讨论监测";

  return (
    <div
      data-slot="monitors-workspace"
      className="h-full w-full overflow-y-auto bg-[var(--color-canvas)]"
    >
      <div className="mx-auto max-w-[1160px] space-y-5 px-5 pt-6 pb-16 sm:px-8">
        {/* Top editorial header: clear title + monitor switcher + actions */}
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-[var(--color-ink)]">
                {pageTitle}
              </h1>
              {isLiveMode ? (
                <Badge variant="positive">实时监测 · {liveMonitorCount} 个追踪中</Badge>
              ) : sampleMonitorMode ? (
                <>
                  <Badge variant="accent">示例监测面板</Badge>
                  <button
                    type="button"
                    onClick={() => setSampleMonitorMode(false)}
                    className="cursor-pointer text-[12px] font-medium text-[var(--color-accent)] underline"
                  >
                    退出示例
                  </button>
                </>
              ) : (
                <Badge variant="neutral">尚未创建监测器</Badge>
              )}
            </div>
            <p className="text-[13px] text-[var(--color-ink-secondary)]">
              {workspaceView === "compare"
                ? "在当前监测里自动提取热议词，并排对比不同对象和维度，点任意格子核对原帖"
                : "点上方指标切换趋势线，点折线上的波峰或下方拆解项，右侧直接展开对应原帖"}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <CossTabs
              ariaLabel="监测视图切换"
              value={workspaceView}
              onChange={setWorkspaceView}
              options={[
                { value: "overview", label: "趋势概览" },
                { value: "compare", label: "话题对比" },
              ]}
            />
            {activeLiveMonitor ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  void navigate(`/explore?monitorId=${encodeURIComponent(activeLiveMonitor.id)}`)
                }
              >
                深度探索与痛点
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setDrawerOpen(false);
                setWizardState({ open: true, tab: "collect" });
              }}
              icon={<Download className="size-3.5" />}
            >
              补抓历史帖子
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                setDrawerOpen(false);
                setWizardState({ open: true, tab: "monitor" });
              }}
            >
              新建监测
            </Button>
          </div>
        </header>

        {/* Live monitor pill switcher when user has multiple monitors */}
        {liveMonitors.length > 1 ? (
          <nav aria-label="切换监测主题" className="flex flex-wrap items-center gap-2">
            {liveMonitors.map((mon) => {
              const active = mon.id === activeLiveMonitor?.id;
              return (
                <button
                  key={mon.id}
                  type="button"
                  onClick={() => handleSelectMonitor(mon.id)}
                  className={`tactile-press cursor-pointer rounded-full px-3 py-1.5 text-[12.5px] transition-all ${
                    active
                      ? "bg-[var(--color-primary)] font-medium text-[var(--color-primary-foreground)] shadow-[var(--shadow-xs)]"
                      : "bg-[var(--color-paper)] text-[var(--color-ink-secondary)] ring-1 ring-[var(--color-border)] hover:text-[var(--color-ink)]"
                  }`}
                >
                  {mon.name}
                </button>
              );
            })}
          </nav>
        ) : null}

        {!isLiveMode && !sampleMonitorMode && !monitorsQuery.isLoading ? (
          <StateNotice
            kind={monitorsQuery.isError ? "error" : "empty"}
            title={
              !isAuthenticated
                ? "登录后创建并管理你的持续监测器"
                : monitorsQuery.isError
                  ? "监测列表加载失败"
                  : "还没有运行中的监测器"
            }
            description={
              !isAuthenticated
                ? "持续监测器会自动按计划抓取你关注的关键词、Subreddit 或 X 账号；免登录也可先去「阅读」或「话题」浏览。"
                : monitorsQuery.isError
                  ? (monitorsQuery.error instanceof Error
                      ? monitorsQuery.error.message
                      : "请稍后重试。")
                  : "输入关键词、r/Subreddit 或 @账号 10 秒预览配额并启动自动监测，也可以先去「好奇心探索」直接分析现有存量。"
            }
            action={
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => {
                    if (!isAuthenticated) {
                      openAuthPrompt("登录后即可创建持续监测与按需补采");
                      return;
                    }
                    setWizardState({ open: true, tab: "monitor" });
                  }}
                >
                  {isAuthenticated ? "新建第一个监测器" : "登录 / 邮箱注册"}
                </Button>
                <Button size="sm" variant="secondary" onClick={() => void navigate("/explore")}>
                  去好奇心探索
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setSampleMonitorMode(true)}>
                  体验示例面板
                </Button>
              </div>
            }
          />
        ) : workspaceView === "compare" ? (
          <R6DiscoveryMatrixView
            monitorId={activeLiveMonitor?.id ?? null}
            windowRange={windowRange}
          />
        ) : isLiveMode && overviewQuery.isLoading ? (
          <div className="space-y-4 rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-6 shadow-[var(--shadow-sheet)] ring-1 ring-[var(--color-border)]">
            <div className="grid grid-cols-3 gap-4">
              <SkeletonBlock className="h-20 w-full" />
              <SkeletonBlock className="h-20 w-full" />
              <SkeletonBlock className="h-20 w-full" />
            </div>
            <SkeletonBlock className="h-[260px] w-full" />
          </div>
        ) : isLiveMode && overviewQuery.isError ? (
          <StateNotice
            kind="error"
            title="监测概览加载失败"
            description={
              overviewQuery.error instanceof Error
                ? overviewQuery.error.message
                : "请检查网络或稍后重试。"
            }
            action={
              <Button size="sm" variant="primary" onClick={() => void overviewQuery.refetch()}>
                重新加载
              </Button>
            }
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
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<SlidersHorizontal className="size-3.5" />}
                    >
                      快速筛选
                    </Button>
                  }
                >
                  <div className="space-y-1">
                    {[
                      {
                        id: "only-reddit",
                        label: "只看 Reddit 帖子",
                        icon: <Globe className="size-3.5" />,
                        onSelect: () => handleSelectDimension("reddit", "Reddit", "platform"),
                      },
                      {
                        id: "only-x",
                        label: "只看 X 帖子",
                        icon: <Hash className="size-3.5" />,
                        onSelect: () => handleSelectDimension("x", "X", "platform"),
                      },
                      {
                        id: "open-drawer",
                        label: "打开原帖列表",
                        icon: <MessageSquare className="size-3.5" />,
                        onSelect: () => setDrawerOpen(true),
                      },
                    ].map((action) => (
                      <button
                        key={action.id}
                        type="button"
                        onClick={action.onSelect}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-[8px] px-2.5 py-2 text-left text-[13px] text-[var(--color-ink)] transition-colors hover:bg-[var(--color-inset)]"
                      >
                        <span className="text-[var(--color-ink-muted)]">{action.icon}</span>
                        <span>{action.label}</span>
                      </button>
                    ))}
                  </div>
                </PopoverMenu>

                {focus ? (
                  <button
                    type="button"
                    data-slot="evidence-focus-chip"
                    onClick={clearFocus}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[var(--color-accent-soft)] px-3 py-1 text-[12px] font-medium text-[var(--color-accent)]"
                  >
                    <Filter className="size-3" />
                    已筛选：{focus.label}
                    <X className="size-3" />
                  </button>
                ) : null}
              </div>

              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setDrawerOpen(true)}
                  icon={<MessageSquare className="size-3.5" />}
                >
                  查看原帖
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setWorkspaceView("compare")}
                  icon={<ArrowRight className="size-3.5" />}
                >
                  进入话题对比
                </Button>
              </div>
            </div>

            {/* Unified 3-KPI Tabbed Trend Sheet */}
            <section
              aria-label="核心趋势指标"
              className="overflow-hidden rounded-[var(--radius-sheet)] bg-[var(--color-paper)] shadow-[var(--shadow-sheet)] ring-1 ring-[var(--color-border)]"
            >
              <div
                role="tablist"
                aria-label="切换趋势指标"
                className="grid grid-cols-1 divide-y divide-[var(--color-border-subtle)] border-b border-[var(--color-border-subtle)] sm:grid-cols-3 sm:divide-x sm:divide-y-0"
              >
                {(["volume", "engagement", "authors"] as const).map((id) => {
                  const spec = activeMetricsMap[id];
                  const isActive = activeMetric === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => setActiveMetric(id)}
                      className={`relative flex cursor-pointer flex-col gap-1 px-6 py-4 text-left transition-colors ${
                        isActive ? "bg-[var(--color-paper)]" : "bg-[var(--color-canvas)]/45 hover:bg-[var(--color-paper)]/75"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[12.5px] text-[var(--color-ink-muted)]">
                        <span className="font-medium">{spec.label}</span>
                        <span className="tabular-nums">{spec.deltaText}</span>
                      </div>
                      <div className="flex items-baseline gap-1.5">
                        <span className="text-[26px] font-semibold tracking-[-0.03em] text-[var(--color-ink)] tabular-nums">
                          {spec.formattedTotal}
                        </span>
                        <span className="text-[12.5px] text-[var(--color-ink-muted)]">
                          {spec.unitLabel}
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
                    height={286}
                    ariaLabel={`${metric.label}趋势折线图`}
                    onPointClick={(pt) => {
                      const target = metric.points[pt.dataIndex];
                      if (target && target.value !== null) {
                        handleSelectBucket(target.bucketAt, target.label);
                      }
                    }}
                  />
                ) : (
                  <DataTable
                    data={metric.points}
                    columns={tableColumns}
                    ariaLabel={`${metric.label}明细表`}
                    getRowId={(row) => row.bucketAt}
                    activeRowId={focusedBucketAt}
                    onRowActivate={(row) => {
                      if (row.value !== null) handleSelectBucket(row.bucketAt, row.label);
                    }}
                  />
                )}
              </div>
            </section>

            {/* Symmetric 2-Column Breakdown Sheet */}
            <section
              aria-label="话题与平台拆解"
              className="grid grid-cols-1 gap-5 lg:grid-cols-2"
            >
              <div className="rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-5 shadow-[var(--shadow-sheet)] ring-1 ring-[var(--color-border)]">
                <div className="mb-4 flex items-center justify-between gap-2">
                  <h2 className="text-[14.5px] font-semibold text-[var(--color-ink)]">
                    {leftTab === "sov" ? "话题占比" : "高频热议词"}
                  </h2>
                  <CossTabs
                    ariaLabel="左侧拆解维度"
                    value={leftTab}
                    onChange={setLeftTab}
                    options={[
                      { value: "sov", label: "话题占比" },
                      { value: "terms", label: "热议词" },
                    ]}
                  />
                </div>
                {leftRows.length > 0 ? (
                  <BarList
                    items={leftRows}
                    accentColor="amber"
                    focusedKey={focusedDimension}
                    onSelect={(key) => {
                      const hit = leftRows.find((r) => r.key === key);
                      handleSelectDimension(key, hit?.label ?? key, "term");
                    }}
                  />
                ) : (
                  <p className="py-8 text-center text-[13px] text-[var(--color-ink-muted)]">
                    当前时间范围内暂无足够词频数据
                  </p>
                )}
              </div>

              <div
                data-slot="dub-breakdown-right"
                className="rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-5 shadow-[var(--shadow-sheet)] ring-1 ring-[var(--color-border)]"
              >
                <div className="mb-4 flex items-center justify-between gap-2">
                  <h2 className="flex items-center gap-1.5 text-[14.5px] font-semibold text-[var(--color-ink)]">
                    {rightTab === "platform" ? (
                      <>
                        <Globe className="size-4 text-[var(--color-ink-muted)]" />
                        <span>平台分布</span>
                      </>
                    ) : (
                      <>
                        <Users className="size-4 text-[var(--color-ink-muted)]" />
                        <span>活跃作者</span>
                      </>
                    )}
                  </h2>
                  <CossTabs
                    ariaLabel="右侧拆解维度"
                    value={rightTab}
                    onChange={setRightTab}
                    options={[
                      { value: "platform", label: "平台" },
                      { value: "authors", label: "作者" },
                    ]}
                  />
                </div>
                {rightRows.length > 0 ? (
                  <BarList
                    items={rightRows}
                    accentColor="blue"
                    focusedKey={focusedDimension}
                    onSelect={(key) => {
                      const hit = rightRows.find((r) => r.key === key);
                      handleSelectDimension(
                        key,
                        hit?.label ?? key,
                        rightTab === "platform" ? "platform" : "author",
                      );
                    }}
                  />
                ) : (
                  <p className="py-8 text-center text-[13px] text-[var(--color-ink-muted)]">
                    当前时间范围内暂无分布记录
                  </p>
                )}
              </div>
            </section>
          </>
        )}
      </div>

      {/* Synchronized Evidence Posts Drawer (supports live posts + translation + in-app reader) */}
      <Drawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        size="wide"
        title={focus ? `对应原帖：${focus.label}` : "当前时间范围原帖"}
        description={`已同步 ${windowRange === "7d" ? "近 7 天" : windowRange === "14d" ? "近 14 天" : "近 30 天"} 时间范围，点击帖子可在站内直接阅读全文与评论。`}
        headerMeta={
          <div className="flex flex-wrap items-center gap-2">
            {focus ? (
              <button
                type="button"
                onClick={clearFocus}
                className="cursor-pointer rounded-full bg-[var(--color-accent-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--color-accent)]"
              >
                清除「{focus.label}」×
              </button>
            ) : null}
            <button
              type="button"
              onClick={toggleMode}
              className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--color-inset)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
            >
              <Languages className="size-3" />
              {preferChinese ? "中文摘要" : "显示原文"}
            </button>
          </div>
        }
      >
        {isLiveMode ? (
          postsQuery.isLoading ? (
            <div className="space-y-3">
              <SkeletonBlock className="h-20 w-full" />
              <SkeletonBlock className="h-20 w-full" />
              <SkeletonBlock className="h-20 w-full" />
            </div>
          ) : postsQuery.isError ? (
            <StateNotice
              kind="error"
              title="原帖加载失败"
              description={
                postsQuery.error instanceof Error ? postsQuery.error.message : "请稍后重试。"
              }
              action={
                <Button size="sm" variant="primary" onClick={() => void postsQuery.refetch()}>
                  重试
                </Button>
              }
            />
          ) : liveEvidencePosts.length === 0 ? (
            <StateNotice
              kind="empty"
              title="这个条件下没有找到帖子"
              description="可以清除筛选，回到当前时间范围查看全部已收录帖子。"
              action={
                focus ? (
                  <Button size="sm" variant="primary" onClick={clearFocus}>
                    查看全部帖子
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div className="divide-y divide-[var(--color-border-subtle)]">
              {liveEvidencePosts.map((post) => {
                const tr = drawerTranslations.map[post.id];
                const showZh = preferChinese && tr?.status === "ready";
                const titleText =
                  (showZh && tr?.title) || post.title || post.cleanExcerpt?.slice(0, 80) || "无标题帖子";
                const summaryText = (showZh && tr?.summary) || post.cleanExcerpt || "";

                return (
                  <article key={post.id} className="space-y-2 py-4 first:pt-0">
                    <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--color-ink-muted)]">
                      <span className="flex items-center gap-1.5 font-medium text-[var(--color-ink-secondary)]">
                        <span>{post.platform.toUpperCase()}</span>
                        {post.communityName ? <span>· {post.communityName}</span> : null}
                        {showZh ? <Badge variant="accent">译</Badge> : null}
                      </span>
                      <span className="tabular-nums">
                        {post.publishedAt ? post.publishedAt.slice(0, 10) : "时间未知"}
                      </span>
                    </div>

                    <div className="flex items-start gap-3">
                      <button
                        type="button"
                        onClick={() =>
                          setReaderSeed({
                            id: post.id,
                            platform: post.platform,
                            title: post.title ?? titleText,
                            snippet: summaryText,
                            url: post.url,
                            publishedAt: post.publishedAt,
                            community: post.communityName,
                            authorHandle: post.authorDisplayName ?? post.authorHandle,
                            imageUrl: post.primaryMediaUrl,
                          })
                        }
                        className="group min-w-0 flex-1 cursor-pointer space-y-1 text-left"
                      >
                        <h3 className="text-[14.5px] leading-[1.45] font-semibold text-[var(--color-ink)] transition-colors group-hover:text-[var(--color-accent)]">
                          {titleText}
                        </h3>
                        {summaryText ? (
                          <p className="line-clamp-2 text-[13px] leading-[1.6] text-[var(--color-ink-secondary)]">
                            {summaryText}
                          </p>
                        ) : null}
                      </button>

                      {post.primaryMediaUrl ? (
                        <img
                          src={post.primaryMediaUrl}
                          alt=""
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="h-[60px] w-[84px] shrink-0 rounded-[8px] bg-[var(--color-inset)] object-cover ring-1 ring-black/[0.05]"
                        />
                      ) : null}
                    </div>

                    <div className="flex items-center justify-between pt-1 text-[12px]">
                      <span className="text-[var(--color-ink-muted)] tabular-nums">
                        {post.metricScore !== null ? `赞 ${post.metricScore}` : `热度 ${Math.round(post.engagementScore)}`}
                        {post.metricComments !== null ? ` · ${post.metricComments} 评论` : ""}
                      </span>
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            setReaderSeed({
                              id: post.id,
                              platform: post.platform,
                              title: post.title ?? titleText,
                              snippet: summaryText,
                              url: post.url,
                              publishedAt: post.publishedAt,
                              community: post.communityName,
                              authorHandle: post.authorDisplayName ?? post.authorHandle,
                              imageUrl: post.primaryMediaUrl,
                            })
                          }
                          icon={<BookOpen className="size-3.5" />}
                        >
                          站内读
                        </Button>
                        {post.url ? (
                          <a
                            href={post.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-medium text-[var(--color-accent)] hover:underline"
                          >
                            <span>原网页</span>
                            <ArrowUpRight className="size-3.5" />
                          </a>
                        ) : null}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )
        ) : demoScopedEvidence.length === 0 ? (
          <StateNotice
            kind="empty"
            title="这个条件下没有找到帖子"
            description="可以清除筛选，回到当前时间范围查看全部演示帖子。"
            action={
              <Button size="sm" variant="primary" onClick={clearFocus}>
                查看全部帖子
              </Button>
            }
          />
        ) : (
          <div className="divide-y divide-[var(--color-border-subtle)]">
            {demoScopedEvidence.map((item) => (
              <article key={item.id} className="space-y-2 py-4 first:pt-0">
                <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--color-ink-muted)]">
                  <span className="font-medium text-[var(--color-ink-secondary)]">
                    {item.platform}
                  </span>
                  <span className="tabular-nums">{item.publishedAt}</span>
                </div>
                <h3 className="text-[14.5px] leading-[1.45] font-semibold text-[var(--color-ink)]">
                  {item.title}
                </h3>
                <p className="text-[13px] leading-[1.6] text-[var(--color-ink-secondary)]">
                  {item.snippet}
                </p>
                <div className="flex items-center justify-between pt-1 text-[12px]">
                  <span className="text-[var(--color-ink-muted)] tabular-nums">{item.metric}</span>
                  <span className="inline-flex items-center gap-1 font-medium text-[var(--color-accent)]">
                    <ArrowRight className="size-3.5" />
                    <span>演示样本</span>
                  </span>
                </div>
              </article>
            ))}
          </div>
        )}
      </Drawer>

      <PostReaderDrawer seed={readerSeed} onClose={() => setReaderSeed(null)} />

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
