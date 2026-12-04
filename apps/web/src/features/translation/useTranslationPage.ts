import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ApiError } from "@/api/client";
import type { TranslationFragmentDto } from "@/api/contracts";
import { useAuthSession } from "@/app/AuthSessionProvider";

/** Cache reads and explicit submissions have separate lifecycles. Only accepted work is polled. */
export function useTranslationPage<T extends { fragments: TranslationFragmentDto[] }>({
  queryKey, read, submit, enabled,
}: {
  queryKey: readonly unknown[];
  read: (signal: AbortSignal) => Promise<T>;
  submit: (fragments: TranslationFragmentDto[], page: T, signal: AbortSignal) => Promise<unknown>;
  enabled: boolean;
}) {
  const { isAuthenticated } = useAuthSession();
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => read(signal),
    enabled: enabled && visible,
    staleTime: 30_000,
    retry: false,
    refetchInterval: q => enabled && visible && !q.state.error && q.state.data?.fragments.some(f => f.status === "pending")
      ? Math.min(8000, 500 * 2 ** Math.min(4, q.state.dataUpdateCount)) : false,
  });
  const data = query.isError ? undefined : query.data;
  const refetch = query.refetch;
  useEffect(() => {
    if (!enabled || !visible || !isAuthenticated || !data) return;
    const pending = data.fragments.filter(f => f.status === "pending").length;
    const missing = data.fragments.filter(f => f.status === "deferred").slice(0, Math.max(0, 8 - pending));
    if (!missing.length) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = 1000;
    const send = async () => {
      try {
        await submit(missing, data, controller.signal);
        if (!controller.signal.aborted) { setSubmissionError(null); await refetch(); }
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && [429, 503].includes(error.status)) {
          timer = setTimeout(send, Math.max(error.retryAfterMs ?? 1000, delay));
          delay = Math.min(8000, delay * 2);
        } else {
          setSubmissionError("译文暂不可用，原文仍可阅读。");
          if (error instanceof ApiError && [404, 409, 410].includes(error.status)) await refetch();
        }
      }
    };
    void send();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [data, enabled, visible, isAuthenticated, submit, refetch]);
  return { ...query, data, submissionError };
}
