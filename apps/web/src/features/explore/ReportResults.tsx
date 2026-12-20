import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { apiRequest } from "@/api/client";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Button } from "@/ui/Button";
import { Drawer } from "@/ui/Drawer";
import {
  EvidenceRail,
  ProvenanceBadge,
  type AnalyticsEvidenceRef,
  type EvidenceRailItem,
} from "@/ui/EvidenceRail";
import { ReportPlot } from "./ReportPlot";
import {
  moduleInfo,
  reportRows,
  type ModuleId,
  type Result,
} from "./reportModel";

export function ReportResults({
  id,
  moduleId,
  resultId,
  focus = false,
  onSelectEvidence,
}: {
  id: string;
  moduleId: ModuleId;
  resultId: string;
  focus?: boolean;
  onSelectEvidence?: (payload: {
    ref?: AnalyticsEvidenceRef;
    directItems?: EvidenceRailItem[];
    title: string;
    subtitle?: string;
  }) => void;
}) {
  const { authGeneration } = useAuthSession();
  const [selectedNode, setSelectedNode] = useState<{ nodeId: string; label: string } | null>(null);

  const q = useQuery({
    queryKey: ["report-result", id, moduleId, resultId, authGeneration],
    staleTime: Infinity,
    retry: false,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<Result>(`/analytics/runs/${id}/results?module=${encodeURIComponent(moduleId)}`, {
          authGeneration,
          signal,
        })
      ).data,
  });

  if (q.isPending) {
    return (
      <div className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] p-4 text-[12.5px] text-[var(--color-ink-secondary)]" role="status">
        正在展开 {moduleInfo[moduleId][0]} 图表…
      </div>
    );
  }
  if (q.isError) {
    return (
      <div className="flex items-center justify-between rounded-xl border border-[var(--color-danger)]/30 bg-[var(--color-surface-elevated)] p-3.5 text-[12.5px]">
        <span>{moduleInfo[moduleId][0]} 读取失败：{q.error.message}</span>
        <Button size="sm" onClick={() => void q.refetch()}>重读</Button>
      </div>
    );
  }

  const res = q.data;
  const mod = res.modules.find((m) => m.moduleId === moduleId) ?? res.modules[0]!;
  const { summary } = reportRows(mod, res.window);

  const handleChoose = (nodeId: string, label: string) => {
    // Run-backed analytics results must NOT pass snapshotId; backend routes snapshotId into precomputed validation.
    const refObj: AnalyticsEvidenceRef = {
      runId: id,
      resultId,
      moduleId: mod.moduleId,
      nodeId,
    };
    if (onSelectEvidence) {
      setSelectedNode({ nodeId, label });
      onSelectEvidence({
        ref: refObj,
        title: `${moduleInfo[mod.moduleId][0]} · ${label}`,
        subtitle: summary,
      });
    } else {
      setSelectedNode({ nodeId, label });
    }
  };

  if (mod.moduleId === "evidence") {
    const directItems: EvidenceRailItem[] = mod.data.items.map((i) => ({
      id: i.id,
      platform: i.platform,
      community: i.community,
      publishedAt: i.ts,
      title: i.title,
      snippet: i.body,
    }));
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] px-4 py-3 text-[12.5px]">
        <div>
          <strong className="text-[var(--color-ink)]">入样原文索引</strong>
          <span className="ml-2 text-[var(--color-ink-secondary)]">{summary}</span>
        </div>
        <ProvenanceBadge
          count={mod.data.total}
          summary={`在证据栏查阅 ${mod.data.total.toLocaleString("zh-CN")} 条原文`}
          onClick={() => {
            if (onSelectEvidence) {
              onSelectEvidence({
                directItems,
                title: "报告入样原文索引",
                subtitle: summary,
              });
            } else {
              setSelectedNode({ nodeId: "__direct__", label: "入样原文" });
            }
          }}
        />
        {!onSelectEvidence && selectedNode?.nodeId === "__direct__" && (
          <Drawer open onOpenChange={(o) => !o && setSelectedNode(null)} title="报告入样原文">
            <div className="h-[75vh]">
              <EvidenceRail
                title="入样原文索引"
                subtitle={summary}
                items={directItems}
                totalCount={mod.data.total}
                onClose={() => setSelectedNode(null)}
              />
            </div>
          </Drawer>
        )}
      </div>
    );
  }

  const firstRef = mod.evidenceRefs[0];

  return (
    <section className="space-y-2.5" data-focus={focus || undefined}>
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <div className="text-[var(--color-ink-secondary)]">
          <strong className="mr-2 text-[13.5px] text-[var(--color-ink)]">
            {moduleInfo[mod.moduleId][0]}
          </strong>
          <span>{summary}</span>
        </div>
        {firstRef && (
          <ProvenanceBadge
            count={mod.coverage.selectedCount}
            summary={`入样 ${mod.coverage.selectedCount.toLocaleString("zh-CN")} 条 · 核对证据`}
            onClick={() => handleChoose(firstRef.nodeId, moduleInfo[mod.moduleId][0])}
          />
        )}
      </div>

      <ReportPlot
        module={mod}
        window={res.window}
        selected={selectedNode?.nodeId}
        choose={handleChoose}
      />

      {!onSelectEvidence && selectedNode && selectedNode.nodeId !== "__direct__" && (
        <Drawer
          open
          onOpenChange={(o) => !o && setSelectedNode(null)}
          title={`${moduleInfo[mod.moduleId][0]} · ${selectedNode.label}`}
        >
          <div className="h-[75vh]">
            <EvidenceRail
              title={selectedNode.label}
              subtitle={summary}
              analyticsRef={{
                runId: id,
                snapshotId: res.inputSnapshotId,
                resultId,
                moduleId: mod.moduleId,
                nodeId: selectedNode.nodeId,
              }}
              onClose={() => setSelectedNode(null)}
            />
          </div>
        </Drawer>
      )}
    </section>
  );
}
