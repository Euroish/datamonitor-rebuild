import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { TranslationFragmentDto } from "../../../packages/contracts/src/content";
import type { TextTranslator } from "../../platform/text-translator";
import { createTranslationQueue, type TranslationOutcome } from "../../platform/translation-queue";
import { fail } from "../../shared/errors";
import { SEGMENT_VERSION, sha256 } from "../../shared/text/translation-segments";

export function createContentTranslationRuntime(translator: TextTranslator,
  refreshActor: (db: PoolClient, actor: Actor) => Promise<Actor>,
  modelVersion = process.env.MTRAN_MODEL_VERSION ?? "bergamot-v1") {
  const queue = createTranslationQueue(translator);
  const version = `${SEGMENT_VERSION}:${modelVersion}`;
  const failures = new Map<string, { reason: "failed" | "timeout"; at: number }>();
  let preparing = 0;
  const key = (f: TranslationFragmentDto) => sha256(JSON.stringify([f.sourceLang, f.targetLang, "fragment", version, f.text]));
  return {
    ...queue,
    version,
    key,
    refreshActor,
    async prepare<T>(work: () => Promise<T>): Promise<T> {
      if (preparing >= 2) fail(503, "Translation preparation is busy");
      preparing++;
      try { return await work(); } finally { preparing--; }
    },
    async read(db: Pool | PoolClient, fragments: TranslationFragmentDto[]): Promise<void> {
      const needed = fragments.filter(f => f.status === "deferred");
      if (!needed.length) return;
      const { rows } = await db.query<{ content_hash: string; key_points_translated: string[] }>(
        `SELECT content_hash,key_points_translated FROM content_translation
         WHERE content_hash=ANY($1::text[]) AND target_lang='zh-CN' AND variant='fragment'
           AND prompt_version=$2 AND status='ready' AND updated_at>NOW()-interval '30 days'`,
        [[...new Set(needed.map(key))], version],
      );
      const cache = new Map(rows.map(r => [r.content_hash, r.key_points_translated[0]]));
      for (const f of needed) {
        const hash = key(f);
        const hit = cache.get(hash);
        if (hit !== undefined) { f.status = "ready"; f.translation = hit; }
        else if (!queue.enabled) { f.status = "unavailable"; f.reason = "disabled"; f.retryable = false; }
        else if (queue.pending(hash)) { f.status = "pending"; f.retryAfterMs = 500; }
        else {
          const failure = failures.get(hash);
          if (failure && Date.now() - failure.at < 2000) {
            f.status = "unavailable"; f.reason = failure.reason; f.retryable = true; f.retryAfterMs = 2000;
          } else { f.retryable = true; f.retryAfterMs = 500; }
        }
      }
    },
    async persist(db: PoolClient, fragments: TranslationFragmentDto[], results: Map<string, TranslationOutcome>, signal: AbortSignal) {
      for (const f of fragments) {
        signal.throwIfAborted();
        const hash = key(f);
        const result = results.get(hash);
        if (!result) continue;
        if (!("text" in result)) {
          if (failures.size >= 256) failures.delete(failures.keys().next().value!);
          failures.set(hash, { reason: result.reason, at: Date.now() });
          continue;
        }
        failures.delete(hash);
        await db.query(
          `INSERT INTO content_translation(content_hash,target_lang,variant,prompt_version,content_id,source_lang,status,provider,
             key_points_translated,source_key_points)
           VALUES ($1,'zh-CN','fragment',$2,$3,$4,'ready',$5,$6::jsonb,$7::jsonb)
           ON CONFLICT (content_hash,target_lang,variant,prompt_version) DO UPDATE
             SET key_points_translated=EXCLUDED.key_points_translated,source_key_points=EXCLUDED.source_key_points,
                 provider=EXCLUDED.provider,updated_at=NOW()`,
          [hash, version, f.contentId, f.sourceLang, queue.provider, JSON.stringify([result.text]), JSON.stringify([f.text])],
        );
      }
    },
  };
}
export type ContentTranslationRuntime = ReturnType<typeof createContentTranslationRuntime>;

export async function pruneContentTranslations(pool: Pool): Promise<void> {
  await pool.query(`DELETE FROM content_translation WHERE (content_hash,target_lang,variant,prompt_version) IN (
    SELECT content_hash,target_lang,variant,prompt_version FROM content_translation
    WHERE variant='fragment' AND updated_at<=NOW()-interval '30 days' ORDER BY updated_at LIMIT 500)`);
}
