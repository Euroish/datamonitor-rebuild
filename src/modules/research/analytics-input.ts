import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { CreateAnalyticsRun, AnalyticsModule } from "../../../packages/contracts/src/analytics";
import type { QueryExpression, Scope } from "../../../packages/contracts/src/analytics-scope";
import { compileAnalyticsScope, ensureTextFeatures, contentCandidateTables, contentTables, contentSourceTables } from "../content/index";
import { loadAuthorizedBatches } from "../collection/index";
import { resolveAnalyticsScopeAccess } from "./scope";
import { computeExactTrendsSql } from "./trends-sql";
import { withResearchRead } from "./read-gate";
import { canonical } from "../../shared/canonical";
import { fail } from "../../shared/errors";
import { TEXT_FEATURE_VERSION, literalPattern } from "../../shared/text/features";
import type { AnalyticsDocument } from "./analytics-engine";
export const ALL_INPUT_BYTES=256*1024*1024;
export const SAMPLED_INPUT_BYTES=32*1024*1024;
export const MAX_DOCUMENT_BYTES=512*1024;
export const analyticsCoverage=(body:Pick<CreateAnalyticsRun,'coverage'>)=>body.coverage??'all';
export const analyticsHash = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");

export function extractQuerySeedTerms(expr?: QueryExpression): string[] {
  if (!expr) return [];
  if (expr.op === "not") return [];
  if ("args" in expr) return [...new Set(expr.args.flatMap((a) => extractQuerySeedTerms(a)))];
  return [expr.value];
}

export type ManifestEntry = { id: string; fingerprint: string; engagement: number; ts: string | null; kind: string };

export type AnalyticsInput = {
  scope: Scope; scopeKey: string; snapshotAt: string; aclRevision: string; dataRevision: string;
  acl: { identity: string; batches: string[] }; window: { from: string; to: string; timezone: "UTC"; timeBasis: string };
  supplement?: {batchId:string;jobId:string;sourceId:string;provider:string;matchedCount:number;selectedCount:number};
  total: number; coverage:"sampled"|"all"; sampleLimit:number|null; eligibleTextCount: number; counts: { posts: number; comments: number; articles: number };
  documents: AnalyticsDocument[]; manifest?: ManifestEntry[]; dbDigest?: string;
  seed: string; inputBytes: number; truncatedByByteBudget: boolean;
  strata: Array<{ day: string | null; platform: string; community: string | null; scopeCount: number; sampledCount: number }>;
  exact: Record<string, Record<string, unknown>>; exactParameters: Record<string,string>; beforeFilterTotal: number; fingerprint: string;
};
export async function prepareAnalyticsFeatures(db: PoolClient, actor: Actor, scope: Scope, signal: AbortSignal, force=false, coverageAll=false) {
  if(force && !scope.filters?.classificationVersion)scope={...scope,filters:{...scope.filters,classificationVersion:TEXT_FEATURE_VERSION}};
  if(!force&&!scope.filters?.sentiment&&!scope.filters?.intents)return;
  if(scope.filters?.classificationVersion!==TEXT_FEATURE_VERSION)fail(422,`classificationVersion must be ${TEXT_FEATURE_VERSION}`);
  const base=await compileAnalyticsScope(db,actor,scope,resolveAnalyticsScopeAccess,new Date(),{prepareFeatures:true,coverageAll});
  let after="00000000-0000-0000-0000-000000000000";
  for(;;){signal.throwIfAborted();const rows=await withResearchRead(async()=>{const {rows}=await db.query<{id:string}>(`${base.cteSql} SELECT id FROM scoped_content WHERE id>$${base.compiled.values.length+1}::uuid ORDER BY id LIMIT 500`,[...base.compiled.values,after]);
    if(rows.length)await ensureTextFeatures(db,rows.map(r=>r.id));return rows;},signal);if(!rows.length)break;after=rows.at(-1)!.id;}
}
async function permissions(db: PoolClient, actor: Actor, revision: unknown) {
  const { rows }=await db.query<{id:string}>(`SELECT b.id FROM collection_batch b WHERE b.discarded_at IS NULL
    AND ($1::boolean OR b.visibility='shared' OR b.created_by_user_id=$2) AND ($3::uuid[] IS NULL OR b.collection_source_id=ANY($3)) ORDER BY b.id`,
    [actor.role!=="viewer",actor.userId,actor.allowedSourceIds]);
  return {identity:analyticsHash([actor.userId,actor.role,actor.allowedSourceIds,revision]),batches:rows.map(r=>r.id)};
}
export async function analyticsDataRevision(db: PoolClient, actor: Actor, scope: Awaited<ReturnType<typeof compileAnalyticsScope>>) {
  const {rows}=await db.query(`SELECT id,evidence_revision FROM collection_source WHERE ($1::uuid[] IS NULL OR id=ANY($1))
    AND ($2::uuid[] IS NULL OR id=ANY($2)) AND ($3::uuid[] IS NULL OR id=ANY($3)) ORDER BY id`,
    [actor.allowedSourceIds,scope.access.sourceIds??null,scope.scope.sourceIds??null]);
  return analyticsHash(rows);
}
const columns = {platform:"platform",community:"community_name",kind:"kind",language:"language",author:"platform || ':' || COALESCE(author_handle,'unknown')",domain:"external_domain"} as const;
export async function exactAnalyticsModule(db:PoolClient, actor:Actor, scope:Awaited<ReturnType<typeof compileAnalyticsScope>>, module:AnalyticsModule):Promise<Record<string,unknown>> {
  const {cteSql,compiled}=scope;
  if(module.id==="trends"){
    return computeExactTrendsSql(db, actor, scope, module.parameters);
  }
  if(module.id==="facets"){
    const result:Record<string,unknown>={};
    for(const dimension of module.parameters.dimensions){
      const column=dimension==="intent"?"intent.value":columns[dimension];
      const join=dimension==="intent"?"LEFT JOIN content_text_feature f ON f.content_id=scoped_content.id LEFT JOIN LATERAL unnest(f.intents) intent(value) ON true":"";
      const {rows}=await db.query<{value:string|null;count:number}>(`${cteSql} SELECT ${column} value,COUNT(*)::int count FROM scoped_content ${join} GROUP BY 1 ORDER BY count DESC,value ASC NULLS LAST`,compiled.values);
      const cursor=module.parameters.after?JSON.parse(Buffer.from(module.parameters.after,"base64url").toString()) as {dimension:string;value:string|null;count:number}:undefined;
      if(cursor&&cursor.dimension!==dimension)fail(422,"Facet cursor requires one matching dimension");
      const start=cursor?rows.findIndex(r=>r.value===cursor.value&&r.count===cursor.count)+1:0;
      const items=rows.slice(start,start+(module.parameters.limit??20));const last=items.at(-1);
      result[dimension]={items,otherCount:rows.slice(start+items.length).reduce((n,r)=>n+r.count,0),missingCount:rows.find(r=>r.value===null)?.count??0,
        next:last&&start+items.length<rows.length?Buffer.from(JSON.stringify({dimension,...last})).toString("base64url"):null};
    }
    return result;
  }
  if(module.id==="comparison"){
    const values=[...compiled.values];const bind=(v:unknown)=>`$${values.push(v)}`;
    const conditions=module.parameters.groups.map(g=>`(${g.communities?`s.community_name=ANY(${bind(g.communities)}::text[])`:"TRUE"} AND ${g.aliases?`concat_ws(E'\\\\n',c.title,c.body_text) ~* ${bind(literalPattern(g.aliases))}`:"TRUE"})`);
    const {rows:[row]}=await db.query<{groups:unknown[]}>(`${cteSql} SELECT jsonb_build_array(${conditions.map((condition,i)=>`jsonb_build_object('id',${bind(module.parameters.groups[i].id)}::text,'count',COUNT(*) FILTER(WHERE ${condition}),'scoreSampleSize',COUNT(c.metric_score) FILTER(WHERE ${condition}),'sumNativeScore',SUM(c.metric_score) FILTER(WHERE ${condition}),'likesSampleSize',COUNT(c.metric_likes) FILTER(WHERE ${condition}),'sumNativeLikes',SUM(c.metric_likes) FILTER(WHERE ${condition}),'nativeCommentsSampleSize',COUNT(c.metric_comments) FILTER(WHERE ${condition}),'sumNativeComments',SUM(c.metric_comments) FILTER(WHERE ${condition}))`).join(",")}) AS groups FROM scoped_content s JOIN content c ON c.id=s.id`,values);
    return {groupsExact:row.groups,population:"complete_scope"};
  }
  return {};
}
export async function loadAnalyticsInput(db: PoolClient, actor: Actor, body: CreateAnalyticsRun): Promise<AnalyticsInput> {
  await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await db.query("SET LOCAL statement_timeout='20000'");
  const all=analyticsCoverage(body)==='all';
  const scope=await compileAnalyticsScope(db,actor,body.scope,resolveAnalyticsScopeAccess,new Date(),{coverageAll:all});
  const {cteSql,compiled}=scope;
  let batch:Awaited<ReturnType<typeof loadAuthorizedBatches>>[number]|undefined;
  if(body.supplementBatchId){
    [batch]=await loadAuthorizedBatches(db,actor,[body.supplementBatchId]);
    if(!batch)fail(404,"Supplement batch not found");
    if(!batch.jobId||!(await db.query("SELECT 1 FROM source_collection_job WHERE id=$1 AND status='succeeded'",[batch.jobId])).rowCount)fail(409,"Supplement requires a completed collection job");
  }
  let beforeFilterTotal:number|undefined;
  if(body.scope.filters?.sentiment||body.scope.filters?.intents){const base=await compileAnalyticsScope(db,actor,body.scope,resolveAnalyticsScopeAccess,new Date(scope.snapshotAt),{prepareFeatures:true,coverageAll:all});
    beforeFilterTotal=Number((await db.query(`${base.cteSql} SELECT COUNT(*)::int n FROM scoped_content`,base.compiled.values)).rows[0].n);}
  const {rows:[totals]}=await db.query<{total:number;eligible:number;posts:number;comments:number;articles:number}>(`${cteSql}
    SELECT COUNT(*)::int total,COUNT(*) FILTER(WHERE EXISTS(SELECT 1 FROM content c WHERE c.id=scoped_content.id AND (NULLIF(btrim(c.title),'') IS NOT NULL OR NULLIF(btrim(c.body_text),'') IS NOT NULL)))::int eligible,
    COUNT(*) FILTER(WHERE kind='post')::int posts,COUNT(*) FILTER(WHERE kind='comment')::int comments,COUNT(*) FILTER(WHERE kind='article')::int articles FROM scoped_content`,compiled.values);
  const seed=body.sampling?.seed??analyticsHash([scope.scopeKey,scope.resolvedWindow]);
  const limit=all?null:body.sampling?.sampleLimit??5000;
  const inputLimit=all?ALL_INPUT_BYTES:SAMPLED_INPUT_BYTES;
  const {rows}=await db.query<{id:string;day:string|null;platform:string;community:string|null;scope_count:number}>(all?`${cteSql} SELECT id,to_char(ts AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,platform,community_name community,
      COUNT(*) OVER(PARTITION BY date_trunc('day',ts AT TIME ZONE 'UTC'),platform,community_name)::int scope_count FROM scoped_content ORDER BY id`
    :`${cteSql}, ranked AS (
    SELECT s.*,to_char(ts AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,
      ROW_NUMBER() OVER(PARTITION BY date_trunc('day',ts AT TIME ZONE 'UTC'),platform,community_name ORDER BY md5(id::text || $${compiled.values.length+1})) rank,
      COUNT(*) OVER(PARTITION BY date_trunc('day',ts AT TIME ZONE 'UTC'),platform,community_name)::int scope_count
    FROM scoped_content s WHERE EXISTS(SELECT 1 FROM content c WHERE c.id=s.id AND (NULLIF(btrim(LEFT(c.title,512)),'') IS NOT NULL OR NULLIF(btrim(LEFT(c.body_text,4000)),'') IS NOT NULL))
    ), days AS (SELECT *,ROW_NUMBER() OVER(PARTITION BY day ORDER BY rank,md5(id::text || $${compiled.values.length+1})) day_rank FROM ranked)
    SELECT id,day,platform,community_name community,scope_count FROM days ORDER BY day_rank,rank,md5(id::text || $${compiled.values.length+1}) LIMIT ${limit}`, all?compiled.values:[...compiled.values,seed]);
  if(all && rows.length){
    let oversized=false,totalBytes=0;
    for(let offset=0;offset<rows.length;offset+=5000){
      const {rows:[size]}=await db.query<{oversized:boolean;bytes:string}>(`SELECT bool_or(COALESCE(octet_length(title),0)+COALESCE(octet_length(body_text),0)>${MAX_DOCUMENT_BYTES}) oversized,COALESCE(SUM(COALESCE(octet_length(title),0)::bigint+COALESCE(octet_length(body_text),0)),0)::text bytes FROM content WHERE id=ANY($1::uuid[])`,[rows.slice(offset,offset+5000).map(r=>r.id)]);
      if(size.oversized)oversized=true;totalBytes+=Number(size.bytes);
    }
    if(oversized||totalBytes>inputLimit)fail(422,'all_input_budget_exceeded: full coverage requires at most 512KiB/document and 256MiB input; narrow the explicit scope');
  }
  const documents:AnalyticsDocument[]=[];
  for(let offset=0;offset<rows.length;offset+=2000)
    documents.push(...await readAnalyticsDocuments(db,actor,scope,rows.slice(offset,offset+2000).map(r=>r.id),all));
  const byId=new Map(documents.map(d=>[d.id,d]));let inputBytes=0,truncatedByByteBudget=false;
  const selected:AnalyticsDocument[]=[];
  for(const row of rows){const doc=byId.get(row.id)!;const bytes=Buffer.byteLength(JSON.stringify(doc));
    if(inputBytes+bytes>inputLimit){
      if(all)fail(422,'all_input_budget_exceeded: full serialized input exceeds 256MiB; narrow the explicit scope');
      truncatedByByteBudget=true;continue;
    }inputBytes+=bytes;selected.push(doc);}
  if(all && selected.length!==totals.total)fail(409,'All-coverage input manifest must contain every matching record');
  const strata=new Map<string,AnalyticsInput["strata"][number]>();
  const {rows:allStrata}=await db.query<{day:string|null;platform:string;community:string|null;scope_count:number}>(`${cteSql} SELECT to_char(ts AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,platform,community_name community,COUNT(*)::int scope_count FROM scoped_content GROUP BY 1,2,3`,compiled.values);
  for(const r of allStrata)strata.set(canonical([r.day,r.platform,r.community]),{day:r.day,platform:r.platform,community:r.community,scopeCount:r.scope_count,sampledCount:0});
  const selectedIds=new Set(selected.map(d=>d.id));
  for(const r of rows){const key=canonical([r.day,r.platform,r.community]);const s=strata.get(key)??{day:r.day,platform:r.platform,community:r.community,scopeCount:r.scope_count,sampledCount:0};
    if(selectedIds.has(r.id))s.sampledCount++;strata.set(key,s);}
  let supplement:AnalyticsInput['supplement'];
  if(batch){
    const {rows:[matched]}=await db.query<{matched:number;selected:number}>(`${cteSql} SELECT COUNT(*)::int matched,
      COUNT(*) FILTER(WHERE s.id=ANY($${compiled.values.length+2}::uuid[]))::int selected
      FROM scoped_content s JOIN collection_batch_item i ON i.content_id=s.id AND i.batch_id=$${compiled.values.length+1}`,[...compiled.values,batch.batchId,[...selectedIds]]);
    supplement={batchId:batch.batchId,jobId:batch.jobId!,sourceId:batch.sourceId,provider:batch.provider,matchedCount:matched.matched,selectedCount:matched.selected};
  }
  const exact:AnalyticsInput["exact"]={};const exactParameters:Record<string,string>={};for(const m of body.modules){exact[m.id]=await exactAnalyticsModule(db,actor,scope,m);exactParameters[m.id]=analyticsHash(m.parameters);}
  const acl=await permissions(db,actor,[scope.access.revision,scope.access.sourceIds]);
  const manifest:ManifestEntry[]=selected.map(d=>({id:d.id,fingerprint:d.fingerprint,engagement:d.engagement,ts:d.ts,kind:d.kind}));
  const dbDigest=await computeDbManifestDigest(db,scope,manifest.map(m=>m.id),all);
  return {scope:{...scope.scope,window:{from:scope.resolvedWindow.from,to:scope.resolvedWindow.to}},scopeKey:scope.scopeKey,snapshotAt:scope.snapshotAt,window:scope.resolvedWindow,
    supplement,acl,coverage:analyticsCoverage(body),sampleLimit:limit,aclRevision:analyticsHash(acl),dataRevision:await analyticsDataRevision(db,actor,scope),total:totals.total,eligibleTextCount:totals.eligible,
    counts:totals,beforeFilterTotal:beforeFilterTotal??totals.total,exactParameters,documents:selected,manifest,dbDigest,seed,inputBytes,truncatedByByteBudget,strata:[...strata.values()],exact,
    fingerprint:analyticsHash([analyticsCoverage(body),scope.scope,scope.resolvedWindow,selected.map(d=>[d.id,d.fingerprint,d.engagement,d.score,d.likes,d.comments] as const).sort(([a],[b])=>a.localeCompare(b)),totals,beforeFilterTotal??totals.total])};
}
type FrozenManifest = { taskId: string; sampleCount: number };
type DigestRow = { cnt: number; bx: string; bs: string };

// The hashes are order-independent. Both the worker's bounded batches and a
// persisted run must hash exactly the same projection, including text limits.
function digestColumns(timeExpression: string, full: boolean) {
  const titleExpr=full?"COALESCE(c.title,'')":"COALESCE(LEFT(c.title,512),'')";
  const bodyExpr=full?"COALESCE(c.body_text,'')":"COALESCE(LEFT(c.body_text,4000),'')";
  return `COUNT(*)::int AS cnt,
    COALESCE(BIT_XOR(hashtextextended(concat_ws(E'\\x1f',c.id::text,p.code,c.kind,COALESCE(c.community_name,''),COALESCE(c.author_handle,''),COALESCE(c.language,''),COALESCE(c.external_domain,''),COALESCE(to_char(${timeExpression} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),''),${titleExpr},${bodyExpr},COALESCE(c.permalink,c.url,'')),0)),0)::text AS bx,
    COALESCE(SUM(hashtextextended(concat_ws(E'\\x1f',c.id::text,${titleExpr},${bodyExpr}),1)::numeric),0)::text AS bs`;
}

export async function computeDbManifestDigest(
  db: PoolClient, scope: Awaited<ReturnType<typeof compileAnalyticsScope>>, manifest: string[] | FrozenManifest, full: boolean,
): Promise<string> {
  const { timeExpression, values, text, needsSearchDocument } = scope.compiled;
  const columns = digestColumns(timeExpression, full);
  const param = `$${values.length + 1}`;
  if (!Array.isArray(manifest)) {
    // The (task_id, content_id) PK supplies the manifest without decoding or
    // sorting findings_json. Count it before applying live visibility filters.
    const { rows: [row] } = await db.query<DigestRow & { stored: number }>(
      `WITH manifest AS MATERIALIZED (
         SELECT content_id AS id FROM intel_research_task_item WHERE task_id=${param}
       )
       SELECT (SELECT COUNT(*)::int FROM manifest) AS stored, ${columns}
       FROM ${contentCandidateTables("manifest", needsSearchDocument)}
       WHERE c.availability='available' AND ${text}`, [...values, manifest.taskId]);
    if (row.stored !== manifest.sampleCount) fail(409, "Analysis input manifest changed");
    return row.stored ? `${row.cnt}:${BigInt(row.bx).toString(16)}:${BigInt(row.bs).toString(16)}` : "empty:0";
  }
  if (!manifest.length) return "empty:0";
  let countSum = 0, xorAcc = 0n, sumAcc = 0n;
  const tables = needsSearchDocument ? contentTables : contentSourceTables;
  for (let offset = 0; offset < manifest.length; offset += 5000) {
    const { rows: [row] } = await db.query<DigestRow>(
      `SELECT ${columns} FROM ${tables}
       WHERE c.availability='available' AND c.id=ANY(${param}::uuid[]) AND ${text}`,
      [...values, manifest.slice(offset, offset + 5000)]);
    countSum += row.cnt;
    xorAcc ^= BigInt(row.bx);
    sumAcc += BigInt(row.bs);
  }
  return `${countSum}:${xorAcc.toString(16)}:${sumAcc.toString(16)}`;
}
export async function readAnalyticsDocuments(db:PoolClient,_actor:Actor,scope:Awaited<ReturnType<typeof compileAnalyticsScope>>,ids:string[],full:boolean) {
  if(!ids.length)return [];
  const {rows}=await db.query<AnalyticsDocument>(`SELECT c.id,c.external_id AS "externalId",p.code platform,c.kind,c.community_name AS community,c.author_handle author,c.language,c.external_domain domain,
    to_char(${scope.compiled.timeExpression} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') ts,c.created_at_source::text AS "publishedAt",c.first_seen_at::text AS "firstSeenAt",COALESCE(c.permalink,c.url) url,
    ${full?"c.title":"LEFT(c.title,512)"} title,${full?"c.body_text":"LEFT(c.body_text,4000)"} body,
    c.metric_score score,c.metric_likes likes,c.metric_comments comments,c.metric_reposts reposts,c.engagement_score::float8 engagement,
    c.content_references AS "references",c.platform_details AS "platformDetails"
    FROM ${scope.compiled.needsSearchDocument?contentTables:contentSourceTables} WHERE c.availability='available' AND c.id=ANY($${scope.compiled.values.length+1}::uuid[]) AND ${scope.compiled.text}`,[...scope.compiled.values,ids]);
  return rows.map(d=>({...d,fingerprint:analyticsHash([d.id,d.platform,d.kind,d.community,d.author,d.language,d.domain,d.ts,d.title,d.body,d.url])}));
}
export async function validateAnalyticsInput(db:PoolClient,actor:Actor,input:AnalyticsInput,full:boolean,frozen?:FrozenManifest) {
  const scope=await compileAnalyticsScope(db,actor,input.scope,resolveAnalyticsScopeAccess,new Date(input.snapshotAt),{checkFeatureCoverage:false,coverageAll:input.coverage==='all'});
  const acl=await permissions(db,actor,[scope.access.revision,scope.access.sourceIds]);
  const authorizedBatches = new Set(acl.batches);
  if(acl.identity!==input.acl.identity||input.acl.batches.some(id=>!authorizedBatches.has(id)))fail(409,"Analytics authorization changed");
  if(input.dbDigest){
    const manifest = frozen ?? (input.manifest ?? input.documents).map(d=>d.id);
    const currentDigest=await computeDbManifestDigest(db,scope,manifest,full);
    if(currentDigest!==input.dbDigest)fail(409,"Analytics input changed or access was revoked");
  }else if((input.manifest?.length ?? input.documents.length) > 0){
    const expected=input.manifest ?? input.documents;
    const current=await readAnalyticsDocuments(db,actor,scope,expected.map(d=>d.id),full);
    const hashes=new Map(current.map(d=>[d.id,d.fingerprint]));
    if(current.length!==expected.length||expected.some(d=>hashes.get(d.id)!==d.fingerprint))fail(409,"Analytics input changed or access was revoked");
  }
  return {scope,dataRevision:await analyticsDataRevision(db,actor,scope)};
}
