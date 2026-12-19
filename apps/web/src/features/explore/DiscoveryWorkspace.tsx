import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Drawer } from "@/ui/Drawer";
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
import { ReportComposer } from "./ReportComposer";
import { DiscoveryEmptyState } from "./useInventoryFacets";
import { jobStatusText, useLiveResearchJobs } from "./useLiveResearchJobs";

export default function DiscoveryWorkspace() {
  const { isAuthenticated, status } = useAuthSession();
  const [params, setParams] = useSearchParams();
  const [now] = useState(Date.now);
  const [liveDrawerOpen, setLiveDrawerOpen] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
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
    return <p role="status" className="p-6 text-sm text-[var(--color-ink-secondary)]">正在初始化研究工作台…</p>;
  }

  return (
    <>
      <WorkspaceTerminalFrame
        storageId="tv-explore-workbench"
        leftRail={
          <DiscoveryLeftRail
            recentGroups={liveTracker.recentGroups}
            activeJobId={liveJobId}
            isAuthenticated={isAuthenticated}
          />
        }
        leftRailTitle="研究模板与记录"
        leftDefaultSize={236}
        header={
          <DiscoveryTopBar
            key={`${params.get("q") ?? ""}:${params.get("community") ?? ""}`}
            queryText={params.get("q") ?? (params.get("community") ? `r/${params.get("community")}` : "")}
            platform={scope.filters.platform}
            kind={scope.filters.kind}
            days={scope.days}
            propagationMode={propagationMode}
            onSubmitQuery={(q) => changeFilter({ q, community: "", liveJob: "", batchIds: "", day: "" })}
            onChangeFilter={changeFilter}
            onOpenLiveQuote={() => setLiveDrawerOpen(true)}
            onOpenComposer={() => setComposerOpen(true)}
          />
        }
        evidenceOpen={evidenceOpen}
        onEvidenceOpenChange={setEvidenceOpen}
        evidenceTitle="证据与原文核对"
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
        {liveJobId && liveTracker.activeJob && (
          <div className="mx-3.5 mt-3.5 space-y-2 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] p-3.5 text-[12.5px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <strong className="text-[var(--color-ink)]">{title}</strong>
                <span className="ml-2 text-[var(--color-ink-secondary)]">
                  {jobStatusText(liveTracker.activeJob)} · 新增 {liveTracker.activeJob.recordsInserted} · 修订 {liveTracker.activeJob.recordsUpdated}
                </span>
              </div>
            </div>
            {liveTracker.running && <Receipt job={liveTracker.activeJob} />}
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
            onOpenLiveQuote={() => setLiveDrawerOpen(true)}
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
          <DiscoveryEmptyState onOpenLiveQuote={() => setLiveDrawerOpen(true)} />
        )}
      </WorkspaceTerminalFrame>

      <Drawer open={liveDrawerOpen} onOpenChange={setLiveDrawerOpen} title="实时平台采集（Reddit / X）">
        <div className="p-4">
          <LiveExplore
            initialQuery={params.get("q") ?? (params.get("community") ? `r/${params.get("community")}` : "")}
            onStarted={(jobId) => {
              setLiveDrawerOpen(false);
              setParams({ liveJob: jobId }, { replace: true });
            }}
          />
        </div>
      </Drawer>

      {composerOpen && (
        <ReportComposer
          scope={scope.report}
          sourceLabel={title}
          initialModules={["trends", "topics", "sentiment", "pain_points", "evidence"]}
          onClose={() => setComposerOpen(false)}
        />
      )}
    </>
  );
}
