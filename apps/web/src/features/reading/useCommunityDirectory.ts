import { useInfiniteQuery } from "@tanstack/react-query";
import { apiRequest } from "@/api/client";

type CommunityDirectory = {
  items: { subreddit: string }[];
  nextCursor: string | null;
};

export function useCommunityDirectory(view: string, search: string, authGeneration: number) {
  return useInfiniteQuery({
    queryKey: ["communities", view, search, authGeneration],
    retry: false,
    initialPageParam: "",
    queryFn: async ({ pageParam, signal }) => {
      const query = new URLSearchParams({ view, window: "30d", limit: "40", search, after: pageParam });
      return (await apiRequest<CommunityDirectory>("/intelligence/communities?" + query, {
        signal, authGeneration,
      })).data;
    },
    getNextPageParam: page => page.nextCursor ?? undefined,
  });
}
