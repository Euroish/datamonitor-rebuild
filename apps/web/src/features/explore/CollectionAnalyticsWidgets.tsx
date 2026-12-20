import type { CollectionSource, SourceCoverage } from "@contracts/collection";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { useState } from "react";
import { apiRequest } from "@/api/client";
import type { ContentListResponse } from "@/api/contracts";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Drawer } from "@/ui/Drawer";
import { EvidenceRail, type EvidenceRailItem } from "@/ui/EvidenceRail";
import { CoverageGanttStrip, type CoverageGanttRow } from "@/viz/charts/CoverageGanttStrip";
import { buildCalendarDays } from "@/viz/models/chartModels";
import type { Job } from "./collectionModel";

interface QuotaSummaryShape {
  bypassPlanLimits: boolean;
  effectivePolicy: {
    maxLookbackDays: number | null;
    maxBatchLimit: number;
    maxCommentsPerPost: number;
    dailyResources: number | null;
    dailyRequests: number | null;
  };
  resetsAtUtc: string;
  myUsage: { resourcesReserved: number; requestsReserved: number };
}

export function CollectionQuotaStrip({ allowance }: { allowance: QuotaSummaryShape }) {
  const p = allowance.effectivePolicy;
  const u = allowance.myUsage;
  return (
    <div className="mb-3.5 grid grid-cols-2 gap-2.5 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] p-3 text-[12px] tabular-nums lg:grid-cols-4">
      <div>
        <div className="text-[11px] text-[var(--color-ink-tertiary)]">今日资源占用</div>
        <div className="mt-0.5 text-[15px] font-semibold text-[var(--color-ink)]">
          {u.resourcesReserved.toLocaleString("zh-CN")}{" "}
          <span className="text-[11.5px] font-normal text-[var(--color-ink-tertiary)]">
            / {allowance.bypassPlanLimits || p.dailyResources == null ? "无个人日上限" : p.dailyResources.toLocaleString("zh-CN")}
          </span>
        </div>
      </div>
      <div>
        <div className="text-[11px] text-[var(--color-ink-tertiary)]">今日请求配额</div>
        <div className="mt-0.5 text-[15px] font-semibold text-[var(--color-ink)]">
          {u.requestsReserved.toLocaleString("zh-CN")}{" "}
          <span className="text-[11.5px] font-normal text-[var(--color-ink-tertiary)]">
            / {allowance.bypassPlanLimits || p.dailyRequests == null ? "不限" : p.dailyRequests.toLocaleString("zh-CN")}
          </span>
        </div>
      </div>
      <div>
        <div className="text-[11px] text-[var(--color-ink-tertiary)]">单批规模上限</div>
        <div className="mt-0.5 text-[15px] font-semibold text-[var(--color-ink)]">
          {p.maxBatchLimit.toLocaleString("zh-CN")} 帖
        </div>
      </div>
      <div className="flex items-center justify-between">
        <div>
          <div className="text-[11px] text-[var(--color-ink-tertiary)]">配额重置时间</div>
          <div className="mt-0.5 text-[13px] font-medium text-[var(--color-ink)]">
            {allowance.resetsAtUtc.slice(11, 16)} UTC
          </div>
        </div>
        {allowance.bypassPlanLimits && (
          <span className="inline-flex items-center gap-1 rounded-full bg-teal-700/12 px-2 py-0.5 text-[11px] font-medium text-teal-800">
            <ShieldCheck className="h-3.5 w-3.5" /> 管理豁免
          </span>
        )}
      </div>
    </div>
  );
}

export function CollectionStageFunnel({ job }: { job: Job }) {
  const scanned = job.rawScanned ?? job.stages?.reduce((s, x) => s + x.rawScanned, 0) ?? 0;
  if (scanned <= 0) return null;

  const outWin =
    job.filteredOutOfWindow ?? job.stages?.reduce((s, x) => s + x.filteredOutOfWindow, 0) ?? 0;
  const inWin = Math.max(0, scanned - outWin);
  const dup =
    job.duplicatesSkipped ?? job.stages?.reduce((s, x) => s + x.duplicatesSkipped, 0) ?? 0;
  const inserted = job.recordsInserted ?? 0;
  const eligible =
    job.insertedEligibleText ?? job.stages?.reduce((s, x) => s + x.insertedEligibleText, 0) ?? 0;

  const steps = [
    { label: "上游扫描", val: scanned, color: "#64748B" },
    { label: "窗内保留", val: inWin, color: "#2563EB" },
    { label: "去重后净得", val: Math.max(0, inWin - dup), color: "#0D9488" },
    { label: "新增入库", val: inserted, color: "#0F766E" },
    { label: "新增有效文本", val: eligible, color: "#15803D" },
  ];

  return (
    <div className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] p-3 text-[11.5px] tabular-nums">
      <div className="mb-2 flex items-center justify-between">
        <strong className="text-[12px] text-[var(--color-ink)]">多轮切片转化漏斗 (Stage Funnel)</strong>
        {job.costPerInsertedEligibleText && (
          <span className="rounded bg-[var(--color-surface-elevated)] px-2 py-0.5 font-mono text-[11px]">
            单条有效文本 {job.costPerInsertedEligibleText.amount} {job.costPerInsertedEligibleText.unit}
          </span>
        )}
      </div>
      <div className="grid gap-1.5 sm:grid-cols-5">
        {steps.map((st) => {
          const pct = scanned > 0 ? Math.min(100, Math.round((st.val / scanned) * 100)) : 0;
          return (
            <div key={st.label} className="rounded-lg bg-[var(--color-surface-elevated)] p-2">
              <div className="flex items-center justify-between text-[10.5px] text-[var(--color-ink-tertiary)]">
                <span>{st.label}</span>
                <span>{pct}%</span>
              </div>
              <div className="mt-0.5 text-[14px] font-semibold text-[var(--color-ink)]">
                {st.val.toLocaleString("zh-CN")}
              </div>
              <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--color-surface-muted)]">
                <div className="h-full rounded-full" style={{ width: `${Math.max(4, pct)}%`, backgroundColor: st.color }} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function CollectionOverviewGantt({
  sources,
  onSelectGap,
  onSelectSource,
}: {
  sources: readonly CollectionSource[];
  onSelectGap: (payload: { sourceId: string; day: string }) => void;
  onSelectSource: (sourceId: string) => void;
}) {
  const { authGeneration } = useAuthSession();
  const [basis, setBasis] = useState<"published" | "fetched">("published");
  const topSources = sources.slice(0, 20);
  const idsCsv = topSources.map((s) => s.id).join(",");

  const cov = useQuery({
    queryKey: ["collection-overview-gantt", authGeneration, idsCsv, basis],
    enabled: topSources.length > 0,
    staleTime: 60_000,
    retry: false,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<SourceCoverage>("/sources/coverage", {
          query: { ids: idsCsv, days: "30", basis },
          authGeneration,
          signal,
        })
      ).data,
  });

  if (!cov.data) return null;
  const calDays = buildCalendarDays(cov.data.from, cov.data.to);
  const rows: CoverageGanttRow[] = topSources.map((s) => ({
    sourceId: s.id,
    label: s.label,
    statusLabel: s.automaticCollectionBlocked ? "待核对" : s.schedule?.enabled ? "定时" : "手动",
    isHealthy: !s.automaticCollectionBlocked,
    days: cov.data.daily.filter((d) => d.sourceId === s.id),
  }));

  return (
    <div className="mb-4 space-y-2">
      <div className="flex items-center justify-end gap-1.5 text-[11.5px]">
        <span className="text-[var(--color-ink-muted)]">时间口径：</span>
        {(
          [
            ["published", "发布日"],
            ["fetched", "抓取日"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={basis === value}
            onClick={() => setBasis(value)}
            className={`cursor-pointer rounded-md border px-2 py-0.5 text-[11.5px] font-medium transition-colors ${
              basis === value
                ? "border-[var(--color-primary)] bg-[var(--color-accent-soft)] text-[var(--color-primary)]"
                : "border-[var(--color-border)] bg-[var(--color-paper)] text-[var(--color-ink-secondary)] hover:border-[var(--color-primary)]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <CoverageGanttStrip
        title={`活跃来源 × 近 30 天 UTC ${basis === "published" ? "发布日" : "抓取日"}覆盖矩阵 (${topSources.length})`}
        subtitle={basis === "published" ? "缺少发布时间时按同来源首次抓取日。点击空白格，按该日补采核价。" : "按同来源首次抓取日统计。点击空白格，按该日补采核价。"}
        calendarDays={calDays}
        rows={rows}
        onSelectGap={({ sourceId, day }) => onSelectGap({ sourceId, day })}
        onSelectSource={onSelectSource}
      />
    </div>
  );
}

export function BatchEvidenceDrawer({
  batchId,
  open,
  onClose,
}: {
  batchId: string;
  open: boolean;
  onClose: () => void;
}) {
  const { authGeneration } = useAuthSession();
  const q = useInfiniteQuery({
    queryKey: ["batch-evidence", authGeneration, batchId],
    enabled: open,
    initialPageParam: null as string | null,
    retry: false,
    queryFn: async ({ pageParam, signal }) =>
      (
        await apiRequest<ContentListResponse>("/content", {
          query: { batchIds: batchId, availableOnly: true, limit: 30, cursor: pageParam },
          signal,
          authGeneration,
        })
      ).data,
    getNextPageParam: (p) => p.nextCursor ?? undefined,
  });

  const items: EvidenceRailItem[] = (q.data?.pages.flatMap((p) => p.items) ?? []).map((i) => {
    const m = i.observations.at(-1)?.metrics;
    return {
      id: i.id,
      platform: i.platform,
      community: i.platformDetails.platform === "reddit" ? `r/${i.platformDetails.community}` : null,
      authorHandle: i.author?.handle ?? null,
      publishedAt: i.publishedAt,
      title: i.title,
      snippet: i.text,
      score: m?.score ?? m?.likes ?? null,
      comments: m?.comments ?? null,
      url: i.url,
    };
  });

  return (
    <Drawer open={open} onOpenChange={(v) => !v && onClose()} title="采集批次原文核对">
      <div className="h-[78vh]">
        <EvidenceRail
          title="本批可读入库内容"
          items={items}
          totalCount={items.length}
          isLoading={q.isPending}
          errorMessage={q.isError ? "读取批次原文失败" : null}
          onRetry={() => void q.refetch()}
          hasMore={Boolean(q.hasNextPage)}
          isFetchingMore={q.isFetchingNextPage}
          onLoadMore={() => void q.fetchNextPage()}
          onClose={onClose}
        />
      </div>
    </Drawer>
  );
}
