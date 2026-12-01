import { Suspense, lazy, type ReactNode } from "react";
import { createBrowserRouter } from "react-router";
import { AppShell } from "./AppShell";
import { ReadingPage } from "@/features/reading/ReadingPage";

const MonitorsPage = lazy(() => import("@/features/monitors/MonitorsPage"));

function LazySlot({ children }: { children: ReactNode }) {
  return (
    <Suspense
      fallback={
        <div className="h-full w-full p-6">
          <div className="mx-auto h-72 max-w-[1120px] animate-pulse rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-surface)]" />
        </div>
      }
    >
      {children}
    </Suspense>
  );
}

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
        path: "monitors",
        element: (
          <LazySlot>
            <MonitorsPage />
          </LazySlot>
        ),
      },
    ],
  },
]);
