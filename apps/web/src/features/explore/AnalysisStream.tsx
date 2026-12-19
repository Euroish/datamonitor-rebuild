import type { Range } from "@contracts/community";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { Link } from "react-router";
import { apiRequest, createIdempotencyKey } from "@/api/client";
import { useAuthSession } from "@/app/AuthSessionProvider";
import type { AnalyticsEvidenceRef, EvidenceRailItem } from "@/ui/EvidenceRail";
import { CossTabs } from "@/ui/Tabs";
import { moduleInfo, states, type ModuleId, type Run } from "./reportModel";

const Results = lazy(() =>
  import("./ReportResults").then((m) => ({ default: m.ReportResults })),
);

type StreamScope = {
  window: Range;
  timeBasis: string;
  communities?: string[];
  platforms?: string[];
  batchIds?: string[];
  monitorIds?: string[];
  filters?: {
    kinds?: string[];
    excludeContentIds?: string[];
    excludeThreadRoots?: string[];
    propagationMode?: "all" | "original_and_quotes" | "independent_only";
  };
  query?: { op: "term"; value: string };
};

interface AnalysisStreamProps {
  scope: StreamScope;
  autoJob?: string;
  autoRun?: boolean;
  label: string;
  layout?: "tabs" | "grid";
  comparisonGroups?: { id: string; label: string; aliases?: string[] }[];
  onStart?: () => void;
  onSelectEvidence?: (payload: {
    ref?: AnalyticsEvidenceRef;
    directItems?: EvidenceRailItem[];
    title: string;
    subtitle?: string;
  }) => void;
}

export function AnalysisStream(props: AnalysisStreamProps) {
  const { user } = useAuthSession();
  const uid = user?.userId ?? "anon";
  const storage = `analysis:r7:${uid}:${JSON.stringify([props.scope, props.comparisonGroups])}`;
  return <AnalysisInner key={storage} {...props} storage={storage} />;
}

function AnalysisInner({
  storage,
  scope,
  label,
  autoJob,
  autoRun,
  layout = "tabs",
  comparisonGroups,
  onStart,
  onSelectEvidence,
}: AnalysisStreamProps & { storage: string }) {
  const { authGeneration, isAuthenticated } = useAuthSession();
  const [id, setId] = useState(() => sessionStorage.getItem(storage));
  const [activeTab, setActiveTab] = useState<ModuleId>();
  const [idemKey] = useState(() =>
    autoJob ? `digest-r7-${autoJob}` : createIdempotencyKey("digest"),
  );

  const modulesPayload = [
    { id: "topics" as const, parameters: { autoKRange: [3, 8], excludeSeedTerms: true } },
    { id: "sentiment" as const, parameters: { autoDiscoverTargets: true } },
    {
      id: "pain_points" as const,
      parameters: { extractCandidates: true, extractSwitchingGraph: true },
    },
    ...(comparisonGroups && comparisonGroups.length >= 2
      ? [
          {
            id: "comparison" as const,
            parameters: { groups: comparisonGroups, polarityBreakdown: true },
          },
        ]
      : []),
    { id: "evidence" as const, parameters: {} },
  ];

  const { mutate, isPending, isError } = useMutation({
    retry: false,
    mutationFn: async (key: string) =>
      (
        await apiRequest<Run>("/analytics/runs", {
          method: "POST",
          authGeneration,
          idempotencyKey: key,
          body: {
            scope: { universe: "authorized", ...scope },
            modules: modulesPayload,
            coverage: "all",
          },
        })
      ).data,
    onSuccess: (run) => {
      sessionStorage.setItem(storage, run.runId);
      setId(run.runId);
    },
  });

  useEffect(() => {
    if ((autoJob || autoRun) && isAuthenticated && !id) {
      mutate(idemKey);
    }
  }, [autoJob, autoRun, isAuthenticated, id, idemKey, mutate]);

  const query = useQuery({
    queryKey: ["report-status", id, authGeneration],
    enabled: Boolean(id),
    retry: false,
    queryFn: async ({ signal }) =>
      (await apiRequest<Run>(`/analytics/runs/${id}`, { authGeneration, signal })).data,
    refetchInterval: (q) =>
      ["queued", "running"].includes(q.state.data?.status ?? "") ? 2200 : false,
  });

  const run = query.data;
  const done = run?.modules.filter((m) => m.status === "succeeded" && m.resultId) ?? [];
  const totalMods = run?.modules.length ?? modulesPayload.length;
  const running =
    isPending || (Boolean(id) && query.isPending) || run?.status === "queued" || run?.status === "running";
  const failed = run?.status === "failed" || run?.status === "cancelled";

  const chartDone = done.filter((m) => m.moduleId !== "evidence");
  const current =
    done.find((m) => m.moduleId === activeTab) ??
    done.find((m) => m.moduleId === "topics") ??
    done[0];

  return (
    <section className="space-y-3 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
        <div className="flex flex-wrap items-center gap-2">
          <Sparkles className="h-4 w-4 text-[var(--color-accent)]" />
          <strong className="text-[13.5px] text-[var(--color-ink)]">{label}</strong>
          <span role="status" className="text-[var(--color-ink-secondary)]">
            {isError
              ? "提交分析失败"
              : running
                ? `多维图表生成中 · ${done.length}/${totalMods}`
                : query.isError
                  ? "读取状态失败"
                  : run
                    ? states[run.status]
                    : "自动拆解主题动量、立场分布、五类痛点与候选对照"}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {query.isError && (
            <button type="button" onClick={() => void query.refetch()} className="text-xs underline">
              重读
            </button>
          )}
          {(!id || failed || query.isError) && !running && isAuthenticated && (
            <button
              type="button"
              onClick={() => {
                onStart?.();
                mutate(id ? createIdempotencyKey("digest") : idemKey);
              }}
              className="rounded-md bg-[var(--color-accent)] px-2.5 py-1 text-[12px] font-medium text-white hover:opacity-95"
            >
              {failed || id ? "重新计算图表" : "运行结构分析"}
            </button>
          )}
          {id && (
            <Link
              to={`/explore/runs/${id}`}
              state={{ discoverySearch: location.search }}
              className="text-[12px] font-medium text-[var(--color-accent)] hover:underline"
            >
              独立报告页 ↗
            </Link>
          )}
        </div>
      </div>

      {failed && (
        <p role="alert" className="text-xs text-[var(--color-danger)]">
          {run?.errorMessage || "部分模块未完成，可进入独立报告页重试单个模块。"}
        </p>
      )}

      {running && (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--color-surface-muted)]">
          <div
            className="h-full bg-[var(--color-accent)] transition-all duration-300"
            style={{ width: `${Math.max(12, Math.round((done.length / totalMods) * 100))}%` }}
          />
        </div>
      )}

      {id && layout === "grid" && chartDone.length > 0 && (
        <div className="grid gap-3.5 xl:grid-cols-2">
          {chartDone.map((m) => (
            <div
              key={m.resultId}
              className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-canvas)] p-3"
            >
              <Suspense fallback={<p className="p-3 text-xs text-[var(--color-ink-tertiary)]">正在渲染图表…</p>}>
                <Results
                  id={id}
                  moduleId={m.moduleId}
                  resultId={m.resultId!}
                  onSelectEvidence={onSelectEvidence}
                />
              </Suspense>
            </div>
          ))}
        </div>
      )}

      {id && layout === "tabs" && current && (
        <>
          <CossTabs
            ariaLabel="切换结构分析模块"
            value={current.moduleId}
            onChange={setActiveTab}
            options={done.map((m) => ({ value: m.moduleId, label: moduleInfo[m.moduleId][0] }))}
          />
          <Suspense fallback={<p className="p-3 text-xs text-[var(--color-ink-tertiary)]">正在展开图表…</p>}>
            <Results
              key={current.resultId}
              id={id}
              moduleId={current.moduleId}
              resultId={current.resultId!}
              onSelectEvidence={onSelectEvidence}
            />
          </Suspense>
        </>
      )}
    </section>
  );
}
