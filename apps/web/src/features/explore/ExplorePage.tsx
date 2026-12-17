import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Clock,
  Compass,
  Download,
  FileJson,
  FileText,
  Languages,
  Loader2,
  Play,
  Radar,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { toast } from "sonner";
import { ApiError, apiRequest } from "@/api/client";
import type {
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
  researchTaskResultQueryOptions,
  researchTasksBasePath,
  researchTasksListQueryOptions,
  researchTaskStatusQueryOptions,
  retryResearchTask,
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



type ExplorePerspective = "curiosity" | "pain_points";
type FacetFilters = Partial<Record<"kind"|"language"|"domain"|"community"|"platform",string>>;
type Clause = {op:"and"|"or"|"not";value:string};
type Expression = {op:"term";value:string}|{op:"and"|"or";args:Expression[]}|{op:"not";arg:Expression};
function composeTerms(first:string,clauses:Clause[]):Expression|undefined {
  let result:Expression|undefined=first?{op:"term",value:first}:undefined;
  for(const {op,value} of clauses){const term:Expression={op:"term",value};const rhs:Expression=op==="not"?{op:"not",arg:term}:term;
    result=result?{op:op==="or"?"or":"and",args:[result,rhs]}:rhs;}
  return result;
}
type WindowOption = "7d" | "30d" | "90d";
type PlatformOption = "all" | "reddit" | "x" | "web" | "bluesky";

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

import { ReportComposer, ReportHistory } from "./ReportComposer";
import { Pulse } from "@/features/reading/ReadingLibrary";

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
  const [facets,setFacets]=useState<FacetFilters>(() => searchParams.get("kind") ? { kind: searchParams.get("kind")! } : {});
  const [clauses,setClauses]=useState<Clause[]>([]);
  const [clauseOp,setClauseOp]=useState<Clause["op"]>("and");
  const [clauseText,setClauseText]=useState("");
  const [windowOpt, setWindowOpt] = useState<WindowOption>(searchParams.get("days") === "7" ? "7d" : searchParams.get("days") === "90" ? "90d" : "30d");
  const [platformOpt, setPlatformOpt] = useState<PlatformOption>(() => (["reddit","web","x","bluesky"] as const).find(p => p === searchParams.get("platform")) ?? "all");
  const [composeOpen, setComposeOpen] = useState(false);

  const [perspective, setPerspective] = useState<ExplorePerspective>("curiosity");
  const [activeBucket, setActiveBucket] = useState<NeedBucket | null>(null);
  const [drawerBucket, setDrawerBucket] = useState<NeedBucket | null>(null);
  const [readerSeed, setReaderSeed] = useState<PostReaderDrawerSeed | null>(null);

  const [sampleMode, setSampleMode] = useState(false);

  const [previewState, setPreviewState] = useState<{
    loading: boolean;
    data: { scopeCoverage: {totalScopedCount:number}; window:{from:string;to:string}; data:Record<string,{items:{value:string|null;count:number}[]}> } | null;
    error: string | null;
  }>({ loading: false, data: null, error: null });

  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [exportingFormat, setExportingFormat] = useState<ResearchEvidenceExportFormat | null>(null);
  const previewSignature = useRef('');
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
    setActiveTaskId(null);
    setSampleMode(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  const buildScope = useCallback((q = queryInput, community = communityFilter, filters = facets, fixedWindow?: {from:string;to:string}) => ({
    universe: "authorized", timeBasis: "published_at_or_first_seen", window: fixedWindow ?? {preset: windowOpt},
    monitorIds: monitorIdParam ? [monitorIdParam] : undefined,
    communities: (filters.community || community.trim()) ? [(filters.community || community.trim()).replace(/^r\//i,"")] : undefined,
    platforms: filters.platform ? [filters.platform] : platformOpt === "all" ? undefined : [platformOpt],
    query: composeTerms(q.trim(),clauses), filters: { kinds: filters.kind ? [filters.kind] : undefined,
      languages: filters.language ? [filters.language] : undefined, domains: filters.domain ? [filters.domain] : undefined },
  }), [queryInput,communityFilter,facets,windowOpt,monitorIdParam,platformOpt,clauses]);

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

  useEffect(()=>()=>previewAbortRef.current?.abort(),[authGeneration]);
  const runPreview = useCallback(
    async (overrideQuery?: string, overrideCommunity?: string, filters = facets, fixedWindow?: {from:string;to:string}) => {
      if (!isAuthenticated) {
        openAuthPrompt("登录后可检索和分析已收录的内容");
        return;
      }
      previewAbortRef.current?.abort();
      const controller = new AbortController();
      previewAbortRef.current = controller;
      setSampleMode(false);
      setPreviewState({ loading: true, data: null, error: null });

      try {
        const scope = buildScope(overrideQuery, overrideCommunity, filters, fixedWindow);
        const {data} = await apiRequest<NonNullable<typeof previewState.data>>("/analytics/query", {method:"POST", authGeneration, signal:controller.signal, heavy:true,
          body:{execution:"instant",scope,dimensions:["platform","community","kind","language","author","domain"],limit:8}});
        if (controller.signal.aborted) return;
        previewSignature.current = JSON.stringify(buildScope(overrideQuery,overrideCommunity,filters));
        setPreviewState({ loading: false, data, error: null });
      } catch (err) {
        if (controller.signal.aborted) return;
        const msg = err instanceof ApiError ? err.message : "暂时无法预览这个范围，请稍后重试";
        setPreviewState({ loading: false, data: null, error: msg });
      }
    },
    [isAuthenticated, openAuthPrompt, buildScope, scopeTarget, authGeneration, facets, clauses, queryInput],
  );

  // Trigger preview automatically when arriving with a deep-linked ?q=... and already signed in
  useEffect(() => {
    if (initialQ.trim() && isAuthenticated) {
      void runPreview(initialQ, initialCommunity);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQ, initialCommunity, isAuthenticated]);

  const draftScope = buildScope();
  const matchingPreview = previewSignature.current === JSON.stringify(draftScope) ? previewState.data : null;
  const openComposer = () => {
    if (isAuthenticated) setComposeOpen(true);
    else openAuthPrompt("登录后选择分析模块并生成报告");
  };

  const handleSelectScopeMonitor = (nextMonitorId: string | null) => {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set("view", "advanced");
    if (nextMonitorId) nextParams.set("monitorId", nextMonitorId);
    else nextParams.delete("monitorId");
    setActiveTaskId(null);
    setPreviewState({ loading: false, data: null, error: null });
    setSearchParams(nextParams, { replace: false });
  };

  const handleNextHopQuery = (nextQuery: string, nextCommunity?: string) => {
    setQueryInput(nextQuery);
    setCommunityFilter(nextCommunity ?? "");
    const nextParams = new URLSearchParams({ view: "advanced" });
    nextParams.set("q", nextQuery);
    if (nextCommunity) nextParams.set("community", nextCommunity);
    if (monitorIdParam) nextParams.set("monitorId", monitorIdParam);
    setSearchParams(nextParams, { replace: false });
    if (nextQuery === initialQ && (nextCommunity ?? "") === initialCommunity) void runPreview(nextQuery, nextCommunity ?? "");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleOpenContent = (contentId: string, fallbackTitle?: string) => {
    if (contentId.startsWith("sample-")) {
      toast.info("这是示例摘录。在自己的分析中可以打开原帖和评论。");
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
      toast.info("运行自己的分析后，可以下载结果与原文。");
      return;
    }
    if (!isAuthenticated) {
      openAuthPrompt("登录后可以下载分析结果与原文");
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
          toast.error("暂时无法导出证据包，可以在报告中查看原文。");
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

        <section
          data-slot="explore-hero"
          className="rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-5 shadow-[var(--shadow-sheet)] sm:p-7"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="flex items-center gap-2 text-[22px] font-semibold tracking-tight text-[var(--color-ink)] sm:text-[25px]">
                <Compass className="size-5 text-[var(--color-accent)]" />
                <span>{monitorIdParam ? "探索监测范围内的讨论" : "高级研究"}</span>
              </h1>
              <p className="mt-1.5 max-w-[66ch] text-[13.5px] leading-[1.6] text-[var(--color-ink-secondary)]">
                <Link to="/explore" className="underline">返回探索</Link> · 组合关键词、限定监测范围或查看历史任务。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" render={<Link to="/explore?view=collect" state={{term:queryInput.trim() || (communityFilter ? "r/"+communityFilter.replace(/^r\//i,""):""),platform:platformOpt==="all"?"":platformOpt,days:parseInt(windowOpt)}}/>}>查找来源与采集</Button>
              <Button variant="ghost" size="sm" onClick={toggleMode}>
                <Languages className="size-3.5" />
                <span>{preferChinese ? "中文对照" : "原文模式"}</span>
              </Button>
              {!sampleMode ? (
                <Button variant="secondary" size="sm" onClick={() => setSampleMode(true)}>
                  <Sparkles className="size-3.5 text-[var(--color-accent)]" />
                  <span>查看示例报告</span>
                </Button>
              ) : (
                <Button variant="primary" size="sm" onClick={() => setSampleMode(false)}>
                  <span>退出示例</span>
                </Button>
              )}
            </div>
          </div>

          {/* Single Inviting Prompt Bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const nextParams = new URLSearchParams({ view: "advanced" });
              if (queryInput.trim()) nextParams.set("q", queryInput.trim());
              if (communityFilter.trim()) nextParams.set("community", communityFilter.trim());
              if (monitorIdParam) nextParams.set("monitorId", monitorIdParam);
              setSearchParams(nextParams, { replace: true });
              if (!queryInput.trim() || (queryInput.trim() === initialQ && communityFilter.trim() === initialCommunity)) void runPreview();
            }}
            className="mt-5 flex flex-col gap-2.5 sm:flex-row"
          >
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-[var(--color-ink-muted)]" />
              <input
                type="text"
                value={queryInput}
                onChange={(e) => setQueryInput(e.target.value)}
                maxLength={200}
                placeholder="例如：sourdough、二手相机、r/books"
                className="h-11 w-full rounded-[var(--radius-tile)] bg-[var(--color-inset)] pr-3.5 pl-10 text-[14px] text-[var(--color-ink)] outline-none ring-1 ring-transparent transition-all placeholder:text-[var(--color-ink-muted)] focus:bg-[var(--color-surface)] focus:ring-[var(--color-border-strong)]"
              />
            </div>
            <Button type="submit" variant="primary" size="default" disabled={previewState.loading}>
              <Zap className="size-4" />
              <span>{previewState.loading ? "正在查找…" : "预览范围"}</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="default"
              onClick={openComposer}
            >
              <Play className="size-3.5" />
              <span>选择分析模块</span>
            </Button>
          </form>

          <details className="mt-3"><summary className="cursor-pointer text-xs text-[var(--color-ink-secondary)]">组合关键词</summary><form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={e=>{e.preventDefault();if(clauseText.trim()&&clauses.length<12){setClauses([...clauses,{op:clauseOp,value:clauseText.trim()}]);setClauseText("")}}}>
            <select aria-label="关键词关系" value={clauseOp} onChange={e=>setClauseOp(e.target.value as Clause["op"])}><option value="and">并且</option><option value="or">或者</option><option value="not">排除</option></select><input maxLength={200} aria-label="附加关键词" className="rounded-lg bg-[var(--color-inset)] px-3 py-1" value={clauseText} onChange={e=>setClauseText(e.target.value)}/><Button size="sm" type="submit" disabled={!clauseText.trim()||clauses.length>=12}>添加条件</Button>
          </form></details>
          <div className="mt-2 flex flex-wrap gap-1">{clauses.map((c,i)=><Button key={i} size="sm" onClick={()=>setClauses(clauses.filter((_,j)=>j!==i))}>{{and:"并且",or:"或者",not:"排除"}[c.op]} {c.value} ×</Button>)}{Object.entries(facets).map(([key,value])=><Button key={key} size="sm" onClick={()=>{const next={...facets};delete next[key as keyof FacetFilters];setFacets(next);void runPreview(undefined,undefined,next,previewState.data?.window)}}>{value} ×</Button>)}</div>
          {/* Filter Strip: Platform + Time Window + Pain Signal */}
          <div className="mt-3.5 flex flex-wrap items-center gap-2 text-[12px]">
            <div className="inline-flex rounded-[var(--radius-control)] bg-[var(--color-inset)] p-0.5">
              {(
                [
                  { id: "all", label: "全平台" },
                  { id: "reddit", label: "Reddit" },
                  { id: "x", label: "X" },
                  { id: "bluesky", label: "Bluesky" },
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
                  { id: "90d", label: "近 90 天" },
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
                探索全部可见内容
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
            title="暂时无法预览这个范围"
            description={previewState.error}
            action={
              <Button variant="secondary" size="sm" onClick={() => void runPreview()}>
                重试
              </Button>
            }
          />
        ) : null}

        {matchingPreview && previewState.data && !sampleMode ? (
          <section
            data-slot="explore-preview-strip"
            className="flex flex-wrap items-center justify-between gap-4 rounded-[var(--radius-tile)] bg-[var(--color-surface)] px-5 py-4 shadow-[var(--shadow-tile)]"
          >
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[14px] font-semibold text-[var(--color-ink)] tabular-nums">
                  范围内收录 {previewState.data.scopeCoverage.totalScopedCount.toLocaleString()} 条
                </span>
              </div>
              <p className="text-xs text-[var(--color-ink-muted)]">{previewState.data.window.from.slice(0,10)} — {previewState.data.window.to.slice(0,10)} UTC</p>
              <div className="mt-2 flex flex-wrap gap-2">{Object.entries(previewState.data.data).map(([key,group])=><details key={key}><summary className="cursor-pointer rounded-lg bg-[var(--color-inset)] px-2 py-1 text-xs">{{platform:"平台",community:"社区",kind:"类型",language:"语言",author:"作者",domain:"域名"}[key]}</summary>{group.items.map(i=><p className="text-xs" key={i.value??""}>{i.value!==null&&key!=="author"?<button className="tactile-press py-1 hover:underline" onClick={()=>{const next={...facets,[key]:i.value!};setFacets(next);void runPreview(undefined,undefined,next,previewState.data?.window)}}>{i.value} · {i.count}</button>:<>{i.value??"未标注"} · {i.count}</>}</p>)}</details>)}</div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {previewState.data.scopeCoverage.totalScopedCount === 0 ? (
                <Button variant="secondary" size="sm" render={<Link to="/explore?view=collect" state={{term:queryInput.trim() || (communityFilter ? "r/"+communityFilter.replace(/^r\//i,""):""),platform:platformOpt==="all"?"":platformOpt,days:parseInt(windowOpt)}}/>}>采集这个目标</Button>
              ) : null}
              {previewState.data.scopeCoverage.totalScopedCount > 0 ? (
                <Button variant="primary" onClick={openComposer}><Play className="size-3.5"/>选择分析模块</Button>
              ) : null}
            </div>
          </section>
        ) : null}

        {isAuthenticated && <ReportHistory key={authGeneration} />}
        {!monitorIdParam && <details className="rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-4"><summary className="cursor-pointer font-medium">30 个社区 · 近七天收录趋势</summary><Pulse path="/explore/overview?window=7d"/></details>}
        {isAuthenticated && composeOpen && <ReportComposer scope={matchingPreview ? {...draftScope,window:matchingPreview.window} : draftScope} onClose={()=>setComposeOpen(false)} />}
        {/* Recent Durable Tasks Strip */}
        {!sampleMode && isAuthenticated && recentTasks.length > 0 ? (
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            <span className="inline-flex shrink-0 items-center gap-1 text-[12px] text-[var(--color-ink-muted)]">
              <Clock className="size-3.5" />
              <span>历史任务（独立范围）：</span>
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
                      ? task.sampleCount == null ? "样本量未返回" : `${task.sampleCount}条`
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
              示例报告 · 使用固定样本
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
                  正在分析 · {activeTask.progressStage || activeTask.status}
                </div>
                <p className="mt-0.5 text-[12.5px] text-[var(--color-ink-muted)] tabular-nums">
                  进度 {activeTask.progressPct}% · 离开此页后，分析仍会继续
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
            title="分析失败"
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
                  { value: "curiosity", label: "讨论概览" },
                  {
                    value: "pain_points",
                    label: `需求与问题（${activeSummary.needs.deduplicatedMatchedCount}）`,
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
                    <span>示例仅供浏览</span>
                  </Button>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={Boolean(exportingFormat) || !activeTaskId || !isTaskReady}
                      onClick={() => void handleExportEvidence("markdown")}
                      title="下载分析结果与原文（Markdown）"
                    >
                      {exportingFormat === "markdown" ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <FileText className="size-3.5" />
                      )}
                      <span>{exportingFormat === "markdown" ? "导出中…" : "导出 Markdown"}</span>
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={Boolean(exportingFormat) || !activeTaskId || !isTaskReady}
                      onClick={() => void handleExportEvidence("json")}
                      title="下载分析结果与原文（JSON）"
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
        ) : !isAuthenticated && !isTaskRunning && !taskResultQuery.isLoading ? (
          <StateNotice
            kind="empty"
            title="登录后分析讨论"
            description="可以先浏览公开话题，或登录后选择自己的分析范围。"
            action={
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="primary" size="sm" onClick={() => openAuthPrompt("登录后分析已收录的讨论")}>
                  登录 / 邮箱注册
                </Button>
                <Button variant="secondary" size="sm" onClick={() => setSampleMode(true)}>
                  <Sparkles className="size-3.5 text-[var(--color-accent)]" />
                  <span>先查看示例报告</span>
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


    </div>
  );
}
