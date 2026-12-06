import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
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
  const { isAuthenticated, authGeneration, openAuthPrompt } = useAuthSession();
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [retryEpoch, setRetryEpoch] = useState(0);
  const attempted = useRef(new Set<string>());
  const scope = JSON.stringify(queryKey);
  useEffect(() => {
    attempted.current.clear();
    setSubmissionError(null);
  }, [scope, enabled, authGeneration, retryEpoch]);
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
    const missing = data.fragments.filter(f => f.status === "deferred" ||
      (retryEpoch > 0 && f.status === "unavailable" && f.retryable)).slice(0, Math.max(0, 8 - pending));
    if (!missing.length) return;
    const fingerprint = scope + ":" + missing.map(f => f.id).join(",");
    if (attempted.current.has(fingerprint)) {
      setSubmissionError("译文尚未生成，请重试。原文仍可阅读。");
      return;
    }
    attempted.current.add(fingerprint);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();
    const deadlineTimer = setTimeout(() => {
      controller.abort();
      setIsSubmitting(false);
      setSubmissionError("译文提交超时，请重试。原文仍可阅读。");
    }, 30_000);
    let attempts = 0;
    setIsSubmitting(true);
    const send = async (page: T, fragments: TranslationFragmentDto[]) => {
      try {
        await submit(fragments, page, controller.signal);
        if (!controller.signal.aborted) {
          setSubmissionError(null);
          const result = await refetch();
          const ids = new Set(fragments.map(fragment => fragment.id));
          if (!controller.signal.aborted && result.data?.fragments.some(fragment => ids.has(fragment.id) && fragment.status === "deferred")) {
            setSubmissionError("译文尚未生成，请重试。原文仍可阅读。");
          }
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        const delay = error instanceof ApiError ? Math.max(error.retryAfterMs ?? 1000, 1000 * 2 ** attempts) : 0;
        if (error instanceof ApiError && [429, 503].includes(error.status) && attempts < 3 && Date.now() - started + delay < 30_000) {
          attempts++;
          timer = setTimeout(() => {
            // POST may have been accepted despite a transport failure. Read before retrying it.
            void read(controller.signal).then(current => {
              const ids = new Set(fragments.map(f => f.id));
              const stillMissing = current.fragments.filter(f => ids.has(f.id) && f.status === "deferred");
              if (!controller.signal.aborted) {
                if (stillMissing.length) void send(current, stillMissing);
                else { clearTimeout(deadlineTimer); setIsSubmitting(false); void refetch(); }
              }
            }).catch(() => {
              if (!controller.signal.aborted) { clearTimeout(deadlineTimer); setIsSubmitting(false); setSubmissionError("译文状态读取失败，请重试。原文仍可阅读。"); }
            });
          }, delay);
          return;
        }
        setSubmissionError(error instanceof ApiError && error.status === 401
          ? "登录已失效，请登录后重试。" : "译文提交失败，请重试。原文仍可阅读。");
        if (error instanceof ApiError && error.status === 401) openAuthPrompt("登录后生成译文");
        if (error instanceof ApiError && [404, 409, 410].includes(error.status)) await refetch();
        else if (!(error instanceof ApiError)) await refetch();
      }
      clearTimeout(deadlineTimer);
      if (!controller.signal.aborted) setIsSubmitting(false);
    };
    void send(data, missing);
    return () => { controller.abort(); clearTimeout(timer); clearTimeout(deadlineTimer); setIsSubmitting(false); };
  }, [data, enabled, visible, isAuthenticated, authGeneration, submit, read, refetch, scope, retryEpoch, openAuthPrompt]);
  const retry = () => {
    if (!isAuthenticated) { openAuthPrompt("登录后生成译文"); return; }
    setRetryEpoch(value => value + 1);
    void refetch();
  };
  return { ...query, data, submissionError, isSubmitting, retry };
}
