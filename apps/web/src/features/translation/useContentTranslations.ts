import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError, apiRequest } from "@/api/client";
import { useTranslationPage } from "./useTranslationPage";
import type { ContentTranslationDto, ContentTranslationVariantValue } from "@/api/contracts";
import { fetchContentTranslationsBatch } from "@/api/queries";
import { useAuthSession } from "@/app/AuthSessionProvider";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STORAGE_KEY = "siftline-lang-mode:v1";
const SYNC_EVENT = "siftline:lang-mode-change";

type TranslationDisplayMode = "zh" | "original";

export function isRealContentUuid(id: string | null | undefined): id is string {
  return typeof id === "string" && UUID_RE.test(id);
}

function readStoredMode(): TranslationDisplayMode {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "original" ? "original" : "zh";
  } catch {
    return "zh";
  }
}

/**
 * Global synced preference for showing Chinese translations vs original text across all workspaces.
 */
export function useTranslationPreference() {
  const [mode, setModeState] = useState<TranslationDisplayMode>(readStoredMode);

  useEffect(() => {
    const onSync = () => setModeState(readStoredMode());
    window.addEventListener(SYNC_EVENT, onSync);
    window.addEventListener("storage", onSync);
    return () => {
      window.removeEventListener(SYNC_EVENT, onSync);
      window.removeEventListener("storage", onSync);
    };
  }, []);

  const setMode = useCallback((next: TranslationDisplayMode) => {
    setModeState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore storage quota errors
    }
    window.dispatchEvent(new Event(SYNC_EVENT));
  }, []);

  const toggleMode = useCallback(() => {
    setMode(mode === "zh" ? "original" : "zh");
  }, [mode, setMode]);

  return {
    mode,
    preferChinese: mode === "zh",
    setMode,
    toggleMode,
  };
}

interface UseContentTranslationsOptions {
  ids: readonly string[];
  variant?: ContentTranslationVariantValue;
  enabled?: boolean;
  initialMap?: Readonly<Record<string, ContentTranslationDto | null | undefined>>;
}

/** Bounded cache reads, browser-only submissions and accepted-work polling for the visible list. */
export function useContentTranslations({
  ids, variant = "card", enabled = true, initialMap,
}: UseContentTranslationsOptions) {
  const { authGeneration } = useAuthSession();
  const idsKey = [...new Set(ids.filter(isRealContentUuid))].join(",");
  const read = useCallback(async (signal: AbortSignal) => {
    const ids = idsKey ? idsKey.split(",") : [];
    const items: ContentTranslationDto[] = [];
    const chunkSize = 4;
    for (let i = 0; i < ids.length; i += chunkSize) {
      const page = await fetchContentTranslationsBatch(ids.slice(i, i + chunkSize), variant, authGeneration, signal);
      items.push(...page.items);
    }
    return { items, fragments: items.flatMap(item => item.fragments) };
  }, [idsKey, variant, authGeneration]);
  const submit = useCallback(async (fragments: import("@/api/contracts").TranslationFragmentDto[],
    page: { items: ContentTranslationDto[] }, signal: AbortSignal) => {
    const selected = new Set(fragments.map(f => f.id));
    const items = page.items.flatMap(item => {
      const fragmentIds = item.fragments.filter(f => selected.has(f.id)).map(f => f.id);
      return fragmentIds.length ? [{ contentId: item.contentId, variant, sourceVersion: item.sourceVersion, fragmentIds }] : [];
    });
    return apiRequest("/content/translations", { method: "POST", body: { items }, authGeneration, signal });
  }, [variant, authGeneration]);
  const query = useTranslationPage({
    queryKey: ["content", "translations-batch", variant, idsKey, authGeneration],
    read, submit, enabled: enabled && Boolean(idsKey),
  });
  const map = useMemo(() => {
    const merged: Record<string, ContentTranslationDto> = {};
    if (initialMap && !query.isError) for (const [id, tr] of Object.entries(initialMap)) if (tr) merged[id] = tr;
    for (const item of query.data?.items ?? []) merged[item.contentId] = item;
    return merged;
  }, [initialMap, query.data, query.isError]);
  const values = Object.values(map);
  return {
    map, isLoading: query.isLoading, isFetching: query.isFetching,
    hasPending: values.some(tr => tr.status === "pending"),
    hasDeferred: values.some(tr => tr.status === "deferred"),
    isSubmitting: query.isSubmitting,
    errorMessage: query.submissionError ?? (query.isError ? "译文读取失败，请重试。原文仍可阅读。" :
      values.some(tr => tr.fragments.some(f => f.reason === "disabled")) ? "翻译服务未启用，保留原文。" :
      values.some(tr => tr.fragments.some(f => f.reason === "unsupported_language")) ? "当前语言暂不支持翻译，保留原文。" :
      values.some(tr => tr.fragments.some(f => f.status === "unavailable")) ? "翻译执行失败，保留原文。" : null),
    retry: query.retry,
    hasInvalidSource: query.error instanceof ApiError && [404, 409, 410].includes(query.error.status),
    hasUnavailable: values.length > 0 && values.every(tr => tr.status === "unavailable"),
    canRetry: values.some(tr => tr.fragments.some(f => f.status === "unavailable" && f.retryable)),
    readyCount: values.filter(tr => tr.status === "ready").length,
  };
}
