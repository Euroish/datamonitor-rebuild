import { Globe2 } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo } from "react";
import { Link } from "react-router";
import { Button } from "@/ui/Button";
import type { AnalyticsEvidenceRef, EvidenceRailItem } from "@/ui/EvidenceRail";
import { HorizontalRankBar } from "@/viz/charts/HorizontalRankBar";
import { parseBucketTimeSec } from "@/viz/models/chartModels";
import type { ResearchClusterNode } from "@/viz/three/Research3DCluster";
import { TvMultiPaneChart } from "@/viz/tv/TvMultiPaneChart";

const LazyResearch3D = lazy(() =>
  import("@/viz/three/Research3DCluster").then((m) => ({ default: m.Research3DCluster })),
);
import { AnalysisStream } from "./AnalysisStream";
import {
  dailyCounts,
  discoveryScope,
  kinds,
  parseComparisonGroups,
  platforms,
} from "./discoveryScope";
import { useInventoryFacets } from "./useInventoryFacets";

type ResolvedScope = ReturnType<typeof discoveryScope>;

export function DiscoveryActiveCanvas({
  scope,
  title,
  monitorIds,
  propagationMode,
  excludedIds,
  autoJobKey,
  onChangeFilter,
  onOpenLiveQuote,
  onOpenTier1Evidence,
  onSelectAnalyticsEvidence,
  onCountResolved,
}: {
  scope: ResolvedScope;
  title: string;
  monitorIds?: string[];
  propagationMode: "all" | "original_and_quotes" | "independent_only";
  excludedIds: ReadonlySet<string>;
  autoJobKey?: string;
  onChangeFilter: (fields: Record<string, string>) => void;
  onOpenLiveQuote: () => void;
  onOpenTier1Evidence: () => void;
  onSelectAnalyticsEvidence: (payload: {
    ref?: AnalyticsEvidenceRef;
    directItems?: EvidenceRailItem[];
    title: string;
    subtitle?: string;
  }) => void;
  onCountResolved?: (count: number) => void;
}) {
  const isBatch = "batchIds" in scope.filters && Boolean(scope.filters.batchIds);
  const current = useInventoryFacets(scope.filters, scope.window, !monitorIds?.length);
  const previous = useInventoryFacets(scope.filters, scope.previous, !isBatch && !monitorIds?.length);

  const data = current.data;
  useEffect(() => {
    if (data && onCountResolved) onCountResolved(data.count);
  }, [data, onCountResolved]);

  const prevCount = previous.data?.count ?? null;
  const deltaPct =
    data && prevCount !== null && prevCount > 0 ? ((data.count - prevCount) / prevCount) * 100 : null;

  const tvPoints = useMemo(() => {
    if (!data) return [];
    const curDays = dailyCounts(scope.window, data.timeline);
    const prevAvg =
      prevCount !== null && curDays.length > 0 ? Number((prevCount / curDays.length).toFixed(1)) : null;
    return curDays.map((d) => ({
      bucket: d.key,
      timeSec: parseBucketTimeSec(d.key),
      value: d.value,
      previousValue: prevAvg,
      isAnomaly: scope.selected === d.key,
    }));
  }, [data, prevCount, scope.window, scope.selected]);

  const comparisonGroups = useMemo(
    () => parseComparisonGroups(scope.filters.query),
    [scope.filters.query],
  );

  const streamScope = useMemo(
    () => ({
      window: scope.evidence,
      timeBasis: "published",
      communities: scope.report.communities,
      platforms: scope.report.platforms,
      batchIds: "batchIds" in scope.report ? (scope.report.batchIds as string[] | undefined) : undefined,
      monitorIds,
      query: scope.report.query as { op: "term"; value: string } | undefined,
      filters: {
        kinds: scope.report.filters.kinds,
        ...(excludedIds.size > 0 ? { excludeContentIds: Array.from(excludedIds) } : {}),
        ...(propagationMode !== "all" ? { propagationMode } : {}),
      },
    }),
    [scope, monitorIds, excludedIds, propagationMode],
  );

  if (monitorIds?.length) {
    return (
      <div className="space-y-3.5 p-3.5">
        <AnalysisStream
          label="持续跟踪源 · 深度结构洞察"
          layout="grid"
          autoRun
          scope={streamScope}
          comparisonGroups={comparisonGroups}
          onSelectEvidence={onSelectAnalyticsEvidence}
        />
      </div>
    );
  }

  if (current.isPending) {
    return (
      <div className="p-4">
        <div className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] p-6 text-sm text-[var(--color-ink-secondary)]" role="status">
          正在检索 “{title}” 库存时序与分面结构…
        </div>
      </div>
    );
  }

  if (current.isError) {
    return (
      <div className="p-4">
        <div className="flex items-center justify-between rounded-xl border border-[var(--color-danger)]/30 bg-[var(--color-surface-elevated)] p-4 text-sm">
          <span>读取库存分布失败：{current.error.message}</span>
          <Button size="sm" onClick={() => void current.refetch()}>重试</Button>
        </div>
      </div>
    );
  }

  if (!data || data.count === 0) {
    return (
      <div className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] p-5 text-[13px]">
          <div>
            <strong className="text-[15px] text-[var(--color-ink)]">当前窗口暂无已入库样本（0 条）</strong>
            <p className="mt-1 text-[var(--color-ink-secondary)]">
              可放宽时间窗口至 90D，或发起 Reddit / X 实时采集入库后自动生成图表。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" onClick={() => onChangeFilter({ days: "90", day: "" })}>
              切至 90D 库存
            </Button>
            <Button size="sm" onClick={onOpenLiveQuote}>
              <Globe2 className="mr-1.5 h-3.5 w-3.5" /> 联网采新样本
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3.5 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] px-3.5 py-2.5 text-[12.5px]">
        <div className="flex flex-wrap items-center gap-2 text-[var(--color-ink-secondary)]">
          <strong className="text-[var(--color-ink)]">{title}</strong>
          <span>· 本窗命中 <strong className="tabular-nums text-[var(--color-ink)]">{data.count.toLocaleString("zh-CN")}</strong> 条</span>
          {deltaPct !== null && (
            <span className={`font-medium tabular-nums ${deltaPct >= 0 ? "text-emerald-700" : "text-rose-700"}`}>
              ({deltaPct >= 0 ? `+${deltaPct.toFixed(1)}%` : `${deltaPct.toFixed(1)}%`} vs 前窗 {prevCount?.toLocaleString("zh-CN")})
            </span>
          )}
          {scope.selected && (
            <span className="rounded bg-[var(--color-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-accent-ink)]">
              锁定 {scope.selected}
              <button type="button" onClick={() => onChangeFilter({ day: "" })} className="ml-1.5 underline">清除</button>
            </span>
          )}
        </div>
        <div className="flex items-center gap-2.5">
          {scope.filters.community && (
            <Link to={`/communities/${scope.filters.community}?days=${scope.days}`} className="text-[12px] font-medium text-[var(--color-primary)] hover:underline">
              r/{scope.filters.community} 社区主页 ↗
            </Link>
          )}
          <button type="button" onClick={onOpenTier1Evidence} className="text-[12px] font-medium text-[var(--color-accent)] hover:underline">
            核对库存原文 →
          </button>
        </div>
      </div>

      <TvMultiPaneChart
        title={`${title} · 每日讨论声量走势`}
        subtitle="点击日期柱定位当日样本并刷新结构图表"
        seriesList={[{ id: "vol", label: "每日命中条数", unit: "条", points: tvPoints }]}
        selectedBucket={scope.selected ?? null}
        onSelectBucket={(b) => {
          onChangeFilter({ day: scope.selected === b ? "" : b });
          onOpenTier1Evidence();
        }}
        height={240}
      />

      <div className="grid gap-3.5 xl:grid-cols-3">
        <HorizontalRankBar
          title="平台来源结构"
          unit="条"
          denominator={data.count}
          selectedKey={scope.filters.platform ?? null}
          items={data.platforms.map((p) => ({
            key: p.key,
            label: (platforms as Record<string, string>)[p.key] ?? p.key,
            value: p.count,
          }))}
          onSelect={(plat) => {
            onChangeFilter({ platform: scope.filters.platform === plat ? "" : plat });
            onOpenTier1Evidence();
          }}
        />
        <HorizontalRankBar
          title="内容体裁分布"
          unit="条"
          denominator={data.count}
          selectedKey={scope.filters.kind ?? null}
          items={data.kinds.map((k) => ({
            key: k.key,
            label: (kinds as Record<string, string>)[k.key] ?? k.key,
            value: k.count,
          }))}
          onSelect={(k) => {
            onChangeFilter({ kind: scope.filters.kind === k ? "" : k });
            onOpenTier1Evidence();
          }}
        />
        <Suspense fallback={<div className="flex h-[240px] items-center justify-center rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] text-xs text-[var(--color-ink-muted)]">正在载入 3D 结构星云…</div>}>
          <LazyResearch3D
            centerLabel={title}
            totalCount={data.count}
            height={240}
            nodes={[
              ...data.platforms.map(
                (p): ResearchClusterNode => ({
                  key: `platform:${p.key}`,
                  label: (platforms as Record<string, string>)[p.key] ?? p.key,
                  value: p.count,
                  group: "platform",
                }),
              ),
              ...data.kinds.map(
                (k): ResearchClusterNode => ({
                  key: `kind:${k.key}`,
                  label: (kinds as Record<string, string>)[k.key] ?? k.key,
                  value: k.count,
                  group: "kind",
                }),
              ),
            ]}
            onSelectNode={(node) => {
              if (node.group === "platform") {
                const k = node.key.replace("platform:", "");
                onChangeFilter({ platform: scope.filters.platform === k ? "" : k });
              } else if (node.group === "kind") {
                const k = node.key.replace("kind:", "");
                onChangeFilter({ kind: scope.filters.kind === k ? "" : k });
              }
              onOpenTier1Evidence();
            }}
          />
        </Suspense>
      </div>

      <AnalysisStream
        label="深度结构洞察（主题动量 · 立场震荡 · 五类痛点 · 候选对照）"
        layout="grid"
        autoRun
        autoJob={autoJobKey}
        scope={streamScope}
        comparisonGroups={comparisonGroups}
        onSelectEvidence={onSelectAnalyticsEvidence}
      />
    </div>
  );
}
