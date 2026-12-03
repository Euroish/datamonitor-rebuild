import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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

/**
 * Universal batched translation hook backed by GET /v1/content/translations.
 * Works seamlessly across Reading stream, Thread comments, Open Topics, Monitor posts,
 * R6 evidence, and Command Palette hits.
 * - Filters out non-UUID demo fixtures automatically.
 * - Skips IDs already resolved in `initialMap`.
 * - Bounded polling (max 3 rounds, paused when tab is hidden) only when backend reports `pendingIds`.
 */
export function useContentTranslations({
  ids,
  variant = "card",
  enabled = true,
  initialMap,
}: UseContentTranslationsOptions) {
  const { authGeneration } = useAuthSession();
  const pollCountRef = useRef(0);

  const targetIds = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      if (!isRealContentUuid(id) || seen.has(id)) continue;
      seen.add(id);
      const existing = initialMap?.[id];
      if (
        existing &&
        (existing.status === "ready" ||
          existing.status === "not_needed" ||
          existing.status === "unavailable")
      ) {
        continue;
      }
      out.push(id);
      if (out.length >= 30) break;
    }
    return out;
  }, [ids, initialMap]);

  const idsKey = targetIds.join(",");

  useEffect(() => {
    pollCountRef.current = 0;
  }, [idsKey, variant, authGeneration]);

  const query = useQuery({
    queryKey: ["content", "translations-batch", variant, idsKey, authGeneration] as const,
    queryFn: async ({ signal }) => {
      return fetchContentTranslationsBatch(targetIds, variant, true, authGeneration, signal);
    },
    enabled: enabled && targetIds.length > 0,
    staleTime: 5 * 60_000,
    retry: false,
    refetchInterval: (q) => {
      const pending = q.state.data?.pendingIds ?? [];
      if (pending.length === 0) return false;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return false;
      if (pollCountRef.current >= 3) return false;
      pollCountRef.current += 1;
      return 2500;
    },
  });

  const map = useMemo(() => {
    const merged: Record<string, ContentTranslationDto> = {};
    if (initialMap) {
      for (const [id, tr] of Object.entries(initialMap)) {
        if (tr) merged[id] = tr;
      }
    }
    for (const item of query.data?.items ?? []) {
      merged[item.contentId] = item;
    }
    return merged;
  }, [initialMap, query.data]);

  const stats = useMemo(() => {
    let readyCount = 0;
    let pendingCount = 0;
    let unavailableCount = 0;
    for (const tr of Object.values(map)) {
      if (tr.status === "ready") readyCount += 1;
      else if (tr.status === "pending") pendingCount += 1;
      else if (tr.status === "unavailable") unavailableCount += 1;
    }
    return { readyCount, pendingCount, unavailableCount };
  }, [map]);

  return {
    map,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    hasPending: stats.pendingCount > 0 || (query.data?.pendingIds.length ?? 0) > 0,
    hasUnavailable: stats.unavailableCount > 0 && stats.readyCount === 0,
    readyCount: stats.readyCount,
  };
}
