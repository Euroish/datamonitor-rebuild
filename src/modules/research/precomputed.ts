import { randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import type { Pool,PoolClient } from 'pg';
import type { Actor } from '../../../packages/contracts/src/access';
import type { Scope } from '../../../packages/contracts/src/analytics-scope';
import type { AnalyticsModule } from '../../../packages/contracts/src/analytics';
import type { CpuExecutor } from '../../platform/cpu-executor';
import { compileAnalyticsScope } from '../content/index';
import { loadPrecomputedEvidenceScope, precomputedEvidencePrincipal } from '../intelligence/index';
import { resolveAnalyticsScopeAccess } from './scope';
import { transaction } from '../../storage/db';
import { withHeavyRead } from '../../platform/heavy-sql';
import { fail } from '../../shared/errors';
import { analyticsEvidenceContext } from './analytics-context';
import { loadAnalyticsInput, readAnalyticsDocuments, validateAnalyticsInput, type AnalyticsInput } from './analytics-input';
import { MODULE_METHODS, documentReference, type ModuleOutput } from './analytics-engine';

export async function buildPrecomputedAnalysis(pool:Pool,actor:Actor,scope:Scope,key:string,cpu:CpuExecutor,abort?:AbortSignal){
  const modules:AnalyticsModule[]=[{id:'topics',parameters:{}},{id:'sentiment',parameters:{}},{id:'pain_points',parameters:{}}];
  const adaptiveLimit=scope.universe==='baseline30'?5000:2000;
  const input=await withHeavyRead(signal=>transaction(pool,db=>loadAnalyticsInput(db,actor,{scope,modules,coverage:'sampled',sampling:{mode:'stratified',sampleLimit:adaptiveLimit,seed:'precomputed-v4'}}),signal),abort);
  const results:Array<{id:string;module:AnalyticsModule;output:ModuleOutput;nodes:Buffer}>=[];
  for(const module of modules){const output=await cpu.run<ModuleOutput>({sourceEntry:'src/modules/research/analytics-engine.ts',compiledEntry:'dist/src/modules/research/analytics-engine.js',workerData:{module,documents:input.documents},timeoutMs:120000,lane:'background'},abort);
    results.push({id:randomUUID(),module,output,nodes:gzipSync(JSON.stringify(output.nodes))});}
  const documents=gzipSync(JSON.stringify(input.documents));
  return {async publish(db:PoolClient){
    // Snapshot publication invokes this inside the intelligence transaction.
    await db.query('DELETE FROM intel_research_analysis_result WHERE precomputed_key=$1',[key]);
    const receipts:unknown[]=[];
    for(const [index,result] of results.entries()){
      const coverage={eligibleTextCount:input.eligibleTextCount,selectedCount:input.documents.length,omittedStrata:input.strata.filter(s=>!s.sampledCount),truncatedByByteBudget:input.truncatedByByteBudget};
      const refs=Object.keys(result.output.nodes).map(nodeId=>({snapshotId:key,resultId:result.id,moduleId:result.module.id,nodeId}));
      const data={...result.output.data};
      // Large evidence arrays live in the evidence index; the first screen keeps representatives.
      if(Array.isArray(data.clusters))data.clusters=data.clusters.slice(0,12);
      const response={moduleId:result.module.id,resultId:result.id,status:'succeeded',dataRevision:input.dataRevision,aclRevision:input.aclRevision,methodVersion:MODULE_METHODS[result.module.id],parameters:result.module.parameters,coverage,data,evidenceRefs:refs};
      await db.query(`INSERT INTO intel_research_analysis_result(id,owner_user_id,kind,fingerprint,request_hash,scope_json,dependencies_json,response_json,stored_bytes,expires_at,precomputed_key)
        VALUES($1,$2,$3,$4,$4,$5,$6,$7,$8,now()+interval '30 days',$9)`,[result.id,actor.userId==='00000000-0000-0000-0000-000000000000'?null:actor.userId,result.module.id,input.fingerprint,input.scope,
        {...input,documents:[],inputResultId:results[0].id},response,result.nodes.length+(index===0?documents.length:0),key]);
      await db.query('INSERT INTO intel_research_analysis_evidence(result_id,bucket,index_bytes) VALUES($1,0,$2)',[result.id,result.nodes]);
      if(index===0)await db.query('INSERT INTO intel_research_analysis_evidence(result_id,bucket,index_bytes) VALUES($1,1,$2)',[result.id,documents]);
      receipts.push(response);
    }
    return receipts;
  }};
}
async function readStatisticsEvidence(pool:Pool,actor:Actor,ref:{snapshotId:string;resultId:string;moduleId:string;nodeId:string},after:string|undefined,limit:number){
  return withHeavyRead(signal=>transaction(pool,async db=>{
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const {principal,scope}=await loadPrecomputedEvidenceScope(db,actor,ref.snapshotId);
    let node:{type:string;dimension?:string;value?:string|null;at?:string;step?:number};
    try{node=JSON.parse(Buffer.from(ref.nodeId,'base64url').toString());}catch{fail(422,'Invalid statistics evidence node');}
    if(!node||!['scope','previous','time','facet'].includes(node.type))fail(422,'Invalid statistics evidence node');
    const frozen=scope.window as {from:string;to:string};
    let selected=scope;
    if(node.type==='previous'){const from=Date.parse(frozen.from),to=Date.parse(frozen.to);selected={...scope,window:{from:new Date(from-(to-from)).toISOString(),to:frozen.from}};}
    if(node.type==='time'){
      if(typeof node.at!=='string'||!Number.isFinite(Date.parse(node.at))||![21600000,86400000].includes(node.step!))fail(422,'Invalid time evidence node');
      const from=Math.max(Date.parse(frozen.from),Date.parse(node.at)),to=Math.min(Date.parse(frozen.to),Date.parse(node.at)+node.step!);
      if(from>=to)fail(422,'Time evidence falls outside the snapshot');
      selected={...scope,window:{from:new Date(from).toISOString(),to:new Date(to).toISOString()}};
    }
    const compiled=await compileAnalyticsScope(db,principal,selected,resolveAnalyticsScopeAccess);
    const values=[...compiled.compiled.values];let condition='TRUE';
    if(node.type==='facet'){
      const columns:Record<string,string>={platform:'platform',kind:'kind',language:'language',community:'community_name'};
      if(!node.dimension||!Object.hasOwn(columns,node.dimension)||(node.value!==null&&typeof node.value!=='string'))fail(422,'Invalid facet evidence node');
      values.push(node.value);condition=columns[node.dimension]+' IS NOT DISTINCT FROM $'+values.length+'::text';
    }
    const offset=after?Number(after):0;if(!Number.isSafeInteger(offset)||offset<0)fail(422,'Invalid evidence cursor');
    const total=Number((await db.query(compiled.cteSql+' SELECT count(*)::int n FROM scoped_content WHERE '+condition,values)).rows[0].n);
    const {rows}=await db.query<{id:string}>(compiled.cteSql+' SELECT id FROM scoped_content WHERE '+condition+' ORDER BY ts DESC,id LIMIT $'+(values.length+1)+' OFFSET $'+(values.length+2),[...values,limit,offset]);
    const documents=await readAnalyticsDocuments(db,principal,compiled,rows.map(r=>r.id),false);
    const byId=new Map(documents.map(d=>[d.id,d]));
    const context=await analyticsEvidenceContext(db,principal,selected,rows.map(r=>r.id));
    return {total,coverage:'complete_scope',items:rows.map(row=>{const d=byId.get(row.id)!;return {...d,contentId:d.id,reference:documentReference(d),...context.get(d.id)};}),next:offset+rows.length<total?String(offset+rows.length):null};
  },signal));
}

export async function readPrecomputedEvidence(pool:Pool,actor:Actor,ref:{snapshotId:string;resultId:string;moduleId:string;nodeId:string},after?:string,limit=20){
  if(ref.snapshotId.startsWith('overview:'))return readStatisticsEvidence(pool,actor,ref,after,limit);
  return transaction(pool,async db=>{
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const {row,principal}=await precomputedEvidencePrincipal(db,actor,ref.snapshotId.split(':')[0]);
    const {rows:[result]}=await db.query<{owner_user_id:string|null;dependencies_json:AnalyticsInput&{inputResultId:string};index_bytes:Buffer}>(`SELECT r.owner_user_id,r.dependencies_json,e.index_bytes FROM intel_research_analysis_result r
      JOIN intel_research_analysis_evidence e ON e.result_id=r.id AND e.bucket=0 WHERE r.id=$1 AND r.precomputed_key=$2 AND r.kind=$3 AND r.expires_at>now()
      AND r.owner_user_id IS NOT DISTINCT FROM $4::uuid`,[ref.resultId,ref.snapshotId,ref.moduleId,row.audience_id]);
    if(!result)fail(404,'Precomputed evidence not found');
    const {rows:[saved]}=await db.query<{index_bytes:Buffer}>('SELECT index_bytes FROM intel_research_analysis_evidence WHERE result_id=$1 AND bucket=1',[result.dependencies_json.inputResultId]);
    const documents=JSON.parse(gunzipSync(saved.index_bytes).toString()) as AnalyticsInput['documents'];
    const input={...result.dependencies_json,documents};
    await validateAnalyticsInput(db,principal,input,false);
    const nodes=JSON.parse(gunzipSync(result.index_bytes).toString()) as ModuleOutput['nodes'];
    const refs=nodes[ref.nodeId];if(!refs)fail(422,'Evidence node not found');
    const offset=after?Number(after):0;if(!Number.isSafeInteger(offset)||offset<0||offset>refs.length)fail(422,'Invalid evidence cursor');
    const byId=new Map(documents.map(d=>[d.id,d]));const page=refs.slice(offset,offset+limit);
    const context=await analyticsEvidenceContext(db,principal,input.scope,page.map(r=>r.contentId));
    return {total:refs.length,coverage:'selected_inputs',items:page.map(reference=>({...byId.get(reference.contentId),reference,...context.get(reference.contentId)})),next:offset+page.length<refs.length?String(offset+page.length):null};
  });
}
