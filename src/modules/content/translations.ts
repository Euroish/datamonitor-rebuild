import type { Pool } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type {
  ContentTranslationDto,
  ContentTranslationVariantValue,
} from "../../../packages/contracts/src/content";
import type { TextTranslator } from "../../platform/text-translator";
import { fail } from "../../shared/errors";
import {
  extractKeySummary,
  TRANSLATION_PROMPT_VERSION,
  type ExtractedKeySummary,
} from "../../shared/text/summary-extract";
import { compileContentFilter, contentSelect, type ContentVisibilityResolver } from "./search";

export const DEFAULT_TRANSLATION_TARGET_LANG = "zh-CN";

export interface TranslatableContentInput {
  id: string;
  title: string | null;
  text: string | null;
  language?: string | null;
}

const inFlightTranslations = new Map<string, Promise<ContentTranslationDto>>();

function makeSingleflightKey(contentHash: string, targetLang: string, variant: ContentTranslationVariantValue): string {
  return `${contentHash}:${targetLang}:${variant}:${TRANSLATION_PROMPT_VERSION}`;
}

function buildNotNeeded(
  contentId: string,
  targetLang: string,
  variant: ContentTranslationVariantValue,
  sourceLang: string | null,
): ContentTranslationDto {
  return {
    contentId,
    targetLang,
    variant,
    status: "not_needed",
    sourceLang,
    provider: null,
    title: null,
    summary: null,
    keyPoints: [],
    translatedAt: null,
  };
}

function buildPendingOrUnavailable(
  contentId: string,
  targetLang: string,
  variant: ContentTranslationVariantValue,
  sourceLang: string | null,
  status: "pending" | "unavailable",
): ContentTranslationDto {
  return {
    contentId,
    targetLang,
    variant,
    status,
    sourceLang,
    provider: null,
    title: null,
    summary: null,
    keyPoints: [],
    translatedAt: null,
  };
}

function mapTranslationRow(
  contentId: string,
  row: import("pg").QueryResultRow,
): ContentTranslationDto {
  const keyPoints = Array.isArray(row.key_points_translated)
    ? row.key_points_translated.filter((x: unknown): x is string => typeof x === "string" && x.trim().length > 0)
    : [];
  const status = row.status === "ready" ? "ready" : row.status === "not_needed" ? "not_needed" : "unavailable";
  return {
    contentId,
    targetLang: row.target_lang,
    variant: row.variant,
    status,
    sourceLang: row.source_lang ?? null,
    provider: row.provider ?? null,
    title: row.title_translated ?? null,
    summary: row.summary_translated ?? null,
    keyPoints,
    translatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : null,
  };
}

export async function loadCachedTranslationsByContentIds(
  pool: Pool,
  contentIds: readonly string[],
  targetLang = DEFAULT_TRANSLATION_TARGET_LANG,
  variant: ContentTranslationVariantValue = "card",
): Promise<Map<string, ContentTranslationDto>> {
  const out = new Map<string, ContentTranslationDto>();
  if (!contentIds.length) return out;
  const { rows } = await pool.query(
    `SELECT content_id, target_lang, variant, source_lang, status, provider,
            title_translated, summary_translated, key_points_translated, updated_at
     FROM content_translation
     WHERE content_id = ANY($1::uuid[])
       AND target_lang = $2
       AND variant = $3
       AND prompt_version = $4
       AND status = 'ready'`,
    [contentIds, targetLang, variant, TRANSLATION_PROMPT_VERSION],
  );
  for (const row of rows) {
    if (row.content_id) out.set(row.content_id, mapTranslationRow(row.content_id, row));
  }
  return out;
}

async function computeAndPersistTranslation(
  pool: Pool,
  translator: TextTranslator,
  contentId: string,
  extracted: ExtractedKeySummary,
  targetLang: string,
  variant: ContentTranslationVariantValue,
  signal?: AbortSignal,
): Promise<ContentTranslationDto> {
  const key = makeSingleflightKey(extracted.contentHash, targetLang, variant);
  const existingPromise = inFlightTranslations.get(key);
  if (existingPromise) {
    const resolved = await existingPromise;
    return { ...resolved, contentId };
  }

  const job = (async (): Promise<ContentTranslationDto> => {
    const pieces: string[] = [];
    const hasTitle = Boolean(extracted.title);
    if (extracted.title) pieces.push(extracted.title);
    for (const sentence of extracted.sentences) pieces.push(sentence);

    if (!pieces.length) {
      return buildNotNeeded(contentId, targetLang, variant, extracted.detectedSourceLang);
    }

    try {
      const translated = await translator.translateTexts({
        texts: pieces,
        from: extracted.detectedSourceLang ?? "en",
        to: targetLang,
        signal,
      });

      const titleTranslated = hasTitle ? (translated[0]?.trim() || null) : null;
      const keyPointsTranslated = (hasTitle ? translated.slice(1) : translated)
        .map((s) => s.trim())
        .filter(Boolean);
      const summaryTranslated = keyPointsTranslated.length > 0 ? keyPointsTranslated.join(" ") : null;

      const { rows: [saved] } = await pool.query(
        `INSERT INTO content_translation(
           content_hash, target_lang, variant, prompt_version, content_id, source_lang,
           status, provider, title_translated, summary_translated, key_points_translated,
           source_key_points, error_reason, created_at, updated_at
         )
         VALUES ($1,$2,$3,$4,$5,$6,'ready',$7,$8,$9,$10::jsonb,$11::jsonb,NULL,NOW(),NOW())
         ON CONFLICT (content_hash, target_lang, variant, prompt_version) DO UPDATE
         SET content_id = COALESCE(content_translation.content_id, EXCLUDED.content_id),
             status = 'ready',
             provider = EXCLUDED.provider,
             title_translated = EXCLUDED.title_translated,
             summary_translated = EXCLUDED.summary_translated,
             key_points_translated = EXCLUDED.key_points_translated,
             source_key_points = EXCLUDED.source_key_points,
             error_reason = NULL,
             updated_at = NOW()
         RETURNING target_lang, variant, source_lang, status, provider,
                   title_translated, summary_translated, key_points_translated, updated_at`,
        [
          extracted.contentHash,
          targetLang,
          variant,
          TRANSLATION_PROMPT_VERSION,
          contentId,
          extracted.detectedSourceLang,
          translator.provider,
          titleTranslated,
          summaryTranslated,
          JSON.stringify(keyPointsTranslated),
          JSON.stringify(extracted.sentences),
        ],
      );
      return mapTranslationRow(contentId, saved);
    } catch {
      return buildPendingOrUnavailable(contentId, targetLang, variant, extracted.detectedSourceLang, "unavailable");
    }
  })();

  inFlightTranslations.set(key, job);
  try {
    return await job;
  } finally {
    inFlightTranslations.delete(key);
  }
}

export async function ensureTranslationsForItems(
  pool: Pool,
  translator: TextTranslator | undefined,
  items: readonly TranslatableContentInput[],
  options: {
    targetLang?: string;
    variant?: ContentTranslationVariantValue;
    maxInlineCount?: number;
    maxBackgroundCount?: number;
    maxWaitMs?: number;
    fillMissing?: boolean;
    signal?: AbortSignal;
  } = {},
): Promise<{ translations: Map<string, ContentTranslationDto>; pendingIds: string[] }> {
  const targetLang = options.targetLang ?? DEFAULT_TRANSLATION_TARGET_LANG;
  const variant = options.variant ?? "card";
  const fillMissing = options.fillMissing !== false;
  const maxInlineCount = Math.max(0, options.maxInlineCount ?? 6);
  const maxBackgroundCount = Math.max(0, options.maxBackgroundCount ?? 20);
  const translations = new Map<string, ContentTranslationDto>();
  const pendingIds: string[] = [];

  if (!items.length) return { translations, pendingIds };

  const extractedById = new Map<string, ExtractedKeySummary>();
  const hashesNeeded: string[] = [];

  for (const item of items) {
    const extracted = extractKeySummary({
      title: item.title,
      text: item.text,
      declaredLanguage: item.language,
      variant,
    });
    extractedById.set(item.id, extracted);
    if (!extracted.needsTranslation) {
      translations.set(item.id, buildNotNeeded(item.id, targetLang, variant, extracted.detectedSourceLang));
    } else {
      hashesNeeded.push(extracted.contentHash);
    }
  }

  // Batch lookup by content_hash so cross-posted / multi-user shared articles reuse cached translations.
  const cachedByHash = new Map<string, import("pg").QueryResultRow>();
  if (hashesNeeded.length > 0) {
    const uniqueHashes = [...new Set(hashesNeeded)];
    const { rows } = await pool.query(
      `SELECT content_hash, content_id, target_lang, variant, source_lang, status, provider,
              title_translated, summary_translated, key_points_translated, updated_at
       FROM content_translation
       WHERE content_hash = ANY($1::text[])
         AND target_lang = $2
         AND variant = $3
         AND prompt_version = $4
         AND status = 'ready'`,
      [uniqueHashes, targetLang, variant, TRANSLATION_PROMPT_VERSION],
    );
    for (const row of rows) cachedByHash.set(row.content_hash, row);
  }

  const misses: Array<{ item: TranslatableContentInput; extracted: ExtractedKeySummary }> = [];
  for (const item of items) {
    if (translations.has(item.id)) continue;
    const extracted = extractedById.get(item.id)!;
    const hit = cachedByHash.get(extracted.contentHash);
    if (hit) {
      translations.set(item.id, mapTranslationRow(item.id, hit));
    } else {
      misses.push({ item, extracted });
    }
  }

  if (!misses.length) return { translations, pendingIds };

  if (!translator?.enabled || !fillMissing) {
    const status = translator?.enabled ? "pending" : "unavailable";
    for (const { item, extracted } of misses) {
      translations.set(item.id, buildPendingOrUnavailable(item.id, targetLang, variant, extracted.detectedSourceLang, status));
      if (status === "pending") pendingIds.push(item.id);
    }
    return { translations, pendingIds };
  }

  const inlineSlice = misses.slice(0, maxInlineCount);
  const bgSlice = misses.slice(maxInlineCount, maxInlineCount + maxBackgroundCount);

  // Fire background fill for overflow misses without blocking the response.
  for (const { item, extracted } of bgSlice) {
    translations.set(item.id, buildPendingOrUnavailable(item.id, targetLang, variant, extracted.detectedSourceLang, "pending"));
    pendingIds.push(item.id);
    void computeAndPersistTranslation(pool, translator, item.id, extracted, targetLang, variant).catch(() => undefined);
  }
  for (const { item, extracted } of misses.slice(maxInlineCount + maxBackgroundCount)) {
    translations.set(item.id, buildPendingOrUnavailable(item.id, targetLang, variant, extracted.detectedSourceLang, "pending"));
    pendingIds.push(item.id);
  }

  if (!inlineSlice.length) return { translations, pendingIds };

  const inlineResults = new Map<string, ContentTranslationDto>();
  const inlinePromises = inlineSlice.map(({ item, extracted }) =>
    computeAndPersistTranslation(pool, translator, item.id, extracted, targetLang, variant, options.signal)
      .then((res) => {
        inlineResults.set(item.id, res);
      })
      .catch(() => {
        inlineResults.set(
          item.id,
          buildPendingOrUnavailable(item.id, targetLang, variant, extracted.detectedSourceLang, "unavailable"),
        );
      }),
  );

  if (options.maxWaitMs !== undefined && options.maxWaitMs > 0) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(inlinePromises),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, options.maxWaitMs);
        timer.unref?.();
      }),
    ]);
    if (timer) clearTimeout(timer);
  } else {
    await Promise.all(inlinePromises);
  }

  for (const { item, extracted } of inlineSlice) {
    const done = inlineResults.get(item.id);
    if (done) {
      translations.set(item.id, done);
    } else {
      translations.set(item.id, buildPendingOrUnavailable(item.id, targetLang, variant, extracted.detectedSourceLang, "pending"));
      pendingIds.push(item.id);
    }
  }

  return { translations, pendingIds };
}

async function loadVisibleTranslatableItems(
  pool: Pool,
  actor: Actor,
  ids: readonly string[],
  resolveContentVisibility?: ContentVisibilityResolver,
): Promise<TranslatableContentInput[]> {
  if (!ids.length) return [];
  const compiled = compileContentFilter(
    actor,
    {},
    undefined,
    {},
    false,
    resolveContentVisibility?.(actor),
  );
  compiled.values.push(ids);
  const { rows } = await pool.query<{
    id: string;
    title: string | null;
    body_text: string | null;
    clean_excerpt: string | null;
    language: string | null;
  }>(
    `${contentSelect(compiled.discovery, "", compiled.needsSearchDocument)} WHERE ${compiled.text} AND c.availability <> 'deleted' AND c.id = ANY($${compiled.values.length}::uuid[])`,
    compiled.values,
  );
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    text: r.body_text ?? r.clean_excerpt,
    language: r.language,
  }));
}

export async function translateVisibleContentById(
  pool: Pool,
  translator: TextTranslator | undefined,
  actor: Actor,
  contentId: string,
  options: { variant?: ContentTranslationVariantValue; targetLang?: string; signal?: AbortSignal } = {},
  resolveContentVisibility?: ContentVisibilityResolver,
): Promise<ContentTranslationDto> {
  const visible = await loadVisibleTranslatableItems(pool, actor, [contentId], resolveContentVisibility);
  if (!visible.length) fail(404, "Content not found");
  const variant = options.variant ?? "detail";
  const targetLang = options.targetLang ?? DEFAULT_TRANSLATION_TARGET_LANG;
  const { translations } = await ensureTranslationsForItems(pool, translator, visible, {
    targetLang,
    variant,
    maxInlineCount: 1,
    maxBackgroundCount: 0,
    fillMissing: true,
    signal: options.signal,
  });
  return translations.get(contentId)!;
}

export async function translateVisibleContentBatch(
  pool: Pool,
  translator: TextTranslator | undefined,
  actor: Actor,
  contentIds: readonly string[],
  options: {
    variant?: ContentTranslationVariantValue;
    targetLang?: string;
    fillMissing?: boolean;
    signal?: AbortSignal;
  } = {},
  resolveContentVisibility?: ContentVisibilityResolver,
): Promise<{ items: ContentTranslationDto[]; pendingIds: string[] }> {
  const visible = await loadVisibleTranslatableItems(pool, actor, contentIds, resolveContentVisibility);
  const variant = options.variant ?? "card";
  const targetLang = options.targetLang ?? DEFAULT_TRANSLATION_TARGET_LANG;
  const { translations, pendingIds } = await ensureTranslationsForItems(pool, translator, visible, {
    targetLang,
    variant,
    maxInlineCount: 12,
    maxBackgroundCount: 28,
    maxWaitMs: 1200,
    fillMissing: options.fillMissing !== false,
    signal: options.signal,
  });
  const items = visible
    .map((v) => translations.get(v.id))
    .filter((v): v is ContentTranslationDto => Boolean(v));
  return { items, pendingIds };
}
