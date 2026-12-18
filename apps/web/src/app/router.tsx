import { Suspense, lazy } from "react";
import { createBrowserRouter, useSearchParams } from "react-router";
import { AppShell } from "./AppShell";
import { ReadingPage } from "@/features/reading/ReadingPage";

const DiscoveryWorkspace = lazy(() => import("@/features/explore/DiscoveryWorkspace"));
const LazyExplorePage = lazy(() => import("@/features/explore/ExplorePage"));
const LazyCollectionPage = lazy(() => import("@/features/explore/CollectionPage"));
function ExploreRoute() {
  const [params] = useSearchParams();
  if (params.get("view") === "collect") return <LazyCollectionPage />;
  if (params.get("view") === "advanced" || params.has("monitorId")) return <LazyExplorePage />;
  return <DiscoveryWorkspace />;
}
const LazyOpenTopicsPage = lazy(() => import("@/features/topics/OpenTopicsPage"));
const LazyMonitorsPage = lazy(() => import("@/features/monitors/MonitorsPage"));

function WorkspaceRouteFallback() {
  return (
    <div className="flex h-full w-full items-center justify-center bg-[var(--color-canvas)] p-8">
      <div className="flex flex-col items-center gap-3 text-center">
        <div className="size-5 animate-spin rounded-full border-2 border-[var(--color-border-strong)] border-t-[var(--color-ink)]" />
        <p className="text-[13px] text-[var(--color-ink-muted)]">正在打开工作区…</p>
      </div>
    </div>
  );
}

/**
 * 4-mode top-level workspace router:
 * - `/` Editorial Reading stream & full discussion reader
 * - `/explore` Curiosity-driven Exploration & Demand/Pain-Point Studio (R6.1)
 * - `/topics` & `/topics/:slug` Zero-login R Open Topics exploration
 * - `/monitors` Continuous Monitors, Trend Analytics & Mention Matrix
 */
export const router = createBrowserRouter([
  ...["docs", "docs/:slug", "account", "account/confirm", "account/reset", "account/verify"].map(path => ({ path, lazy: () => import("@/features/publication/PublicationRoute") })),
  {
    path: "/",
    element: <AppShell />,
    children: [
      ...["stories", "topics", "topics/communities/:subreddit", "communities", "communities/:subreddit", "authors/:platform/:handle"].map(path => ({path, lazy: () => import("@/features/reading/ReadingLibrary")})),
      {
        path: "read",
        element: <ReadingPage />,
      },
      {path:"feed",element:<ReadingPage/>},
      {path:"collect",element:<Suspense fallback={<WorkspaceRouteFallback/>}><LazyCollectionPage/></Suspense>},
      {path:"explore/runs/:id",lazy:()=>import("@/features/explore/ReportPage")},
      {
        path: "explore",
        element: (
          <Suspense fallback={<WorkspaceRouteFallback />}>
            <ExploreRoute />
          </Suspense>
        ),
      },
      {
        path: "topics/published",
        element: (
          <Suspense fallback={<WorkspaceRouteFallback />}>
            <LazyOpenTopicsPage />
          </Suspense>
        ),
      },
      {
        path: "topics/:slug",
        element: (
          <Suspense fallback={<WorkspaceRouteFallback />}>
            <LazyOpenTopicsPage />
          </Suspense>
        ),
      },
      {
        path: "monitors",
        element: (
          <Suspense fallback={<WorkspaceRouteFallback />}>
            <LazyMonitorsPage />
          </Suspense>
        ),
      },
    ],
  },
]);
