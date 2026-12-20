import { X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { WorkspaceTerminalFrame } from "@/ui/WorkspaceTerminalFrame";
import { Receipt } from "./CollectionReceipt";
import { DiscoveryActiveCanvas } from "./DiscoveryCanvas";
import { DiscoveryLeftRail, DiscoveryTopBar } from "./DiscoveryControls";
import {
  DiscoveryEvidencePane,
  type ActiveEvidenceSelection,
} from "./DiscoveryEvidencePane";
import { discoveryScope, liveScope } from "./discoveryScope";
import { LiveExplore } from "./LiveExplore";
import { DiscoveryEmptyState } from "./useInventoryFacets";
import { jobStatusText, useLiveResearchJobs } from "./useLiveResearchJobs";

export default function DiscoveryWorkspace() {
  const { isAuthenticated, status, openAuthPrompt } = useAuthSession();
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
  const batchIdsParam = params.get("batchIds");
  const monitorIdParam = params.get("monitorId");
  const propagationRaw = params.get("propagation");
  const propagationMode: "all" | "original_and_quotes" | "independent_only" =
    propagationRaw === "original_and_quotes" || propagationRaw === "independent_only"
      ? propagationRaw
      : "all";

  const liveTracker = useLiveResearchJobs(liveJobId);

  const scope = useMemo(() => {
    if (liveJobId && liveTracker.resolvedLiveScope) return liveTracker.resolvedLiveScope;
    if (batchIdsParam) {
      const ids = batchIdsParam.split(",").filter(Boolean);
      const base = discoveryScope(params, now);
      return liveScope(
        ids.length === 1 ? ids[0]! : ids,
        base.window.from,
        base.window.to,
        params.get("kind") ?? "",
        params.get("day") ?? "",
      );
    }
    return discoveryScope(params, now);
  }, [liveJobId, liveTracker.resolvedLiveScope, batchIdsParam, params, now]);

  const hasActiveScope = Boolean(
    params.get("q")?.trim() ||
      params.get("community")?.trim() ||
      liveJobId ||
      batchIdsParam ||
      monitorIdParam,
  );

  const title =
    liveTracker.activeJob?.researchKeyword ||
    liveTracker.activeJob?.sourceLabel ||
    (scope.filters.community ? `r/${scope.filters.community}` : scope.filters.query) ||
    (batchIdsParam ? "选定采集批次" : monitorIdParam ? "持续跟踪样本" : "全库探索");

  const changeFilter = (fields: Record<string, string>) => {
    const next = new URLSearchParams(params);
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
          recentGroups={liveTracker.recentGroups}
          activeJobId={liveJobId}
          isAuthenticated={isAuthenticated}
          onSignIn={() => openAuthPrompt("登录后可查看近期研究与历史分析报告")}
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
          platform={scope.filters.platform}
          kind={scope.filters.kind}
          days={scope.days}
          propagationMode={propagationMode}
          livePanelOpen={livePanelOpen}
          onSubmitQuery={(q) =>
            changeFilter({ q, community: "", liveJob: "", batchIds: "", day: "" })
          }
          onChangeFilter={changeFilter}
          onToggleLivePanel={() => setLivePanelOpen((v) => !v)}
        />
      }
      evidenceOpen={evidenceOpen}
      onEvidenceOpenChange={setEvidenceOpen}
      evidenceTitle="原文与证据核对"
      evidenceCount={hasActiveScope ? totalCount : null}
      evidenceRail={
        hasActiveScope ? (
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

      {/* Clean, user-friendly live job banner (zero billing/receipt clutter) */}
      {liveJobId && liveTracker.activeJob && (
        <div className="mx-3.5 mt-3.5 space-y-1.5 rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] px-4 py-2.5 shadow-[var(--shadow-xs)]">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
            <div className="flex items-center gap-2">
              <span className="inline-block size-2 rounded-full bg-[var(--color-positive)]" />
              <strong className="font-semibold text-[var(--color-ink)]">{title}</strong>
              <span className="rounded-full bg-[var(--color-inset)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-ink-secondary)]">
                {jobStatusText(liveTracker.activeJob)}
              </span>
            </div>
          </div>
          <Receipt job={liveTracker.activeJob} compact />
        </div>
      )}

      {hasActiveScope ? (
        <DiscoveryActiveCanvas
          scope={scope}
          title={title}
          monitorIds={monitorIdParam ? [monitorIdParam] : undefined}
          propagationMode={propagationMode}
          excludedIds={excludedIds}
          autoJobKey={liveJobId && !liveTracker.running ? `live-${liveJobId}` : undefined}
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
