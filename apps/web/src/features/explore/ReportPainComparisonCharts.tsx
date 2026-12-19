import { ArrowRight } from "lucide-react";
import { useMemo, useState } from "react";
import type { ProductSelectionRole } from "@/api/contracts";
import { HorizontalRankBar } from "@/viz/charts/HorizontalRankBar";
import { MatrixHeatmapChart, type MatrixHeatmapCell } from "@/viz/charts/MatrixHeatmapChart";
import { getNeedBucketMeta, NEED_BUCKET_META, type ResultModule } from "./reportModel";

const ROLE_LABELS: Record<ProductSelectionRole, string> = {
  purchase_intent: "购买意图",
  usage_feedback: "使用反馈",
  failure_defect: "故障缺陷",
  hard_constraint: "硬性排除",
  incidental_mention: "顺带提及",
};

export function ReportPainPointsView({
  module,
  selected,
  nodes,
  choose,
}: {
  module: Extract<ResultModule, { moduleId: "pain_points" }>;
  selected?: string;
  nodes: Set<string>;
  choose: (node: string, label: string) => void;
}) {
  const [roleFilter, setRoleFilter] = useState<string>("all");
  const { data } = module;
  const hasRoles = data.clusters.some((c) => Boolean(c.productRole));

  const clusters = useMemo(
    () =>
      roleFilter === "all"
        ? data.clusters
        : data.clusters.filter((c) => c.productRole === roleFilter),
    [data.clusters, roleFilter],
  );

  const bucketItems = useMemo(
    () =>
      NEED_BUCKET_META.map((meta) => {
        const matched = clusters.filter((c) => c.bucket === meta.bucket);
        const value = matched.reduce((acc, c) => acc + c.contentCount, 0);
        const firstNode = matched[0] ? `pain:${matched[0].id}` : undefined;
        return {
          key: firstNode ?? meta.bucket,
          label: meta.label,
          value,
          accentHex: meta.colorHex,
          badgeText: `${matched.length} 簇`,
          canSelect: Boolean(firstNode && nodes.has(firstNode)),
        };
      }).filter((b) => b.value > 0),
    [clusters, nodes],
  );

  const communities = useMemo(
    () => [...new Set(clusters.flatMap((c) => c.communities))].slice(0, 8),
    [clusters],
  );

  const communityHeatmapCells = useMemo<MatrixHeatmapCell[]>(() => {
    if (communities.length < 2) return [];
    const topClusters = clusters.slice(0, 6);
    return topClusters.flatMap((c) =>
      communities.map((sub) => ({
        rowKey: c.id,
        colKey: sub,
        value: c.communities.includes(sub) ? c.contentCount : 0,
        nodeId: nodes.has(`pain:${c.id}`) ? `pain:${c.id}` : undefined,
      })),
    );
  }, [clusters, communities, nodes]);

  return (
    <div className="space-y-3.5">
      {hasRoles && (
        <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
          <span className="text-[var(--color-ink-tertiary)]">选品角色：</span>
          {(["all", ...Object.keys(ROLE_LABELS)] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRoleFilter(r)}
              className={`rounded-full border px-2.5 py-0.5 transition-colors ${
                roleFilter === r
                  ? "border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent-ink)]"
                  : "border-[var(--color-border-subtle)] text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
              }`}
            >
              {r === "all" ? "全部角色" : ROLE_LABELS[r as ProductSelectionRole]}
            </button>
          ))}
        </div>
      )}

      {bucketItems.length > 0 && (
        <HorizontalRankBar
          title="痛点五分桶结构"
          subtitle={`去重命中 ${data.deduplicatedMatchedCount} 条（原始 ${data.rawMatchedCount} 条）`}
          unit="条"
          items={bucketItems}
          denominator={data.deduplicatedMatchedCount || null}
          selectedKey={selected ?? null}
          onSelect={(key) => {
            if (nodes.has(key)) choose(key, "痛点簇原文");
          }}
        />
      )}

      {data.switchingGraph && data.switchingGraph.edges.length > 0 && (
        <div className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] p-3.5">
          <div className="mb-2 flex items-center justify-between">
            <h4 className="text-[13px] font-semibold text-[var(--color-ink)]">品牌/方案迁移流向 (Switching Flow)</h4>
            <span className="text-[11px] text-[var(--color-ink-tertiary)]">来自真实弃用与替代陈述</span>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {data.switchingGraph.edges.slice(0, 6).map((edge, idx) => (
              <div
                key={`${edge.from}-${edge.to}-${idx}`}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] px-3 py-2 text-[12px]"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 font-semibold text-[var(--color-ink)]">
                    <span className="truncate text-rose-700">{edge.from}</span>
                    <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--color-ink-tertiary)]" />
                    <span className="truncate text-emerald-700">{edge.to}</span>
                  </div>
                  {edge.reasons[0] && (
                    <div className="mt-0.5 truncate text-[11px] text-[var(--color-ink-secondary)]">
                      动因：{edge.reasons.slice(0, 2).join(" · ")}
                    </div>
                  )}
                </div>
                <span className="shrink-0 rounded bg-[var(--color-surface-elevated)] px-2 py-0.5 font-mono text-[11px] tabular-nums">
                  {edge.count} 次 · {edge.uniqueAuthors} 人
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {communityHeatmapCells.length > 0 && (
        <MatrixHeatmapChart
          title="痛点簇 × 社区分布"
          subtitle="点击任意网格核对该痛点簇原文"
          unit="条"
          rows={clusters.slice(0, 6).map((c) => ({ key: c.id, label: c.label.slice(0, 18) }))}
          cols={communities.map((s) => ({ key: s, label: `r/${s}` }))}
          cells={communityHeatmapCells}
          selectedNodeId={selected ?? null}
          onSelectCell={(cell) => cell.nodeId && choose(cell.nodeId, "痛点簇原文")}
        />
      )}

      {clusters.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)]">
          <table className="w-full border-collapse text-left text-[12.5px]">
            <thead>
              <tr className="border-b border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] text-[11px] text-[var(--color-ink-tertiary)]">
                <th className="px-3 py-2">问题簇与分桶</th>
                <th className="px-3 py-2">期望 / 硬约束 / 提及替代</th>
                <th className="px-3 py-2 text-right">作者 / 条数</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-border-subtle)]">
              {clusters.slice(0, 12).map((c) => {
                const node = `pain:${c.id}`;
                const meta = getNeedBucketMeta(c.bucket);
                const active = selected === node;
                return (
                  <tr
                    key={c.id}
                    onClick={() => nodes.has(node) && choose(node, c.label)}
                    className={`cursor-pointer transition-colors ${
                      active ? "bg-[var(--color-accent-soft)]/50" : "hover:bg-[var(--color-surface-hover)]"
                    }`}
                  >
                    <td className="px-3 py-2.5 align-top">
                      <span
                        className="mr-1.5 inline-block rounded px-1.5 py-0.5 text-[10.5px] font-medium text-white"
                        style={{ backgroundColor: meta.colorHex }}
                      >
                        {meta.shortLabel}
                      </span>
                      <strong className="font-medium text-[var(--color-ink)]">{c.label}</strong>
                    </td>
                    <td className="px-3 py-2.5 align-top text-[11.5px] text-[var(--color-ink-secondary)]">
                      {[
                        c.expectation && `期望: ${c.expectation.text}`,
                        c.constraint && `约束: ${c.constraint.text}`,
                        c.alternative && `替代: ${c.alternative.text}`,
                      ]
                        .filter(Boolean)
                        .join(" · ") || "点击在右侧证据栏核对代表原句"}
                    </td>
                    <td className="px-3 py-2.5 text-right align-top font-mono text-[11.5px] whitespace-nowrap tabular-nums">
                      {c.uniqueAuthorCount} 人 / <strong>{c.contentCount}</strong> 条
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
