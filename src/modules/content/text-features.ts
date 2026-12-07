import type { PoolClient } from "pg";
import { classifyText, TEXT_FEATURE_VERSION } from "../../shared/text/features";

export const textFeatureProjectionSql = "encode(sha256(convert_to(COALESCE(LEFT(c.title,512),'') || chr(31) || COALESCE(LEFT(c.body_text,4000),''),'UTF8')),'hex')";
export async function ensureTextFeatures(db: PoolClient, ids: string[]) {
  for (let offset = 0; offset < ids.length; offset += 500) {
    const { rows } = await db.query<{ id: string; title: string | null; body_text: string | null }>(
      `SELECT c.id,LEFT(c.title,512) title,LEFT(c.body_text,4000) body_text FROM content c LEFT JOIN content_text_feature f ON f.content_id=c.id
       WHERE c.id=ANY($1::uuid[]) AND (f.content_id IS NULL OR f.method_version<>$2 OR f.projection_sha256<>${textFeatureProjectionSql})`,
      [ids.slice(offset, offset + 500), TEXT_FEATURE_VERSION]);
    const payload = rows.map(row => ({ id: row.id, ...classifyText(row.title, row.body_text) }));
    if (payload.length) await db.query(
      `INSERT INTO content_text_feature(content_id,projection_sha256,method_version,sentiment_label,sentiment_score,intents,clauses_json)
       SELECT (v->>'id')::uuid,v->>'projectionSha256',$2,v->'sentiment'->>'label',(v->'sentiment'->>'score')::float8,
         ARRAY(SELECT jsonb_array_elements_text(v->'intents')),v->'clauses'
       FROM jsonb_array_elements($1::jsonb) v
       ON CONFLICT(content_id) DO UPDATE SET projection_sha256=EXCLUDED.projection_sha256,method_version=EXCLUDED.method_version,
         sentiment_label=EXCLUDED.sentiment_label,sentiment_score=EXCLUDED.sentiment_score,intents=EXCLUDED.intents,
         clauses_json=EXCLUDED.clauses_json,generated_at=now()`, [JSON.stringify(payload), TEXT_FEATURE_VERSION]);
  }
}
