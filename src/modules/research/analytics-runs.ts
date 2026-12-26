import { readPrecomputedEvidence } from './precomputed';
import { Readable } from "node:stream";
import { analyticsEvidenceContext } from "./analytics-context";
import { assertBrowserExportAllowed } from "../collection/index";
import { randomUUID } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import { AnalyticsModule, CreateAnalyticsRun, AnalyticsRunParams, RetryAnalyticsRun, type ModuleId } from "../../../packages/contracts/src/analytics";
import { IdempotencyHeaders } from "../../../packages/contracts/src/common";
import { Type } from "@sinclair/typebox";
import type { FastifyInstance } from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { refreshBrowserActor } from "../access/index";
import { compileAnalyticsScope } from "../content/index";
import { resolveAnalyticsScopeAccess } from "./scope";
import { REDDIT_FOUNDED_AT, normalizeScope } from "../../shared/analytics-scope";
import { canonical } from "../../shared/canonical";
import { fail } from "../../shared/errors";
import { transaction } from "../../storage/db";
import { withResearchRead } from "./read-gate";
import { lockTaskSource, requireViewerTaskCapacity } from "./tasks";
import { renewResearchLease } from "./lease";
import type { CpuExecutor, CpuJob } from "../../platform/cpu-executor";
import { MODULE_METHODS, MODULE_ORDER, documentReference, type CompactEvidenceEntry, type ModuleOutput } from "./analytics-engine";
import { ALL_INPUT_BYTES, SAMPLED_INPUT_BYTES, MAX_DOCUMENT_BYTES, analyticsCoverage, analyticsHash, exactAnalyticsModule, extractQuerySeedTerms, loadAnalyticsInput, prepareAnalyticsFeatures, readAnalyticsDocuments, validateAnalyticsInput, type AnalyticsInput, type ManifestEntry } from "./analytics-input";
import { scoreBilingualSentiment } from "../../shared/text/sentiment";

type ModuleState = { moduleId: ModuleId; parameters: AnalyticsModule["parameters"]; methodVersion: string; status: "queued"|"running"|"succeeded"|"failed"|"cancelled";
  resultId: string|null; cacheHit: boolean; error: {code:string;stage:string;retryable:boolean}|null };
type Summary = { modules: ModuleState[] };
type Row = { id:string; task_type:string; status:string; scope_hash:string; scope_json:CreateAnalyticsRun["scope"]; config_json:CreateAnalyticsRun;
  summary_json:Summary; dependencies_json:AnalyticsInput|null; execution_user_id:string; execution_session_id:string; execution_role:Actor["role"];
  lease_token:string; retry_count:number; sample_count:number; progress_pct:number; progress_stage:string; input_fingerprint:string|null;
  expires_at:Date; created_at:Date; finished_at:Date|null; error_message:string|null; request_hash:string };
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
type EvidenceRef = { resultId:string; moduleId:string; nodeId:string };
export function parseEvidenceRef(raw:string) {
  let ref: Partial<EvidenceRef> & {runId?:string; snapshotId?:string};
  try { ref=JSON.parse(raw); } catch { fail(422,"Invalid evidence reference"); }
  if (!ref || typeof ref.nodeId!=="string" || !ref.nodeId.trim() || Object.hasOwn(Object.prototype,ref.nodeId)
      || typeof ref.resultId!=="string" || typeof ref.moduleId!=="string") fail(422,"Invalid evidence reference");
  const {snapshotId,runId,resultId,moduleId,nodeId}=ref;
  if (typeof runId==="string" && uuid.test(runId) && uuid.test(resultId)
      && (snapshotId===undefined || (typeof snapshotId==="string" && uuid.test(snapshotId)))
      && MODULE_ORDER.includes(moduleId as ModuleId)) return {kind:"run" as const,runId,snapshotId,resultId,moduleId,nodeId};
  if (typeof snapshotId==="string" && (
    (/^overview:[\w-]+$/.test(snapshotId) && resultId==="statistics" && ["evidence","comparison","trends","facets"].includes(moduleId)) ||
    (/^[a-f0-9]{64}:(7|30|90)$/.test(snapshotId) && uuid.test(resultId) && ["topics","sentiment","pain_points"].includes(moduleId))
  )) return {kind:"precomputed" as const,snapshotId,resultId,moduleId,nodeId};
  fail(422,"Invalid evidence reference");
}
const identityActor=(row:Row):Actor=>({userId:row.execution_user_id,sessionId:row.execution_session_id,role:row.execution_role,clientKind:"browser",email:"",scopes:[],allowedSourceIds:null});
const failure=(error:unknown,stage:string)=>{
  const value=error as {code?:unknown;name?:string;statusCode?:number};
  const code=value.name==="AbortError"?"cancelled":value.name==="TimeoutError"?"execution_timeout":
    typeof value.code==="string"?value.code:value.statusCode===409?"input_changed":"execution_failed";
  return {code,stage,retryable:true};
};
function initialSummary(body:CreateAnalyticsRun):Summary {return {modules:MODULE_ORDER.filter(id=>body.modules.some(m=>m.id===id)).map(id=>{
  const module=body.modules.find(m=>m.id===id)!;return {moduleId:id,parameters:module.parameters,methodVersion:MODULE_METHODS[id],status:"queued",resultId:null,cacheHit:false,error:null};})};}
async function loadOwnedRow(db:Pool|PoolClient,actor:Actor,id:string,lock=false) {
  const {rows:[row]}=await db.query<Row>(`SELECT * FROM intel_research_task WHERE id=$1 AND task_type='analysis' AND adhoc_owner_id=$2${lock?" FOR UPDATE":""}`,[id,actor.userId]);
  if(!row)fail(404,"Analysis run not found");if(row.expires_at.getTime()<=Date.now())fail(410,"Analysis run expired");
  return row;
}
async function loadOwned(db:Pool|PoolClient,actor:Actor,id:string,lock=false) {
  const row=await loadOwnedRow(db,actor,id,lock);
  await resolveAnalyticsScopeAccess(db,actor,row.scope_json);
  return row;
}
async function loadManifest(db:PoolClient,row:Row):Promise<AnalyticsInput & { manifest: ManifestEntry[] }>{
  if(!row.dependencies_json)fail(409,"Analysis input is not ready");
  const {rows}=await db.query<{findings_json:ManifestEntry & { ord?: number }}>("SELECT findings_json FROM intel_research_task_item WHERE task_id=$1 ORDER BY COALESCE((findings_json->>'ord')::int, 0), content_id",[row.id]);
  if(rows.length!==row.sample_count)fail(409,"Analysis input manifest changed");
  const manifest=rows.map(r=>({id:r.findings_json.id,fingerprint:r.findings_json.fingerprint,engagement:r.findings_json.engagement??0,ts:r.findings_json.ts??null,kind:r.findings_json.kind??"post"}));
  return {...row.dependencies_json,documents:[],manifest};
}
async function snapshot(db:PoolClient,row:Row,actor:Actor):Promise<AnalyticsInput>{
  const meta=await loadManifest(db,row);
  const full=meta.coverage==='all';
  const scope=await compileAnalyticsScope(db,actor,meta.scope,resolveAnalyticsScopeAccess,new Date(meta.snapshotAt),{checkFeatureCoverage:false,coverageAll:full});
  return { ...meta, documents: await readManifestDocuments(db, actor, scope, meta.manifest, full) };
}
async function readManifestDocuments(
  db: PoolClient, actor: Actor, scope: Awaited<ReturnType<typeof compileAnalyticsScope>>, manifest: ManifestEntry[], full: boolean,
) {
  const docsMap=new Map<string,AnalyticsInput["documents"][number]>();
  const ids=manifest.map(m=>m.id);
  for(let offset=0;offset<ids.length;offset+=2000){
    for(const d of await readAnalyticsDocuments(db,actor,scope,ids.slice(offset,offset+2000),full))docsMap.set(d.id,d);
  }
  return ids.map(id => docsMap.get(id) ?? fail(409, "Analytics input changed or access was revoked"));
}
async function freezeInput(pool:Pool,row:Row,token:string,input:AnalyticsInput){
  await transaction(pool,async db=>{
    await db.query("SET LOCAL statement_timeout='20000'");
    const gate=await db.query("SELECT id FROM intel_research_task WHERE id=$1 AND status='running' AND lease_token=$2 AND lease_until>clock_timestamp() FOR UPDATE",[row.id,token]);
    if(!gate.rowCount)fail(409,"Analysis lease lost");
    await db.query("DELETE FROM intel_research_task_item WHERE task_id=$1",[row.id]);
    const manifest=input.documents.map((d,ord)=>({ord,id:d.id,fingerprint:d.fingerprint,engagement:d.engagement,ts:d.ts,kind:d.kind}));
    for(let offset=0;offset<manifest.length;offset+=5000){
      const batch=manifest.slice(offset,offset+5000);
      await db.query(`INSERT INTO intel_research_task_item(task_id,content_id,findings_json)
        SELECT $1,u.cid,u.j FROM UNNEST($2::uuid[],$3::jsonb[]) AS u(cid,j)`,
        [row.id,batch.map(b=>b.id),batch.map(b=>JSON.stringify(b))]);
    }
    await db.query(`UPDATE intel_research_task SET dependencies_json=$3,input_fingerprint=$4,sample_count=$5,scope_json=$6,data_version=$7 WHERE id=$1 AND lease_token=$2`,
      [row.id,token,JSON.stringify({...input,documents:[],manifest:undefined}),input.fingerprint,input.documents.length,input.scope,input.dataRevision]);
  });
}
const moduleCacheKey=(input:AnalyticsInput,state:ModuleState)=>analyticsHash([input.fingerprint,state.moduleId,state.parameters,state.methodVersion,input.exact[state.moduleId]??{}]);
async function saveModule(pool:Pool,row:Row,token:string,summary:Summary,state:ModuleState,input:AnalyticsInput,output:ModuleOutput,cache?:{id:string;response_json:unknown}){
  const resultId=randomUUID();
  const nodeKeys=output.compactNodes?Object.keys(output.compactNodes):Object.keys(output.nodes);
  const evidence=gzipSync(JSON.stringify(output.compactNodes?{__v:2,nodes:output.compactNodes}:output.nodes));
  await transaction(pool,async db=>{
    await db.query("SET LOCAL statement_timeout='15000'");await db.query("SET LOCAL lock_timeout='2000'");
    const gate=await db.query(`SELECT id FROM intel_research_task WHERE id=$1 AND status='running' AND lease_token=$2 AND lease_until>clock_timestamp() FOR UPDATE`,[row.id,token]);
    if(!gate.rowCount)fail(409,"Analysis lease lost before publication");
    state.resultId=resultId;state.status="succeeded";state.cacheHit=Boolean(cache);state.error=null;
    const semantic = output.data.semantic as { status: string } | undefined;
    const degraded = semantic && ["memory", "timeout", "unavailable"].includes(semantic.status);
    const key=degraded ? null : moduleCacheKey(input,state);
    const response=cache?.response_json??{data:output.data,evidenceRefs:nodeKeys.map(nodeId=>({nodeId,coverage:input.coverage==='all'?'complete_scope':'selected_inputs'})),coverage:{mode:input.coverage,totalScopedCount:input.total,fullText:input.coverage==='all',complete:input.coverage==='all'&&input.documents.length===input.total,
      eligibleTextCount:input.eligibleTextCount,selectedCount:input.documents.length,
      fitPopulation:state.moduleId==="topics"?(output.data.fitPopulation??input.documents.length):null,assignedPopulation:output.data.assignedPopulation??null,unclassifiedCount:output.data.unclassifiedCount??null,
      omittedStrata:input.strata.filter(s=>!s.sampledCount),truncatedByByteBudget:input.truncatedByByteBudget}};
    const responseJson = JSON.stringify(response);
    await db.query(`INSERT INTO intel_research_analysis_result(id,owner_user_id,kind,fingerprint,request_hash,scope_json,dependencies_json,response_json,stored_bytes,expires_at,task_id,module_key)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,[resultId,row.execution_user_id,state.moduleId,input.fingerprint,analyticsHash(state.parameters),input.scope,
      {inputSnapshotId:row.config_json.inputSnapshotId??row.id},responseJson,evidence.length+Buffer.byteLength(responseJson),row.expires_at,row.id,key]);
    if(cache)await db.query(`INSERT INTO intel_research_analysis_evidence(result_id,bucket,index_bytes) SELECT $1,bucket,index_bytes FROM intel_research_analysis_evidence WHERE result_id=$2`,[resultId,cache.id]);
    else await db.query("INSERT INTO intel_research_analysis_evidence(result_id,bucket,index_bytes) VALUES($1,0,$2)",[resultId,evidence]);
    if(cache)await db.query(`UPDATE intel_research_task_item ti SET
      sentiment_label=CASE WHEN $3='sentiment' THEN original.sentiment_label ELSE ti.sentiment_label END,
      sentiment_score=CASE WHEN $3='sentiment' THEN original.sentiment_score ELSE ti.sentiment_score END,
      topic_index=CASE WHEN $3='topics' THEN original.topic_index ELSE ti.topic_index END,
      topic_score=CASE WHEN $3='topics' THEN original.topic_score ELSE ti.topic_score END
      FROM intel_research_analysis_result r JOIN intel_research_task_item original ON original.task_id=r.task_id
      WHERE r.id=$2 AND ti.task_id=$1 AND ti.content_id=original.content_id`,[row.id,cache.id,state.moduleId]);
    if(output.assignments?.length)await db.query(`UPDATE intel_research_task_item ti SET sentiment_label=COALESCE(v->>'sentimentLabel',ti.sentiment_label),
      sentiment_score=COALESCE((v->>'sentimentScore')::float8,ti.sentiment_score),topic_index=COALESCE((v->>'topicIndex')::int,ti.topic_index),
      topic_score=COALESCE((v->>'topicScore')::float8,ti.topic_score) FROM jsonb_array_elements($2::jsonb) v WHERE ti.task_id=$1 AND ti.content_id=(v->>'contentId')::uuid`,[row.id,JSON.stringify(output.assignments)]);
    await db.query("UPDATE intel_research_task SET summary_json=$3,updated_at=now(),progress_pct=$4 WHERE id=$1 AND lease_token=$2",[row.id,token,summary,20+Math.floor(summary.modules.filter(m=>m.status==="succeeded").length/summary.modules.length*75)]);
  });
}
export function createAnalyticsRuntime(pool:Pool,control:Pool,cpu:CpuExecutor,onError:(e:unknown)=>void){
  let stopped=false,pending:Promise<void>|undefined,timer:ReturnType<typeof setInterval>|undefined;
  const controllers=new Map<string,AbortController>();
  const runs=new Set<Promise<void>>();
  const activeTypes=new Map<string,string>();
  async function execute(row:Row,token:string){
    const controller=new AbortController();controllers.set(row.id,controller);
    let renewal:Promise<unknown>|undefined;
    const heartbeat=setInterval(()=>{if(renewal)return;renewal=renewResearchLease(control,row.id,token).then(valid=>{if(!valid)controller.abort();},()=>controller.abort()).finally(()=>{renewal=undefined;});},5000);heartbeat.unref();
    try{
      if(row.task_type==="cpu_job"){
        const job=row.config_json as unknown as CpuJob<unknown>;
        const result=await cpu.run({...job,preAdmitted:true},controller.signal);
        await control.query(`UPDATE intel_research_task SET status='succeeded',summary_json=$3,progress_pct=100,finished_at=now(),lease_token=NULL,lease_until=NULL WHERE id=$1 AND lease_token=$2 AND status='running' AND lease_until>clock_timestamp()`,[row.id,token,JSON.stringify({value:result})]);return;
      }
      // Runs admitted before explicit all-coverage defaults keep their recorded sampling intent.
      row.config_json={...row.config_json,coverage:row.config_json.coverage??'sampled'};
      const actor=await refreshBrowserActor(pool,identityActor(row));
      let input:AnalyticsInput;
      if(row.dependencies_json){input=await transaction(pool,db=>snapshot(db,row,actor));}
      else if(row.config_json.inputSnapshotId){
        input=await withResearchRead(signal=>transaction(pool,async db=>{await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
          const original=await loadOwned(db,actor,row.config_json.inputSnapshotId!);return snapshot(db,original,actor);},signal),controller.signal);
        if(row.config_json.supplementBatchId && row.config_json.supplementBatchId!==input.supplement?.batchId)fail(422,"inputSnapshotId fixes the supplement batch");
        const normalized=normalizeScope(row.config_json.scope,actor.userId,new Date(input.snapshotAt),input.coverage==='all'?'async_all':'instant');
        if(normalized.scopeKey!==input.scopeKey)fail(422,"inputSnapshotId requires the same Scope");
        if((row.config_json.coverage??input.coverage)!==input.coverage || (row.config_json.sampling?.sampleLimit!==undefined&&row.config_json.sampling.sampleLimit!==input.sampleLimit) || (row.config_json.sampling?.seed!==undefined&&row.config_json.sampling.seed!==input.seed))fail(422,"inputSnapshotId fixes coverage and sampling");
        await freezeInput(pool,row,token,input);
      }else{
        const db=await pool.connect();try{await prepareAnalyticsFeatures(db,actor,row.scope_json,controller.signal,row.config_json.modules.some(m=>m.id==="facets"&&m.parameters.dimensions.includes("intent")),analyticsCoverage(row.config_json)==='all');}finally{db.release();}
        input=await withResearchRead(signal=>transaction(pool,db=>loadAnalyticsInput(db,actor,row.config_json),signal),controller.signal);
        await freezeInput(pool,row,token,input);
      }
      const summary=row.summary_json??initialSummary(row.config_json);
      for(const state of summary.modules){
        controller.signal.throwIfAborted();if(!["queued","running"].includes(state.status))continue;
        state.status="running";
        await control.query("UPDATE intel_research_task SET summary_json=$3,progress_stage=$4 WHERE id=$1 AND lease_token=$2 AND status='running'",[row.id,token,summary,state.moduleId]);
        try{
          const module=row.config_json.modules.find(m=>m.id===state.moduleId)!;
          if(["trends","facets","comparison"].includes(state.moduleId) && input.exactParameters[state.moduleId]!==analyticsHash(module.parameters)) {
            input.exact[state.moduleId]=await withResearchRead(signal=>transaction(pool,async db=>{await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
              const valid=await validateAnalyticsInput(db,await refreshBrowserActor(db,actor),input,input.coverage==='all');
              if(valid.dataRevision!==input.dataRevision)fail(409,"Input changed; create a new snapshot for new SQL parameters");
              return exactAnalyticsModule(db,actor,valid.scope,module);
            },signal),controller.signal);
            input.exactParameters[state.moduleId]=analyticsHash(module.parameters);
            await pool.query("UPDATE intel_research_task SET dependencies_json=$3 WHERE id=$1 AND lease_token=$2 AND status='running'",[row.id,token,JSON.stringify({...input,documents:[],manifest:undefined})]);
          }
          const {rows:[cache]}=await pool.query<{id:string;response_json:unknown}>(`SELECT id,response_json FROM intel_research_analysis_result WHERE owner_user_id=$1 AND module_key=$2 AND expires_at>now() AND response_json IS NOT NULL ORDER BY created_at DESC LIMIT 1`,[actor.userId,moduleCacheKey(input,state)]);
          const output=cache?{data:{},nodes:{}}:await cpu.run<ModuleOutput>({sourceEntry:"src/modules/research/analytics-engine.ts",compiledEntry:"dist/src/modules/research/analytics-engine.js",
            workerData:{module,documents:input.documents,exact:{...input.exact[state.moduleId],totalScopedCount:input.total,populationBeforeFilter:input.beforeFilterTotal},
              compactNodes:input.documents.length>1000,propagationMode:input.scope.filters?.propagationMode,seedTerms:extractQuerySeedTerms(input.scope.query)},
            timeoutMs:120000,lane:"background",preAdmitted:true},controller.signal);
          await withResearchRead(signal=>transaction(pool,async db=>{await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");await validateAnalyticsInput(db,await refreshBrowserActor(db,actor),input,input.coverage==='all');},signal),controller.signal);
          controller.signal.throwIfAborted();await saveModule(pool,row,token,summary,state,input,output,cache);
        }catch(error){if(controller.signal.aborted)throw error;state.status="failed";state.resultId=null;state.cacheHit=false;state.error=failure(error,state.moduleId);
          await control.query("UPDATE intel_research_task SET summary_json=$3 WHERE id=$1 AND lease_token=$2 AND status='running'",[row.id,token,summary]);}
      }
      const succeeded=summary.modules.filter(m=>m.status==="succeeded").length;
      await control.query(`UPDATE intel_research_task SET status=$3,summary_json=$4,progress_pct=100,progress_stage='completed',finished_at=now(),lease_token=NULL,lease_until=NULL,updated_at=now()
        WHERE id=$1 AND lease_token=$2 AND status='running' AND lease_until>clock_timestamp()`,[row.id,token,succeeded===summary.modules.length?"succeeded":succeeded?"partial":"failed",summary]);
    }catch(error){
      if(row.task_type==="analysis")for(const state of row.summary_json.modules)if(state.status!=="succeeded"){state.status="failed";state.error=failure(error,"input");}
      if(stopped)await control.query("UPDATE intel_research_task SET status='queued',lease_token=NULL,lease_until=NULL WHERE id=$1 AND lease_token=$2 AND status='running'",[row.id,token]);
      else await control.query(`UPDATE intel_research_task SET status='failed',error_message=$3,failure_code=$4,finished_at=now(),lease_token=NULL,lease_until=NULL,
        summary_json=$5::jsonb WHERE id=$1 AND lease_token=$2 AND status='running'`,
        [row.id,token,(error as Error).message,failure(error,"input").code,JSON.stringify(row.task_type==="cpu_job"?{error:{message:(error as Error).message,statusCode:(error as {statusCode?:number}).statusCode??503}}:row.summary_json)]);
    }finally{clearInterval(heartbeat);await renewal;controllers.delete(row.id);}
  }
  const wake=()=>{if(stopped||pending||runs.size>=2)return;pending=(async()=>{
    const token=randomUUID();const {rows:[row]}=await control.query<Row>(`WITH candidate AS (
      SELECT id FROM intel_research_task WHERE task_type IN ('analysis','cpu_job') AND expires_at>now()
        AND (status='queued' OR (status='running' AND lease_until<=clock_timestamp())) AND NOT(task_type=ANY($2::text[]))
      ORDER BY (task_type='cpu_job') DESC,created_at,id FOR UPDATE SKIP LOCKED LIMIT 1)
      UPDATE intel_research_task t SET status='running',lease_token=$1,lease_until=clock_timestamp()+interval '30 seconds',started_at=COALESCE(started_at,now()),progress_stage='input',progress_pct=10
      FROM candidate WHERE t.id=candidate.id RETURNING t.*`,[token,[...activeTypes.values()]]);
    if(row){
      activeTypes.set(row.id,row.task_type);
      const run=execute(row,token).catch(onError).finally(()=>{runs.delete(run);activeTypes.delete(row.id);});runs.add(run);
    }
  })().catch(onError).finally(()=>{pending=undefined;});};
  return {start(){timer=setInterval(wake,250);timer.unref();wake();},async stop(){stopped=true;clearInterval(timer);await pending;for(const c of controllers.values())c.abort();await Promise.all(runs);}};
}
function status(row:Row){return {runId:row.id,status:row.status,scopeKey:row.scope_hash,inputSnapshotId:row.dependencies_json?(row.config_json.inputSnapshotId??row.id):null,
  modules:row.summary_json.modules,progressPct:row.progress_pct,stage:row.progress_stage,errorMessage:row.error_message,
  createdAt:row.created_at.toISOString(),expiresAt:row.expires_at.toISOString()};}
export async function submitAnalyticsRun(pool:Pool,actor:Actor,body:CreateAnalyticsRun,key:string){
  if(new Set(body.modules.map(m=>m.id)).size!==body.modules.length)fail(422,"Choose each analysis module once");
  for(const m of body.modules)if(m.id==="comparison"&&(new Set(m.parameters.groups.map(g=>g.id)).size!==m.parameters.groups.length||new Set(m.parameters.attributes?.map(a=>a.id)).size!==(m.parameters.attributes?.length??0)))fail(422,"Comparison IDs must be unique");
  const hash=analyticsHash(body);
  body={...body,coverage:analyticsCoverage(body)};
  return transaction(pool,async db=>{
    const source = { adhocOwnerId: actor.userId };
    await lockTaskSource(db, actor, source);
    const currentActor=await refreshBrowserActor(db,actor);
    const {rows:[old]}=await db.query<Row>("SELECT * FROM intel_research_task WHERE adhoc_owner_id=$1 AND created_by_user_id=$1 AND idempotency_key=$2",[actor.userId,key]);
    if(old){if(old.request_hash!==hash)fail(409,"Idempotency-Key reused with different input");return status(await loadOwned(db,currentActor,old.id));}
    if(analyticsCoverage(body)==='all' && body.sampling)fail(422,'Sampling parameters require explicit coverage:sampled');
    const scope=await compileAnalyticsScope(db,currentActor,body.scope,resolveAnalyticsScopeAccess,new Date(),{prepareFeatures:true,coverageAll:analyticsCoverage(body)==='all'});
    if (currentActor.role === "viewer") await requireViewerTaskCapacity(db, source, "Too many active analysis runs");
    const id=randomUUID();const {rows:[row]}=await db.query<Row>(`INSERT INTO intel_research_task(id,scope_kind,adhoc_owner_id,created_by_user_id,task_type,scope_hash,scope_json,config_json,data_version,algorithm_version,
      sample_limit,summary_json,execution_user_id,execution_session_id,execution_role,idempotency_key,request_hash)
      VALUES($1,'adhoc',$2,$2,'analysis',$3,$4,$5,'pending','analytics-v3',$6,$7,$2,$8,$9,$10,$11) RETURNING *`,
      [id,actor.userId,scope.scopeKey,body.scope,body,analyticsCoverage(body)==='all'?null:body.sampling?.sampleLimit??5000,initialSummary(body),actor.sessionId,actor.role,key,hash]);
    return status(row);
  });
}
export async function readAnalyticsResults(pool:Pool,actor:Actor,id:string,module?:string){
  return (await readResultSnapshot(pool, actor, id, module, "results")).result;
}
async function readResultSnapshot(pool: Pool, actor: Actor, id: string, module: string | undefined, mode: "results" | "export") {
  return withResearchRead(signal=>transaction(pool,async db=>{
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const current = await refreshBrowserActor(db, actor);
    if (mode === "export") await assertBrowserExportAllowed(db, current);
    const row = await loadOwnedRow(db, current, id);
    // freezeInput stores the same scope on the task and the snapshot. Validation
    // resolves it once, retaining both access checks for divergent legacy rows.
    if (!row.dependencies_json || canonical(row.scope_json) !== canonical(row.dependencies_json.scope)) {
      await resolveAnalyticsScopeAccess(db, current, row.scope_json);
    }
    const input = row.dependencies_json?.dbDigest ? row.dependencies_json : await loadManifest(db, row);
    const valid = await validateAnalyticsInput(db, current, input, input.coverage === "all", {
      taskId: row.id, sampleCount: row.sample_count,
    });
    const states=row.summary_json.modules.filter(m=>module===undefined||m.moduleId===module);
    if(module!==undefined&&!states.length)fail(422,"Module was not selected for this run");
    const resultIds = states.flatMap(state => state.resultId ? [state.resultId] : []);
    const results = new Map<string, Record<string, unknown>>();
    if (resultIds.length) {
      const { rows } = await db.query<{ id: string; response_json: Record<string, unknown> }>(
        `SELECT id,response_json FROM intel_research_analysis_result
         WHERE task_id=$1 AND owner_user_id=$2 AND id=ANY($3::uuid[]) AND expires_at>now()`,
        [row.id, current.userId, resultIds]);
      for (const result of rows) results.set(result.id, result.response_json);
    }
    if (states.some(state => state.status === "succeeded" && (!state.resultId || !results.has(state.resultId))))
      fail(410, "Analysis result is no longer available");
    const result = {schemaVersion:"analytics-v3",scopeKey:input.scopeKey,resolvedScope:input.scope,inputSnapshotId:row.config_json.inputSnapshotId??id,snapshotAt:input.snapshotAt,
      window:input.window,aclRevision:input.aclRevision,dataRevision:input.dataRevision,execution:{layer:"async",parameters:row.config_json,coverage:input.coverage},
      scopeCoverage:{state:"ready",upstreamCoverage:"unknown",basis:input.supplement?"stored_with_confirmed_batch":"authorized_stored",supplement:input.supplement??null,otherStoredCount:input.total-(input.supplement?.matchedCount??0),totalScopedCount:input.total,storedPosts:input.counts.posts,storedComments:input.counts.comments,storedArticles:input.counts.articles,missingBuckets:0},
      freshness:{state:valid.dataRevision===input.dataRevision?"fresh":"stale",generatedAt:row.finished_at?.toISOString()??null},sampling:{mode:input.coverage,sampleLimit:input.sampleLimit,seed:input.seed,strata:input.strata,inputBytes:input.inputBytes},
      modules:states.map(s=>{const saved=s.resultId ? results.get(s.resultId) : undefined;return {...s,...saved,inputSnapshotId:row.config_json.inputSnapshotId??id,
        evidenceRefs:((saved?.evidenceRefs??[]) as Array<{nodeId:string;coverage:string}>).map(ref=>({...ref,runId:id,resultId:s.resultId,moduleId:s.moduleId}))};})};
    // Hydrate in the same snapshot as the digest check, then release the connection before streaming.
    const documents = mode === "export"
      ? await readManifestDocuments(db, current, valid.scope, input.manifest ?? (await loadManifest(db, row)).manifest, input.coverage === "all")
      : [];
    return { result, documents };
  },signal));
}
export async function analyticsRunRoutes(app:FastifyInstance,pool:Pool){
  const api=app.withTypeProvider<TypeBoxTypeProvider>();const auth={auth:{access:"authenticated" as const,browserOnly:true}};
  api.get("/v1/analytics/modules",{config:auth},async()=>({schemaVersion:"analytics-v3",modules:MODULE_ORDER.map(id=>({id,methodVersion:MODULE_METHODS[id],status:"available",parametersSchema:AnalyticsModule.anyOf.find(s=>s.properties.id.const===id)?.properties.parameters})),
    budgets:{defaultCoverage:'all',sampleLimit:{default:5000,min:20,max:20000},inputBytes:SAMPLED_INPUT_BYTES,
      allInputBytes:ALL_INPUT_BYTES,maxDocumentBytes:MAX_DOCUMENT_BYTES,allLimit:null,maxWindowDays:90,
      allEarliestDate:REDDIT_FOUNDED_AT,classificationVersion:"bilingual-clauses-need-v1"}}));
  api.post("/v1/analytics/runs",{config:auth,schema:{body:CreateAnalyticsRun,headers:IdempotencyHeaders}},async(req,reply)=>reply.code(202).send(await submitAnalyticsRun(pool,req.actor!,req.body,req.headers["idempotency-key"])));
  api.get("/v1/analytics/runs",{config:auth,schema:{querystring:Type.Object({scopeKey:Type.Optional(Type.String()),module:Type.Optional(Type.String()),status:Type.Optional(Type.String()),limit:Type.Optional(Type.Integer({minimum:1,maximum:100}))})}},async req=>{
    const {rows}=await pool.query<Row>(`SELECT * FROM intel_research_task WHERE task_type='analysis' AND adhoc_owner_id=$1 AND expires_at>now()
      AND ($2::text IS NULL OR scope_hash=$2) AND ($3::text IS NULL OR status=$3)
      AND ($4::text IS NULL OR config_json->'modules' @> jsonb_build_array(jsonb_build_object('id',$4::text))) ORDER BY created_at DESC,id DESC LIMIT $5`,[req.actor!.userId,req.query.scopeKey??null,req.query.status??null,req.query.module??null,req.query.limit??20]);
    return {items:rows.map(status)};
  });
  api.get("/v1/analytics/runs/:id",{config:auth,schema:{params:AnalyticsRunParams}},async req=>status(await loadOwned(pool,req.actor!,req.params.id)));
  api.get("/v1/analytics/runs/:id/results",{config:auth,schema:{params:AnalyticsRunParams,querystring:Type.Object({module:Type.Optional(Type.String())})}},async req=>readAnalyticsResults(pool,req.actor!,req.params.id,req.query.module));
  api.post("/v1/analytics/runs/:id/cancel",{config:auth,schema:{params:AnalyticsRunParams}},async req=>transaction(pool,async db=>{
    const row=await loadOwned(db,req.actor!,req.params.id,true);if(!["queued","running"].includes(row.status))return status(row);
    for(const m of row.summary_json.modules)if(m.status!=="succeeded"){m.status="cancelled";m.error=null;}
    const {rows:[updated]}=await db.query<Row>(`UPDATE intel_research_task SET status='cancelled',summary_json=$3,lease_token=NULL,lease_until=NULL,finished_at=now() WHERE id=$1 AND adhoc_owner_id=$2 AND status IN ('queued','running') RETURNING *`,[row.id,req.actor!.userId,row.summary_json]);return status(updated??row);
  }));
  api.post("/v1/analytics/runs/:id/retry",{config:auth,schema:{params:AnalyticsRunParams,body:RetryAnalyticsRun}},async(req,reply)=>reply.code(202).send(await transaction(pool,async db=>{
    const source = { adhocOwnerId: req.actor!.userId };
    await lockTaskSource(db, req.actor!, source);
    const currentActor=await refreshBrowserActor(db,req.actor!);
    const row=await loadOwned(db,currentActor,req.params.id,true);if(["queued","running"].includes(row.status))fail(409,"Run is active");
    if (currentActor.role === "viewer") await requireViewerTaskCapacity(db, source, "Too many active analysis runs");
    if(row.dependencies_json){const input=await loadManifest(db,row);await validateAnalyticsInput(db,currentActor,input,input.coverage==='all');}
    const selected=req.body.modules??row.summary_json.modules.filter(m=>m.status==="failed"||m.status==="cancelled").map(m=>m.moduleId);
    if(!selected.length||selected.some(id=>!row.summary_json.modules.some(m=>m.moduleId===id&&["failed","cancelled"].includes(m.status))))fail(422,"Select failed or cancelled modules");
    for(const m of row.summary_json.modules)if(selected.includes(m.moduleId)){m.status="queued";m.error=null;}
    const {rows:[updated]}=await db.query<Row>(`UPDATE intel_research_task SET status='queued',summary_json=$3,retry_count=retry_count+1,execution_session_id=$4,execution_role=$5,
      progress_pct=0,progress_stage='queued',error_message=NULL,failure_code=NULL,finished_at=NULL,updated_at=now() WHERE id=$1 AND adhoc_owner_id=$2 RETURNING *`,[row.id,req.actor!.userId,row.summary_json,req.actor!.sessionId,req.actor!.role]);return status(updated);
  })));
  api.get("/v1/analytics/runs/:id/export",{config:auth,schema:{params:AnalyticsRunParams,querystring:Type.Object({format:Type.Optional(Type.Union([Type.Literal("json"),Type.Literal("markdown")])),module:Type.Optional(Type.String())})}},async(req,reply)=>{
    const { result, documents } = await readResultSnapshot(pool, req.actor!, req.params.id, req.query.module, "export");
    async function* chunks(){
      if(req.query.format==="markdown"){
        yield `# Analysis ${req.params.id}\n\n\`\`\`json\n${JSON.stringify(result,null,2)}\n\`\`\`\n\n## Evidence\n`;
        for(const doc of documents){if(reply.raw.destroyed)return;yield `\n\`\`\`json\n${JSON.stringify(doc)}\n\`\`\`\n`;}
        yield "\n<!-- siftline-evidence-export:complete -->\n";
      }else{
        yield JSON.stringify(result).slice(0,-1)+',"evidence":[';let first=true;
        for(const doc of documents){if(reply.raw.destroyed)return;yield (first?"":",")+JSON.stringify(doc);first=false;}
        yield '],"complete":true}';
      }
    }
    return reply.type(req.query.format==="markdown"?"text/markdown; charset=utf-8":"application/json; charset=utf-8").send(Readable.from(chunks()));
  });
  const MEASURED_CUE=/\b\d+(?:\.\d+)?\s*(?:ms|s|sec|min|hr|hours?|days?|weeks?|months?|years?|gb|mb|kb|tb|mah|wh|w|hz|fps|%|usd|\$|元|小时|分钟|天|个月|年|度|毫升|ml|oz|l|kg|g)\b/i;
  api.get("/v1/analytics/evidence",{config:{auth:{access:'public_read',browserOnly:true}},schema:{querystring:Type.Object({
    ref:Type.String({maxLength:4000}),after:Type.Optional(Type.String()),
    sort:Type.Optional(Type.Union([Type.Literal("relevance"),Type.Literal("score"),Type.Literal("time")])),
    polarity:Type.Optional(Type.Union([Type.Literal("pro"),Type.Literal("con"),Type.Literal("counter"),Type.Literal("mixed")])),
    role:Type.Optional(Type.Union([Type.Literal("first"),Type.Literal("measured"),Type.Literal("counter")])),
    limit:Type.Optional(Type.Integer({minimum:1,maximum:100})),
  })}},async req=>{
    const ref=parseEvidenceRef(req.query.ref);
    if(ref.kind==="precomputed")return readPrecomputedEvidence(pool,req.actor!,ref,req.query.after,req.query.limit);
    return transaction(pool,async db=>{
      await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const row=await loadOwned(db,req.actor!,ref.runId);
      if(ref.snapshotId && ref.snapshotId!==(row.config_json.inputSnapshotId??row.id))fail(422,"Evidence snapshot does not match run");
      const meta=await loadManifest(db,row);
      const full=meta.coverage==='all';
      const valid=await validateAnalyticsInput(db,req.actor!,meta,full);
      const {rows:[saved]}=await db.query<{index_bytes:Buffer}>(`SELECT e.index_bytes FROM intel_research_analysis_evidence e JOIN intel_research_analysis_result r ON r.id=e.result_id
        WHERE r.id=$1 AND r.task_id=$2 AND r.kind=$3 AND r.expires_at>now() AND e.bucket=0`,[ref.resultId,ref.runId,ref.moduleId]);
      if(!saved)fail(404,"Evidence result not found");
      const parsed=JSON.parse(gunzipSync(saved.index_bytes).toString()) as unknown;
      type LightEntry={index:number;id:string;engagement:number;ts:string|null;compact?:CompactEvidenceEntry;legacy?:ModuleOutput["nodes"][string][number]};
      let entries:LightEntry[];
      if(parsed && typeof parsed==="object" && "__v" in parsed && (parsed as {__v?:number}).__v===2){
        const v2Nodes=(parsed as {__v:2;nodes:Record<string,CompactEvidenceEntry[]>}).nodes;
        const rawRefs=v2Nodes?.[ref.nodeId];if(!rawRefs)fail(422,"Evidence node not found");
        entries=rawRefs.map((compact:CompactEvidenceEntry,index:number)=>{const ord=typeof compact==="number"?compact:compact[0];const m=meta.manifest[ord];if(!m)fail(409,"Evidence manifest ordinal out of range");return {index,id:m.id,engagement:m.engagement,ts:m.ts,compact};});
      }else{
        const rawRefs=(parsed as ModuleOutput["nodes"])[ref.nodeId];if(!rawRefs)fail(422,"Evidence node not found");
        const byId=new Map(meta.manifest.map(m=>[m.id,m]));
        entries=rawRefs.map((legacy,index)=>{const m=byId.get(legacy.contentId);if(!m)fail(409,"Evidence document missing from manifest");return {index,id:m.id,engagement:m.engagement,ts:m.ts,legacy};});
      }
      const firstId=[...entries].sort((a,b)=>(a.ts??"9999").localeCompare(b.ts??"9999")||a.index-b.index)[0]?.id;
      if(req.query.sort==="score")entries.sort((a,b)=>b.engagement-a.engagement||a.index-b.index);
      if(req.query.sort==="time")entries.sort((a,b)=>(b.ts??"").localeCompare(a.ts??"")||a.index-b.index);
      const docsMap=new Map<string,AnalyticsInput["documents"][number]>();
      if(req.query.polarity||req.query.role){
        const uniqueIds=[...new Set(entries.map(e=>e.id))];
        for(let off=0;off<uniqueIds.length;off+=2000){
          for(const d of await readAnalyticsDocuments(db,req.actor!,valid.scope,uniqueIds.slice(off,off+2000),full))docsMap.set(d.id,d);
        }
        entries=entries.filter(e=>{
          const doc=docsMap.get(e.id);if(!doc)return false;
          const text=`${doc.title??""}\n${doc.body??""}`;
          if(req.query.polarity||req.query.role==="counter"){
            const s=scoreBilingualSentiment(text);
            const isMixed=s.label==="neutral";
            if(req.query.polarity==="pro"&&s.label!=="positive")return false;
            if((req.query.polarity==="con"||req.query.polarity==="counter")&&s.label!=="negative")return false;
            if(req.query.polarity==="mixed"&&!isMixed)return false;
            if(req.query.role==="counter"&&s.label!=="negative"&&!isMixed)return false;
          }
          if(req.query.role==="first"&&e.id!==firstId)return false;
          if(req.query.role==="measured"&&!MEASURED_CUE.test(text))return false;
          return true;
        });
      }
      const offset=req.query.after?entries.findIndex(e=>String(e.index)===req.query.after)+1:0;
      if(req.query.after&&offset===0)fail(422,"Evidence cursor not found");
      const page=entries.slice(offset,offset+(req.query.limit??20));
      const missingIds=[...new Set(page.map(e=>e.id).filter(id=>!docsMap.has(id)))];
      if(missingIds.length){
        for(const d of await readAnalyticsDocuments(db,req.actor!,valid.scope,missingIds,full))docsMap.set(d.id,d);
      }
      const pageIds=[...new Set(page.map(e=>e.id))];
      const context=await analyticsEvidenceContext(db,req.actor!,meta.scope,pageIds);
      return {total:entries.length,coverage:full?'complete_scope':'selected_inputs',items:page.map(e=>{
        const doc=docsMap.get(e.id);if(!doc)fail(409,"Analytics input changed or access was revoked");
        const reference=e.legacy??(typeof e.compact==="number"?documentReference(doc):documentReference(doc,e.compact![1]===0?"title":"body_text",e.compact![2],e.compact![3]));
        return {contentId:doc.id,kind:doc.kind,platform:doc.platform,community:doc.community,publishedAt:doc.publishedAt,title:doc.title,body:doc.body,reference,...context.get(doc.id)};
      }),next:offset+page.length<entries.length?String(page.at(-1)!.index):null};
    });
  });
}
