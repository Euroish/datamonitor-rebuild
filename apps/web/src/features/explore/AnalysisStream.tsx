import type { Range } from "@contracts/community";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { Link, useLocation } from "react-router";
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
  researchId?: string;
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

type PresetId = "full" | "pain" | "stance" | "compare";

const PRESETS: readonly { id: PresetId; label: string; hint: string }[] = [
  { id: "full", label: "全面洞察", hint: "主题 + 立场 + 痛点" },
  { id: "pain", label: "痛点挖掘", hint: "需求痛点与用户摩擦" },
  { id: "stance", label: "口碑立场", hint: "情绪极性与争论焦点" },
  { id: "compare", label: "A vs B 对照", hint: "双对象优劣对比" },
];

function buildModules(
  preset: PresetId,
  groups?: { id: string; label: string; aliases?: string[] }[],
) {
  if (preset === "pain") {
    return [
      { id: "pain_points" as const, parameters: { extractCandidates: true, extractSwitchingGraph: true } },
      { id: "topics" as const, parameters: { autoKRange: [3, 8], excludeSeedTerms: true } },
      { id: "evidence" as const, parameters: {} },
    ];
  }
  if (preset === "stance") {
    return [
      { id: "sentiment" as const, parameters: { autoDiscoverTargets: true } },
      { id: "topics" as const, parameters: { autoKRange: [3, 8], excludeSeedTerms: true } },
      { id: "evidence" as const, parameters: {} },
    ];
  }
  if (preset === "compare" && groups && groups.length >= 2) {
    return [
      { id: "comparison" as const, parameters: { groups, polarityBreakdown: true } },
      { id: "sentiment" as const, parameters: { autoDiscoverTargets: true } },
      { id: "evidence" as const, parameters: {} },
    ];
  }
  return [
    { id: "topics" as const, parameters: { autoKRange: [3, 8], excludeSeedTerms: true } },
    { id: "sentiment" as const, parameters: { autoDiscoverTargets: true } },
    { id: "pain_points" as const, parameters: { extractCandidates: true, extractSwitchingGraph: true } },
    ...(groups && groups.length >= 2
      ? [{ id: "comparison" as const, parameters: { groups, polarityBreakdown: true } }]
      : []),
    { id: "evidence" as const, parameters: {} },
  ];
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
  const location = useLocation();
  const [id, setId] = useState(() => sessionStorage.getItem(storage));
  const [activeTab, setActiveTab] = useState<ModuleId>();
  const [preset, setPreset] = useState<PresetId>(
    comparisonGroups && comparisonGroups.length >= 2 ? "compare" : "full",
  );
  const [showCompareInputs, setShowCompareInputs] = useState(false);
  const [objA, setObjA] = useState(comparisonGroups?.[0]?.label ?? "");
  const [objB, setObjB] = useState(comparisonGroups?.[1]?.label ?? "");
  const [idemKey] = useState(() =>
    autoJob ? `digest-r7-${autoJob}` : createIdempotencyKey("digest"),
  );

  const { mutate, isPending, isError } = useMutation({
    retry: false,
    mutationFn: async (payload: {
      key: string;
      presetId: PresetId;
      groups?: { id: string; label: string; aliases?: string[] }[];
    }) =>
      (
        await apiRequest<Run>("/analytics/runs", {
          method: "POST",
          authGeneration,
          idempotencyKey: payload.key,
          body: {
            scope: { universe: "authorized", ...scope },
            modules: buildModules(payload.presetId, payload.groups),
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
      mutate({ key: idemKey, presetId: preset, groups: comparisonGroups });
    }
  }, [autoJob, autoRun, isAuthenticated, id, idemKey, mutate, preset, comparisonGroups]);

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
  const totalMods = run?.modules.length ?? 4;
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
                mutate({
                  key: id ? createIdempotencyKey("digest") : idemKey,
                  presetId: preset,
                  groups: comparisonGroups,
                });
              }}
              className="cursor-pointer rounded-[var(--radius-control)] bg-[var(--color-primary)] px-2.5 py-1 text-[12px] font-medium text-white hover:bg-[var(--color-primary-hover)]"
            >
              {failed || id ? "重新计算" : "一键生成洞察"}
            </button>
          )}
          {id && (
            <Link
              to={`/explore/runs/${id}`}
              state={{ discoverySearch: location.search }}
              className="text-[12px] font-medium text-[var(--color-primary)] hover:underline"
            >
              独立报告页 ↗
            </Link>
          )}
        </div>
      </div>

      {isAuthenticated && (
        <div className="flex flex-wrap items-center gap-1.5">
          {PRESETS.map((p) => {
            const active = preset === p.id && Boolean(id);
            return (
              <button
                key={p.id}
                type="button"
                disabled={running}
                title={p.hint}
                onClick={() => {
                  setPreset(p.id);
                  if (p.id === "compare" && !(comparisonGroups && comparisonGroups.length >= 2)) {
                    setShowCompareInputs(true);
                    return;
                  }
                  setShowCompareInputs(false);
                  onStart?.();
                  mutate({
                    key: createIdempotencyKey(`preset-${p.id}`),
                    presetId: p.id,
                    groups: comparisonGroups,
                  });
                }}
                className={`cursor-pointer rounded-full border px-3 py-1 text-[12px] font-medium transition-colors disabled:opacity-50 ${
                  active
                    ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-white"
                    : "border-[var(--color-border)] bg-[var(--color-canvas)] text-[var(--color-ink-secondary)] hover:border-[var(--color-primary)] hover:text-[var(--color-ink)]"
                }`}
              >
                {p.label}
              </button>
            );
          })}
        </div>
      )}

      {showCompareInputs && isAuthenticated && (
        <form
          className="flex flex-wrap items-center gap-2 rounded-[var(--radius-tile)] bg-[var(--color-canvas)] p-2.5 text-[12px]"
          onSubmit={(e) => {
            e.preventDefault();
            const a = objA.trim();
            const b = objB.trim();
            if (!a || !b) return;
            setShowCompareInputs(false);
            onStart?.();
            mutate({
              key: createIdempotencyKey("compare"),
              presetId: "compare",
              groups: [
                { id: "a", label: a, aliases: [a] },
                { id: "b", label: b, aliases: [b] },
              ],
            });
          }}
        >
          <input
            value={objA}
            onChange={(e) => setObjA(e.target.value)}
            placeholder="对象 A（如 Hydro Flask）"
            className="min-w-[140px] flex-1 rounded-[var(--radius-control)] border border-[var(--color-border-strong)] bg-[var(--color-paper)] px-2.5 py-1 outline-none focus:border-[var(--color-primary)]"
          />
          <span className="font-semibold text-[var(--color-ink-muted)]">vs</span>
          <input
            value={objB}
            onChange={(e) => setObjB(e.target.value)}
            placeholder="对象 B（如 Yeti）"
            className="min-w-[140px] flex-1 rounded-[var(--radius-control)] border border-[var(--color-border-strong)] bg-[var(--color-paper)] px-2.5 py-1 outline-none focus:border-[var(--color-primary)]"
          />
          <button
            type="submit"
            disabled={!objA.trim() || !objB.trim() || running}
            className="cursor-pointer rounded-[var(--radius-control)] bg-[var(--color-primary)] px-3 py-1 font-medium text-white disabled:opacity-45"
          >
            立即对照
          </button>
        </form>
      )}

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
