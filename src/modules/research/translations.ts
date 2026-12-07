import type { Pool, PoolClient } from "pg";
import type { Static } from "@sinclair/typebox";
import type { Actor } from "../../../packages/contracts/src/access";
import type { TranslationFragmentDto } from "../../../packages/contracts/src/content";
import type { ResearchTranslationQuery, SubmitResearchTranslations } from "../../../packages/contracts/src/research";
import type { ContentTranslationRuntime } from "../content/index";
import { fail } from "../../shared/errors";
import { sha256 } from "../../shared/text/translation-segments";
import type { ResearchSampleSource } from "./sample-snapshot";
import { withResearchTaskResult } from "./tasks";
import { readEvidenceBuckets, withAnalysisTranslationResult } from "./analysis-result";
import { evidenceRecords } from "./evidence-index";
import { materializeDiscoveryEvidence, materializeMentionEvidence } from "./materialize-evidence";
import { researchTranslationCatalog } from "./translation-catalog";

type Query = Static<typeof ResearchTranslationQuery>;
type Submission = Static<typeof SubmitResearchTranslations>;
type TranslationSource = { source: ResearchSampleSource; id: string; result?: boolean };
type Page = { generation: number; fingerprint: string; fragments: TranslationFragmentDto[]; nextCursor: number | null };

async function withCatalog<T>(pool: Pool, actor: Actor, target: TranslationSource, query: Query, signal: AbortSignal | undefined,
  read: (db: PoolClient, page: Page) => Promise<T>, readOnly = true): Promise<T> {
  const catalog = async (db: PoolClient, summary: unknown, generation: number, fingerprint: string, fallbackId?: string) => {
    let value = summary;
    if (query.section === "evidence" && !target.result) {
      const { rows } = await db.query(`SELECT ti.content_id AS "contentId",ti.findings_json AS findings,c.title,
        COALESCE(c.clean_excerpt,LEFT(c.body_text,280)) AS excerpt FROM intel_research_task_item ti
        JOIN content c ON c.id=ti.content_id WHERE ti.task_id=$1 AND c.availability='available'
        ORDER BY ti.content_id LIMIT $3 OFFSET $2`, [target.id, query.offset ?? 0, query.evidenceLimit ?? 40]);
      value = rows;
    }
    const fragments = researchTranslationCatalog(value, sha256(`${target.id}:${generation}:${fingerprint}`), fallbackId)
      .filter(f => query.section !== "terms" || f.queryTerm !== undefined);
    return read(db, { generation, fingerprint, fragments, nextCursor: null });
  };
  if (target.result) {
    if (typeof target.source !== "string" && !("monitorId" in target.source)) fail(422, "Independent matrix results are not supported");
    if (!query.fingerprint || !query.kind) fail(422, "Result fingerprint and kind are required");
    return withAnalysisTranslationResult(pool, actor, target.source, query.kind, target.id, query.fingerprint, signal,
      async (db, response, dependencies) => {
        if (query.section === "evidence") {
          if (query.bucket === undefined) fail(422, "An evidence bucket is required");
          const buckets = await readEvidenceBuckets(db, target.id, [query.bucket]);
          if (!buckets.has(query.bucket)) fail(404, "Research evidence bucket not found");
          const records = evidenceRecords(buckets.get(query.bucket)!, query.kind === "mention_matrix" ? 9 : 4, query.offset ?? 0, query.evidenceLimit ?? 40);
          response = query.kind === "mention_matrix"
            ? await materializeMentionEvidence(db, dependencies, records,
              records.map(() => query.bucket! >= (response as { cells: unknown[] }).cells.length))
            : await materializeDiscoveryEvidence(db, dependencies, records);
        }
        return catalog(db, response, 0, query.fingerprint!, dependencies.documents[0]?.id);
      }, readOnly);
  }
  return withResearchTaskResult(pool, actor, target.source, target.id, signal, async (db, result) => {
    const { rows: [input] } = await db.query<{ input_fingerprint: string; content_id: string | null }>(
      `SELECT input_fingerprint,(SELECT content_id FROM intel_research_task_item WHERE task_id=$1 ORDER BY content_id LIMIT 1) AS content_id
         FROM intel_research_task WHERE id=$1`, [target.id]);
    return catalog(db, result.summary, result.task.retryCount, input.input_fingerprint, input.content_id ?? undefined);
  }, { readOnly });
}

export async function readResearchTranslations(pool: Pool, runtime: ContentTranslationRuntime, actor: Actor,
  target: TranslationSource, query: Query, signal?: AbortSignal): Promise<Page> {
  return withCatalog(pool, actor, target, query, signal, async (db, page) => {
    if (query.fingerprint && page.fingerprint !== query.fingerprint) fail(409, "Research input changed");
    const offset = query.cursor ?? 0;
    const limit = query.limit ?? 40;
    const fragments = page.fragments.slice(offset, offset + limit);
    await runtime.read(db, fragments);
    return { ...page, fragments, nextCursor: offset + limit < page.fragments.length ? offset + limit : null };
  });
}

type ResearchTranslationReference={target:TranslationSource;input:Submission};
export async function validateResearchTranslationReference(pool:Pool,actor:Actor,value:unknown):Promise<TranslationFragmentDto[]>{
  const {target,input}=value as ResearchTranslationReference;
  return withCatalog(pool,actor,target,input,undefined,async(_db,page)=>{
    if(page.generation!==input.generation||page.fingerprint!==input.fingerprint)fail(409,'Research generation changed');
    return input.fragmentIds.map(id=>{const fragment=page.fragments.find(f=>f.id===id);if(!fragment)fail(409,'Research reference changed');return fragment;});
  });
}
export async function submitResearchTranslations(pool: Pool, runtime: ContentTranslationRuntime, actor: Actor,
  target: TranslationSource, input: Submission, signal?: AbortSignal): Promise<Page & { accepted: boolean;taskId:string|null }> {
  return withCatalog(pool,actor,target,input,signal,async(db,page)=>{
    const current=await runtime.refreshActor(db,actor);
    if(page.generation!==input.generation||page.fingerprint!==input.fingerprint)fail(409,'Research generation changed');
    const fragments=input.fragmentIds.map(id=>{const f=page.fragments.find(f=>f.id===id);if(!f)fail(409,'Research reference changed');return f;});
    await runtime.read(db,fragments);
    const result=await runtime.enqueue(db,current,{kind:'research',value:{target,input}},fragments);
    return {...page,...result,fragments};
  },false);
}
