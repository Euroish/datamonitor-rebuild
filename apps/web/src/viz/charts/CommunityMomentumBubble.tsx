import type { EChartsCoreOption } from "echarts/core";
import { lazy, Suspense, useMemo } from "react";
import { SkeletonBlock } from "@/ui/Skeleton";
import { VIZ_THEME, buildSoftTooltip, hexToRgba } from "../theme";

const LazyEChart = lazy(() =>
  import("../EChartView").then((m) => ({ default: m.EChartView })),
);

export interface CommunityBubbleNode {
  subreddit: string;
  postCount: number;
  commentCount: number;
  totalVolume: number;
  deltaPct: number | null;
  uniqueAuthors?: number | null;
  headline?: string | null;
}

/**
 * Interactive luminous community momentum bubble scatter (X=posts, Y=delta%, radius=total volume).
 */
export function CommunityMomentumBubble({
  nodes,
  focusedSubreddit,
  onFocusCommunity,
  height = 320,
}: {
  nodes: readonly CommunityBubbleNode[];
  focusedSubreddit?: string;
  onFocusCommunity: (sub: string) => void;
  height?: number;
}) {
  const visible = useMemo(() => nodes.slice(0, 32), [nodes]);

  const option = useMemo<EChartsCoreOption>(() => {
    const maxVol = Math.max(1, ...visible.map((n) => n.totalVolume));

    return {
      animationDuration: 520,
      animationEasing: "cubicOut",
      grid: { top: 24, right: 24, bottom: 38, left: 54 },
      tooltip: {
        ...buildSoftTooltip(),
        trigger: "item",
        formatter(params: unknown) {
          const p = params as { dataIndex?: number };
          const n = visible[p.dataIndex ?? -1];
          if (!n) return "";
          const delta = n.deltaPct != null ? `${n.deltaPct >= 0 ? "+" : ""}${n.deltaPct.toFixed(1)}%` : "—";
          return [
            `<strong style="font-size:13px">r/${n.subreddit}</strong>`,
            `总收录：<b>${n.totalVolume.toLocaleString("zh-CN")}</b>（主帖 ${n.postCount.toLocaleString("zh-CN")} · 评论 ${n.commentCount.toLocaleString("zh-CN")}）`,
            `较前窗变化：<b>${delta}</b>`,
            n.headline ? `<span style="color:#525874">${n.headline.slice(0, 68)}</span>` : "",
          ].filter(Boolean).join("<br/>");
        },
      },
      xAxis: {
        type: "value",
        name: "主帖声量",
        nameLocation: "middle",
        nameGap: 24,
        nameTextStyle: { color: VIZ_THEME.inkMuted, fontSize: 11.5 },
        splitLine: { lineStyle: { color: VIZ_THEME.gridLine, type: "dashed" } },
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: VIZ_THEME.inkMuted, fontSize: 11 },
      },
      yAxis: {
        type: "value",
        name: "环比增速 %",
        nameTextStyle: { color: VIZ_THEME.inkMuted, fontSize: 11.5 },
        splitLine: { lineStyle: { color: VIZ_THEME.gridLine, type: "dashed" } },
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: VIZ_THEME.inkMuted, fontSize: 11, formatter: "{value}%" },
      },
      series: [
        {
          type: "scatter",
          symbolSize(val: number[]) {
            const vol = val[2] ?? 1;
            const norm = Math.sqrt(vol / maxVol);
            return Math.round(16 + norm * 38);
          },
          emphasis: {
            scale: 1.18,
            focus: "self",
          },
          label: {
            show: true,
            position: "top",
            distance: 4,
            fontSize: 11,
            fontWeight: 600,
            color: VIZ_THEME.inkSecondary,
            formatter(params: unknown) {
              const p = params as { dataIndex?: number };
              const n = visible[p.dataIndex ?? -1];
              if (!n) return "";
              const focused = focusedSubreddit?.toLowerCase() === n.subreddit.toLowerCase();
              return focused || (p.dataIndex ?? 99) < 8 ? `r/${n.subreddit}` : "";
            },
          },
          data: visible.map((n) => {
            const d = n.deltaPct ?? 0;
            const clampedY = Math.max(-80, Math.min(350, Number(d.toFixed(1))));
            const baseHex = d >= 25 ? "#0D9488" : d <= -10 ? "#DC4C3E" : "#5B48C2";
            const isFocused = focusedSubreddit?.toLowerCase() === n.subreddit.toLowerCase();
            return {
              value: [n.postCount, clampedY, n.totalVolume],
              nodeId: n.subreddit,
              itemStyle: {
                color: {
                  type: "radial",
                  x: 0.35,
                  y: 0.3,
                  r: 0.85,
                  colorStops: [
                    { offset: 0, color: hexToRgba(baseHex, 0.45) },
                    { offset: 1, color: hexToRgba(baseHex, isFocused ? 0.96 : 0.78) },
                  ],
                },
                borderColor: isFocused ? "#1B1D36" : "#ffffff",
                borderWidth: isFocused ? 2.5 : 1.5,
                shadowBlur: isFocused ? 18 : 10,
                shadowColor: hexToRgba(baseHex, isFocused ? 0.45 : 0.24),
              },
            };
          }),
        },
      ],
    };
  }, [visible, focusedSubreddit]);

  return (
    <section aria-label="社区动量气泡图" className="surface-card p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[14px] font-semibold text-[var(--color-ink)]">社区声量 × 增速动量星图</h3>
          <p className="text-[11.5px] text-[var(--color-ink-muted)]">气泡大小代表主帖+评论总声量，点击任意气泡立即联动下方趋势与原帖</p>
        </div>
        <div className="flex items-center gap-3 text-[11px] text-[var(--color-ink-secondary)]">
          <span className="inline-flex items-center gap-1"><i className="size-2.5 rounded-full bg-[#0D9488]" />加速升温</span>
          <span className="inline-flex items-center gap-1"><i className="size-2.5 rounded-full bg-[#5B48C2]" />稳健活跃</span>
          <span className="inline-flex items-center gap-1"><i className="size-2.5 rounded-full bg-[#DC4C3E]" />热度回落</span>
        </div>
      </div>
      <Suspense fallback={<SkeletonBlock className="h-[300px] w-full" />}>
        <LazyEChart
          option={option}
          height={height}
          ariaLabel="社区动量气泡图"
          onPointClick={(e) => {
            if (e.nodeId) onFocusCommunity(e.nodeId);
          }}
        />
      </Suspense>
    </section>
  );
}
