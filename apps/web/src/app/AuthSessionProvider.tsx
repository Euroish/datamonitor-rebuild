import { useQuery } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { ApiError, apiRequest, getAuthGeneration } from "@/api/client";
import type { Actor, AuthSessionResponse } from "@/api/contracts";
import { resetSessionScopedCache } from "@/api/queryClient";

type SessionStatus = "loading" | "ready" | "error";

interface AuthPromptState {
  open: boolean;
  reason: string | null;
}

interface AuthSessionContextValue {
  session: AuthSessionResponse | null;
  user: Actor | null;
  isAuthenticated: boolean;
  status: SessionStatus;
  errorMessage: string | null;
  authGeneration: number;
  authPrompt: AuthPromptState;
  openAuthPrompt: (reason?: string) => void;
  closeAuthPrompt: () => void;
  refreshAfterLogin: () => Promise<void>;
  signOut: () => Promise<{ remoteConfirmed: boolean }>;
}

const AuthSessionContext = createContext<AuthSessionContextValue | null>(null);

/**
 * Global single-session owner (/v1/auth/session).
 * - Matches exact backend DTO: `{ user: Actor | null, publicRead, publicRegistration, ... }`.
 * - Never swallows network failures into fake anonymous state: distinguishes loading / ready / error.
 * - Auth is per-action (via `openAuthPrompt`), never blocking public reading.
 */
export function AuthSessionProvider({ children }: { children: ReactNode }) {
  const [authGeneration, setAuthGeneration] = useState(() => getAuthGeneration());
  const [authPrompt, setAuthPrompt] = useState<AuthPromptState>({ open: false, reason: null });

  const sessionQuery = useQuery({
    queryKey: ["auth", "session", authGeneration],
    queryFn: async ({ signal }): Promise<AuthSessionResponse> => {
      const res = await apiRequest<AuthSessionResponse>("/auth/session", {
        signal,
        authGeneration,
      });
      return res.data;
    },
    staleTime: 60_000,
    retry: false,
  });

  const openAuthPrompt = useCallback((reason?: string) => {
    setAuthPrompt({ open: true, reason: reason ?? null });
  }, []);

  const closeAuthPrompt = useCallback(() => {
    setAuthPrompt({ open: false, reason: null });
  }, []);

  const refreshAfterLogin = useCallback(async () => {
    const nextGen = await resetSessionScopedCache();
    setAuthGeneration(nextGen);
    setAuthPrompt({ open: false, reason: null });
  }, []);

  const signOut = useCallback(async (): Promise<{ remoteConfirmed: boolean }> => {
    let remoteConfirmed = false;
    try {
      await apiRequest("/auth/logout", { method: "POST" });
      remoteConfirmed = true;
    } catch {
      // Always wipe local private cache even when network/server revocation fails.
      remoteConfirmed = false;
    }
    const nextGen = await resetSessionScopedCache();
    setAuthGeneration(nextGen);
    return { remoteConfirmed };
  }, []);

  const status: SessionStatus = sessionQuery.isLoading
    ? "loading"
    : sessionQuery.isError
      ? "error"
      : "ready";

  const errorMessage =
    sessionQuery.error instanceof ApiError
      ? sessionQuery.error.message
      : sessionQuery.error instanceof Error
        ? sessionQuery.error.message
        : null;

  const session = sessionQuery.data ?? null;
  const user = session?.user ?? null;

  return (
    <AuthSessionContext.Provider
      value={{
        session,
        user,
        isAuthenticated: user !== null,
        status,
        errorMessage,
        authGeneration,
        authPrompt,
        openAuthPrompt,
        closeAuthPrompt,
        refreshAfterLogin,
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
