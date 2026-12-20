import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Static } from "@sinclair/typebox";
import type { ContentFacets } from "@contracts/content";
import { Box, Compass, LineChart, RefreshCw, Search } from "lucide-react";
import { lazy, Suspense, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { apiRequest } from "@/api/client";
import type { ContentListResponse } from "@/api/contracts";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { EvidenceRail, type EvidenceRailItem } from "@/ui/EvidenceRail";
import { WorkspaceTerminalFrame } from "@/ui/WorkspaceTerminalFrame";
import { buildCalendarDays, parseBucketTimeSec } from "@/viz/models/chartModels";
import type { CommunityAtlasNode } from "@/viz/three/Community3DAtlas";
import type { TvSeriesDefinition } from "@/viz/tv/TvMultiPaneChart";
import { communityName, DAY, withinDay } from "./community";
import { HotTrendsBoard } from "./HotTrendsBoard";
import { MarketDiscoverHero } from "./MarketDiscoverHero";
import { MarketScreenerTable } from "./MarketScreenerTable";

const LazyCommunity3DAtlas = lazy(() =>
  import("@/viz/three/Community3DAtlas").then((m) => ({ default: m.Community3DAtlas })),
);
import {
  useCommunityDirectory,
  useCommunityShortcuts,
  type MarketSortKey,
} from "./useCommunityDirectory";

export function MarketDiscoverWorkspace() {
  const { authGeneration, isAuthenticated, openAuthPrompt } = useAuthSession();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();

  const days = params.get("days") === "7" ? 7 : params.get("days") === "90" ? 90 : 30;
  const moverSort = (params.get("sort") as MarketSortKey | null) ?? "rising";
  const view = isAuthenticated && params.get("view") === "historical" ? "historical" : "direct";
  const searchParam = params.get("q") ?? "";

  const [omnibox, setOmnibox] = useState(searchParam);
  const [focusedSub, setFocusedSub] = useState("");
  const [selectedDay, setSelectedDay] = useState<string | null>(params.get("day"));
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [visualMode, setVisualMode] = useState<"trend" | "3d">("trend");
  const [nowMs] = useState(Date.now);

  const fallbackWindow = useMemo(
    () => ({ from: new Date(nowMs - days * DAY).toISOString(), to: new Date(nowMs).toISOString() }),
    [nowMs, days],
  );

  const { following } = useCommunityShortcuts();
  const summaryDir = useCommunityDirectory(view, searchParam, days, true, moverSort);
  const publicDir = useCommunityDirectory(
    view,
    searchParam,
    undefined,
    !isAuthenticated || (summaryDir.isError && !summaryDir.data),
  );
  const activeDir = summaryDir.data ? summaryDir : publicDir;

  const items = useMemo(() => activeDir.data?.pages.flatMap((p) => p.items) ?? [], [activeDir.data]);
  const range = activeDir.data?.pages[0]?.window ?? fallbackWindow;
  const activeSub = focusedSub || items[0]?.subreddit || "";
  const focusedItem = items.find((i) => i.subreddit.toLowerCase() === activeSub.toLowerCase());

  const globalFacets = useQuery({
    queryKey: ["market-facets", authGeneration, range, activeSub],
    enabled: !focusedItem?.summary,
    staleTime: 60_000,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<Static<typeof ContentFacets>>("/content/facets", {
          authGeneration,
          signal,
          query: {
            availableOnly: true,
            timeBasis: "published",
            platform: "reddit",
            kind: "post",
            bucket: "day",
            from: range.from,
            to: range.to,
            ...(activeSub ? { community: activeSub } : {}),
          },
        })
      ).data,
  });

  const evidenceWindow = selectedDay ? withinDay(range, selectedDay) : range;
  const postsQuery = useQuery({
    queryKey: ["market-rail-posts", authGeneration, activeSub, evidenceWindow],
    enabled: evidenceOpen,
    staleTime: 60_000,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<ContentListResponse>("/content", {
          authGeneration,
          signal,
          query: {
            availableOnly: true,
            platform: "reddit",
            kind: "post",
            sort: "engagement",
            limit: 25,
            from: evidenceWindow.from,
            to: evidenceWindow.to,
            ...(activeSub ? { community: activeSub } : {}),
          },
        })
      ).data,
  });

  const followMutation = useMutation({
    mutationFn: (sub: string) =>
      apiRequest(`/intelligence/communities/${encodeURIComponent(sub)}/monitor`, {
        method: "POST",
        authGeneration,
        body: { mode: "bind_existing" },
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["intelligence", "monitors", authGeneration] }),
  });

  const heroSeries = useMemo<TvSeriesDefinition[]>(() => {
    const cal = buildCalendarDays(range.from, range.to);
    if (focusedItem?.summary) {
      const byDay = new Map(focusedItem.summary.trend.map((t) => [t.day, t.postCount]));
      const avgPrev =
        focusedItem.summary.previousPostCount && cal.length
          ? Number((focusedItem.summary.previousPostCount / cal.length).toFixed(1))
          : null;
      return [
        {
          id: "posts",
          label: "每日主帖",
          unit: "帖",
          points: cal.map((day) => ({
            bucket: day,
            timeSec: parseBucketTimeSec(day),
            value: byDay.get(day) ?? 0,
            previousValue: avgPrev,
          })),
        },
      ];
    }
    const facetMap = new Map(
      (globalFacets.data?.timeline ?? []).map((t) => [t.bucket.slice(0, 10), t.count]),
    );
    return [
      {
        id: "posts",
        label: "公开收录主帖",
        unit: "帖",
        points: cal.map((day) => ({
          bucket: day,
          timeSec: parseBucketTimeSec(day),
          value: facetMap.get(day) ?? 0,
        })),
      },
    ];
  }, [focusedItem, globalFacets.data, range]);

  const railItems = useMemo<EvidenceRailItem[]>(
    () =>
      (postsQuery.data?.items ?? []).map((i) => {
        const m = i.observations.at(-1)?.metrics;
        return {
          id: i.id,
          platform: i.platform,
          community: i.platformDetails.platform === "reddit" ? `r/${i.platformDetails.community.replace(/^r\//i, "")}` : null,
          authorHandle: i.author?.handle ?? null,
          publishedAt: i.publishedAt,
          title: i.title,
          snippet: i.text,
          score: m?.score ?? m?.likes ?? null,
          comments: m?.comments ?? m?.num_comments ?? null,
          url: i.url,
        };
      }),
    [postsQuery.data],
  );

  const updateParams = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };

  const s = focusedItem?.summary;
  const totalContent = s ? s.postCount + s.commentCount : 0;
  const verdictHeadline = s
    ? `近 ${days} 天收录 ${totalContent.toLocaleString("zh-CN")} 条内容（主帖 ${s.postCount.toLocaleString("zh-CN")} · 评论 ${s.commentCount.toLocaleString("zh-CN")}）${
        s.deltaPct != null ? ` · 较前窗 ${s.deltaPct > 0 ? "+" : ""}${s.deltaPct.toFixed(1)}%` : ""
      }`
    : globalFacets.data
      ? `公开社区近 ${days} 天收录 ${globalFacets.data.count.toLocaleString("zh-CN")} 篇讨论`
      : "正在加载社区讨论趋势…";

  const atlasNodes = useMemo<CommunityAtlasNode[]>(
    () =>
      items
        .filter((i) => i.summary)
        .map((i) => ({
          subreddit: i.subreddit,
          postCount: i.summary!.postCount,
          commentCount: i.summary!.commentCount,
          totalVolume: i.summary!.postCount + i.summary!.commentCount,
          deltaPct: i.summary!.deltaPct ?? null,
          uniqueAuthors: i.summary!.uniqueAuthors ?? null,
          headline: i.summary!.topDriver?.title ?? i.summary!.representativePost?.title ?? null,
        })),
    [items],
  );

  const headerBar = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        <Compass className="size-4 text-[var(--color-primary)]" />
        <h1 className="text-[14.5px] font-semibold text-[var(--color-ink)]">发现 · 社区趋势</h1>
        <nav aria-label="发现视图分组" className="hidden items-center gap-1 text-[12px] md:flex">
          <button type="button" aria-pressed={view === "direct"} onClick={() => updateParams({ view: null })} className={`cursor-pointer rounded-full px-2.5 py-0.5 font-medium ${view === "direct" ? "bg-[var(--color-accent-soft)] text-[var(--color-primary)]" : "text-[var(--color-ink-secondary)] hover:bg-[var(--color-inset)]"}`}>活跃社区 ({items.length})</button>
          {isAuthenticated ? <button type="button" aria-pressed={view === "historical"} onClick={() => updateParams({ view: "historical" })} className={`cursor-pointer rounded-full px-2.5 py-0.5 font-medium ${view === "historical" ? "bg-[var(--color-accent-soft)] text-[var(--color-primary)]" : "text-[var(--color-ink-secondary)] hover:bg-[var(--color-inset)]"}`}>历史提及</button> : null}
          <Link to="/feed?mode=trending" className="rounded-full px-2.5 py-0.5 text-[var(--color-ink-secondary)] hover:bg-[var(--color-inset)]">全网热搜</Link>
        </nav>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="视图模式" className="inline-flex rounded-[var(--radius-control)] bg-[var(--color-inset)] p-0.5 text-[11.5px]">
          <button
            type="button"
            aria-pressed={visualMode === "trend"}
            onClick={() => setVisualMode("trend")}
            className={`inline-flex cursor-pointer items-center gap-1 rounded-[6px] px-2.5 py-1 font-medium ${visualMode === "trend" ? "bg-[var(--color-paper)] text-[var(--color-ink)] shadow-[var(--shadow-xs)]" : "text-[var(--color-ink-muted)]"}`}
          >
            <LineChart className="size-3.5" />
            趋势视图
          </button>
          <button
            type="button"
            aria-pressed={visualMode === "3d"}
            onClick={() => setVisualMode("3d")}
            className={`inline-flex cursor-pointer items-center gap-1 rounded-[6px] px-2.5 py-1 font-medium ${visualMode === "3d" ? "bg-[var(--color-paper)] text-[var(--color-primary)] shadow-[var(--shadow-xs)]" : "text-[var(--color-ink-muted)]"}`}
          >
            <Box className="size-3.5" />
            3D 星图
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            const sub = communityName(omnibox);
            if (sub) void navigate(`/communities/${encodeURIComponent(sub)}?days=${days}`);
            else updateParams({ q: omnibox.trim() || null });
          }}
          className="flex min-w-[180px] items-center gap-1.5 sm:w-[270px]"
        >
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--color-ink-muted)]" />
            <input type="search" value={omnibox} onChange={(e) => setOmnibox(e.target.value)} placeholder="搜社区 r/… 或回车直达…" aria-label="搜索社区" className="h-7.5 w-full rounded-[var(--radius-control)] bg-[var(--color-canvas)] pr-2.5 pl-8 text-[12px] ring-1 ring-[var(--color-border)] focus:outline-none focus:ring-[var(--color-primary)]" />
          </div>
          <button type="button" onClick={() => void activeDir.refetch()} aria-label="刷新社区列表" className="cursor-pointer rounded p-1.5 text-[var(--color-ink-secondary)] hover:bg-[var(--color-inset)]">
            <RefreshCw className={`size-3.5 ${activeDir.isFetching ? "animate-spin" : ""}`} />
          </button>
        </form>
      </div>
    </div>
  );

  return (
    <WorkspaceTerminalFrame
      storageId="market-discover"
      header={headerBar}
      evidenceOpen={evidenceOpen}
      onEvidenceOpenChange={setEvidenceOpen}
      evidenceTitle={activeSub ? `r/${activeSub} 原文` : "代表原帖"}
      evidenceCount={evidenceOpen ? railItems.length : s ? s.postCount : null}
      evidenceRail={
        <EvidenceRail
          title={activeSub ? `r/${activeSub} · 代表原帖` : "近期热门原帖"}
          scopeLabel={selectedDay ?? `${range.from.slice(5, 10)} — ${range.to.slice(5, 10)} UTC`}
          items={railItems}
          isLoading={postsQuery.isPending}
          errorMessage={postsQuery.isError ? postsQuery.error.message : null}
          onRetry={() => void postsQuery.refetch()}
          onClose={() => setEvidenceOpen(false)}
        />
      }
    >
      <div className="mx-auto max-w-[1640px] space-y-3.5 p-3 sm:p-4">
        <HotTrendsBoard variant="compact" />

        {visualMode === "3d" && atlasNodes.length > 0 ? (
          <Suspense fallback={<div className="flex h-[330px] items-center justify-center rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] text-xs text-[var(--color-ink-muted)]">正在载入 3D 社区星图…</div>}>
            <LazyCommunity3DAtlas
              nodes={atlasNodes}
              focusedSubreddit={activeSub}
              onFocusCommunity={(sub) => setFocusedSub(sub)}
              height={330}
            />
          </Suspense>
        ) : null}

        <MarketDiscoverHero
          focusedName={activeSub ? `r/${activeSub}` : "全站社区"}
          verdictHeadline={verdictHeadline}
          verdictDetail={s ? `评论 ${s.commentCount.toLocaleString("zh-CN")}${s.uniqueAuthors != null ? ` · 作者 ${s.uniqueAuthors.toLocaleString("zh-CN")}` : ""}` : `${range.from.slice(0, 10)} — ${range.to.slice(0, 10)} UTC`}
          evidenceCount={railItems.length}
          heroSeries={heroSeries}
          days={days}
          onChangeDays={(d) => updateParams({ days: String(d), day: null })}
          selectedBucket={selectedDay}
          onSelectBucket={(b) => { setSelectedDay(b || null); if (b) setEvidenceOpen(true); }}
          moverTab={moverSort}
          onMoverTabChange={(tab) => updateParams({ sort: tab })}
          moverItems={items}
          range={range}
          onFocusCommunity={(sub) => setFocusedSub(sub)}
          onOpenEvidence={() => setEvidenceOpen(true)}
        />

        <MarketScreenerTable
          items={items}
          range={range}
          days={days}
          focusedSubreddit={activeSub}
          followedMap={following}
          onFocusRow={(sub) => { setFocusedSub(sub); setEvidenceOpen(true); }}
          onToggleFollow={(sub) => {
            if (!isAuthenticated) openAuthPrompt("登录后可将社区加入持续跟踪列表");
            else followMutation.mutate(sub);
          }}
          hasMore={Boolean(activeDir.hasNextPage)}
          isFetchingMore={activeDir.isFetchingNextPage}
          onLoadMore={() => void activeDir.fetchNextPage()}
        />
      </div>
    </WorkspaceTerminalFrame>
  );
}
