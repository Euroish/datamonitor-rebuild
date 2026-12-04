import type { Pool } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import { contentVisibility } from "../collection/index";
import {
  ensureTranslationsForItems,
  submitContentTranslations,
  type ContentTranslationRuntime,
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
  translator: ContentTranslationRuntime,
  options: { topWindow?: number; maxItems?: number; signal?: AbortSignal } = {},
): Promise<{ scanned: number; translated: number }> {
  if (!translator.enabled) return { scanned: 0, translated: 0 };
  const topWindow = Math.max(10, Math.min(100, options.topWindow ?? 60));
  const maxItems = Math.max(1, Math.min(6, options.maxItems ?? 4));

  const guest: Actor = { sessionId: "00000000-0000-0000-0000-000000000000", userId: "00000000-0000-0000-0000-000000000000",
    email: "", role: "viewer", planTier: "free", clientKind: "browser", scopes: ["read"], allowedSourceIds: null };
  const values: unknown[] = [];
  const visible = contentVisibility(guest, { publicOnly: true }).contains(value => `$${values.push(value)}`, "c.id");
  values.push(topWindow);
  const { rows } = await pool.query<{
    id: string; title: string | null; body_text: string | null; clean_excerpt: string | null; language: string | null;
  }>(
    `WITH recent_top AS MATERIALIZED (
       SELECT DISTINCT ON (c.id)
         c.id,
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
         AND ${visible}
       ORDER BY c.id, c.first_seen_at DESC
     )
     , picked AS MATERIALIZED (
       SELECT id FROM recent_top ORDER BY rank_score DESC, sort_time DESC, id LIMIT $${values.length}
     ) SELECT c.id,c.title,c.body_text,c.clean_excerpt,c.language FROM picked JOIN content c ON c.id=picked.id`,
    values,
  );

  if (!rows.length) return { scanned: 0, translated: 0 };

  const candidates = rows.map((r) => ({
    id: r.id,
    title: r.title,
    text: r.body_text ?? r.clean_excerpt,
    language: r.language,
  }));

  const { translations } = await ensureTranslationsForItems(pool, translator, candidates, { variant: "card" });
  const items = [...translations.values()].slice(0, maxItems).flatMap(dto => {
    const ids = dto.fragments.filter(f => f.status === "deferred").map(f => f.id);
    return ids.length ? [{ contentId: dto.contentId, variant: "card" as const, sourceVersion: dto.sourceVersion, fragmentIds: ids }] : [];
  });
  if (items.length) await submitContentTranslations(pool, translator, guest, items,
    actor => contentVisibility(actor, { publicOnly: true }), options.signal, true);
  return { scanned: rows.length, translated: items.length };
}

export function startFeedTranslationPrewarmer(
  pool: Pool,
  translator: ContentTranslationRuntime,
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
