import { useCallback, useMemo } from "react";
import { apiRequest } from "@/api/client";
import type { ResearchTranslationsDto, TranslationFragmentDto } from "@/api/contracts";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { useTranslationPage } from "./useTranslationPage";

export function useResearchTranslations({ target, fingerprint, kind, section = "summary", bucket, offset = 0, evidenceLimit = 40, enabled }: {
  target: string | null; fingerprint: string; kind: "discovery" | "mention_matrix";
  section?: "summary" | "evidence" | "terms"; bucket?: number; offset?: number; evidenceLimit?: number; enabled: boolean;
}) {
  const { authGeneration } = useAuthSession();
  const params = new URLSearchParams({ fingerprint, kind, section, offset: String(offset), evidenceLimit: String(evidenceLimit), limit: "40" });
  if (bucket !== undefined) params.set("bucket", String(bucket));
  const queryString = params.toString();
  const read = useCallback(async (signal: AbortSignal) =>
    (await apiRequest<ResearchTranslationsDto>(`${target}/translations?${queryString}`, { authGeneration, signal })).data,
  [target, queryString, authGeneration]);
  const submit = useCallback((fragments: TranslationFragmentDto[], page: ResearchTranslationsDto, signal: AbortSignal) =>
    apiRequest(`${target}/translations`, { method: "POST", authGeneration, signal, body: {
      generation: page.generation, fingerprint: page.fingerprint, kind, section, bucket, offset, evidenceLimit,
      fragmentIds: fragments.map(f => f.id),
    } }), [target, authGeneration, kind, section, bucket, offset, evidenceLimit]);
  const query = useTranslationPage({ queryKey: ["research", "translations", target, queryString, authGeneration],
    read, submit, enabled: enabled && Boolean(target) });
  const { glosses, quotes } = useMemo(() => {
    const glosses = new Map<string, string>();
    const groups = new Map<string, TranslationFragmentDto[]>();
    for (const f of query.data?.fragments ?? []) {
      if (f.queryTerm && f.status === "ready") glosses.set(f.queryTerm, f.translation!);
      const key = `${f.contentId}:${f.path ?? f.field}`;
      const group = groups.get(key) ?? [];
      group.push(f);
      groups.set(key, group);
    }
    const quotes = new Map<string, string>();
    for (const fragments of groups.values()) {
      if (!fragments.some(f => f.status === "ready") || fragments.some(f => !["ready", "not_needed"].includes(f.status))) continue;
      const first = fragments[0]!;
      quotes.set(`${first.contentId}:${first.projectionSha256}:${fragments.map(f => f.text).join("")}`,
        fragments.map(f => f.translation ?? f.text).join(""));
    }
    return { glosses, quotes };
  }, [query.data]);
  return { glosses, quotes, error: query.error, pending: query.data?.fragments.some(f => f.status === "pending" || f.status === "deferred") ?? false };
}
