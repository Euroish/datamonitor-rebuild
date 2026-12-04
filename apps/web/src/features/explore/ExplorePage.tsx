import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Clock,
  Compass,
  Download,
  FileJson,
  FileText,
  Flame,
  Languages,
  Layers,
  Loader2,
  Play,
  Radar,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  TrendingUp,
  Zap,
} from "lucide-react";
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { toast } from "sonner";
import { ApiError } from "@/api/client";
import type {
  AdhocResearchScopeRequest,
  DeepDiscoveryPreviewResponse,
  DeepDiscoverySummary,
  L3SentimentSummary,
  L3TopicSummary,
  NeedBucket,
  ResearchEvidenceExportFormat,
  ResearchTaskTypeValue,
} from "@/api/contracts";
import { monitorsListQueryOptions } from "@/api/queries";
import {
  cancelResearchTask,
  downloadResearchEvidenceExport,
  previewAdhocDiscovery,
  previewMonitorDiscovery,
  researchTaskResultQueryOptions,
  researchTasksBasePath,
  researchTasksListQueryOptions,
  researchTaskStatusQueryOptions,
  retryResearchTask,
  submitResearchTask,
  type ResearchTaskScopeTarget,
} from "@/api/researchApi";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { PostReaderDrawer, type PostReaderDrawerSeed } from "@/features/reading/PostReaderDrawer";
import { useTranslationPreference } from "@/features/translation/useContentTranslations";
import { useResearchTranslations } from "@/features/translation/useResearchTranslations";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { SkeletonBlock } from "@/ui/Skeleton";
import { StateNotice } from "@/ui/StateNotice";
import { CossTabs } from "@/ui/Tabs";
import { SentimentSummaryPanel, TopicSummaryPanel } from "./ExploreAnalyticsPanels";
import { ExploreEvidenceDrawer } from "./ExploreEvidenceDrawer";
import { CURIOSITY_STARTERS, SAMPLE_DISCOVERY_SUMMARY } from "./exploreModel";
import { ExplorePainPointsView } from "./ExplorePainPointsView";
import { ExploreVerdictCards } from "./ExploreVerdictCards";

const LazyMonitorWizardDrawer = lazy(() => import("@/features/monitors/MonitorWizardDrawer"));

type ExplorePerspective = "curiosity" | "pain_points";
type WindowOption = "7d" | "30d" | "all";
type PlatformOption = "all" | "reddit" | "x" | "web";

function buildWindowFrom(windowOpt: WindowOption): string | undefined {
  if (windowOpt === "all") return undefined;
  const days = windowOpt === "7d" ? 7 : 30;
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

function isDeepDiscoverySummary(summary: unknown): summary is DeepDiscoverySummary {
  return Boolean(
    summary &&
      typeof summary === "object" &&
      "taskType" in summary &&
      (summary as { taskType?: string }).taskType === "discovery",
  );
}

function isSentimentSummary(summary: unknown): summary is L3SentimentSummary {
  return Boolean(
    summary &&
      typeof summary === "object" &&
      "taskType" in summary &&
      (summary as { taskType?: string }).taskType === "sentiment",
  );
}

function isTopicSummary(summary: unknown): summary is L3TopicSummary {
  return Boolean(
    summary &&
      typeof summary === "object" &&
      "taskType" in summary &&
      (summary as { taskType?: string }).taskType === "topic_modeling",
  );
}

function taskTypeLabel(taskType: ResearchTaskTypeValue): string {
  if (taskType === "sentiment") return "情绪";
  if (taskType === "topic_modeling") return "主题";
  return "探索";
}

export default function ExplorePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const { authGeneration, isAuthenticated, openAuthPrompt } = useAuthSession();
  const { preferChinese, toggleMode } = useTranslationPreference();

  const initialQ = searchParams.get("q") ?? "";
  const initialCommunity = searchParams.get("community") ?? "";
  const monitorIdParam = searchParams.get("monitorId");

  const [queryInput, setQueryInput] = useState(initialQ);
  const [communityFilter, setCommunityFilter] = useState(initialCommunity);
  const [windowOpt, setWindowOpt] = useState<WindowOption>("30d");
  const [platformOpt, setPlatformOpt] = useState<PlatformOption>("all");
  const [painSignalOnly, setPainSignalOnly] = useState(false);
  const [launchTaskType, setLaunchTaskType] = useState<ResearchTaskTypeValue>("discovery");

  const [perspective, setPerspective] = useState<ExplorePerspective>("curiosity");
  const [activeBucket, setActiveBucket] = useState<NeedBucket | null>(null);
  const [drawerBucket, setDrawerBucket] = useState<NeedBucket | null>(null);
  const [readerSeed, setReaderSeed] = useState<PostReaderDrawerSeed | null>(null);
  const [collectWizardOpen, setCollectWizardOpen] = useState(false);
  const [sampleMode, setSampleMode] = useState(false);

  const [previewState, setPreviewState] = useState<{
    loading: boolean;
    data: DeepDiscoveryPreviewResponse | null;
    error: string | null;
  }>({ loading: false, data: null, error: null });

  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<ResearchEvidenceExportFormat | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);

  const scopeTarget: ResearchTaskScopeTarget = useMemo(
    () => (monitorIdParam ? { kind: "monitor", monitorId: monitorIdParam } : { kind: "adhoc" }),
    [monitorIdParam],
  );

  // Sync URL query param changes (e.g. one-hop from Reading/Topics/Monitors)
  useEffect(() => {
    const q = searchParams.get("q") ?? "";
    const comm = searchParams.get("community") ?? "";
    if (q !== queryInput) setQueryInput(q);
    if (comm !== communityFilter) setCommunityFilter(comm);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  const buildScope = useCallback(
    (overrideQuery?: string, overrideCommunity?: string): AdhocResearchScopeRequest => {
      const q = (overrideQuery ?? queryInput).trim();
      const comm = (overrideCommunity ?? communityFilter).trim();
      return {
        ...(q && scopeTarget.kind === "adhoc" ? { query: q } : {}),
        ...(comm ? { communities: [comm] } : {}),
        ...(platformOpt !== "all" ? { platforms: [platformOpt] } : {}),
        ...(windowOpt !== "all" ? { from: buildWindowFrom(windowOpt) } : {}),
        ...(painSignalOnly ? { signal: "pain" as const } : {}),
      };
    },
    [queryInput, communityFilter, platformOpt, windowOpt, painSignalOnly, scopeTarget.kind],
  );

  const monitorsQuery = useQuery(monitorsListQueryOptions(authGeneration, isAuthenticated));
  const liveMonitors = monitorsQuery.data?.monitors ?? [];

  // Recent tasks list (authenticated only)
  const tasksListQuery = useQuery(
    researchTasksListQueryOptions(scopeTarget, authGeneration, isAuthenticated),
  );
  const recentTasks = useMemo(
    () => tasksListQuery.data?.tasks ?? [],
    [tasksListQuery.data],
  );

  // Auto-select latest completed task if none selected yet and user didn't enter a fresh query
  useEffect(() => {
    if (!activeTaskId && !sampleMode && recentTasks.length > 0 && !initialQ) {
      setActiveTaskId(recentTasks[0]!.id);
    }
  }, [activeTaskId, sampleMode, recentTasks, initialQ]);

  const taskStatusQuery = useQuery(
    researchTaskStatusQueryOptions(
      scopeTarget,
      activeTaskId,
      authGeneration,
      isAuthenticated && Boolean(activeTaskId) && !sampleMode,
    ),
  );
  const activeTask = taskStatusQuery.data?.task ?? null;
  const isTaskRunning = activeTask?.status === "queued" || activeTask?.status === "running";
  const isTaskReady = activeTask?.status === "succeeded" && activeTask.resultAvailable;

  const taskResultQuery = useQuery(
    researchTaskResultQueryOptions(
      scopeTarget,
      activeTaskId,
      authGeneration,
      isAuthenticated && Boolean(activeTaskId) && Boolean(isTaskReady) && !sampleMode,
    ),
  );

  const liveSummary = useMemo(() => {
    const raw = taskResultQuery.data?.result.summary;
    return isDeepDiscoverySummary(raw) ? raw : null;
  }, [taskResultQuery.data]);

  const liveSentimentSummary = useMemo(() => {
    const raw = taskResultQuery.data?.result.summary;
    return isSentimentSummary(raw) ? raw : null;
  }, [taskResultQuery.data]);

  const liveTopicSummary = useMemo(() => {
    const raw = taskResultQuery.data?.result.summary;
    return isTopicSummary(raw) ? raw : null;
  }, [taskResultQuery.data]);

  const activeSummary: DeepDiscoverySummary | null = sampleMode
    ? SAMPLE_DISCOVERY_SUMMARY
    : liveSummary;

  const translationTarget = useMemo(() => {
    if (sampleMode || !activeTaskId || !isTaskReady || activeTask?.taskType !== "discovery") {
      return null;
    }
    return `${researchTasksBasePath(scopeTarget)}/${activeTaskId}`;
  }, [sampleMode, activeTaskId, isTaskReady, activeTask?.taskType, scopeTarget]);

  const researchTranslations = useResearchTranslations({
    target: translationTarget,
    fingerprint: activeTask?.dataVersion ?? "",
    kind: "discovery",
    section: "summary",
    enabled: preferChinese && Boolean(translationTarget),
  });

  const runPreview = useCallback(
    async (overrideQuery?: string, overrideCommunity?: string) => {
      if (!isAuthenticated) {
        openAuthPrompt("登录后即可免费检索存量内容并发起深度分析");
        return;
      }
      previewAbortRef.current?.abort();
      const controller = new AbortController();
      previewAbortRef.current = controller;
      setSampleMode(false);
      setPreviewState({ loading: true, data: null, error: null });

      try {
        const scope = buildScope(overrideQuery, overrideCommunity);
        const data =
          scopeTarget.kind === "monitor"
            ? await previewMonitorDiscovery(
                scopeTarget.monitorId,
                { scope },
                authGeneration,
                controller.signal,
              )
            : await previewAdhocDiscovery({ scope }, authGeneration, controller.signal);

        if (controller.signal.aborted) return;
        setPreviewState({ loading: false, data, error: null });
        if (data.reusableTask && data.reusableTask.status === "succeeded") {
          setActiveTaskId(data.reusableTask.id);
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        const msg = err instanceof ApiError ? err.message : "存量范围预估失败，请稍后重试";
        setPreviewState({ loading: false, data: null, error: msg });
      }
    },
    [isAuthenticated, openAuthPrompt, buildScope, scopeTarget, authGeneration],
  );

  // Trigger preview automatically when arriving with a deep-linked ?q=... and already signed in
  useEffect(() => {
    if (initialQ.trim() && isAuthenticated) {
      void runPreview(initialQ, initialCommunity);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQ, initialCommunity, isAuthenticated]);

  const handleLaunchDiscovery = async (overrideType?: ResearchTaskTypeValue) => {
    const taskType = overrideType ?? launchTaskType;
    if (!isAuthenticated) {
      openAuthPrompt("登录后即可发起零 LLM 深度分析任务");
      return;
    }
    setSubmitting(true);
    setSampleMode(false);
    try {
      const scope = buildScope();
      const idempotencyKey = `explore-${taskType}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
      const res = await submitResearchTask(
        scopeTarget,
        {
          taskType,
          scope,
          ...(taskType === "topic_modeling" ? { config: { numTopics: 6 } } : {}),
        },
        idempotencyKey,
        authGeneration,
      );
      setActiveTaskId(res.task.id);
      void queryClient.invalidateQueries({ queryKey: ["research", "tasks"] });
      toast.success(
        taskType === "sentiment"
          ? "已提交情绪极性趋势任务，完成后将自动呈现"
          : taskType === "topic_modeling"
            ? "已提交主题聚类图谱任务，完成后将自动呈现"
            : "已提交深度发现任务，结果生成后将自动呈现",
      );
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "提交分析任务失败，请重试");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSelectScopeMonitor = (nextMonitorId: string | null) => {
    const nextParams = new URLSearchParams(searchParams);
    if (nextMonitorId) nextParams.set("monitorId", nextMonitorId);
    else nextParams.delete("monitorId");
    setActiveTaskId(null);
    setPreviewState({ loading: false, data: null, error: null });
    setSearchParams(nextParams, { replace: false });
  };

  const handleNextHopQuery = (nextQuery: string, nextCommunity?: string) => {
    setQueryInput(nextQuery);
    setCommunityFilter(nextCommunity ?? "");
    const nextParams = new URLSearchParams();
    nextParams.set("q", nextQuery);
    if (nextCommunity) nextParams.set("community", nextCommunity);
    if (monitorIdParam) nextParams.set("monitorId", monitorIdParam);
    setSearchParams(nextParams, { replace: false });
    void runPreview(nextQuery, nextCommunity ?? "");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleOpenContent = (contentId: string, fallbackTitle?: string) => {
    if (contentId.startsWith("sample-")) {
      toast.info("当前为示例报告引文；切回真实探索后即可阅读完整原帖与讨论树");
      return;
    }
    setReaderSeed({
      id: contentId,
      platform: "reddit",
      title: fallbackTitle ?? "原文详情",
    });
  };

  const handleCancelTask = async () => {
    if (!activeTaskId) return;
    try {
      await cancelResearchTask(scopeTarget, activeTaskId, authGeneration);
      void queryClient.invalidateQueries({ queryKey: ["research", "task"] });
      toast.info("已取消该分析任务");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "取消任务失败");
    }
  };

  const handleRetryTask = async () => {
    if (!activeTaskId) return;
    try {
      await retryResearchTask(scopeTarget, activeTaskId, authGeneration);
      void queryClient.invalidateQueries({ queryKey: ["research", "task"] });
      toast.success("已重新排队执行");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "重试任务失败");
    }
  };

  const handleExportEvidence = async (format: ResearchEvidenceExportFormat) => {
    if (sampleMode || !activeTaskId) {
      toast.info("示例报告不支持导出，请运行真实探索后下载证据包");
      return;
    }
    if (!isAuthenticated) {
      openAuthPrompt("登录后即可下载 Markdown / JSON 需求证据包");
      return;
    }
    setExportingFormat(format);
    try {
      const result = await downloadResearchEvidenceExport(scopeTarget, activeTaskId, format);
      const kb = (result.bytes / 1024).toFixed(1);
      toast.success(`已导出 ${result.filename}（${kb} KB）`);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 403) {
          toast.error("当前账号暂无证据包导出权限，请联系管理员开启");
        } else if (err.status === 409) {
          toast.error("导出期间证据条数有更新，请直接点击重试导出");
        } else if (err.status === 410) {
          toast.error("该分析任务快照已过期，请重新发起分析后再导出");
        } else {
          toast.error(err.message);
        }
      } else {
        toast.error("导出证据包失败，请检查网络后重试");
      }
    } finally {
      setExportingFormat(null);
    }
  };

  const sampleDrawerFindings = useMemo(() => {
    if (!sampleMode || !drawerBucket) return undefined;
    return SAMPLE_DISCOVERY_SUMMARY.needs.buckets.find((b) => b.bucket === drawerBucket)?.examples ?? [];
  }, [sampleMode, drawerBucket]);

  return (
    <div
      data-slot="explore-page"
      className="h-full overflow-y-auto bg-[var(--color-canvas)] px-4 py-6 sm:px-6 lg:px-8"
    >
      <div className="mx-auto max-w-[1160px] space-y-6 pb-16">
        {/* Hero Search & Scope Composer */}
        <section
          data-slot="explore-hero"
          className="rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-5 shadow-[var(--shadow-sheet)] sm:p-7"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="flex items-center gap-2 text-[22px] font-semibold tracking-tight text-[var(--color-ink)] sm:text-[25px]">
                <Compass className="size-5 text-[var(--color-accent)]" />
                <span>{monitorIdParam ? "监测范围深度探索" : "好奇心探索与痛点发现"}</span>
              </h1>
              <p className="mt-1.5 max-w-[66ch] text-[13.5px] leading-[1.6] text-[var(--color-ink-secondary)]">
                输入任意好奇的话题、产品、社区或疑问，秒查授权存量并一键生成四块探索结论、五大商业痛点、情绪趋势或主题聚类图谱——全程可追溯原帖上下文。
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={toggleMode}>
                <Languages className="size-3.5" />
                <span>{preferChinese ? "中文对照" : "原文模式"}</span>
              </Button>
              {!sampleMode ? (
                <Button variant="secondary" size="sm" onClick={() => setSampleMode(true)}>
                  <Sparkles className="size-3.5 text-[var(--color-accent)]" />
                  <span>体验示例报告</span>
                </Button>
              ) : (
                <Button variant="primary" size="sm" onClick={() => setSampleMode(false)}>
                  <span>返回真实探索</span>
                </Button>
              )}
            </div>
          </div>

          {/* Single Inviting Prompt Bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const nextParams = new URLSearchParams();
              if (queryInput.trim()) nextParams.set("q", queryInput.trim());
              if (communityFilter.trim()) nextParams.set("community", communityFilter.trim());
              if (monitorIdParam) nextParams.set("monitorId", monitorIdParam);
              setSearchParams(nextParams, { replace: true });
              void runPreview();
            }}
            className="mt-5 flex flex-col gap-2.5 sm:flex-row"
          >
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-[var(--color-ink-muted)]" />
              <input
                type="text"
                value={queryInput}
                onChange={(e) => setQueryInput(e.target.value)}
                placeholder="例如：cursor pricing、ollama 显存报错、notion 替代品、r/LocalLLaMA…"
                className="h-11 w-full rounded-[var(--radius-tile)] bg-[var(--color-inset)] pr-3.5 pl-10 text-[14px] text-[var(--color-ink)] outline-none ring-1 ring-transparent transition-all placeholder:text-[var(--color-ink-muted)] focus:bg-[var(--color-surface)] focus:ring-[var(--color-border-strong)]"
              />
            </div>
            <Button type="submit" variant="primary" size="default" disabled={previewState.loading}>
              <Zap className="size-4" />
              <span>{previewState.loading ? "检索存量…" : "预览范围"}</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="default"
              disabled={submitting}
              onClick={() => void handleLaunchDiscovery()}
            >
              <Play className="size-3.5" />
              <span>{submitting ? "提交中…" : "直接深度分析"}</span>
            </Button>
          </form>

          {/* Filter Strip: Platform + Time Window + Pain Signal */}
          <div className="mt-3.5 flex flex-wrap items-center gap-2 text-[12px]">
            <div className="inline-flex rounded-[var(--radius-control)] bg-[var(--color-inset)] p-0.5">
              {(
                [
                  { id: "all", label: "全平台" },
                  { id: "reddit", label: "Reddit" },
                  { id: "x", label: "X" },
                  { id: "web", label: "文章" },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPlatformOpt(p.id)}
                  className={`cursor-pointer rounded-[7px] px-2.5 py-1 font-medium transition-colors ${
                    platformOpt === p.id
                      ? "bg-[var(--color-surface)] text-[var(--color-ink)] shadow-[var(--shadow-xs)]"
                      : "text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]"
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="inline-flex rounded-[var(--radius-control)] bg-[var(--color-inset)] p-0.5">
              {(
                [
                  { id: "7d", label: "近 7 天" },
                  { id: "30d", label: "近 30 天" },
                  { id: "all", label: "全部存量" },
                ] as const
              ).map((w) => (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => setWindowOpt(w.id)}
                  className={`cursor-pointer rounded-[7px] px-2.5 py-1 font-medium transition-colors ${
                    windowOpt === w.id
                      ? "bg-[var(--color-surface)] text-[var(--color-ink)] shadow-[var(--shadow-xs)]"
                      : "text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]"
                  }`}
                >
                  {w.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setPainSignalOnly((v) => !v)}
              className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-3 py-1 font-medium transition-colors ${
                painSignalOnly
                  ? "bg-[var(--color-accent-soft)] text-[var(--color-accent)]"
                  : "bg-[var(--color-inset)] text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface-hover)]"
              }`}
            >
              <Flame className="size-3.5" />
              <span>聚焦痛点信号</span>
            </button>

            {communityFilter ? (
              <Badge variant="accent">
                社区：{communityFilter}
                <button
                  type="button"
                  onClick={() => setCommunityFilter("")}
                  className="ml-1.5 cursor-pointer underline"
                >
                  清除
                </button>
              </Badge>
            ) : null}
          </div>

          {/* Scope Switcher (Ad-hoc vs Live Monitors) */}
          {isAuthenticated && liveMonitors.length > 0 ? (
            <div className="mt-3.5 flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 text-[12px] text-[var(--color-ink-muted)]">
                <Radar className="size-3.5" />
                <span>分析范围：</span>
              </span>
              <button
                type="button"
                onClick={() => handleSelectScopeMonitor(null)}
                className={`cursor-pointer rounded-full px-3 py-1 text-[12px] font-medium transition-colors ${
                  !monitorIdParam
                    ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                    : "bg-[var(--color-inset)] text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
                }`}
              >
                全库自由探索
              </button>
              {liveMonitors.slice(0, 6).map((mon) => {
                const selected = monitorIdParam === mon.id;
                return (
                  <button
                    key={mon.id}
                    type="button"
                    onClick={() => handleSelectScopeMonitor(mon.id)}
                    className={`cursor-pointer rounded-full px-3 py-1 text-[12px] font-medium transition-colors ${
                      selected
                        ? "bg-[var(--color-accent)] text-white"
                        : "bg-[var(--color-inset)] text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
                    }`}
                  >
                    {mon.name}
                  </button>
                );
              })}
            </div>
          ) : null}

          {/* Curiosity Starter Chips */}
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[var(--color-border)] pt-3.5">
            <span className="text-[12px] text-[var(--color-ink-muted)]">探索灵感：</span>
            {CURIOSITY_STARTERS.map((starter) => (
              <button
                key={starter.query}
                type="button"
                onClick={() => handleNextHopQuery(starter.query)}
                className="tactile-press inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[var(--color-inset)] px-3 py-1 text-[12px] text-[var(--color-ink-secondary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-ink)]"
              >
                <span className="font-medium text-[var(--color-ink)]">{starter.label}</span>
                <span className="hidden text-[11px] text-[var(--color-ink-muted)] sm:inline">
                  · {starter.hint}
                </span>
              </button>
            ))}
          </div>
        </section>

        {/* Live Stock Preview Strip */}
        {previewState.error ? (
          <StateNotice
            kind="error"
            title="存量范围预估失败"
            description={previewState.error}
            action={
              <Button variant="secondary" size="sm" onClick={() => void runPreview()}>
                重试
              </Button>
            }
          />
        ) : null}

        {previewState.data && !sampleMode ? (
          <section
            data-slot="explore-preview-strip"
            className="flex flex-wrap items-center justify-between gap-4 rounded-[var(--radius-tile)] bg-[var(--color-surface)] px-5 py-4 shadow-[var(--shadow-tile)]"
          >
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[14px] font-semibold text-[var(--color-ink)] tabular-nums">
                  命中存量 {previewState.data.totalScopedCount.toLocaleString("zh-CN")} 条（有效正文{" "}
                  {previewState.data.availableTextCount.toLocaleString("zh-CN")} 条）
                </span>
                {previewState.data.freshness.needsCollection ? (
                  <Badge variant="caution">存量较旧或偏少 · 可选按需补采</Badge>
                ) : (
                  <Badge variant="positive">存量新鲜 · 零外部费用即可分析</Badge>
                )}
              </div>
              <p className="text-[12px] text-[var(--color-ink-muted)]">
                最近入库：
                {previewState.data.latestStoredAt
                  ? new Date(previewState.data.latestStoredAt).toLocaleString("zh-CN")
                  : "暂无存量记录"}
                {previewState.data.reusableTask
                  ? " · 检测到可复用历史分析结果，已直接定位"
                  : " · 不会自动触发付费采集"}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {previewState.data.freshness.needsCollection ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setCollectWizardOpen(true)}
                >
                  <span>预览按需补采费用</span>
                </Button>
              ) : null}
              {previewState.data.availableTextCount > 0 ? (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex rounded-[var(--radius-control)] bg-[var(--color-inset)] p-0.5 text-[12px]">
                    {(
                      [
                        { id: "discovery", label: "深度痛点", icon: <Sparkles className="size-3" /> },
                        { id: "sentiment", label: "情绪趋势", icon: <TrendingUp className="size-3" /> },
                        { id: "topic_modeling", label: "主题聚类", icon: <Layers className="size-3" /> },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setLaunchTaskType(opt.id)}
                        className={`inline-flex cursor-pointer items-center gap-1 rounded-[7px] px-2.5 py-1 font-medium transition-colors ${
                          launchTaskType === opt.id
                            ? "bg-[var(--color-surface)] text-[var(--color-ink)] shadow-[var(--shadow-xs)]"
                            : "text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]"
                        }`}
                      >
                        {opt.icon}
                        <span>{opt.label}</span>
                      </button>
                    ))}
                  </div>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={submitting}
                    onClick={() => void handleLaunchDiscovery()}
                  >
                    <Play className="size-3.5" />
                    <span>
                      {submitting
                        ? "提交中…"
                        : launchTaskType === "sentiment"
                          ? "生成情绪趋势"
                          : launchTaskType === "topic_modeling"
                            ? "生成主题聚类"
                            : "生成深度结论"}
                    </span>
                  </Button>
                </div>
              ) : null}
            </div>
          </section>
        ) : null}

        {/* Recent Durable Tasks Strip */}
        {!sampleMode && isAuthenticated && recentTasks.length > 0 ? (
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            <span className="inline-flex shrink-0 items-center gap-1 text-[12px] text-[var(--color-ink-muted)]">
              <Clock className="size-3.5" />
              <span>最近分析：</span>
            </span>
            {recentTasks.slice(0, 8).map((task) => {
              const selected = task.id === activeTaskId;
              return (
                <button
                  key={task.id}
                  type="button"
                  onClick={() => setActiveTaskId(task.id)}
                  className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3 py-1 text-[12px] transition-colors ${
                    selected
                      ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                      : "bg-[var(--color-surface)] text-[var(--color-ink-secondary)] shadow-[var(--shadow-xs)] hover:text-[var(--color-ink)]"
                  }`}
                >
                  <span className="font-medium">{taskTypeLabel(task.taskType)}</span>
                  <span className="tabular-nums opacity-85">
                    {new Date(task.createdAt).toLocaleTimeString("zh-CN", {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                  <span className="opacity-75">
                    {task.status === "succeeded"
                      ? `${task.sampleCount ?? 0}条`
                      : task.status === "running" || task.status === "queued"
                        ? `${task.progressPct}%`
                        : task.status}
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}

        {/* Sample Mode Banner (ONLY when explicitly opted in by user) */}
        {sampleMode ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-tile)] bg-[var(--color-accent-soft)] px-4 py-2.5 text-[12.5px] text-[var(--color-accent)]">
            <span className="font-medium">
              当前正在查看静态示例报告（非实时库数据）— 用于提前体验四块好奇心结论与五大痛点桶交互
            </span>
            <button
              type="button"
              onClick={() => setSampleMode(false)}
              className="cursor-pointer font-semibold underline"
            >
              退出示例
            </button>
          </div>
        ) : null}

        {/* Active Async Task Progress Banner */}
        {!sampleMode && activeTask && isTaskRunning ? (
          <section className="rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-5 shadow-[var(--shadow-sheet)]">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-[14px] font-semibold text-[var(--color-ink)]">
                  正在执行深度分析 · {activeTask.progressStage || activeTask.status}
                </div>
                <p className="mt-0.5 text-[12.5px] text-[var(--color-ink-muted)] tabular-nums">
                  进度 {activeTask.progressPct}% · 你可自由切换阅读或话题页，任务将在后台持续完成
                </p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => void handleCancelTask()}>
                <Square className="size-3.5" />
                <span>取消任务</span>
              </Button>
            </div>
            <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[var(--color-inset)]">
              <div
                className="h-full rounded-full bg-[var(--color-accent)] transition-all duration-300"
                style={{ width: `${Math.max(8, activeTask.progressPct)}%` }}
              />
            </div>
          </section>
        ) : null}

        {!sampleMode && activeTask?.status === "failed" ? (
          <StateNotice
            kind="error"
            title="深度分析任务执行失败"
            description={activeTask.errorMessage ?? "任务遇到错误，可重新排队执行。"}
            action={
              <Button variant="secondary" size="sm" onClick={() => void handleRetryTask()}>
                <RefreshCw className="size-3.5" />
                <span>重试任务</span>
              </Button>
            }
          />
        ) : null}

        {/* Loading Result Skeleton */}
        {!sampleMode && isTaskReady && taskResultQuery.isLoading ? (
          <div className="space-y-4">
            <SkeletonBlock className="h-48 w-full rounded-[var(--radius-sheet)]" />
            <div className="grid gap-4 xl:grid-cols-12">
              <SkeletonBlock className="h-64 w-full rounded-[var(--radius-sheet)] xl:col-span-7" />
              <SkeletonBlock className="h-64 w-full rounded-[var(--radius-sheet)] xl:col-span-5" />
            </div>
          </div>
        ) : null}

        {/* Main Dual-Perspective Verdict */}
        {activeSummary ? (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <CossTabs
                value={perspective}
                onChange={(v) => setPerspective(v)}
                ariaLabel="切换探索与需求痛点视角"
                options={[
                  { value: "curiosity", label: "好奇心探索（4 块结论）" },
                  {
                    value: "pain_points",
                    label: `需求痛点发现（${activeSummary.needs.deduplicatedMatchedCount}）`,
                  },
                ]}
              />

              <div className="flex items-center gap-2 text-[12px] text-[var(--color-ink-muted)]">
                {preferChinese && researchTranslations.pending ? (
                  <span>正在补齐中文对照…</span>
                ) : null}
                {preferChinese && researchTranslations.submissionError ? (
                  <span>{researchTranslations.submissionError}</span>
                ) : null}
                {sampleMode ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled
                    title="示例报告不支持导出，请运行真实探索后下载"
                  >
                    <Download className="size-3.5" />
                    <span>导出证据包（需真实任务）</span>
                  </Button>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={Boolean(exportingFormat) || !activeTaskId || !isTaskReady}
                      onClick={() => void handleExportEvidence("markdown")}
                      title="下载完整痛点证据包（Markdown，可直接喂给大模型或团队审阅）"
                    >
                      {exportingFormat === "markdown" ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <FileText className="size-3.5" />
                      )}
                      <span>{exportingFormat === "markdown" ? "导出中…" : "导出 MD"}</span>
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={Boolean(exportingFormat) || !activeTaskId || !isTaskReady}
                      onClick={() => void handleExportEvidence("json")}
                      title="下载结构化证据包（pain-evidence-v1 JSON）"
                    >
                      {exportingFormat === "json" ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <FileJson className="size-3.5" />
                      )}
                      <span>JSON</span>
                    </Button>
                  </div>
                )}
              </div>
            </div>

            {perspective === "curiosity" ? (
              <ExploreVerdictCards
                summary={activeSummary}
                preferChinese={preferChinese}
                glosses={researchTranslations.glosses}
                quotes={researchTranslations.quotes}
                onNextHopQuery={handleNextHopQuery}
                onOpenContent={handleOpenContent}
              />
            ) : (
              <ExplorePainPointsView
                summary={activeSummary}
                activeBucket={activeBucket}
                preferChinese={preferChinese}
                glosses={researchTranslations.glosses}
                quotes={researchTranslations.quotes}
                onSelectBucket={(b) => setActiveBucket(b)}
                onOpenEvidenceDrawer={(b) => {
                  setActiveBucket(b);
                  setDrawerBucket(b);
                }}
                onNextHopQuery={(term) => handleNextHopQuery(term)}
                onOpenContent={handleOpenContent}
              />
            )}
          </div>
        ) : !sampleMode && liveSentimentSummary ? (
          <SentimentSummaryPanel
            summary={liveSentimentSummary}
            onOpenContent={handleOpenContent}
          />
        ) : !sampleMode && liveTopicSummary ? (
          <TopicSummaryPanel
            summary={liveTopicSummary}
            onOpenContent={handleOpenContent}
            onNextHopQuery={(term) => handleNextHopQuery(term)}
          />
        ) : !isTaskRunning && !taskResultQuery.isLoading ? (
          <StateNotice
            kind="empty"
            title={isAuthenticated ? "输入任意好奇的话题，马上开始探索" : "登录后开启你的存量深度探索"}
            description={
              isAuthenticated
                ? "你可以先点上方的「探索灵感」试一试，或输入关键词/社区点击「预览范围」查看现有存量。"
                : "公开阅读与开放话题免登录可读；深度分析与自定义探索需绑定账号以保护个人范围和预算。"
            }
            action={
              <div className="flex flex-wrap items-center gap-2">
                {!isAuthenticated ? (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => openAuthPrompt("登录后即可运行免费存量探索与痛点分析")}
                  >
                    登录 / 邮箱注册
                  </Button>
                ) : null}
                <Button variant="secondary" size="sm" onClick={() => setSampleMode(true)}>
                  <Sparkles className="size-3.5 text-[var(--color-accent)]" />
                  <span>先体验示例报告</span>
                </Button>
              </div>
            }
          />
        ) : null}
      </div>

      {/* Linked Evidence Focus Drawer */}
      <ExploreEvidenceDrawer
        open={Boolean(drawerBucket)}
        onOpenChange={(open) => {
          if (!open) setDrawerBucket(null);
        }}
        scopeTarget={scopeTarget}
        taskId={sampleMode ? null : activeTaskId}
        bucket={drawerBucket}
        sampleFindings={sampleDrawerFindings}
        onOpenContent={handleOpenContent}
      />

      {/* Full Post & Thread Reader Drawer */}
      <PostReaderDrawer
        seed={readerSeed}
        onClose={() => setReaderSeed(null)}
      />

      {/* Optional On-Demand Backfill Collection Drawer (explicit user confirmation) */}
      <Suspense fallback={null}>
        {collectWizardOpen ? (
          <LazyMonitorWizardDrawer
            open={collectWizardOpen}
            initialTab="collect"
            onOpenChange={setCollectWizardOpen}
          />
        ) : null}
      </Suspense>
    </div>
  );
}
