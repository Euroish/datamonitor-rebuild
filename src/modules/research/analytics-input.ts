import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { CreateAnalyticsRun, AnalyticsModule } from "../../../packages/contracts/src/analytics";
import type { Scope } from "../../../packages/contracts/src/analytics-scope";
import { compileAnalyticsScope, ensureTextFeatures, contentTables, contentSourceTables } from "../content/index";
import { loadAuthorizedBatches } from "../collection/index";
import { resolveAnalyticsScopeAccess } from "./scope";
import { withResearchRead } from "./read-gate";
import { canonical } from "../../shared/canonical";
import { fail } from "../../shared/errors";
import { REDDIT_FOUNDED_AT } from '../../shared/analytics-scope';
import { TEXT_FEATURE_VERSION, literalPattern } from "../../shared/text/features";
import type { AnalyticsDocument } from "./analytics-engine";
export const ALL_INPUT_BYTES=64*1024*1024;
export const SAMPLED_INPUT_BYTES=16*1024*1024;
export const MAX_DOCUMENT_BYTES=256*1024;
export const analyticsCoverage=(body:Pick<CreateAnalyticsRun,'coverage'>)=>body.coverage??'all';
export const analyticsHash = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
export type AnalyticsInput = {
  scope: Scope; scopeKey: string; snapshotAt: string; aclRevision: string; dataRevision: string;
  acl: { identity: string; batches: string[] }; window: { from: string; to: string; timezone: "UTC"; timeBasis: string };
  supplement?: {batchId:string;jobId:string;sourceId:string;provider:string;matchedCount:number;selectedCount:number};
  total: number; coverage:"sampled"|"all"; sampleLimit:number|null; eligibleTextCount: number; counts: { posts: number; comments: number; articles: number };
  documents: AnalyticsDocument[]; seed: string; inputBytes: number; truncatedByByteBudget: boolean;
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
    const p=module.parameters,step=p.bucket==="6h"?21600000:86400000;
    const {rows}=await db.query<{bucket:Date;count:number}>(`${cteSql} SELECT to_timestamp(floor(extract(epoch FROM ts)/${step/1000})*${step/1000}) AS bucket,COUNT(*)::int count FROM scoped_content GROUP BY 1 ORDER BY 1`,compiled.values);
    const from=Date.parse(scope.resolvedWindow.from),to=Date.parse(scope.resolvedWindow.to),points=[];
    const counts=new Map(rows.map(r=>[r.bucket.getTime(),r.count]));
    for(let at=Math.floor(from/step)*step;at<to;at+=step)points.push({bucket:new Date(at).toISOString(),count:counts.get(at)??0});
    const sorted=points.map(p=>p.count).sort((a,b)=>a-b),median=sorted[Math.floor(sorted.length/2)]??0;
    const deviations=sorted.map(c=>Math.abs(c-median)).sort((a,b)=>a-b),mad=deviations[Math.floor(deviations.length/2)]??0;
    let previous:number|null=null;
    if(p.baseline!=="none" && (!scope.coverageAll || from-(to-from)>=Date.parse(REDDIT_FOUNDED_AT))){
      const previousScope=await compileAnalyticsScope(db,actor,{...scope.scope,window:{from:new Date(from-(to-from)).toISOString(),to:new Date(from).toISOString()}},resolveAnalyticsScopeAccess,new Date(scope.snapshotAt),{coverageAll:scope.coverageAll});
      const result=await db.query<{count:number}>(`${previousScope.cteSql} SELECT COUNT(*)::int count FROM scoped_content`,previousScope.compiled.values); previous=result.rows[0].count;
    }
    const current=points.reduce((sum,p)=>sum+p.count,0);
    return {current,previous,deltaRatio:previous? (current-previous)/Math.abs(previous):null,
      baselineState:previous===null?"unavailable":previous===0?(current?"new":"flat"):"ready",comparisonBasis:"stored_cohort",coverage:"authorized_stored_records",
      points:points.map(p=>({...p,robustZ:mad?0.6745*(p.count-median)/mad:null,isAnomaly:points.length>=4&&Math.abs(p.count-median)>(module.parameters.anomalySensitivity??3)*Math.max(1,mad)}))};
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
  if(all && rows.length){const {rows:[size]}=await db.query<{oversized:boolean;bytes:string}>(`SELECT bool_or(COALESCE(octet_length(title),0)+COALESCE(octet_length(body_text),0)>262144) oversized,SUM(COALESCE(octet_length(title),0)::bigint+COALESCE(octet_length(body_text),0))::text bytes FROM content WHERE id=ANY($1::uuid[])`,[rows.map(r=>r.id)]);
    if(size.oversized||Number(size.bytes)>inputLimit)fail(422,'all_input_budget_exceeded: full coverage requires at most 256KiB/document and 64MiB input; narrow the explicit scope');}
  const documents:AnalyticsDocument[]=[];
  for(let offset=0;offset<rows.length;offset+=500)
    documents.push(...await readAnalyticsDocuments(db,actor,scope,rows.slice(offset,offset+500).map(r=>r.id),all));
  const byId=new Map(documents.map(d=>[d.id,d]));let inputBytes=0,truncatedByByteBudget=false;
  const selected:AnalyticsDocument[]=[];
  for(const row of rows){const doc=byId.get(row.id)!;const bytes=Buffer.byteLength(JSON.stringify(doc));
    if(inputBytes+bytes>inputLimit){
      if(all)fail(422,'all_input_budget_exceeded: full serialized input exceeds 64MiB; narrow the explicit scope');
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
  return {scope:{...scope.scope,window:{from:scope.resolvedWindow.from,to:scope.resolvedWindow.to}},scopeKey:scope.scopeKey,snapshotAt:scope.snapshotAt,window:scope.resolvedWindow,
    supplement,acl,coverage:analyticsCoverage(body),sampleLimit:limit,aclRevision:analyticsHash(acl),dataRevision:await analyticsDataRevision(db,actor,scope),total:totals.total,eligibleTextCount:totals.eligible,
    counts:totals,beforeFilterTotal:beforeFilterTotal??totals.total,exactParameters,documents:selected,seed,inputBytes,truncatedByByteBudget,strata:[...strata.values()],exact,
    fingerprint:analyticsHash([analyticsCoverage(body),scope.scope,scope.resolvedWindow,selected.map(d=>[d.id,d.fingerprint,d.engagement,d.score,d.likes,d.comments] as const).sort(([a],[b])=>a.localeCompare(b)),totals,beforeFilterTotal??totals.total])};
}
export async function readAnalyticsDocuments(db:PoolClient,_actor:Actor,scope:Awaited<ReturnType<typeof compileAnalyticsScope>>,ids:string[],full:boolean) {
  const {rows}=await db.query<AnalyticsDocument>(`SELECT c.id,p.code platform,c.kind,c.community_name AS community,c.author_handle author,c.language,c.external_domain domain,
    to_char(${scope.compiled.timeExpression} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') ts,c.created_at_source::text AS "publishedAt",c.first_seen_at::text AS "firstSeenAt",COALESCE(c.permalink,c.url) url,
    ${full?"c.title":"LEFT(c.title,512)"} title,${full?"c.body_text":"LEFT(c.body_text,4000)"} body,
    c.metric_score score,c.metric_likes likes,c.metric_comments comments,c.engagement_score::float8 engagement
    FROM ${scope.compiled.needsSearchDocument?contentTables:contentSourceTables} WHERE c.availability='available' AND c.id=ANY($${scope.compiled.values.length+1}::uuid[]) AND ${scope.compiled.text}`,[...scope.compiled.values,ids]);
  return rows.map(d=>({...d,fingerprint:analyticsHash([d.id,d.platform,d.kind,d.community,d.author,d.language,d.domain,d.ts,d.title,d.body,d.url])}));
}
export async function validateAnalyticsInput(db:PoolClient,actor:Actor,input:AnalyticsInput,full:boolean) {
  const scope=await compileAnalyticsScope(db,actor,input.scope,resolveAnalyticsScopeAccess,new Date(input.snapshotAt),{checkFeatureCoverage:false,coverageAll:input.coverage==='all'});
  const acl=await permissions(db,actor,[scope.access.revision,scope.access.sourceIds]);
  if(acl.identity!==input.acl.identity||input.acl.batches.some(id=>!acl.batches.includes(id)))fail(409,"Analytics authorization changed");
  const current=await readAnalyticsDocuments(db,actor,scope,input.documents.map(d=>d.id),full);
  const hashes=new Map(current.map(d=>[d.id,d.fingerprint]));
  if(current.length!==input.documents.length||input.documents.some(d=>hashes.get(d.id)!==d.fingerprint))fail(409,"Analytics input changed or access was revoked");
  return {scope,dataRevision:await analyticsDataRevision(db,actor,scope)};
}
