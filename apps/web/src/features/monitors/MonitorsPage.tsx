import type { MonitorEstimate, MonitorTrendDto } from "@contracts/intelligence";
import type { Static } from "@sinclair/typebox";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, CalendarRange, LayoutGrid, Plus, Radar, RefreshCw } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { apiRequest } from "@/api/client";
import { monitorsListQueryOptions } from "@/api/queries";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { ReportComposer } from "@/features/explore/ReportComposer";
import { Button } from "@/ui/Button";
import {
  type AnalyticsEvidenceRef,
  type EvidenceRailItem,
} from "@/ui/EvidenceRail";
import { SlidingPillTabs } from "@/ui/MotionPrimitives";
import { SkeletonBlock } from "@/ui/Skeleton";
import { WorkspaceAuthGate } from "@/ui/WorkspaceAuthGate";
import { WorkspaceTerminalFrame } from "@/ui/WorkspaceTerminalFrame";
import { MonitorDetailCanvas, type MonitorDrillFilter } from "./MonitorDetailCanvas";
import { MonitorEvidencePane } from "./MonitorEvidencePane";
import {
  MonitorWatchlistOverview,
  resolveSelectedMonitorId,
} from "./MonitorWatchlistOverview";
import { MonitorRow, useMarkMonitorRead } from "./Tracking";

const Wizard = lazy(() => import("./MonitorWizardDrawer"));

export default function MonitorsPage() {
  const { authGeneration, isAuthenticated, openAuthPrompt, user } = useAuthSession();
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [wizard, setWizard] = useState(false);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [drill, setDrill] = useState<MonitorDrillFilter>({});
  const [analyticsSel, setAnalyticsSel] = useState<{
    ref?: AnalyticsEvidenceRef;
    directItems?: EvidenceRailItem[];
    title: string;
    subtitle?: string;
  } | null>(null);

  const q = useQuery({
    ...monitorsListQueryOptions(authGeneration, isAuthenticated),
    refetchInterval: 60_000,
  });
  const monitors = q.data?.monitors ?? [];
  const storageKey = `tracking:selected:${user?.userId ?? "anon"}`;
  const selectedId = resolveSelectedMonitorId(monitors, params, sessionStorage.getItem(storageKey));
  const monitor = selectedId ? monitors.find((m) => m.id === selectedId) : undefined;
  const communityParam = params.get("community")?.toLowerCase();

  useEffect(() => {
    if (monitor) sessionStorage.setItem(storageKey, monitor.id);
  }, [storageKey, monitor]);

  const rawWindow = params.get("window");
  const days = rawWindow === "7d" ? 7 : rawWindow === "90d" ? 90 : 30;
  const compareOpen = params.get("view") === "compare";

  const overviewQuery = useQuery<MonitorTrendDto>({
    queryKey: ["monitor", "trend-sheet", monitor?.id, days, monitor?.revision, authGeneration],
    enabled: Boolean(monitor) && isAuthenticated,
    staleTime: 120_000,
    refetchInterval: ({ state }) => state.data?.freshness.stale && !state.error ? 60_000 : false,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<MonitorTrendDto>(`/intelligence/monitors/${monitor!.id}/overview`, {
          query: { window: `${days}d`, view: "trend" },
          authGeneration,
          heavy: true,
          signal,
        })
      ).data,
  });

  const patchParams = (values: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    if ("m" in values) {
      next.delete("id");
      next.delete("community");
      next.delete("view");
    }
    if ("m" in values || "window" in values) {
      setDrill({});
      setAnalyticsSel(null);
    }
    for (const [k, v] of Object.entries(values)) v ? next.set(k, v) : next.delete(k);
    setParams(next);
  };

  const estimate = useQuery({
    queryKey: ["monitor", "admission", monitor?.id, monitor?.revision, authGeneration],
    enabled: Boolean(monitor) && isAuthenticated,
    staleTime: 180_000,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<Static<typeof MonitorEstimate>>(
          `/intelligence/monitors/${monitor!.id}/estimate`,
          { method: "POST", body: { limitPerSource: 50 }, signal, authGeneration },
        )
      ).data,
  });

  const toggleMutation = useMutation({
    mutationFn: (target: NonNullable<typeof monitor>) =>
      apiRequest(`/intelligence/monitors/${target.id}`, {
        method: "PATCH",
        body: { revision: target.revision, enabled: !target.enabled },
        authGeneration,
      }),
    onSuccess: (_, target) =>
      Promise.all([
        client.invalidateQueries({ queryKey: ["intelligence", "monitors"] }),
        client.invalidateQueries({ queryKey: ["monitor", "sync", target.id] }),
        client.invalidateQueries({ queryKey: ["monitor", "admission", target.id] }),
      ]),
  });

  const markRead = useMarkMonitorRead();

  return (
    <>
      <WorkspaceTerminalFrame
        storageId="tv-monitors-watchlist"
        leftDefaultSize={268}
        leftRailTitle="自选跟踪列表"
        leftRail={
          <aside className="flex h-full flex-col bg-[var(--color-surface-muted)] text-[12.5px]">
            <div className="flex items-center justify-between border-b border-[var(--color-border-subtle)] px-3 py-2.5">
              <span className="text-[11px] font-semibold tracking-wider text-[var(--color-ink-tertiary)] uppercase">
                自选跟踪 ({monitors.length})
              </span>
              <Button
                size="sm"
                onClick={() => (isAuthenticated ? setWizard(true) : openAuthPrompt("登录后创建跟踪计划"))}
              >
                <Plus className="mr-0.5 h-3.5 w-3.5" /> 新建
              </Button>
            </div>
            <div className="flex-1 space-y-1 overflow-y-auto p-2">
              <button
                type="button"
                aria-pressed={!monitor}
                onClick={() => {
                  sessionStorage.setItem(storageKey, "all");
                  patchParams({ m: "all" });
                }}
                className={`flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-[12px] font-medium ${
                  !monitor
                    ? "border-[var(--color-accent)] bg-[var(--color-accent-soft)]/55 text-[var(--color-accent-ink)]"
                    : "border-transparent hover:bg-[var(--color-surface-hover)]"
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5 shrink-0" />
                <span>全部跟踪异动总览</span>
              </button>
              {monitors.map((item) => (
                <MonitorRow
                  key={item.id}
                  monitor={item}
                  selected={item.id === monitor?.id}
                  onSelect={() => patchParams({ m: item.id })}
                />
              ))}
            </div>
          </aside>
        }
        header={
          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-[12.5px]">
            <h1 className="text-[14.5px] font-semibold text-[var(--color-ink)]">
              {monitor ? monitor.name : "持续跟踪 · 自选异动总览"}
            </h1>
            <div className="flex items-center gap-2">
              <SlidingPillTabs
                groupId="monitors-window-pill"
                size="xs"
                ariaLabel="时间窗"
                value={String(days)}
                onChange={(d) => patchParams({ window: `${d}d` })}
                options={[
                  { value: "7", label: "7D" },
                  { value: "30", label: "30D" },
                  { value: "90", label: "90D" },
                ]}
              />
            </div>
          </div>
        }
        evidenceOpen={evidenceOpen}
        onEvidenceOpenChange={setEvidenceOpen}
        evidenceTitle={monitor ? `${monitor.name} · 证据栏` : "监测证据栏"}
        evidenceRail={
          monitor ? (
            <MonitorEvidencePane
              pending={overviewQuery.isPending}
              range={overviewQuery.data?.window}
              monitor={monitor}
              days={days}
              drill={drill}
              analyticsSel={analyticsSel}
              onClearAnalyticsSel={() => setAnalyticsSel(null)}
              onClose={() => setEvidenceOpen(false)}
            />
          ) : undefined
        }
      >
        {!isAuthenticated ? (
          <WorkspaceAuthGate
            badge="持续跟踪工作台"
            title="实时掌握社区与竞品的定时异动"
            description="登录后即可打开你的全部自选监测任务，查看新增声量异动、定时收录健康度与一键痛点归因。"
            ctaLabel="立即登录查看监测"
            onSignIn={() => openAuthPrompt("登录后查看持续跟踪与定时监测")}
            features={[
              { icon: Radar, title: "多源自动监测", desc: "按计划周期追踪 Reddit 社区与 X 关键词动态" },
              { icon: CalendarRange, title: "30 天覆盖矩阵", desc: "直观可视化每日主帖与评论收录完整度与缺口" },
              { icon: Activity, title: "未读异动总览", desc: "自动汇聚飙升信号，一键标记已读或进入深度对照" },
            ]}
          />
        ) : q.isPending ? (
          <div className="space-y-4 p-5">
            <div className="grid gap-3 sm:grid-cols-3">
              <SkeletonBlock className="h-24" />
              <SkeletonBlock className="h-24" />
              <SkeletonBlock className="h-24" />
            </div>
            <SkeletonBlock className="h-64" />
          </div>
        ) : q.isError ? (
          <div className="p-6">
            <div className="surface-card flex flex-wrap items-center justify-between gap-3 p-5 text-[13px]">
              <div>
                <p className="font-semibold text-[var(--color-ink)]">自选监测列表读取失败</p>
                <p className="mt-0.5 text-[12px] text-[var(--color-ink-muted)]">
                  可能是网络波动或登录会话已过期，请刷新重试。
                </p>
              </div>
              <Button variant="primary" size="sm" icon={<RefreshCw className="size-3.5" />} onClick={() => void q.refetch()}>
                重新加载
              </Button>
            </div>
          </div>
        ) : !monitor ? (
          <MonitorWatchlistOverview
            monitors={monitors}
            communityNotFound={communityParam}
            onSelectMonitor={(id) => patchParams({ m: id })}
            onMarkRead={(id) => markRead.mutate({ id })}
            onOpenWizard={() => setWizard(true)}
          />
        ) : (
          <MonitorDetailCanvas
            overviewQuery={overviewQuery}
            monitor={monitor}
            days={days}
            sources={estimate.data?.sources ?? []}
            drill={drill}
            isToggling={toggleMutation.isPending}
            onToggleEnabled={() => toggleMutation.mutate(monitor)}
            onMarkRead={() => markRead.mutate({ id: monitor.id })}
            onOpenCompare={() => patchParams({ view: "compare" })}
            onChangeDrill={(patch, openEv) => {
              setDrill((prev) => ({ ...prev, ...patch }));
              setAnalyticsSel(null);
              if (openEv) setEvidenceOpen(true);
            }}
            onSelectAnalyticsEvidence={(payload) => {
              setAnalyticsSel(payload);
              setEvidenceOpen(true);
            }}
          />
        )}
      </WorkspaceTerminalFrame>

      {compareOpen && monitor && (
        <ReportComposer
          initialModules={["comparison"]}
          scope={{
            universe: "authorized",
            window: { preset: `${days}d` },
            monitorIds: [monitor.id],
            timeBasis: "published_at_or_first_seen",
            filters: {},
          }}
          onClose={() => patchParams({ view: null })}
        />
      )}

      {wizard && (
        <Suspense fallback={null}>
          <Wizard open onOpenChange={setWizard} />
        </Suspense>
      )}
    </>
  );
}
