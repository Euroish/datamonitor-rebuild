import { QueryClient } from "@tanstack/react-query";
import { ApiError, bumpAuthGeneration } from "./client";

/**
 * Sole server-state cache owner (zero Redux/Zustand entity copies).
 * - Mutations never auto-retry (protect paid/idempotent commands).
 * - Reads disable blind window-focus refetches to protect PG16 pool.
 * - Auth transitions cancel in-flight queries, bump authGeneration, and clear cache.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 45_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
      retry(failureCount, error) {
        if (error instanceof ApiError) {
          if (error.isAuthError || error.isForbidden || error.isConflict || error.isRateLimited) {
            return false;
          }
          if (error.status >= 400 && error.status < 500) {
            return false;
          }
        }
        return failureCount < 1;
      },
    },
    mutations: {
      retry: false,
    },
  },
});

export async function resetSessionScopedCache(): Promise<number> {
  const nextGen = bumpAuthGeneration();
  await queryClient.cancelQueries();
  queryClient.clear();
  return nextGen;
}
