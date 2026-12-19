import { useMemo } from "react";
import { DumbbellChart, type DumbbellRow } from "@/viz/charts/DumbbellChart";
import { MatrixHeatmapChart, type MatrixHeatmapCell } from "@/viz/charts/MatrixHeatmapChart";
import type { ResultModule } from "./reportModel";

export function ReportComparisonView({
  module,
  selected,
  nodes,
  choose,
}: {
  module: Extract<ResultModule, { moduleId: "comparison" }>;
  selected?: string;
  nodes: Set<string>;
  choose: (node: string, label: string) => void;
}) {
  const { data } = module;
  const attrs = useMemo(() => {
    const ids = data.candidateMatrix?.length
      ? data.candidateMatrix.map((c) => c.attributeId)
      : data.cells.map((c) => c.attributeId);
    return [...new Set(ids)];
  }, [data]);

  const heatmapCells = useMemo<MatrixHeatmapCell[]>(() => {
    if (data.candidateMatrix?.length) {
      return data.candidateMatrix.map((c) => {
        const nodeId = `cell:${c.groupId}:${c.attributeId}`;
        return {
          rowKey: c.groupId,
          colKey: c.attributeId,
          value: c.count,
          status: c.status,
          secondaryText: `${c.satisfiedCount}正 / ${c.conflictCount}负`,
          nodeId: nodes.has(nodeId) ? nodeId : undefined,
        };
      });
    }
    return data.cells.map((c) => {
      const nodeId = `cell:${c.groupId}:${c.attributeId}`;
      return {
        rowKey: c.groupId,
        colKey: c.attributeId,
        value: c.count,
        nodeId: nodes.has(nodeId) ? nodeId : undefined,
      };
    });
  }, [data, nodes]);

  const dumbbellRows = useMemo<DumbbellRow[]>(() => {
    if (data.groups.length < 2 || attrs.length === 0) return [];
    const g0 = data.groups[0]!;
    const g1 = data.groups[1]!;
    return attrs.slice(0, 10).map((attr) => {
      const left = data.cells.find((c) => c.groupId === g0.id && c.attributeId === attr)?.count ?? 0;
      const right = data.cells.find((c) => c.groupId === g1.id && c.attributeId === attr)?.count ?? 0;
      const nodeId = `cell:${left >= right ? g0.id : g1.id}:${attr}`;
      return {
        key: attr,
        label: attr,
        leftValue: left,
        rightValue: right,
        nodeId: nodes.has(nodeId) ? nodeId : undefined,
      };
    });
  }, [data, attrs, nodes]);

  return (
    <div className="space-y-3.5">
      {attrs.length > 0 && data.groups.length > 0 && (
        <MatrixHeatmapChart
          title={
            data.candidateMatrix?.length
              ? "候选对象 × 场景/约束极性矩阵"
              : "对象 × 属性共现热力矩阵"
          }
          subtitle={
            data.candidateMatrix?.length
              ? "绿=满足 · 橙=存在冲突 · 红=硬约束排除 · 点击单元格核对正反证据"
              : "点击非零单元格定位同句/同文原文"
          }
          unit={data.cells[0]?.unit === "sentence" ? "句" : "条"}
          rows={data.groups.map((g) => ({ key: g.id, label: g.label }))}
          cols={attrs.map((a) => ({ key: a, label: a }))}
          cells={heatmapCells}
          selectedNodeId={selected ?? null}
          onSelectCell={(cell) => {
            if (!cell.nodeId) return;
            const gLabel = data.groups.find((g) => g.id === cell.rowKey)?.label ?? cell.rowKey;
            choose(cell.nodeId, `${gLabel} × ${cell.colKey}`);
          }}
        />
      )}

      {dumbbellRows.length > 0 && data.groups[0] && data.groups[1] && (
        <DumbbellChart
          title={`${data.groups[0].label} vs ${data.groups[1].label} · 分属性声量差`}
          subtitle="直观对比前两组对象在各维度的提及密度差距"
          leftLabel={data.groups[0].label}
          rightLabel={data.groups[1].label}
          unit={data.cells[0]?.unit === "sentence" ? "句" : "条"}
          rows={dumbbellRows}
          onSelectRow={(row) => row.nodeId && choose(row.nodeId, row.label)}
        />
      )}

      {data.groups.some((g) => g.distinctiveTerms?.length) && (
        <div className="grid gap-2.5 sm:grid-cols-2">
          {data.groups.map((g) => (
            <div
              key={g.id}
              onClick={() => nodes.has(`group:${g.id}`) && choose(`group:${g.id}`, g.label)}
              className="cursor-pointer rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] p-3 hover:border-[var(--color-accent)]"
            >
              <div className="flex items-center justify-between text-[12.5px]">
                <strong className="text-[var(--color-ink)]">{g.label}</strong>
                <span className="font-mono text-[11px] tabular-nums text-[var(--color-ink-tertiary)]">
                  入样 {g.selectedCount.toLocaleString("zh-CN")} 条
                </span>
              </div>
              {g.distinctiveTerms?.length ? (
                <div className="mt-2 flex flex-wrap gap-1">
                  {g.distinctiveTerms.slice(0, 6).map((t) => (
                    <span
                      key={t.term}
                      className="rounded bg-[var(--color-surface-muted)] px-1.5 py-0.5 text-[11px] text-[var(--color-ink-secondary)]"
                    >
                      {t.term} ({t.inGroupPct}%)
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
