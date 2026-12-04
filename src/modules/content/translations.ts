import type { Pool, PoolClient } from "pg";
import type { Static } from "@sinclair/typebox";
import type { Actor } from "../../../packages/contracts/src/access";
import type { ContentTranslationDto, ContentTranslationVariantValue, TranslationFragmentDto, SubmitContentTranslations } from "../../../packages/contracts/src/content";
import { fail } from "../../shared/errors";
import { extractKeySummary } from "../../shared/text/summary-extract";
import { sha256, translationSegments } from "../../shared/text/translation-segments";
import { transaction } from "../../storage/db";
import { compileContentFilter, contentSelect, type ContentVisibilityResolver } from "./search";
import type { ContentTranslationRuntime } from "./translation-runtime";

export const DEFAULT_TRANSLATION_TARGET_LANG = "zh-CN";
export interface TranslatableContentInput {
  id: string; title: string | null; text: string | null; language?: string | null;
}
type Selection = Static<typeof SubmitContentTranslations>["items"];

export function contentTranslationFragments(item: TranslatableContentInput, variant: ContentTranslationVariantValue): {
  sourceVersion: string; fragments: TranslationFragmentDto[];
} {
  const sourceVersion = sha256(JSON.stringify([item.title, item.text, item.language ?? null]));
  const segment = (field: string, text: string) => translationSegments({ contentId: item.id, field, text, sourceVersion, language: item.language });
  if (variant === "body") return { sourceVersion, fragments: segment("body_text", item.text ?? "") };
  const summary = extractKeySummary({ title: item.title, text: item.text, declaredLanguage: item.language, variant });
  return { sourceVersion, fragments: [
    ...segment("title", summary.title ?? ""),
    ...summary.sentences.flatMap((text, index) => segment(`${variant}.${index}`, text)),
  ] };
}

function dto(item: TranslatableContentInput, variant: ContentTranslationVariantValue, sourceVersion: string,
  fragments: TranslationFragmentDto[], nextCursor: string | null): ContentTranslationDto {
  const needed = fragments.filter(f => f.status !== "not_needed");
  const status = !fragments.length && nextCursor ? "deferred" : !needed.length ? "not_needed" : needed.every(f => f.status === "ready") ? "ready"
    : needed.some(f => f.status === "pending") ? "pending" : needed.some(f => f.status === "deferred") ? "deferred" : "unavailable";
  const points = fragments.filter(f => f.field !== "title" && f.status === "ready").map(f => f.translation!);
  return { contentId: item.id, targetLang: DEFAULT_TRANSLATION_TARGET_LANG, variant, status,
    sourceLang: fragments[0]?.sourceLang ?? null, provider: null,
    title: fragments.find(f => f.field === "title" && f.status === "ready")?.translation ?? null,
    summary: points.length ? points.join(" ") : null, keyPoints: points, translatedAt: null,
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

export async function loadVisibleTranslatableItems(
  db: Pool | PoolClient, actor: Actor, ids: readonly string[], resolveVisibility?: ContentVisibilityResolver,
): Promise<TranslatableContentInput[]> {
  if (!ids.length) return [];
  const compiled = compileContentFilter(actor, {}, undefined, {}, false, resolveVisibility?.(actor));
  compiled.values.push(ids);
  const { rows } = await db.query(`${contentSelect(compiled.discovery, "", compiled.needsSearchDocument)}
    WHERE ${compiled.text} AND c.availability <> 'deleted' AND c.id=ANY($${compiled.values.length}::uuid[])`, compiled.values);
  const byId = new Map(rows.map(r => [r.id, { id: r.id, title: r.title, text: r.body_text ?? r.clean_excerpt, language: r.language }]));
  return ids.flatMap(id => byId.has(id) ? [byId.get(id)!] : []);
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
  resolveVisibility?: ContentVisibilityResolver, signal?: AbortSignal, background = false,
) {
  if (selections.reduce((n, s) => n + s.fragmentIds.length, 0) > 40) fail(422, "Translation batch exceeds fragment limits");
  const load = async (db: PoolClient, current: Actor) => {
    const ids = [...new Set(selections.map(s => s.contentId))];
    const items = await loadVisibleTranslatableItems(db, current, ids, resolveVisibility);
    if (items.length !== ids.length) fail(404, "Content not found");
    const fragments: TranslationFragmentDto[] = [];
    for (const selection of selections) {
      const prepared = contentTranslationFragments(items.find(i => i.id === selection.contentId)!, selection.variant);
      if (prepared.sourceVersion !== selection.sourceVersion) fail(409, "Content version changed");
      for (const id of selection.fragmentIds) {
        const fragment = prepared.fragments.find(f => f.id === id);
        if (!fragment) fail(409, "Translation fragment changed");
        fragments.push(fragment);
      }
    }
    if (fragments.length > 40 || fragments.reduce((n, f) => n + Buffer.byteLength(f.text), 0) > 64 * 1024) fail(422, "Translation batch exceeds limits");
    return fragments;
  };
  const fragments = await runtime.prepare(() => transaction(pool, async db => {
    const current = background ? actor : await runtime.refreshActor(db, actor);
    const prepared = await load(db, current);
    await runtime.read(db, prepared);
    return prepared;
  }, signal));
  if (signal?.aborted) fail(499, "Translation preparation cancelled");
  const missing = fragments.filter(f => f.status === "deferred" || f.status === "pending" || (f.status === "unavailable" && f.retryable));
  if (missing.length && runtime.enabled) runtime.submit({
    user: background ? null : actor.userId, work: missing.map(f => ({ key: runtime.key(f), text: f.text })),
    validate: signal => runtime.prepare(() => transaction(pool, async db => { await load(db, background ? actor : await runtime.refreshActor(db, actor)); }, signal)),
    publish: (results, signal) => runtime.prepare(() => transaction(pool, async db => {
      const current = await load(db, background ? actor : await runtime.refreshActor(db, actor));
      await runtime.persist(db, current, results, signal);
    }, signal)),
  });
  for (const f of missing) { f.status = "pending"; delete f.reason; f.retryAfterMs = 500; }
  return { accepted: missing.length > 0, fragments };
}
