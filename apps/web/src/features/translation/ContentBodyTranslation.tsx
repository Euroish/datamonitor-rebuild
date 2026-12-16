import { useCallback, useState } from "react";
import { apiRequest } from "@/api/client";
import type { ContentTranslationDto, TranslationFragmentDto } from "@/api/contracts";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Button } from "@/ui/Button";
import { useTranslationPage } from "./useTranslationPage";

/** Full text is a paged reading view, not an extractive summary. */
export function ContentBodyTranslation({ contentId, enabled, initialCursor = null }: {
  contentId: string; enabled: boolean; initialCursor?: string | null;
}) {
  const { authGeneration, isAuthenticated, openAuthPrompt } = useAuthSession();
  const [original, setOriginal] = useState<Record<string,boolean>>({});
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState<string | null>(initialCursor);
  const read = useCallback(async (signal: AbortSignal) => {
    const params = new URLSearchParams({ variant: "body", limit: "8" });
    if (cursor) params.set("cursor", cursor);
    return (await apiRequest<ContentTranslationDto>(`/content/${contentId}/translation?${params}`, { signal, authGeneration })).data;
  }, [contentId, cursor, authGeneration]);
  const submit = useCallback((fragments: TranslationFragmentDto[], page: ContentTranslationDto, signal: AbortSignal) =>
    apiRequest("/content/translations", { method: "POST", authGeneration, signal, body: { items: [{ contentId,
      variant: "body", sourceVersion: page.sourceVersion, fragmentIds: fragments.map(f => f.id) }] } }), [contentId, authGeneration]);
  const query = useTranslationPage({ queryKey: ["content", "body-translations", contentId, cursor, authGeneration],
    read, submit, enabled: enabled && open });
  return <section className="space-y-3">
    <Button variant="ghost" size="sm" onClick={() => setOpen(v => !v)} aria-expanded={open}>
      {open ? "收起中文正文" : initialCursor ? "继续翻译正文" : "中文正文（分段）"}
    </Button>
    {open && enabled ? <div className="space-y-4 text-[14px] leading-relaxed">
      <p className="text-[12px] text-[var(--color-ink-muted)]" role="status">
        {query.isError || query.submissionError ? "译文读取失败，原文仍可阅读。" : query.isLoading ? "正在读取译文…" :
          query.data?.fragments.some(f => f.status === "pending") ? "正在翻译当前分段…" : query.data?.fragments.some(f => f.status === "deferred") && isAuthenticated ? "等待提交当前分段…" : !isAuthenticated ? "已有译文可读；登录后可提交缺失分段。" : "按已存原文逐段翻译，不做要点抽取。"}
      </p>
      {query.data?.fragments.map(f => <div key={f.id} className="space-y-1 whitespace-pre-wrap break-words">
        {f.status === "ready" && !original[f.id] ? <p lang="zh-CN">{f.translation}</p> : <p>{f.text}</p>}
        {f.status === "ready" && <Button size="sm" variant="ghost" aria-pressed={!!original[f.id]} onClick={()=>setOriginal(v=>({...v,[f.id]:!v[f.id]}))}>{original[f.id] ? "查看译文" : "对照原文"}</Button>}
        {f.status === "unavailable" ? <span className="text-[12px] text-[var(--color-ink-muted)]">当前分段未译，保留原文。</span> : null}
      </div>)}
      {!isAuthenticated ? <Button variant="ghost" size="sm" onClick={() => openAuthPrompt("登录后生成译文")}>登录后生成译文</Button> : null}
      {query.submissionError || query.isError || query.data?.fragments.some(f => f.status === "unavailable" && f.retryable) ? <Button variant="ghost" size="sm" disabled={query.isSubmitting} onClick={query.retry}>重试当前分段</Button> : null}
      {query.data?.nextCursor ? <Button variant="ghost" size="sm" onClick={() => setCursor(query.data!.nextCursor)}>
        阅读下一组分段
      </Button> : null}
    </div> : null}
  </section>;
}
