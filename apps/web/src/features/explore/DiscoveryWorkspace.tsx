import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { WorkspaceTerminalFrame } from "@/ui/WorkspaceTerminalFrame";
import { dateLabel, publicationWindow } from "./collectionModel";
import { Receipt } from "./CollectionReceipt";
import { DiscoveryActiveCanvas } from "./DiscoveryCanvas";
import { DiscoveryLeftRail, DiscoveryTopBar } from "./DiscoveryControls";
import {
  DiscoveryEvidencePane,
  type ActiveEvidenceSelection,
} from "./DiscoveryEvidencePane";
import { cleanResearchLabel, discoveryScope, historyScope, historyWindow } from "./discoveryScope";
import { historyAccessDenied, historyAccessKey, resolveBatchHistory, retryHistoryRead } from "./researchHistory";
import { LiveExplore } from "./LiveExplore";
import { DiscoveryEmptyState } from "./useInventoryFacets";
import { jobStatusText, useLiveResearchJobs } from "./useLiveResearchJobs";

export default function DiscoveryWorkspace() {
  const { authGeneration, user, status, openAuthPrompt } = useAuthSession();
  const isAuthenticated = status === "ready" && Boolean(user);
  const [params, setParams] = useSearchParams();
  const [now] = useState(Date.now);
  const [livePanelOpen, setLivePanelOpen] = useState(false);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [evidenceSel, setEvidenceSel] = useState<ActiveEvidenceSelection | null>(null);
  const [excludedIds, setExcludedIds] = useState<Set<string>>(() => new Set());
  const [totalCount, setTotalCount] = useState<number | null>(null);

  useEffect(() => {
    if (!params.has("at")) {
      setParams(
        (p) => {
          p.set("at", String(now));
          return p;
        },
        { replace: true },
      );
    }
  }, [params, setParams, now]);

  const liveJobId = params.get("liveJob");
  const researchIdParam = params.get("researchId");
  const hasLiveResearch = Boolean(liveJobId || researchIdParam);
  const batchIdsParam = params.get("batchIds");
  const monitorIdParam = params.get("monitorId");
  const propagationRaw = params.get("propagation");
  const propagationMode: "all" | "original_and_quotes" | "independent_only" =
    propagationRaw === "original_and_quotes" || propagationRaw === "independent_only"
      ? propagationRaw
      : "all";

  const liveTracker = useLiveResearchJobs(liveJobId, researchIdParam);

  const { aggregate, related, activeResearchId } = liveTracker;
  const batchIds = useMemo(() => [...new Set(batchIdsParam?.split(",").filter(Boolean))], [batchIdsParam]);
  const batchJobId = params.get("jobId") ?? undefined;
  const explicitWindow = historyWindow(params, undefined, now);
  const needsBatchDates = !hasLiveResearch && batchIds.length > 0 && batchIds.length <= 100 && !explicitWindow;
  const batchHistory = useQuery({
    queryKey: ["collection", authGeneration, "batches", "history", historyAccessKey(user), batchIds, batchJobId],
    enabled: needsBatchDates && isAuthenticated,
    retry: retryHistoryRead,
    queryFn: ({ signal }) => resolveBatchHistory(batchIds, authGeneration, signal, batchJobId),
  });
  const isHistory = Boolean(hasLiveResearch || batchIdsParam);
  const denied = liveTracker.history.accessDenied || (needsBatchDates && historyAccessDenied(batchHistory.error));
  const scope = useMemo(() => {
    if (!isHistory) return discoveryScope(params, now);
    if (!isAuthenticated || denied) return null;
    if (hasLiveResearch && !aggregate) return null;
    const dates = publicationWindow(aggregate ? [aggregate] : batchHistory.data ?? []);
    const window = historyWindow(params, dates, now);
    if (!window) return null;
    if (activeResearchId) return historyScope({ researchId: activeResearchId }, window, params);
    if (aggregate?.status === "succeeded" && aggregate.communityScope && params.get("scope") !== "batch") {
      return historyScope({ community: aggregate.communityScope }, window, params);
    }
    const ids = aggregate ? (aggregate.batchId ? [aggregate.batchId] : []) : batchIds;
    if (!ids.length || ids.length > 100) return null;
    return historyScope({ batchIds: ids }, window, params);
  }, [isHistory, isAuthenticated, denied, hasLiveResearch, aggregate, batchHistory.data, activeResearchId, batchIds, params, now]);

  const hasActiveScope = Boolean(
    params.get("q")?.trim() ||
      params.get("community")?.trim() ||
      hasLiveResearch ||
      batchIdsParam ||
      monitorIdParam,
  );

  const title =
    (liveTracker.activeJob
      ? cleanResearchLabel(
          liveTracker.activeJob.researchKeyword || liveTracker.activeJob.sourceLabel,
        ) || liveTracker.activeJob.sourceLabel
      : undefined) ||
    (scope?.filters.community ? `r/${scope.filters.community}` : scope?.filters.query) ||
    (batchIdsParam ? "选定采集批次" : monitorIdParam ? "持续跟踪样本" : "全库探索");

  const changeFilter = (fields: Record<string, string>) => {
    const next = new URLSearchParams(params);
    if ("days" in fields || "q" in fields) {
      next.delete("from");
      next.delete("to");
      next.delete("day");
    }
    if ("q" in fields) {
      next.delete("monitorId");
      next.delete("jobId");
    }
    if ("platform" in fields) next.delete("channel");
    for (const [k, v] of Object.entries(fields)) v ? next.set(k, v) : next.delete(k);
    setEvidenceSel(null);
    setParams(next, { replace: true });
  };

  if (status === "loading") {
    return (
      <p role="status" className="p-6 text-sm text-[var(--color-ink-secondary)]">
        正在打开研究工作台…
      </p>
    );
  }

  return (
    <WorkspaceTerminalFrame
      storageId="tv-explore-workbench-v3"
      leftRail={
        <DiscoveryLeftRail
          researchGroups={liveTracker.researchGroups}
          history={liveTracker.history}
          activeJobId={liveJobId}
          activeResearchId={liveTracker.activeResearchId}
          isAuthenticated={isAuthenticated}
          onSignIn={() => openAuthPrompt("登录后可查看所有研究与历史分析报告")}
        />
      }
      leftRailTitle="研究记录与范例"
      leftDefaultSize={256}
      header={
        <DiscoveryTopBar
          key={`${params.get("q") ?? ""}:${params.get("community") ?? ""}`}
          queryText={
            params.get("q") ??
            (params.get("community") ? `r/${params.get("community")}` : "")
          }
          platform={scope?.filters.platform}
          kind={scope?.filters.kind}
          isHistory={isHistory}
          days={isHistory && !params.has("days") ? undefined : scope?.days ?? 30}
          propagationMode={propagationMode}
          livePanelOpen={livePanelOpen}
          onSubmitQuery={(q) =>
            changeFilter({ q, community: "", liveJob: "", researchId: "", channel: "", batchIds: "", day: "" })
          }
          onChangeFilter={changeFilter}
          onToggleLivePanel={() => setLivePanelOpen((v) => !v)}
        />
      }
      evidenceOpen={evidenceOpen}
      onEvidenceOpenChange={setEvidenceOpen}
      evidenceTitle="原文与证据核对"
      evidenceCount={hasActiveScope && scope ? totalCount : null}
      evidenceRail={
        hasActiveScope && scope ? (
          <DiscoveryEvidencePane
            scope={scope}
            title={title}
            selection={evidenceSel}
            excludedIds={excludedIds}
            onToggleExclude={(id) =>
              setExcludedIds((prev) => {
                const next = new Set(prev);
                next.has(id) ? next.delete(id) : next.add(id);
                return next;
              })
            }
            onClearExclusions={() => setExcludedIds(new Set())}
            onResetSelection={() => setEvidenceSel(null)}
            onClose={() => setEvidenceOpen(false)}
          />
        ) : undefined
      }
    >
      {/* Inline Live Collection Panel (replaces nested Drawer!) */}
      {livePanelOpen && (
        <div className="mx-3.5 mt-3.5 rounded-[var(--radius-panel)] border border-[var(--color-primary)]/30 bg-[var(--color-paper)] p-4 shadow-[var(--shadow-xs)]">
          <div className="mb-3 flex items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] pb-2">
            <div>
              <strong className="text-[13.5px] font-semibold text-[var(--color-ink)]">
                联网补采实时样本（Reddit / X）
              </strong>
              <span className="ml-2 text-[12px] text-[var(--color-ink-muted)]">
                输入主题或社区即可拉取最新讨论并直接生成研究图表
              </span>
            </div>
            <button
              type="button"
              aria-label="收起补采面板"
              onClick={() => setLivePanelOpen(false)}
              className="cursor-pointer rounded-md p-1 text-[var(--color-ink-muted)] hover:bg-[var(--color-inset)] hover:text-[var(--color-ink)]"
            >
              <X className="size-4" />
            </button>
          </div>
          <LiveExplore
            initialQuery={
              params.get("q") ??
              (params.get("community") ? `r/${params.get("community")}` : "")
            }
            onStarted={(jobId) => {
              setLivePanelOpen(false);
              setParams({ liveJob: jobId }, { replace: true });
            }}
          />
        </div>
      )}

      {hasLiveResearch && liveTracker.activeJob && (() => {
        const groupCount = aggregate?.researchJobCount ?? 1;
        const groupPlatforms = aggregate?.researchPlatforms ?? [];
        const platformSummary = groupPlatforms.map((p) => p === "reddit" ? "Reddit" : "X").join("+");
        const totalGroupItems = aggregate?.researchTotalItems ?? 0;
        return (
          <div className="mx-3.5 mt-3.5 space-y-2 rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] px-4 py-2.5 shadow-[var(--shadow-xs)]">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-block size-2 rounded-full bg-[var(--color-positive)]" />
                <strong className="font-semibold text-[var(--color-ink)]">{title}</strong>
                <span className="rounded-full bg-[var(--color-inset)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-ink-secondary)]">
                  {liveTracker.running ? "采集中" : jobStatusText(liveTracker.activeJob)}
                </span>
                {groupCount > 1 ? (
                  <span className="text-[12px] text-[var(--color-ink-muted)] tabular-nums">
                    已合并 {groupCount} 次采集 · 覆盖 {platformSummary} · 去重后{" "}
                    {totalGroupItems.toLocaleString("zh-CN")} 条
                  </span>
                ) : null}
              </div>
              {groupPlatforms.length > 1 ? (
                <div className="flex items-center gap-1" role="group" aria-label="平台筛选">
                  {(
                    [
                      { value: "", label: "全部" },
                      { value: "reddit", label: "Reddit" },
                      { value: "x", label: "X" },
                    ] as const
                  ).map((opt) => {
                    const selected = (scope?.filters.platform ?? "") === opt.value;
                    return (
                      <button
                        key={opt.value || "all"}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => changeFilter({ platform: opt.value, day: "" })}
                        className={`cursor-pointer rounded-md border px-2 py-0.5 text-[11.5px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                          selected
                            ? "border-[var(--color-primary)] bg-[var(--color-accent-soft)] text-[var(--color-primary)]"
                            : "border-[var(--color-border)] bg-[var(--color-canvas)] text-[var(--color-ink-secondary)] hover:border-[var(--color-primary)]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
            <Receipt job={liveTracker.activeJob} compact />
            {groupCount > 1 ? (
              <details className="rounded-[var(--radius-control)] border border-[var(--color-border-subtle)] bg-[var(--color-canvas)]/70 px-3 py-1.5 text-[12px]">
                <summary className="cursor-pointer select-none font-medium text-[var(--color-ink-secondary)]">
                  展开 {groupCount} 次采集明细与批次
                </summary>
                <ul className="mt-2 divide-y divide-[var(--color-border-subtle)]">
                  {related.data?.pages.flatMap((page) => page.jobs).map((run) => {
                    const count = run.uniqueItems ?? run.recordsProcessed;
                    return (
                      <li
                        key={run.id}
                        className="flex flex-wrap items-center justify-between gap-2 py-1.5 tabular-nums"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded bg-[var(--color-inset)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--color-ink-secondary)]">
                            {run.platform === "x" ? "X" : "Reddit"}
                          </span>
                          <span className="text-[var(--color-ink-secondary)]">
                            {dateLabel(run.createdAt)}
                          </span>
                          <span className="rounded-full bg-[var(--color-paper)] px-2 py-0.5 text-[10.5px] text-[var(--color-ink-muted)]">
                            {jobStatusText(run)}
                          </span>
                        </div>
                        <div className="flex items-center gap-2.5 text-[11.5px]">
                          <span className="font-mono text-[var(--color-ink)]">
                            {count.toLocaleString("zh-CN")} 条
                          </span>
                          {run.batchId ? (
                            <Link
                              to={`/explore?${new URLSearchParams({ batchIds: run.batchId, jobId: run.id, ...publicationWindow([run]) })}`}
                              className="text-[var(--color-primary)] hover:underline"
                            >
                              单批查看
                            </Link>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
                {related.isPending && <p>正在读取任务…</p>}
                {related.error && <p role="alert">{related.error.message}</p>}
                {related.hasNextPage && (
                  <button type="button" disabled={related.isFetching} onClick={() => void related.fetchNextPage()}>
                    加载更多任务
                  </button>
                )}
              </details>
            ) : null}
          </div>
        );
      })()}

      {!scope ? (
        <p role="status" className="p-4 text-sm">
          {!isAuthenticated ? "请登录后查看历史研究。"
            : denied ? "研究访问权限已变更。"
            : liveTracker.loading || (needsBatchDates && batchHistory.isPending) ? "正在读取历史范围…"
            : batchIds.length > 100 ? "手选批次最多 100 个，请缩小范围或按关键词查看完整研究。"
            : liveTracker.error?.message ?? batchHistory.error?.message ?? "当前范围暂无可见批次内容。"}
          {isAuthenticated && (liveTracker.error || (needsBatchDates && batchHistory.error)) && (
            <button type="button" className="ml-2 text-[var(--color-primary)] hover:underline"
              onClick={() => void (liveTracker.error ? liveTracker.retrySelection() : batchHistory.refetch())}>
              重新读取历史范围
            </button>
          )}
        </p>
      ) : hasActiveScope ? (
        <DiscoveryActiveCanvas
          scope={scope}
          title={title}
          monitorIds={monitorIdParam ? [monitorIdParam] : undefined}
          propagationMode={propagationMode}
          excludedIds={excludedIds}
          collecting={liveTracker.running}
          autoJobKey={liveJobId && !activeResearchId && !liveTracker.running ? `live-${liveJobId}` : undefined}
          onChangeFilter={changeFilter}
          onOpenLiveQuote={() => setLivePanelOpen(true)}
          onOpenTier1Evidence={() => {
            setEvidenceSel(null);
            setEvidenceOpen(true);
          }}
          onSelectAnalyticsEvidence={(payload) => {
            setEvidenceSel(payload);
            setEvidenceOpen(true);
          }}
          onCountResolved={setTotalCount}
        />
      ) : (
        <DiscoveryEmptyState onOpenLiveQuote={() => setLivePanelOpen(true)} />
      )}
    </WorkspaceTerminalFrame>
  );
}
