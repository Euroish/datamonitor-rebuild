import { Suspense, lazy } from "react";
import { createBrowserRouter } from "react-router";
import { AppShell } from "./AppShell";
import { ReadingPage } from "@/features/reading/ReadingPage";

const LazyOpenTopicsPage = lazy(() => import("@/features/topics/OpenTopicsPage"));
const LazyMonitorsPage = lazy(() => import("@/features/monitors/MonitorsPage"));

function WorkspaceRouteFallback() {
  return (
    <div className="flex h-full w-full items-center justify-center bg-[var(--color-canvas)] p-8">
      <div className="flex flex-col items-center gap-3 text-center">
        <div className="size-5 animate-spin rounded-full border-2 border-[var(--color-border-strong)] border-t-[var(--color-ink)]" />
        <p className="text-[13px] text-[var(--color-ink-muted)]">正在打开页面…</p>
      </div>
    </div>
  );
}

/**
 * Route-isolated router:
 * - `/` loads Editorial Reading directly with 0 KB ECharts.
 * - `/topics` & `/topics/:slug` lazily load R Open Topics exploration + ECharts daily bar chart.
 * - `/monitors` lazily loads Monitors & R6 Comparison + ECharts canvas chunks.
 */
export const router = createBrowserRouter([
  {
    path: "/",
    element: <AppShell />,
    children: [
      {
        index: true,
        element: <ReadingPage />,
      },
      {
        path: "topics",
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
