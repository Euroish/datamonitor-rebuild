import type { Pool, PoolClient } from "pg";
import type { Static } from "@sinclair/typebox";
import type { Actor } from "../../../packages/contracts/src/access";
import type { ContentTranslationDto, ContentTranslationVariantValue, TranslationFragmentDto, SubmitContentTranslations } from "../../../packages/contracts/src/content";
import { fail } from "../../shared/errors";
import { transaction } from "../../storage/db";
import type { ContentVisibilityResolver } from "./search";
import type { ContentTranslationRuntime } from "./translation-runtime";

export const DEFAULT_TRANSLATION_TARGET_LANG = "zh-CN";
type Selection = Static<typeof SubmitContentTranslations>["items"];

export { contentTranslationFragments, loadVisibleTranslatableItems, loadTranslationSelection } from './translation-selection';
import { contentTranslationFragments, loadVisibleTranslatableItems, loadTranslationSelection, type TranslatableContentInput } from './translation-selection';
export type { TranslatableContentInput } from './translation-selection';
function dto(item: TranslatableContentInput, variant: ContentTranslationVariantValue, sourceVersion: string,
  fragments: TranslationFragmentDto[], nextCursor: string | null): ContentTranslationDto {
  const needed = fragments.filter(f => f.status !== "not_needed");
  const status = !fragments.length && nextCursor ? "deferred" : !needed.length ? "not_needed" : needed.every(f => f.status === "ready") ? "ready"
    : needed.some(f => f.status === 'ready') ? 'partial' : needed.some(f => f.status === "pending") ? "pending" : needed.some(f => f.status === "deferred") ? "deferred" : "unavailable";
  const points = fragments.filter(f => f.field !== "title" && f.status === "ready").map(f => f.translation!);
  return { contentId: item.id, targetLang: DEFAULT_TRANSLATION_TARGET_LANG, variant, status,
    sourceLang: fragments[0]?.sourceLang ?? null, provider: fragments.find(f=>f.provider)?.provider ?? null,
    title: fragments.find(f => f.field === "title" && f.status === "ready")?.translation ?? null,
    summary: points.length ? points.join(" ") : null, keyPoints: points, translatedAt: fragments.filter(f=>f.translatedAt).map(f=>f.translatedAt!).sort().at(-1) ?? null,
    sourceVersion, fragments, nextCursor };
}

/** Read-only: all callers supply currently authorized canonical projections. */
export async function ensureTranslationsForItems(
  db: Pool | PoolClient, runtime: ContentTranslationRuntime | undefined, items: readonly TranslatableContentInput[],
  options: { variant?: ContentTranslationVariantValue; targetLang?: string; cursor?: string; limit?: number } = {},
): Promise<{ translations: Map<string, ContentTranslationDto>; pendingIds: string[] }> {
  const variant = options.variant ?? "card";
  const translations = new Map<string, ContentTranslationDto>();
  const pendingIds: string[] = [];
  let remaining = options.limit ?? 40;
  for (const [index, item] of items.entries()) {
    const prepared = contentTranslationFragments(item, variant);
    let offset = 0;
    if (options.cursor) {
      const [version, rawOffset] = options.cursor.split(":");
      offset = Number(rawOffset);
      if (version !== prepared.sourceVersion) fail(409, "Content changed during translation pagination");
      if (!/^\d+$/.test(rawOffset ?? "") || !Number.isSafeInteger(offset) || offset > prepared.fragments.length) fail(422, "Invalid translation cursor");
    }
    const budget = Math.floor(remaining / (items.length - index));
    const fragments = prepared.fragments.slice(offset, offset + budget);
    remaining -= fragments.length;
    const next = offset + fragments.length < prepared.fragments.length ? `${prepared.sourceVersion}:${offset + fragments.length}` : null;
    translations.set(item.id, dto(item, variant, prepared.sourceVersion, fragments, next));
  }
  const fragments = [...translations.values()].flatMap(t => t.fragments);
  if (runtime) await runtime.read(db, fragments);
  else for (const f of fragments) if (f.status === "deferred") {
    f.status = "unavailable"; f.reason = "disabled"; f.retryable = false;
  }
  for (const item of items) {
    const current = translations.get(item.id)!;
    const updated = dto(item, variant, current.sourceVersion, current.fragments, current.nextCursor);
    translations.set(item.id, updated);
    if (updated.status === "pending") pendingIds.push(item.id);
  }
  return { translations, pendingIds };
}


export async function translateVisibleContentById(
  pool: Pool, runtime: ContentTranslationRuntime | undefined, actor: Actor, contentId: string,
  options: { variant?: ContentTranslationVariantValue; targetLang?: string; cursor?: string; limit?: number } = {},
  resolveVisibility?: ContentVisibilityResolver,
): Promise<ContentTranslationDto> {
  const visible = await loadVisibleTranslatableItems(pool, actor, [contentId], resolveVisibility);
  if (!visible.length) fail(404, "Content not found");
  const { translations } = await ensureTranslationsForItems(pool, runtime, visible, { ...options, variant: options.variant ?? "detail" });
  return translations.get(contentId)!;
}

export async function translateVisibleContentBatch(
  pool: Pool, runtime: ContentTranslationRuntime | undefined, actor: Actor, ids: readonly string[],
  options: { variant?: ContentTranslationVariantValue; targetLang?: string } = {}, resolveVisibility?: ContentVisibilityResolver,
) {
  const visible = await loadVisibleTranslatableItems(pool, actor, ids, resolveVisibility);
  if (visible.length !== ids.length) fail(404, "Content not found");
  const { translations, pendingIds } = await ensureTranslationsForItems(pool, runtime, visible, options);
  return { items: [...translations.values()], pendingIds };
}


export async function submitContentTranslations(
  pool: Pool, runtime: ContentTranslationRuntime, actor: Actor, selections: Selection,
  resolveVisibility?: ContentVisibilityResolver, signal?: AbortSignal, background=false,
) {
  if(selections.reduce((n,s)=>n+s.fragmentIds.length,0)>40)fail(422,'Translation batch exceeds fragment limits');
  return transaction(pool,async db=>{
    const current=background?actor:await runtime.refreshActor(db,actor);
    const fragments=await loadTranslationSelection(db,current,selections,resolveVisibility);
    await runtime.read(db,fragments);
    return runtime.enqueue(db,current,{kind:'content',value:selections},fragments,background);
  },signal);
}
