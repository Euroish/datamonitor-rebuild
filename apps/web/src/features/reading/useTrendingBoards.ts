import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/api/client";
import { useAuthSession } from "@/app/AuthSessionProvider";

export interface TrendingItem {
  id: string;
  rank: number;
  title: string;
  url: string;
  heat?: number | null;
  heatLabel?: string | null;
  summary?: string | null;
  tag?: string | null;
  author?: string | null;
  commentCount?: number | null;
  thumbnailUrl?: string | null;
  publishedAt?: string | null;
}

interface TrendingBoard {
  id: string;
  platform: string;
  title: string;
  subtitle?: string | null;
  updatedAt?: string | null;
  status?: string;
  items: TrendingItem[];
}

interface TrendingResponse {
  updatedAt?: string;
  boards: TrendingBoard[];
}

interface FallbackHotCard {
  id: string;
  title?: string | null;
  excerpt?: string | null;
  sourceLabel?: string | null;
  platform?: string | null;
  url?: string | null;
  score?: number | null;
  commentCount?: number | null;
  publishedAt?: string | null;
}

export function useTrendingBoards() {
  const { authGeneration } = useAuthSession();
  return useQuery({
    queryKey: ["feed", "trending", authGeneration],
    staleTime: 180_000,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async ({ signal }): Promise<TrendingResponse> => {
      try {
        const res = await apiRequest<TrendingResponse>("/feed/trending", {
          authGeneration,
          signal,
        });
        if (res.data?.boards?.some((b) => b.items?.length > 0)) {
          return res.data;
        }
      } catch {
        // Fallback to live /feed/hot when /feed/trending is unavailable
      }
      try {
        const hot = await apiRequest<{ items?: FallbackHotCard[] }>("/feed/hot", {
          authGeneration,
          signal,
          query: { limit: 24 },
        });
        const items = hot.data?.items ?? [];
        const byPlatform = new Map<string, FallbackHotCard[]>();
        for (const it of items) {
          const p = (it.platform || "web").toLowerCase();
          const list = byPlatform.get(p) ?? [];
          list.push(it);
          byPlatform.set(p, list);
        }
        const boards: TrendingBoard[] = [...byPlatform.entries()].map(
          ([plat, rows]) => ({
            id: `hot-${plat}`,
            platform: plat,
            title:
              plat === "reddit"
                ? "Reddit 实时热议"
                : plat === "x"
                  ? "X 热门讨论"
                  : "全网热门资讯",
            subtitle: "按互动热度实时排序",
            items: rows.slice(0, 10).map((r, i) => ({
              id: r.id,
              rank: i + 1,
              title: r.title || r.excerpt?.slice(0, 80) || "热门讨论",
              url: r.url || `/read?item=${encodeURIComponent(r.id)}`,
              heat: r.score ?? null,
              heatLabel: r.score ? `${r.score.toLocaleString("zh-CN")} 热度` : null,
              summary: r.excerpt ?? null,
              tag: r.sourceLabel ?? null,
              commentCount: r.commentCount ?? null,
              publishedAt: r.publishedAt ?? null,
            })),
          }),
        );
        return { updatedAt: new Date().toISOString(), boards };
      } catch {
        return { boards: [] };
      }
    },
  });
}
