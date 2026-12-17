import "@fontsource-variable/inter";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router";
import { Toaster } from "sonner";
import { queryClient } from "@/api/queryClient";
import { AuthSessionProvider } from "@/app/AuthSessionProvider";
import { router } from "@/app/router";
import { MotionShell } from "@/ui/MotionShell";
import "@/styles/global.css";

if (import.meta.env.DEV) {
  void import("react-grab");
}

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root container #root not found");
}

createRoot(rootEl).render(
  <StrictMode>
    <MotionShell>
      <QueryClientProvider client={queryClient}>
        <AuthSessionProvider>
          <RouterProvider router={router} />
          <Toaster
            position="bottom-right"
            toastOptions={{
              style: {
                background: "#FDFCFA",
                color: "#1C1917",
                border: "1px solid rgba(28, 25, 23, 0.08)",
                borderRadius: "12px",
                boxShadow:
                  "0 12px 32px -10px rgba(28, 25, 23, 0.14), 0 2px 8px -2px rgba(28, 25, 23, 0.05)",
                fontFamily: "var(--font-sans)",
                fontSize: "13px",
              },
            }}
          />
        </AuthSessionProvider>
      </QueryClientProvider>
    </MotionShell>
  </StrictMode>,
);
