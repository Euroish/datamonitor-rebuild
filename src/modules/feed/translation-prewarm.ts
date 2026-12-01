import type { Pool } from "pg";
import type { TextTranslator } from "../../platform/text-translator";
import { TRANSLATION_PROMPT_VERSION } from "../../shared/text/summary-extract";
import {
  DEFAULT_TRANSLATION_TARGET_LANG,
  ensureTranslationsForItems,
  type TranslatableContentInput,
} from "../content/index";

export interface TranslationPrewarmer {
  wake(): void;
  stop(): Promise<void>;
}

/**
 * Translates up to `maxItems` uncached English items from the top-60 recent public feed window.
 * Keeps homepage feed cards warm without translating the entire ingested corpus.
 */
export async function prewarmTopFeedTranslations(
  pool: Pool,
  translator: TextTranslator,
  options: { topWindow?: number; maxItems?: number; signal?: AbortSignal } = {},
): Promise<{ scanned: number; translated: number }> {
  if (!translator.enabled) return { scanned: 0, translated: 0 };
  const topWindow = Math.max(10, Math.min(100, options.topWindow ?? 60));
  const maxItems = Math.max(1, Math.min(25, options.maxItems ?? 12));

  const { rows } = await pool.query<{
    id: string;
    title: string | null;
    body_text: string | null;
    clean_excerpt: string | null;
    language: string | null;
  }>(
    `WITH recent_top AS (
       SELECT DISTINCT ON (c.id)
         c.id, c.title, LEFT(c.body_text, 4000) AS body_text, c.clean_excerpt, c.language,
         (c.engagement_score + c.velocity_score) AS rank_score,
         COALESCE(c.created_at_source, c.first_seen_at) AS sort_time
       FROM content c
       JOIN content_discovery d ON d.content_id = c.id
       JOIN collection_source cs ON cs.id = d.collection_source_id
       WHERE cs.state = 'active'
         AND cs.feed_lane IN ('discussion', 'news', 'release')
         AND c.availability <> 'deleted'
         AND COALESCE(c.created_at_source, c.first_seen_at) >= NOW() - INTERVAL '72 hours'
         AND COALESCE(LOWER(c.language), '') NOT LIKE 'zh%'
         AND NOT EXISTS (
           SELECT 1 FROM content_translation ct
           WHERE ct.content_id = c.id
             AND ct.target_lang = $1
             AND ct.variant = 'card'
             AND ct.prompt_version = $2
             AND ct.status = 'ready'
         )
       ORDER BY c.id, c.first_seen_at DESC
     )
     SELECT id, title, body_text, clean_excerpt, language
     FROM recent_top
     ORDER BY rank_score DESC, sort_time DESC, id
     LIMIT $3`,
    [DEFAULT_TRANSLATION_TARGET_LANG, TRANSLATION_PROMPT_VERSION, topWindow],
  );

  if (!rows.length) return { scanned: 0, translated: 0 };

  const candidates: TranslatableContentInput[] = rows.map((r) => ({
    id: r.id,
    title: r.title,
    text: r.body_text ?? r.clean_excerpt,
    language: r.language,
  }));

  const { translations } = await ensureTranslationsForItems(pool, translator, candidates, {
    targetLang: DEFAULT_TRANSLATION_TARGET_LANG,
    variant: "card",
    maxInlineCount: maxItems,
    maxBackgroundCount: 0,
    fillMissing: true,
    signal: options.signal,
  });

  let translated = 0;
  for (const dto of translations.values()) {
    if (dto.status === "ready") translated++;
  }
  return { scanned: rows.length, translated };
}

export function startFeedTranslationPrewarmer(
  pool: Pool,
  translator: TextTranslator,
  onError: (error: unknown) => void,
  options: { intervalMs?: number } = {},
): TranslationPrewarmer {
  if (!translator.enabled) {
    return { wake() {}, async stop() {} };
  }

  const intervalMs = Math.max(15_000, options.intervalMs ?? 120_000);
  const controller = new AbortController();
  let stopped = false;
  let running: Promise<void> | null = null;
  let wakeTimer: ReturnType<typeof setTimeout> | null = null;

  const trigger = () => {
    if (stopped || running) return;
    running = prewarmTopFeedTranslations(pool, translator, { signal: controller.signal })
      .then(() => undefined)
      .catch((error) => {
        if (!stopped) onError(error);
      })
      .finally(() => {
        running = null;
      });
  };

  const timer = setInterval(trigger, intervalMs);
  timer.unref?.();

  // Gentle initial warm-up 5s after startup so API readiness isn't delayed.
  const startupTimer = setTimeout(trigger, 5_000);
  startupTimer.unref?.();

  return {
    wake() {
      if (stopped || wakeTimer) return;
      wakeTimer = setTimeout(() => {
        wakeTimer = null;
        trigger();
      }, 2_000);
      wakeTimer.unref?.();
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      clearTimeout(startupTimer);
      if (wakeTimer) {
        clearTimeout(wakeTimer);
        wakeTimer = null;
      }
      controller.abort();
      if (running) await running;
    },
  };
}
