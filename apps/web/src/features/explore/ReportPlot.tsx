import { ContributionWaterfallChart } from "@/viz/charts/ContributionWaterfallChart";
import { DivergingStanceChart } from "@/viz/charts/DivergingStanceChart";
import { HorizontalRankBar } from "@/viz/charts/HorizontalRankBar";
import {
  buildAnalyticsTvSeries,
  buildDivergingStanceRows,
} from "@/viz/models/chartModels";
import { MicroSparkline } from "@/viz/tv/MicroSparkline";
import { TvMultiPaneChart } from "@/viz/tv/TvMultiPaneChart";
import { ReportComparisonView } from "./ReportComparisonChart";
import { ReportPainPointsView } from "./ReportPainComparisonCharts";
import { dimensions, type Result, type ResultModule } from "./reportModel";

const MOMENTUM_BADGE: Record<string, string> = {
  hot: "🔥 热门",
  rising: "↗ 升温",
  emerging: "✨ 新兴",
  steady: "平稳",
  fading: "↘ 回落",
};

export function ReportPlot({
  module,
  window,
  selected,
  choose,
}: {
  module: ResultModule;
  window: Result["window"];
  selected?: string;
  choose: (node: string, label: string) => void;
}) {
  void window;
  const nodes = new Set(module.evidenceRefs.map((r) => r.nodeId));

  switch (module.moduleId) {
    case "trends": {
      const { data } = module;
      const built = buildAnalyticsTvSeries(data.points);
      const hasIntensity = data.points.some((p) => p.per1000Posts != null);
      const seriesList = [
        { id: "count", label: "收录条数", unit: "条", volumeLabel: "独立作者", points: built.countSeries },
        ...(hasIntensity
          ? [{ id: "intensity", label: "千帖强度 ‰", unit: "‰", points: built.intensitySeries }]
          : []),
      ];
      const os = data.outlierSummary;
      const xp = data.xPropagation;
      return (
        <div className="space-y-3.5">
          <TvMultiPaneChart
            title="收录趋势与基线对比"
            subtitle={`本期 ${data.current.toLocaleString("zh-CN")} 条${data.previous != null ? ` · 前窗 ${data.previous.toLocaleString("zh-CN")} 条` : ""}`}
            seriesList={seriesList}
            selectedBucket={selected?.startsWith("bucket:") ? selected.slice(7) : null}
            onSelectBucket={(b) => {
              const node = `bucket:${b}`;
              if (nodes.has(node)) choose(node, b.slice(0, 10));
            }}
            height={250}
          />
          {os && os.paretoAuthors.length > 0 && (
            <ContributionWaterfallChart
              title="作者与头部帖贡献集中度 (Pareto)"
              subtitle={`首帖占总互动 ${os.top1PostSharePct != null ? `${Math.round(os.top1PostSharePct)}%` : "—"} · 头部作者占 ${os.top1AuthorSharePct != null ? `${Math.round(os.top1AuthorSharePct)}%` : "—"}`}
              unit="条"
              totalValue={data.current}
              previousValue={data.previous}
              slices={os.paretoAuthors.slice(0, 3).map((a, idx) => ({
                id: a.authorKey,
                label: `@${a.authorKey}`,
                value: a.count,
                isOutlierHead: idx === 0,
              }))}
            />
          )}
          {xp && (
            <div className="grid grid-cols-3 gap-2.5 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] p-3 text-[12px]">
              <div>
                <div className="text-[11px] text-[var(--color-ink-tertiary)]">原创讨论串</div>
                <strong className="text-[16px] tabular-nums">{xp.originalThreads}</strong>
              </div>
              <div>
                <div className="text-[11px] text-[var(--color-ink-tertiary)]">引用评论扩展</div>
                <strong className="text-[16px] tabular-nums">{xp.quoteCommentaries}</strong>
              </div>
              <div>
                <div className="text-[11px] text-[var(--color-ink-tertiary)]">独立复现声量</div>
                <strong className="text-[16px] tabular-nums">{xp.independentReplications}</strong>
              </div>
            </div>
          )}
        </div>
      );
    }

    case "facets": {
      const entries = Object.entries(module.data).filter(([dim]) => Object.hasOwn(dimensions, dim));
      return (
        <div className="grid gap-3.5 lg:grid-cols-2">
          {entries.map(([dim, d]) => {
            const total = d.items.reduce((s, i) => s + i.count, 0) + d.otherCount;
            return (
              <HorizontalRankBar
                key={dim}
                title={`${dimensions[dim]}分布`}
                unit="条"
                denominator={total || null}
                selectedKey={selected ?? null}
                items={d.items.slice(0, 10).map((i) => {
                  const node = `facet:${dim}:${i.value ?? "unknown"}`;
                  return {
                    key: node,
                    label: i.value ?? "未标注",
                    value: i.count,
                    canSelect: nodes.has(node),
                  };
                })}
                onSelect={(node) => nodes.has(node) && choose(node, `${dimensions[dim]}样本`)}
              />
            );
          })}
        </div>
      );
    }

    case "topics": {
      const { topics, fitPopulation, timeSeries } = module.data;
      return (
        <div className="space-y-3.5">
          <HorizontalRankBar
            title="主题簇份额与动量排行"
            subtitle={`建模样本 ${fitPopulation.toLocaleString("zh-CN")} 条 · 点击主题条查看代表原文`}
            unit="条"
            denominator={fitPopulation || null}
            selectedKey={selected ?? null}
            items={topics.map((t) => {
              const node = `topic:${t.topicIndex}`;
              return {
                key: node,
                label: t.cleanTitle || t.label,
                value: t.docCount,
                sharePct: t.sharePct,
                badgeText: t.momentum ? MOMENTUM_BADGE[t.momentum.status] : null,
                canSelect: nodes.has(node),
              };
            })}
            onSelect={(node) => {
              const idx = Number(node.split(":")[1]);
              const found = topics.find((t) => t.topicIndex === idx);
              if (nodes.has(node)) choose(node, found?.cleanTitle || found?.label || "主题样本");
            }}
          />
          {topics.length > 0 && (
            <div className="grid gap-2 sm:grid-cols-2">
              {topics.slice(0, 6).map((t) => {
                const node = `topic:${t.topicIndex}`;
                const spark =
                  t.momentum?.sparkline ??
                  timeSeries.filter((s) => s.topicIndex === t.topicIndex).map((s) => s.count);
                return (
                  <button
                    key={t.topicIndex}
                    type="button"
                    onClick={() => nodes.has(node) && choose(node, t.cleanTitle || t.label)}
                    className="flex items-center justify-between gap-2 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] px-3 py-2 text-left text-[12px] hover:border-[var(--color-accent)]"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-[var(--color-ink)]">
                        {t.cleanTitle || t.label}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-[var(--color-ink-tertiary)]">
                        {t.topTerms.slice(0, 4).map((w) => w.term).join(" · ")}
                      </div>
                    </div>
                    {spark.length > 1 && <MicroSparkline values={spark} width={68} height={22} />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      );
    }

    case "sentiment": {
      const { counts, stance, oscillator } = module.data;
      const rows = buildDivergingStanceRows(stance, counts);
      return (
        <DivergingStanceChart
          title="对象立场零轴对称分布 & 情绪震荡指标"
          subtitle="点击正向/负向条核对具体评价语境"
          rows={rows}
          oscillator={oscillator}
          onSelectStance={(nodeId, label) => {
            if (nodes.has(nodeId)) choose(nodeId, label);
            else {
              const fallback = [...nodes].find((n) => n.startsWith("stance:") || n.startsWith("sentiment:"));
              if (fallback) choose(fallback, label);
            }
          }}
        />
      );
    }

    case "pain_points":
      return <ReportPainPointsView module={module} selected={selected} nodes={nodes} choose={choose} />;

    case "comparison":
      return <ReportComparisonView module={module} selected={selected} nodes={nodes} choose={choose} />;

    case "evidence":
      return null;
  }
}
