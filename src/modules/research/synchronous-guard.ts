import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { AnalysisScopeRequest } from "../../../packages/contracts/src/research";
import { canonical } from "../../shared/canonical";
import { fail } from "../../shared/errors";
import { transaction } from "../../storage/db";
import { refreshBrowserActor } from "../access/index";
import { buildScopedSql, resolveResearchContext, type ResolvedResearchContext } from "./scope";

type Mode = "l1" | "l2";
type Guard = { context: string; fingerprint: string; textIds: string[] };

function contextIdentity(ctx: ResolvedResearchContext) {
  return canonical({ projectId: ctx.project.id, projectName: ctx.project.name, revision: ctx.revision,
    dataVersion: ctx.dataVersion, dataset: ctx.dataset, scope: ctx.scope, useBatchMappings: ctx.useBatchMappings,
    batchMappings: ctx.effectiveBatchMappings, sourceMappings: ctx.effectiveSourceMappings });
}

// Hash each distinct input row and combine 256-bit digests without transferring the full scope to Node.
function digest(expression: string) {
  return `COALESCE(bit_xor(('x'||encode(sha256(convert_to((${expression})::text,'UTF8')),'hex'))::bit(256)), B'0'::bit(256))::text`;
}

async function fingerprint(client: PoolClient, actor: Actor, ctx: ResolvedResearchContext, mode: Mode, textIds: string[]) {
  if (ctx.scope.emptySelection) return "empty";
  const { cteSql, values } = buildScopedSql(actor, ctx);
  values.push(textIds, ctx.scope.selectedBatchIds);
  const ids = `$${values.length - 1}`, batches = `$${values.length}`;
  const root = mode === "l1" ? `
    LEFT JOIN LATERAL (SELECT value FROM jsonb_array_elements(c.content_references) r(value)
      WHERE value->>'relation'='thread_root' LIMIT 1) ref ON true
    LEFT JOIN content root ON root.source_id=dc.platform_id AND root.kind=ref.value->>'kind' AND root.external_id=ref.value->>'externalId'` : "";
  const row = mode === "l1" ? "jsonb_build_array(dc,ref.value,root.id)" : "to_jsonb(dc)";
  const text = mode === "l1" ? "jsonb_build_array(c.id,c.title,c.clean_excerpt,c.permalink,c.url)"
    : "jsonb_build_array(c.id,c.title,LEFT(c.body_text,4000),c.clean_excerpt)";
  const { rows: [result] } = await client.query<{ content_hash: string; membership_hash: string; batch_hash: string; text_hash: string }>(
    `${cteSql}
     SELECT
       (SELECT ${digest(row)} FROM dedup_content dc JOIN content c ON c.id=dc.id ${root}) AS content_hash,
       (SELECT ${digest("jsonb_build_array(sm,cs.label)")} FROM scoped_memberships sm
         JOIN collection_source cs ON cs.id=sm.source_id) AS membership_hash,
       (SELECT ${digest("jsonb_build_array(cbi.content_id,cbi.batch_id,cb.label)")} FROM dedup_content dc
         JOIN collection_batch_item cbi ON cbi.content_id=dc.id AND cbi.batch_id=ANY(${batches}::uuid[])
         JOIN collection_batch cb ON cb.id=cbi.batch_id AND cb.discarded_at IS NULL) AS batch_hash,
       (SELECT ${digest(text)} FROM content c WHERE c.id=ANY(${ids}::uuid[])) AS text_hash`, values,
  );
  return canonical(result);
}

export async function prepareSynchronousGuard(client: PoolClient, actor: Actor, ctx: ResolvedResearchContext, mode: Mode, textIds: string[]): Promise<Guard> {
  return { context: contextIdentity(ctx), fingerprint: await fingerprint(client, actor, ctx, mode, textIds), textIds };
}

export async function validateSynchronousGuard(
  pool: Pool, actor: Actor, projectId: string, scope: AnalysisScopeRequest, mode: Mode, guard: Guard, signal?: AbortSignal,
) {
  await transaction(pool, async (client) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL statement_timeout = '8000'");
    const current = await refreshBrowserActor(client, actor);
    const ctx = await resolveResearchContext(client, current, projectId, scope);
    if (contextIdentity(ctx) !== guard.context || await fingerprint(client, current, ctx, mode, guard.textIds) !== guard.fingerprint) {
      fail(409, "Research input or authorization changed during analysis; retry");
    }
  }, signal);
}
