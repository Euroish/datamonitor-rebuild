import type { ContentFacets } from "@contracts/content";
import type { Static } from "@sinclair/typebox";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Globe2 } from "lucide-react";
import { Link } from "react-router";
import { apiRequest } from "@/api/client";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Button } from "@/ui/Button";
import { analysisWindows } from "./collectionModel";
import { STARTER_CASES } from "./DiscoveryControls";
import { sumRows } from "./discoveryScope";

export function useInventoryFacets(
  filters: Record<string, unknown>,
  range: { from: string; to: string },
  enabled = true,
) {
  const { authGeneration } = useAuthSession();
  const query = { ...filters, ...range, bucket: "day" };
  return useQuery({
    enabled,
    queryKey: ["discover-counts", authGeneration, query],
    retry: false,
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const parts: Static<typeof ContentFacets>[] = [];
      for (const slice of analysisWindows(Date.parse(range.from), Date.parse(range.to))) {
        const res = await apiRequest<Static<typeof ContentFacets>>("/content/facets", {
          authGeneration,
          query: { ...query, ...slice },
          signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        });
        parts.push(res.data);
      }
      return {
        count: parts.reduce((s, p) => s + p.count, 0),
        timeline: sumRows(
          parts.flatMap((p) => p.timeline.map((t) => ({ key: t.bucket, count: t.count }))),
        ).map(({ key, count }) => ({ bucket: key, count })),
        platforms: sumRows(
          parts.flatMap((p) =>
            p.distributions.platforms.map((t) => ({ key: t.platform, count: t.count })),
          ),
        ),
        kinds: sumRows(
          parts.flatMap((p) => p.distributions.kinds.map((t) => ({ key: t.kind, count: t.count }))),
        ),
      };
    },
  });
}

export function DiscoveryEmptyState({ onOpenLiveQuote }: { onOpenLiveQuote: () => void }) {
  return (
    <div className="space-y-4 p-4">
      <div className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] p-5">
        <h1 className="text-[18px] font-semibold text-[var(--color-ink)]">统一深度研究工作台</h1>
        <p className="mt-1 text-[13px] text-[var(--color-ink-secondary)]">
          输入任意关键词、`r/社区` 或 `产品A vs 产品B`，即刻拉出库存时序、平台/体裁结构、主题动量、零轴立场、痛点五分桶与候选对照矩阵；所有原文统一收拢在右侧证据核对栏。
        </p>
        <div className="mt-4 grid gap-3 md:grid-cols-3">
          {STARTER_CASES.map((c) => (
            <Link
              key={c.title}
              to={`/explore?${new URLSearchParams(c.params).toString()}`}
              className="group flex flex-col justify-between rounded-xl border border-[var(--color-border)] bg-[var(--color-canvas)] p-3.5 transition-colors hover:border-[var(--color-accent)]"
            >
              <div>
                <span className="text-[11px] font-semibold text-[var(--color-accent)]">{c.tag}</span>
                <h2 className="mt-1 text-[14px] font-semibold text-[var(--color-ink)] group-hover:text-[var(--color-accent)]">
                  {c.title}
                </h2>
                <p className="mt-1 text-[12px] text-[var(--color-ink-secondary)]">{c.desc}</p>
              </div>
              <span className="mt-3 inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--color-accent)]">
                立即展开图表 <ArrowUpRight className="h-3.5 w-3.5" />
              </span>
            </Link>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-[var(--color-border-subtle)] pt-3 text-[12px] text-[var(--color-ink-secondary)]">
          <span>库存尚未收录的新兴关键词？</span>
          <Button size="sm" variant="secondary" onClick={onOpenLiveQuote}>
            <Globe2 className="mr-1.5 h-3.5 w-3.5" /> 发起 Reddit / X 实时采集
          </Button>
        </div>
      </div>
    </div>
  );
}
