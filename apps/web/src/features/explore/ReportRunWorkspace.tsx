import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, Clock3, Download, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { apiRequest, getAuthGeneration } from "@/api/client";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Button } from "@/ui/Button";
import {
  EvidenceRail,
  type AnalyticsEvidenceRef,
  type EvidenceRailItem,
} from "@/ui/EvidenceRail";
import { WorkspaceTerminalFrame } from "@/ui/WorkspaceTerminalFrame";
import { ReportResults } from "./ReportResults";
import {
  completeTail,
  moduleInfo,
  stamp,
  states,
  type ModuleId,
  type Run,
} from "./reportModel";

export function ReportRunWorkspace({ id }: { id: string }) {
  const { authGeneration } = useAuthSession();
  const discoverySearch = useLocation().state?.discoverySearch;
  const client = useQueryClient();
  const [viewMode, setViewMode] = useState<"all" | "focus">("all");
  const [chosen, setChosen] = useState<ModuleId>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [evidenceSel, setEvidenceSel] = useState<{
    ref?: AnalyticsEvidenceRef;
    directItems?: EvidenceRailItem[];
    title: string;
    subtitle?: string;
  } | null>(null);
  const abortRef = useRef<AbortController>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const path = `/analytics/runs/${id}`;
  const queryKey = ["report", id, authGeneration];
  const q = useQuery({
    queryKey,
    retry: false,
    queryFn: async ({ signal }) => (await apiRequest<Run>(path, { authGeneration, signal })).data,
    refetchInterval: (s) =>
      ["queued", "running"].includes(s.state.data?.status ?? "") ? 2200 : false,
  });

  async function runAction(op: "cancel" | "retry", modules?: string[]) {
    setBusy(op);
    setError("");
    try {
      const r = await apiRequest<Run>(`${path}/${op}`, {
        method: "POST",
        authGeneration,
        body: op === "retry" && modules?.length ? { modules } : undefined,
      });
      client.setQueryData(queryKey, r.data);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function download(format: "json" | "markdown") {
    setBusy(format);
    setError("");
    const ctl = new AbortController();
    abortRef.current = ctl;
    try {
      const r = await fetch(`/api/v1${path}/export?format=${format}`, {
        credentials: "same-origin",
        signal: ctl.signal,
      });
      if (!r.ok) throw Error(`导出失败（${r.status}）`);
      const blob = await r.blob();
      if (!completeTail(format, await blob.slice(-128).text())) {
        throw Error("导出中断，请重新下载。");
      }
      if (getAuthGeneration() !== authGeneration || ctl.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `openfield-${id}.${format === "json" ? "json" : "md"}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      if (!ctl.signal.aborted) setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  if (q.isPending) {
    return <p role="status" className="p-6 text-sm text-[var(--color-ink-secondary)]">正在打开分析报告…</p>;
  }
  if (q.isError) {
    return (
      <div className="m-6 flex items-center justify-between rounded-xl border border-[var(--color-danger)]/30 bg-[var(--color-surface-elevated)] p-5 text-sm">
        <span>报告暂不可读：{q.error.message}</span>
        <Button size="sm" onClick={() => void q.refetch()}>重新读取</Button>
      </div>
    );
  }

  const run = q.data;
  const done = run.modules.filter((m) => m.status === "succeeded");
  const failedMods = run.modules.filter((m) => m.status === "failed" || m.status === "cancelled");
  const active = chosen ?? (done[0] ?? run.modules[0]).moduleId;
  const running = ["queued", "running"].includes(run.status);
  const selectedMods =
    viewMode === "focus" ? run.modules.filter((m) => m.moduleId === active) : run.modules;

  return (
    <WorkspaceTerminalFrame
      storageId="tv-report-terminal"
      leftDefaultSize={228}
      leftRailTitle="报告模块导航"
      leftRail={
        <aside className="flex h-full flex-col justify-between bg-[var(--color-surface-muted)] p-3 text-[12.5px]">
          <div className="space-y-2">
            <Link
              to={{ pathname: "/explore", search: discoverySearch }}
              className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--color-accent)] hover:underline"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> 返回研究工作台
            </Link>
            <div className="pt-2 text-[11px] font-semibold tracking-wider text-[var(--color-ink-tertiary)] uppercase">
              分析模块 ({done.length}/{run.modules.length})
            </div>
            <div className="space-y-1">
              {run.modules.map((m) => {
                const isCurrent = viewMode === "focus" && m.moduleId === active;
                return (
                  <button
                    key={m.moduleId}
                    type="button"
                    onClick={() => {
                      setChosen(m.moduleId);
                      setViewMode("focus");
                    }}
                    className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left ${
                      isCurrent
                        ? "bg-[var(--color-accent-soft)] font-semibold text-[var(--color-accent-ink)]"
                        : "hover:bg-[var(--color-surface-hover)]"
                    }`}
                  >
                    <span>{moduleInfo[m.moduleId][0]}</span>
                    {m.status === "succeeded" ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <Clock3 className="h-3.5 w-3.5 text-[var(--color-ink-tertiary)]" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2 border-t border-[var(--color-border-subtle)] pt-3 text-[11.5px]">
            <div className="flex gap-1.5">
              <Button size="sm" variant="secondary" disabled={Boolean(busy)} onClick={() => void download("markdown")}>
                <Download className="mr-1 h-3 w-3" /> Markdown
              </Button>
              <Button size="sm" variant="secondary" disabled={Boolean(busy)} onClick={() => void download("json")}>
                JSON
              </Button>
            </div>
            {failedMods.length > 0 && !running && (
              <Button
                size="sm"
                disabled={Boolean(busy)}
                onClick={() => void runAction("retry", failedMods.map((m) => m.moduleId))}
              >
                <RotateCcw className="mr-1 h-3 w-3" /> 重试失败模块
              </Button>
            )}
            {running && (
              <Button size="sm" variant="secondary" disabled={Boolean(busy)} onClick={() => void runAction("cancel")}>
                取消运行
              </Button>
            )}
          </div>
        </aside>
      }
      header={
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-[12.5px]">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[14.5px] font-semibold text-[var(--color-ink)]">深度分析报告</h1>
            <span className="text-[var(--color-ink-tertiary)]">
              {stamp(run.createdAt)} UTC · {states[run.status]} ({done.length}/{run.modules.length})
            </span>
          </div>
          <div className="inline-flex rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] p-0.5 text-[11.5px]">
            <button
              type="button"
              aria-pressed={viewMode === "all"}
              onClick={() => setViewMode("all")}
              className={`rounded px-2.5 py-0.5 ${viewMode === "all" ? "bg-[var(--color-surface-elevated)] font-medium shadow-xs" : ""}`}
            >
              全模块展开
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "focus"}
              onClick={() => setViewMode("focus")}
              className={`rounded px-2.5 py-0.5 ${viewMode === "focus" ? "bg-[var(--color-surface-elevated)] font-medium shadow-xs" : ""}`}
            >
              单模块聚焦
            </button>
          </div>
        </div>
      }
      evidenceOpen={evidenceOpen}
      onEvidenceOpenChange={setEvidenceOpen}
      evidenceTitle={evidenceSel?.title ?? "报告原文核对"}
      evidenceRail={
        evidenceSel?.ref ? (
          <EvidenceRail
            title={evidenceSel.title}
            subtitle={evidenceSel.subtitle}
            analyticsRef={evidenceSel.ref}
            onClose={() => setEvidenceOpen(false)}
          />
        ) : evidenceSel?.directItems ? (
          <EvidenceRail
            title={evidenceSel.title}
            subtitle={evidenceSel.subtitle}
            items={evidenceSel.directItems}
            totalCount={evidenceSel.directItems.length}
            onClose={() => setEvidenceOpen(false)}
          />
        ) : undefined
      }
    >
      <div className="space-y-4 p-3.5">
        {error && (
          <p role="alert" className="rounded-lg border border-[var(--color-danger)]/30 bg-[var(--color-surface-elevated)] p-3 text-xs text-[var(--color-danger)]">
            {error}
          </p>
        )}
        {selectedMods.map((m) => (
          <div
            key={m.moduleId}
            className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] p-3.5"
          >
            {m.status === "succeeded" && m.resultId ? (
              <ReportResults
                id={id}
                moduleId={m.moduleId}
                resultId={m.resultId}
                focus={viewMode === "focus"}
                onSelectEvidence={(payload) => {
                  setEvidenceSel(payload);
                  setEvidenceOpen(true);
                }}
              />
            ) : (
              <div className="flex items-center justify-between text-[12.5px] text-[var(--color-ink-secondary)]">
                <span>
                  <strong className="text-[var(--color-ink)]">{moduleInfo[m.moduleId][0]}</strong> · {states[m.status] ?? m.status}
                </span>
              </div>
            )}
          </div>
        ))}
      </div>
    </WorkspaceTerminalFrame>
  );
}
