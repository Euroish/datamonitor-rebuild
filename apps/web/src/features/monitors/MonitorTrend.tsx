import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import type { Static } from "@sinclair/typebox";
import type { MonitorOverview } from "@contracts/intelligence";
import { apiRequest } from "@/api/client";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { MonitorPulse } from "./MonitorPulse";
import { Drawer } from "@/ui/Drawer";
import { Button } from "@/ui/Button";
import { EditorialTrend, type TrendMetric } from "@/viz/EditorialCharts";

type Overview = Static<typeof MonitorOverview>;
type Platform = Overview["timeline"][number]["platform"];
const day = 86400000;
const stamp = (s: string) => s.slice(0, 16).replace("T", " ");
function metrics(
  data: Overview,
  platform: Platform | undefined,
): TrendMetric[] {
  const from = Date.parse(data.window.from),
    to = Date.parse(data.window.to);
  const rows = data.timeline.filter((r) => r.platform === platform);
  const dates = new Map(rows.map((r) => [r.bucketAt.slice(0, 10), r]));
  const points: {
    bucketAt: string;
    label: string;
    isPartial: boolean;
    row: Overview["timeline"][number] | undefined;
  }[] = [];
  for (let t = Math.floor(from / day) * day; t < to; t += day) {
    const bucketAt = new Date(t).toISOString(),
      label = bucketAt.slice(0, 10);
    points.push({
      bucketAt,
      label,
      isPartial: t < from || t + day > to,
      row: dates.get(label),
    });
  }
  const spec = (
    key: "postCount" | "sumLikes" | "sumComments" | "sumScore",
    label: string,
    unit: string,
    sample?: "likesSampleSize" | "commentsSampleSize" | "scoreSampleSize",
  ): TrendMetric => {
    const series = points.map(({ row, ...p }) => ({
      ...p,
      value: row && (!sample || row[sample] > 0) ? row[key] : null,
      canSelect: !!row?.postCount,
    }));
    const measured = series.flatMap((p) => (p.value === null ? [] : [p.value]));
    return {
      label,
      unit,
      points: series,
      total: measured.length ? measured.reduce((a, b) => a + b, 0) : null,
      caption: sample
        ? `有观测 ${rows.reduce((n, r) => n + r[sample], 0).toLocaleString()} / ${rows.reduce((n,r)=>n+r.postCount,0).toLocaleString()} 篇 · 按发帖日汇总累计快照`
        : "按发布时间，缺失时取首次收录时间",
    };
  };
  return [
    spec("postCount", "帖子与文章", "篇"),
    platform === "reddit"
      ? spec("sumScore", "累计评分", "分", "scoreSampleSize")
      : spec("sumLikes", "累计点赞", "次", "likesSampleSize"),
    spec("sumComments", "平台累计评论", "条", "commentsSampleSize"),
  ];
}
export function MonitorTrend({ id, days }: { id: string; days: number }) {
  const { authGeneration } = useAuthSession();
  const [at, setAt] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["monitor", "trend-sheet", id, days, authGeneration],
    retry: false,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<Overview>(`/intelligence/monitors/${id}/overview`, {
          query: { days, bucket: "1d" },
          authGeneration,
          heavy: true,
          signal,
        })
      ).data,
  });
  const [chosen, setPlatform] = useState<Platform>();
  const platforms = [...new Set(q.data?.timeline.map((r) => r.platform))];
  const platform = chosen && platforms.includes(chosen) ? chosen : platforms[0];
  const from =
    at && q.data
      ? new Date(
          Math.max(Date.parse(at), Date.parse(q.data.window.from)),
        ).toISOString()
      : null;
  const to =
    at && q.data
      ? new Date(
          Math.min(Date.parse(at) + 86400000, Date.parse(q.data.window.to)),
        ).toISOString()
      : null;
  const posts = useQuery({
    queryKey: [
      "monitor",
      "trend-posts",
      id,
      platform,
      from,
      to,
      authGeneration,
    ],
    enabled: !!from && !!to,
    retry: false,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<{
          totalCount: number;
          items: {
            id: string;
            title: string | null;
            cleanExcerpt: string | null;
          }[];
        }>(`/intelligence/monitors/${id}/posts`, {
          query: { from, to, platform, limit: 30 },
          authGeneration,
          heavy: true,
          signal,
        })
      ).data,
  });
  if (q.isPending) return <p role="status">正在读取监测趋势…</p>;
  if (q.isError)
    return <Button onClick={() => q.refetch()}>监测趋势读取失败 · 重试</Button>;
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">分平台趋势</h2>
        {platforms.length > 0 && (
          <div
            role="group"
            aria-label="趋势平台"
            className="flex flex-wrap gap-1"
          >
            {platforms.map((p) => (
              <Button
                key={p}
                size="sm"
                variant="ghost"
                active={p === platform}
                aria-pressed={p === platform}
                onClick={() => setPlatform(p)}
              >
                {p === "reddit" ? "Reddit" : p.toUpperCase()}
              </Button>
            ))}
          </div>
        )}
      </div>
      <p className="text-xs text-[var(--color-ink-muted)]">
        {stamp(q.data.window.from)} — {stamp(q.data.window.to)} UTC ·
        按发帖日查看原文。互动显示这些帖子的累计值，缺少观测的日期留空。
      </p>
      <EditorialTrend
        title="核心趋势指标"
        metrics={metrics(q.data, platform)}
        selected={at}
        onSelect={setAt}
      />
      <MonitorPulse data={q.data}/>
      {at && (
        <Drawer
          open
          onOpenChange={(v) => {
            if (!v) setAt(null);
          }}
          title={at.slice(0, 10) + " · " + platform + " 原帖"}
          description={`${stamp(from!)} — ${stamp(to!)} UTC · 该时段所有监测原帖与文章。`}
        >
          {posts.isPending ? (
            "正在读取原帖…"
          ) : posts.isError ? (
            <Button onClick={() => posts.refetch()}>原帖读取失败 · 重试</Button>
          ) : (
            <>
              <p className="mb-3 text-xs">
                共 {posts.data.totalCount} 条，展示 {posts.data.items.length} 条
              </p>
              {posts.data.items.map((p) => (
                <Link
                  key={p.id}
                  className="block border-b border-[var(--color-border)] py-3 text-sm hover:underline"
                  to={"/read?item=" + p.id}
                >
                  {p.title || p.cleanExcerpt?.slice(0, 120) || "打开原帖"}
                </Link>
              ))}
            </>
          )}
        </Drawer>
      )}
    </section>
  );
}
