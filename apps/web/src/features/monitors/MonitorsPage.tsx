import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { Static } from "@sinclair/typebox";
import type { MonitorEstimate } from "@contracts/intelligence";
import { apiRequest } from "@/api/client";
import { monitorsListQueryOptions } from "@/api/queries";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { scheduleLabel, scheduleStatus } from "./supply";
import { AnalysisStream } from "../explore/AnalysisStream";
import { SyncStrip } from "./Tracking";
import { MonitorSupply } from "./MonitorSupply";
import { monitorBlocker } from "./parseMonitorPrompt";
import { MonitorTrend } from "./MonitorTrend";
import { EditorialBars } from "@/viz/EditorialCharts";
import { Button } from "@/ui/Button";
import { ReportComposer } from "../explore/ReportComposer";

const Wizard = lazy(() => import("./MonitorWizardDrawer"));
type Ref = {
  snapshotId: string;
  resultId: string;
  moduleId: string;
  nodeId: string;
};
type Module = {
  moduleId: string;
  coverage: { selectedCount: number };
  data: {
    fitPopulation?: number;
    unassignedCount?: number;
    topics?: { topicIndex: number; label: string; docCount: number }[];
  };
  evidenceRefs: Ref[];
};
type Overview = {
  window?: { from: string; to: string };
  scopeCoverage: {
    state: string;
    totalScopedCount?: number;
    storedPosts?: number;
    storedComments?: number;
    reasonCode?: string;
  };
  freshness: { state: string; generatedAt: string | null };
  modules: Module[];
  analysisFreshness?: { state: string; generatedAt?: string };
  trends?: {
    current: number;
    previous: number;
    deltaRatio: number | null;
    points: { bucket: string; count: number; evidenceRef: Ref }[];
  };
};
const note = "text-sm text-[var(--color-ink-muted)]";
function Snapshot({ monitorId, days }: { monitorId: string; days: number }) {
  const { authGeneration } = useAuthSession();
  const [ref, setRef] = useState<Ref | null>(null);
  const q = useQuery({
    queryKey: ["monitor", "v3", monitorId, days, authGeneration],
    retry: false,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<Overview>(
          `/intelligence/monitors/${monitorId}/overview?window=${days}d`,
          { signal, authGeneration },
        )
      ).data,
  });
  const evidence = useQuery({
    queryKey: ["monitor", "evidence", ref, authGeneration],
    enabled: !!ref,
    retry: false,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<{
          total: number;
          items: {
            contentId?: string;
            id?: string;
            title: string | null;
            text?: string;
            body?: string;
          }[];
        }>(
          "/analytics/evidence?ref=" + encodeURIComponent(JSON.stringify(ref)),
          { signal, authGeneration },
        )
      ).data,
  });
  if (q.isPending) return <p role="status">正在读取监测快照…</p>;
  if (q.isError)
    return (
      <p role="alert">
        快照读取失败。
        <Button size="sm" onClick={() => void q.refetch()}>
          重新读取
        </Button>
      </p>
    );
  const o = q.data;
  if (o.scopeCoverage.state !== "ready")
    return (
      <p className={note}>
        当前窗口暂无分析结果 · {o.scopeCoverage.reasonCode}
      </p>
    );
  const points = o.trends?.points ?? [];
  const topic = o.modules.find((m) => m.moduleId === "topics");
  const denominator =
    topic?.data.fitPopulation ?? topic?.coverage.selectedCount;
  const topics = topic?.data.topics ?? [];
  return (
    <div className="space-y-7">
      <p className={note}>
        {o.window?.from.slice(0, 10)} — {o.window?.to.slice(0, 10)} UTC ·{" "}
        {o.freshness.state === "stale" ? "上次统计" : "已发布快照"} ·{" "}
        {o.freshness.generatedAt?.slice(0, 16).replace("T", " ")} UTC
      </p>
      <dl className="flex flex-wrap gap-x-10 gap-y-3 border-y border-[var(--color-border-subtle)] py-4">
        {[
          ["收录总量", o.scopeCoverage.totalScopedCount],
          ["帖子", o.scopeCoverage.storedPosts],
          ["已收录评论", o.scopeCoverage.storedComments],
        ].map(([label, n]) => (
          <div key={label}>
            <dt className={note}>{label}</dt>
            <dd className="mt-1 text-2xl font-semibold tabular-nums">
              {typeof n === "number" ? n.toLocaleString() : "—"}
            </dd>
          </div>
        ))}
      </dl>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">快照收录量</h2>
        <p className={note}>
          同范围前窗 {o.trends?.previous?.toLocaleString() ?? "—"} 条 · 变化{" "}
          {o.trends?.deltaRatio == null
            ? "—"
            : (o.trends.deltaRatio * 100).toFixed(1) + "%"}
        </p>
        {points.length ? (
          <>
            <EditorialBars
              title="快照收录量与原文"
              items={points.map((p) => ({
                key: p.bucket,
                label: p.bucket.slice(0, 16).replace("T", " "),
                value: p.count,
              }))}
              onSelect={(key) =>
                setRef(points.find((p) => p.bucket === key)!.evidenceRef)
              }
            />
            <details>
              <summary className="cursor-pointer text-sm">趋势同值表</summary>
              <table className="w-full text-left text-sm">
                <thead>
                  <tr>
                    <th>时间（UTC）</th>
                    <th>收录数</th>
                    <th>证据</th>
                  </tr>
                </thead>
                <tbody>
                  {points.map((p) => (
                    <tr key={p.bucket}>
                      <td>{p.bucket.slice(0, 16).replace("T", " ")}</td>
                      <td>{p.count}</td>
                      <td>
                        <button
                          className="py-2 underline"
                          onClick={() => setRef(p.evidenceRef)}
                        >
                          查看原文
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          </>
        ) : (
          <p className={note}>窗口内暂无收录记录。</p>
        )}
      </section>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">主题占比</h2>
        {topics.length && denominator ? (
          <>
            <p className={note}>
              分母：本次主题结果的 {denominator.toLocaleString()} 条入模文本 ·
              未分配 {topic?.data.unassignedCount ?? 0} 条
              {o.analysisFreshness?.state === "stale"
                ? " · 沿用上次主题结果"
                : ""}{" "}
              ·{" "}
              {o.analysisFreshness?.generatedAt?.slice(0, 16).replace("T", " ")}{" "}
              UTC
            </p>
            <ul className="space-y-2">
              {topics.map((t) => {
                const evidenceRef = topic!.evidenceRefs.find(
                  (r) => r.nodeId === `topic:${t.topicIndex}`,
                );
                return (
                  <li key={t.topicIndex}>
                    <button
                      disabled={!evidenceRef}
                      onClick={() => evidenceRef && setRef(evidenceRef)}
                      className="tactile-press flex w-full items-center justify-between gap-4 rounded-lg px-3 py-3 text-left hover:bg-[var(--color-inset)] disabled:opacity-60"
                    >
                      <span className="min-w-0 break-words">{t.label}</span>
                      <span className="shrink-0 text-sm tabular-nums">
                        {t.docCount} 条 ·{" "}
                        {((t.docCount / denominator) * 100).toFixed(1)}%
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        ) : (
          <p className={note}>当前窗口暂无主题结果。</p>
        )}
      </section>
      {ref && (
        <section
          aria-live="polite"
          className="space-y-3 border-t border-[var(--color-border-subtle)] pt-5"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold">结论原文</h2>
            <Button size="sm" onClick={() => setRef(null)}>
              收起
            </Button>
          </div>
          {evidence.isPending ? (
            "正在读取同一节点的证据…"
          ) : evidence.isError ? (
            <p role="alert">
              证据已更新或读取失败，请重新读取快照。
              <Button
                size="sm"
                onClick={() => {
                  setRef(null);
                  void q.refetch();
                }}
              >
                更新快照
              </Button>
            </p>
          ) : (
            <>
              <p className={note}>
                该节点共 {evidence.data.total} 条，展示前{" "}
                {evidence.data.items.length} 条。
              </p>
              {evidence.data.items.map((i) => (
                <article
                  key={i.contentId ?? i.id}
                  className="border-b border-[var(--color-border-subtle)] py-3"
                >
                  <Link
                    className="font-medium hover:underline"
                    to={"/read?item=" + (i.contentId ?? i.id)}
                  >
                    {i.title ?? "打开原文"}
                  </Link>
                  <p className="mt-2 line-clamp-3 text-sm">
                    {i.text ?? i.body}
                  </p>
                </article>
              ))}
            </>
          )}
        </section>
      )}
    </div>
  );
}
function MonitorAnalysis({id,days}:{id:string;days:number}) {
  const [end] = useState(Date.now);
  return <AnalysisStream label={"近 "+days+" 天 · 追踪洞察"} scope={{monitorIds:[id],
    timeBasis:"published_at_or_first_seen",window:{from:new Date(end-days*86400000).toISOString(),to:new Date(end).toISOString()}}}/>;
}

export default function MonitorsPage() {
  const { authGeneration, isAuthenticated, openAuthPrompt } = useAuthSession();
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [wizard, setWizard] = useState(false);
  const q = useQuery({ ...monitorsListQueryOptions(authGeneration, isAuthenticated), refetchInterval: 60_000 });
  const monitors = q.data?.monitors ?? [];
  const id = params.get("m") ?? params.get("id");
  const community = params.get("community")?.toLowerCase();
  const matching = community ? monitors.filter(m => m.config.subreddits?.some(s => s.toLowerCase() === community)) : [];
  const monitor = id ? monitors.find((m) => m.id === id) :
    matching.find(m => m.config.subreddits?.length === 1) ?? matching[0] ?? monitors[0];
  const compare = params.get("view") === "compare";
  const rawWindow = params.get("window");
  const days = rawWindow === "7d" ? 7 : rawWindow === "90d" ? 90 : 30;
  const patch = (values: Record<string, string>) => {
    const next = new URLSearchParams(params);
    next.delete("evidence");
    if (values.m) next.delete("community");
    for (const [k, v] of Object.entries(values)) next.set(k, v);
    setParams(next);
  };
  const estimate = useQuery({
    queryKey: [
      "monitor",
      "admission",
      monitor?.id,
      monitor?.revision,
      authGeneration,
    ],
    enabled: !!monitor && isAuthenticated,
    refetchInterval: 60_000,
    retry: false,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<Static<typeof MonitorEstimate>>(
          `/intelligence/monitors/${monitor!.id}/estimate`,
          {
            method: "POST",
            body: { limitPerSource: 50 },
            signal,
            authGeneration,
          },
        )
      ).data,
  });
  const toggle = useMutation({
    mutationFn: async () =>
      apiRequest(`/intelligence/monitors/${monitor!.id}`, {
        method: "PATCH",
        body: { revision: monitor!.revision, enabled: !monitor!.enabled },
        authGeneration,
      }),
    onSuccess: () =>
      client.invalidateQueries({ queryKey: ["intelligence", "monitors"] }),
  });
  const sources = estimate.data?.sources ?? [];
  const active = sources.filter((s) => s.automaticEligible).length;
  const automatic = monitor?.enabled && active > 0;
  const blocked = [
    ...new Set(sources.flatMap((s) => s.automaticBlockers.map(monitorBlocker))),
  ];
  const config = monitor?.config;
  const targets = [
    ...(config?.subreddits ?? []).map((name) => ({
      term: "r/" + name,
      platform: "reddit",
    })),
    ...(config?.handles ?? []).map((h) => ({
      term: "@" + h.handle,
      platform: h.platform,
    })),
    ...(config?.keywords ?? []).flatMap((term) =>
      config!.platforms.map((platform) => ({ term, platform })),
    ),
  ];
  return (
    <main className="h-full overflow-y-auto bg-[var(--color-canvas)] p-5 sm:p-9">
      <div className="mx-auto max-w-5xl space-y-7 rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-5 shadow-[var(--shadow-sheet)] sm:p-8">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold">监测</h1>
          <Button
            onClick={() =>
              isAuthenticated
                ? setWizard(true)
                : openAuthPrompt("登录后保存监测")
            }
          >
            新建监测
          </Button>
        </header>
        {!isAuthenticated ? (
          <Button onClick={() => openAuthPrompt("登录后读取真实监测")}>
            登录查看监测
          </Button>
        ) : q.isPending ? (
          <p role="status">正在读取监测目录…</p>
        ) : q.isError ? (
          <p role="alert">
            监测目录读取失败。
            <Button onClick={() => void q.refetch()}>重试</Button>
          </p>
        ) : !monitor ? (
          <p>当前没有可读监测，可先创建存量关注。</p>
        ) : (
          <>
            {community && !matching.length && <p role="status">r/{community} 暂未匹配到直接绑定的任务，以下展示全部监测。</p>}
            <details className="monitor-chooser">
              <summary>切换追踪 · {monitor.name}（{monitors.length}）</summary>
            <section aria-label="全部监测派发记录" className="divide-y divide-[var(--color-border-subtle)]">
              <h2 className="pb-2 font-semibold">监测任务 · {monitors.length} <span className={note}>最近自动派发（UTC）</span></h2>
              {monitors.map(m => (
                <button key={m.id} aria-pressed={m.id === monitor.id} onClick={() => patch({ m: m.id })}
                  className="flex w-full flex-wrap items-baseline justify-between gap-2 py-3 text-left aria-pressed:font-semibold hover:underline">
                  <span>{m.name} · {m.sourceCount} 来源</span>
                  <span className="text-sm tabular-nums">
                    {scheduleLabel[scheduleStatus(m)]}
                    {" · "}{m.lastDispatchedAt?.slice(0,16).replace("T"," ") ?? "尚未派发"}
                  </span>
                </button>
              ))}
            </section>
            </details>
            <SyncStrip key={monitor.id} monitor={monitor} kaix={sources.some(s=>s.provider==="kaix")}/>
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="mr-auto text-lg font-semibold">{monitor.name}</h2>
              <label className="text-sm">
                窗口{" "}
                <select
                  aria-label="监测窗口"
                  value={days}
                  onChange={(e) => patch({ window: e.target.value + "d" })}
                  className="rounded-lg bg-[var(--color-inset)] p-2"
                >
                  {[7, 30, 90].map((n) => (
                    <option key={n} value={n}>
                      近 {n} 天
                    </option>
                  ))}
                </select>
              </label>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => patch({ view: "compare" })}
              >
                对象对照
              </Button>
            </div>
            <section
              className="space-y-3 border-y border-[var(--color-border-subtle)] py-4"
              aria-label="采集状态"
            >
              <div className="flex flex-wrap items-center gap-3">
                <p className="mr-auto text-sm">
                  {!monitor.enabled
                    ? "手动监测 · 查看已有数据"
                    : estimate.isPending
                      ? "正在读取采集状态…"
                      : estimate.isError
                        ? "状态读取失败"
                        : automatic
                          ? "自动采集 · " +
                            active +
                            "/" +
                            sources.length +
                            " 个来源"
                          : `自动采集受阻 · 0/${sources.length} 个来源可派发`}
                </p>
                <Button
                  size="sm"
                  disabled={toggle.isPending}
                  onClick={() => toggle.mutate()}
                >
                  {monitor.enabled ? "暂停自动采集" : "开启自动采集"}
                </Button>
                {sources.length > 0 && (
                  <Button
                    size="sm"
                    render={
                      <Link
                        to="/explore?view=collect"
                        state={{
                          sourceIds: sources.map((s) => s.sourceId),
                          days,
                        }}
                      />
                    }
                  >
                    从监测来源采集
                  </Button>
                )}
                {estimate.isSuccess &&
                  !sources.length &&
                  targets.map(({ term, platform }, i) => (
                    <Button
                      key={i}
                      size="sm"
                      render={
                        <Link
                          to="/explore?view=collect"
                          state={{ term, platform, days }}
                        />
                      }
                    >
                      采集 {term} · {platform === "reddit" ? "Reddit" : "X"}
                    </Button>
                  ))}
                {estimate.isError && (
                  <Button size="sm" onClick={() => void estimate.refetch()}>
                    重试
                  </Button>
                )}
              </div>
              {toggle.isError && (
                <p role="alert" className={note}>
                  {toggle.error.message}
                </p>
              )}
              {monitor.enabled && blocked.length > 0 && (
                <div className={note} role="status">
                  {blocked.map((b) => (
                    <p key={b}>{b}</p>
                  ))}
                </div>
              )}
            </section>
            <MonitorAnalysis key={monitor.id+":"+days} id={monitor.id} days={days}/>
            <MonitorTrend
              key={monitor.id + "-" + days}
              id={monitor.id}
              days={days}
            />
            <Snapshot
              key={monitor.id + ":" + days}
              monitorId={monitor.id}
              days={days}
            />
            {sources.length > 0 && <MonitorSupply sources={sources} enabled={monitor.enabled}
              days={days} communityBundle={monitor.kind === "community_bundle"}/>}
            {compare && (
              <ReportComposer
                initialModules={["comparison"]}
                scope={{
                  universe: "authorized",
                  window: { preset: days + "d" },
                  monitorIds: [monitor.id],
                  timeBasis: "published_at_or_first_seen",
                  filters: {},
                }}
                onClose={() => patch({ view: "overview" })}
              />
            )}
          </>
        )}
        {wizard && (
          <Suspense fallback={null}>
            <Wizard open onOpenChange={setWizard} />
          </Suspense>
        )}
      </div>
    </main>
  );
}
