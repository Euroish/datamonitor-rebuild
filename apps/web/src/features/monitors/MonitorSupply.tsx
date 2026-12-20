import { useQueries, useQuery } from "@tanstack/react-query";
import { Box, Grid2X2, List } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { Link } from "react-router";
import type { Static } from "@sinclair/typebox";
import type { MonitorEstimate } from "@contracts/intelligence";
import type { SourceCoverage, SourceTarget } from "@contracts/collection";
import { apiRequest } from "@/api/client";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { CoverageGanttStrip, type CoverageGanttRow } from "@/viz/charts/CoverageGanttStrip";
import { buildCalendarDays } from "@/viz/models/chartModels";
import { supplyLabel, type Stored } from "../reading/community";
import { monitorBlocker } from "./parseMonitorPrompt";
import { coverageGroups, sourceHistory } from "./supply";

const LazyMonitor3DTerrain = lazy(() =>
  import("@/viz/three/Monitor3DTerrain").then((m) => ({ default: m.Monitor3DTerrain })),
);

type Sources = Static<typeof MonitorEstimate>["sources"];
type Baseline = { communities: Pick<Stored, "subreddit" | "collectionState">[] };
const muted = "text-xs text-[var(--color-ink-muted)]";
const stamp = (at: string) => at.slice(0, 16).replace("T", " ");
const status: Record<string, string> = {
  succeeded: "完成", failed: "失败", queued: "排队", running: "执行中",
  retrying: "等待重试", cancelled: "已取消", canceled: "已取消",
};

function targetLabel(t: SourceTarget) {
  switch (t.type) {
    case "community": return "r/" + t.community + (t.query ? " · " + t.query : "");
    case "account": return "@" + t.account;
    case "search": return t.query;
    case "post": return t.postId;
    case "feed": return t.url;
  }
}

export function MonitorSupply({ sources, enabled, days, communityBundle }: {
  sources: Sources; enabled: boolean; days: number; communityBundle: boolean;
}) {
  const { authGeneration } = useAuthSession();
  const [viewMode, setViewMode] = useState<"3d" | "list" | "matrix">("3d");
  const groups = coverageGroups(sources.map(s => s.sourceId));
  const history = useQueries({ queries: groups.map(ids => ({
    queryKey: ["monitor", "supply", authGeneration, days, ids],
    retry: false,
    staleTime: 180_000,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    queryFn: async ({signal}: {signal: AbortSignal}) => (await apiRequest<SourceCoverage>("/sources/coverage", {
      query: { ids: ids.join(","), days: String(days) }, signal, authGeneration,
    })).data,
  })) });
  const baseline = useQuery({
    queryKey: ["library", "/explore/overview?window=7d", authGeneration],
    enabled: communityBundle,
    queryFn: async ({ signal }) => (await apiRequest<Baseline>("/explore/overview?window=7d", { authGeneration, signal })).data,
  });
  const bound = new Set(sources.flatMap(s => s.target.type === "community" ? [s.target.community.toLowerCase()] : []));
  const missing = baseline.data?.communities.filter(c => !bound.has(c.subreddit.toLowerCase()));
  const ordered = [...sources].sort((a,b) => targetLabel(a.target).localeCompare(targetLabel(b.target)));
  const firstCov = history.find(q => q.data)?.data;
  const calDays = firstCov ? buildCalendarDays(firstCov.from, firstCov.to) : [];
  const allDaily = history.flatMap(q => q.data?.daily ?? []);
  const ganttRows: CoverageGanttRow[] = ordered.map(s => ({
    sourceId: s.sourceId,
    label: targetLabel(s.target),
    statusLabel: !enabled ? "暂停" : s.automaticEligible ? "正常" : "受阻",
    isHealthy: enabled && s.automaticEligible,
    days: allDaily.filter(d => d.sourceId === s.sourceId),
  }));
  return (
    <section aria-label="来源执行与收录" className="space-y-3 rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] p-4 shadow-[var(--shadow-xs)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] pb-2.5">
        <div>
          <h3 className="text-[14px] font-semibold text-[var(--color-ink)]">监测来源活跃度与覆盖 · {sources.length} 个来源</h3>
          <p className={muted}>近 {days} 天按来源统计主帖与评论收录情况，点击右上角可切换 3D 地形、列表或矩阵视图。</p>
        </div>
        <div role="group" aria-label="来源视图切换" className="inline-flex rounded-[var(--radius-control)] bg-[var(--color-inset)] p-0.5 text-[11.5px]">
          <button type="button" aria-pressed={viewMode === "3d"} onClick={() => setViewMode("3d")} className={`inline-flex cursor-pointer items-center gap-1 rounded-[6px] px-2.5 py-1 font-medium ${viewMode === "3d" ? "bg-[var(--color-paper)] text-[var(--color-primary)] shadow-[var(--shadow-xs)]" : "text-[var(--color-ink-muted)]"}`}><Box className="size-3.5" />3D 地形</button>
          <button type="button" aria-pressed={viewMode === "list"} onClick={() => setViewMode("list")} className={`inline-flex cursor-pointer items-center gap-1 rounded-[6px] px-2.5 py-1 font-medium ${viewMode === "list" ? "bg-[var(--color-paper)] text-[var(--color-ink)] shadow-[var(--shadow-xs)]" : "text-[var(--color-ink-muted)]"}`}><List className="size-3.5" />健康列表</button>
          <button type="button" aria-pressed={viewMode === "matrix"} onClick={() => setViewMode("matrix")} className={`inline-flex cursor-pointer items-center gap-1 rounded-[6px] px-2.5 py-1 font-medium ${viewMode === "matrix" ? "bg-[var(--color-paper)] text-[var(--color-ink)] shadow-[var(--shadow-xs)]" : "text-[var(--color-ink-muted)]"}`}><Grid2X2 className="size-3.5" />2D 矩阵</button>
        </div>
      </div>
      {viewMode === "3d" && calDays.length > 0 && ganttRows.length > 0 && (
        <Suspense fallback={<div className="flex h-[280px] items-center justify-center rounded-[var(--radius-tile)] bg-[var(--color-canvas)] text-xs text-[var(--color-ink-muted)]">正在载入 3D 活跃地形…</div>}>
          <LazyMonitor3DTerrain
            title={`3D 来源活跃地形 (${sources.length} 源)`}
            calendarDays={calDays}
            rows={ganttRows}
            height={280}
          />
        </Suspense>
      )}
      {viewMode === "matrix" && calDays.length > 0 && ganttRows.length > 0 && (
        <CoverageGanttStrip
          title={`跟踪来源 × UTC 自然日覆盖矩阵 (${sources.length})`}
          subtitle="深浅代表当日入库量，空白格表示当日无新入库"
          calendarDays={calDays}
          rows={ganttRows}
        />
      )}
      {communityBundle && missing && missing.length > 0 && (
        <details open={missing.length <= 3}>
          <summary className="cursor-pointer text-sm">基准名单中有 {missing.length} 个社区未绑定到此任务</summary>
          <div className="flex flex-wrap gap-3 py-2 text-sm">
            {missing.map(c => <Link key={c.subreddit} className="underline" to={"/communities/" + c.subreddit}>
              r/{c.subreddit} · {supplyLabel[c.collectionState]}
            </Link>)}
          </div>
        </details>
      )}
      {communityBundle && baseline.isError && <p role="alert">基准名单读取失败，以下为此任务的实际来源。</p>}
      {viewMode === "list" && (
        <div className="max-h-[52vh] overflow-y-auto divide-y divide-[var(--color-border-subtle)] text-sm tabular-nums">
        {ordered.map(s => {
          const query = history[groups.findIndex(g => g.includes(s.sourceId))]!;
          const row = query.data && sourceHistory(query.data,s.sourceId);
          const job = row?.scheduled;
          const issue = s.automaticBlockers.map(monitorBlocker);
          const reconcile = row && query.data?.progress.some(p => p.sourceId === s.sourceId && p.pendingReconciliation);
          const name = targetLabel(s.target);
          return (
            <article key={s.sourceId} className="grid items-center gap-2 py-3 md:grid-cols-[1.3fr_1.45fr_1fr_auto] md:gap-4">
              <div className="min-w-0 break-words">
                {s.target.type === "community" ? <Link className="font-semibold hover:underline" to={"/communities/" + s.target.community + "?days=" + days}>{name}</Link> : <strong>{name}</strong>}
                <p className={muted}>{!enabled ? "监测暂停" : reconcile ? "待对账" : s.automaticEligible ? "准入通过" : issue.at(-1)}</p>
              </div>
              {row ? <>
                <div>
                  {job ? <>
                    <p>上次定时{status[job.status] ?? job.status} · 新增 {job.inserted} · 修订 {job.updated}</p>
                    <p className={muted}>派发 {stamp(job.createdAt)}<br/>最后新增 {job.lastInsertedAt ? stamp(job.lastInsertedAt) : "暂无记录"}</p>
                  </> : "暂无定时任务记录"}
                </div>
                <p>收录 {row.totals.posts} 帖 · {row.totals.comments} 回复{row.totals.articles > 0 && " · " + row.totals.articles + " 篇"}</p>
              </> : query.isPending && <p className="md:col-span-2">读取回执…</p>}
              {query.isError && <button className="underline" onClick={() => void query.refetch()}>{row ? "历史数据 · 重试" : "读取失败 · 重试"}</button>}
              <Link className="underline" to="/collect" state={{sourceIds:[s.sourceId],days}}>
                {reconcile ? "查看回执" : "查看来源"}
              </Link>
            </article>
          );
        })}
        </div>
      )}
    </section>
  );
}
