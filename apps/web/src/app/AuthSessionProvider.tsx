import { useQuery } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { apiRequest, getAuthGeneration } from "@/api/client";
import type { AuthSessionResponse } from "@/api/contracts";
import { resetSessionScopedCache } from "@/api/queryClient";

interface AuthSessionContextValue {
  session: AuthSessionResponse | null;
  isLoading: boolean;
  authGeneration: number;
  signOut: () => Promise<void>;
}

const AuthSessionContext = createContext<AuthSessionContextValue | null>(null);

const ANONYMOUS_FALLBACK: AuthSessionResponse = {
  authenticated: false,
  publicRead: true,
  actor: null,
};

/**
 * Global single-session owner (/v1/auth/session).
 * Runs in parallel with the Reading stream on landing; never blocks public reading.
 */
export function AuthSessionProvider({ children }: { children: ReactNode }) {
  const [authGeneration, setAuthGeneration] = useState(() => getAuthGeneration());

  const { data, isLoading } = useQuery({
    queryKey: ["auth", "session", authGeneration],
    queryFn: async ({ signal }) => {
      try {
        const res = await apiRequest<AuthSessionResponse>("/auth/session", {
          signal,
          authGeneration,
        });
        return res.data;
      } catch {
        return ANONYMOUS_FALLBACK;
      }
    },
    staleTime: 60_000,
    retry: false,
  });

  const signOut = useCallback(async () => {
    try {
      await apiRequest("/auth/logout", { method: "POST" });
    } catch {
      // Always proceed to wipe client cache even if session was already revoked.
    }
    const nextGen = await resetSessionScopedCache();
    setAuthGeneration(nextGen);
  }, []);

  return (
    <AuthSessionContext.Provider
      value={{
        session: data ?? null,
        isLoading,
        authGeneration,
        signOut,
      }}
    >
      {children}
    </AuthSessionContext.Provider>
  );
}

export function useAuthSession(): AuthSessionContextValue {
  const ctx = useContext(AuthSessionContext);
  if (!ctx) {
    throw new Error("useAuthSession must be used within AuthSessionProvider");
  }
  return ctx;
}
