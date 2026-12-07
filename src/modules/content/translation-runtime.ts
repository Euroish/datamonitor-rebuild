import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { Actor } from '../../../packages/contracts/src/access';
import type { TranslationFragmentDto } from '../../../packages/contracts/src/content';
import type { TextTranslator } from '../../platform/text-translator';
import { fail } from '../../shared/errors';
import { SEGMENT_VERSION, sha256 } from '../../shared/text/translation-segments';
import { transaction } from '../../storage/db';
import type { ContentVisibilityResolver } from './search';
import { loadTranslationSelection } from './translation-selection';

export type TranslationReference = { kind: 'content'|'research'; value: unknown };
export type TranslationTask = {id:string;user_id:string;version:string;provider:string;actor_json:Actor;reference_json:TranslationReference;fragments_json:TranslationFragmentDto[];work_keys:string[];background:boolean;status:string;error_code:string|null};
type Work = {key:string;text:string;source_lang:string;target_lang:string;status:string;lease_token:string;provider:string;translated_text:string|null;translated_at:Date|null;error_code:string|null;characters:number;started_at:Date|null};
type Options = { visibility?:ContentVisibilityResolver; validateResearch?:(pool:Pool,actor:Actor,value:unknown)=>Promise<TranslationFragmentDto[]>; dailyCharacterLimit?:number };

export function createContentTranslationRuntime(translator:TextTranslator,
  refreshActor:(db:PoolClient,actor:Actor)=>Promise<Actor>, modelVersion=process.env.MTRAN_MODEL_VERSION??'bergamot-v1', options:Options={}) {
  const version=`${SEGMENT_VERSION}:${modelVersion}`;
  const keyFor=(f:TranslationFragmentDto,model:string)=>sha256(JSON.stringify([f.sourceLang,f.targetLang,'fragment',model,f.text]));
  const key=(f:TranslationFragmentDto)=>keyFor(f,version);
  const runtime={
    version,key,refreshActor,translator,options,
    enabled:translator.enabled,provider:translator.provider,
    maxConcurrency:translator.maxConcurrency??2,
    async read(db:Pool|PoolClient,fragments:TranslationFragmentDto[],readVersion=version) {
      const needed=fragments.filter(f=>f.status==='deferred');if(!needed.length)return;
      const keys=[...new Set(needed.map(f=>keyFor(f,readVersion)))];
      const {rows}=await db.query<{content_hash:string;key_points_translated:string[];provider:string;updated_at:Date}>(`SELECT content_hash,key_points_translated,provider,updated_at FROM content_translation
        WHERE content_hash=ANY($1::text[]) AND target_lang='zh-CN' AND variant='fragment' AND prompt_version=$2 AND status='ready' AND updated_at>now()-interval '30 days'`,[keys,readVersion]);
      const cache=new Map(rows.map(r=>[r.content_hash,r]));
      const {rows:work}=await db.query<Work>('SELECT * FROM content_translation_work WHERE key=ANY($1::text[]) AND version=$2',[keys,readVersion]);
      const states=new Map(work.map(w=>[w.key,w]));
      for(const f of needed){const hash=keyFor(f,readVersion),hit=cache.get(hash),state=states.get(hash);
        if(hit){f.status='ready';f.translation=hit.key_points_translated[0];f.provider=hit.provider;f.translatedAt=hit.updated_at.toISOString();}
        else if(state?.status==='ready'&&state.translated_at&&state.translated_at.getTime()>Date.now()-30*86400000){f.status='ready';f.translation=state.translated_text;f.provider=state.provider;f.translatedAt=state.translated_at.toISOString();}
        else if(state&&['queued','running'].includes(state.status)){f.status='pending';f.retryAfterMs=500;}
        else if(state&&['failed','unknown'].includes(state.status)){f.status='unavailable';f.reason=state.status==='unknown'?'timeout':'failed';f.retryable=true;}
        else if(!translator.enabled){f.status='unavailable';f.reason='disabled';f.retryable=false;}
      }
    },
    async enqueue(db:PoolClient,actor:Actor,reference:TranslationReference,fragments:TranslationFragmentDto[],background=false){
      if(!translator.enabled)fail(503,'Translation is disabled');
      const missing=fragments.filter(f=>f.status==='deferred'||f.status==='pending'||(f.status==='unavailable'&&f.retryable));
      if(!missing.length)return {accepted:false,taskId:null,fragments};
      const unique=[...new Map(missing.map(f=>[key(f),f])).values()];
      if(fragments.length>40||fragments.reduce((n,f)=>n+Buffer.byteLength(f.text),0)>65536||unique.some(f=>Buffer.byteLength(f.text)>4096))fail(422,'Translation batch exceeds limits');
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended('translation-admit',0))");
      const {rows:[held]}=await db.query<{keys:string[]}>(`SELECT COALESCE(array_agg(DISTINCT k),'{}') keys FROM content_translation_task t CROSS JOIN LATERAL unnest(work_keys) k
        JOIN content_translation_work w ON w.key=k WHERE t.user_id=$1 AND t.status IN ('pending','partial') AND w.status IN ('queued','running') AND t.expires_at>now()`,[actor.userId]);
      const {rows:existing}=await db.query<Work>('SELECT * FROM content_translation_work WHERE key=ANY($1::text[]) FOR UPDATE',[unique.map(key)]);
      const present=new Map(existing.map(w=>[w.key,w]));
      const added=unique.filter(f=>{const work=present.get(key(f));return !work||!['queued','running','ready'].includes(work.status)||
        (work.status==='ready'&&work.translated_at!.getTime()<=Date.now()-30*86400000);});
      if(!background&&new Set([...held.keys,...unique.map(key)]).size>8)fail(429,'Translation user capacity exceeded',1);
      const {rows:[capacity]}=await db.query<{count:number;bytes:string}>(`SELECT COUNT(*)::int count,COALESCE(SUM(octet_length(text)),0)::text bytes FROM content_translation_work WHERE status IN ('queued','running')`);
      if(capacity.count+added.length>32||Number(capacity.bytes)+added.reduce((n,f)=>n+Buffer.byteLength(f.text),0)>131072)fail(503,'Translation queue is full');
      const characters=added.reduce((n,f)=>n+Array.from(f.text).length,0);
      const budget=options.dailyCharacterLimit??Number(process.env.TRANSLATION_DAILY_CHAR_LIMIT??100000);
      if(!Number.isSafeInteger(budget)||budget<1)fail(503,'Translation character budget must be positive');
      await db.query('INSERT INTO content_translation_usage(day) VALUES((now() AT TIME ZONE \'UTC\')::date) ON CONFLICT DO NOTHING');
      const reserved=await db.query(`UPDATE content_translation_usage SET reserved_characters=reserved_characters+$1
        WHERE day=(now() AT TIME ZONE 'UTC')::date AND reserved_characters+$1<=$2 RETURNING day`,[characters,budget]);
      if(!reserved.rowCount)fail(429,'Translation daily character budget exceeded',60);
      for(const f of added)await db.query(`INSERT INTO content_translation_work(key,version,text,source_lang,status,provider,characters)
        VALUES($1,$2,$3,$4,'queued',$5,$6) ON CONFLICT(key) DO UPDATE SET status='queued',error_code=NULL,lease_token=NULL,lease_until=NULL,updated_at=now()`,
        [key(f),version,f.text,f.sourceLang??'en',translator.provider,Array.from(f.text).length]);
      const taskId=randomUUID();
      await db.query(`INSERT INTO content_translation_task(id,user_id,actor_json,reference_json,fragments_json,work_keys,background,version,provider)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[taskId,actor.userId,actor,reference,JSON.stringify(fragments),unique.map(key),background,version,translator.provider]);
      for(const f of missing){f.status='pending';delete f.reason;f.retryAfterMs=500;}
      return {accepted:true,taskId,fragments};
    },
    async validate(pool:Pool,task:TranslationTask){
      const actor=task.background?task.actor_json:await transaction(pool,db=>refreshActor(db,task.actor_json));
      const fragments=task.reference_json.kind==='content'
        ?await loadTranslationSelection(pool,actor,task.reference_json.value as Parameters<typeof loadTranslationSelection>[2],options.visibility)
        :await (options.validateResearch??(()=>fail(500,'Research translation validator is unavailable')))(pool,actor,task.reference_json.value);
      const current=new Map(fragments.map(f=>[f.id,f]));
      if(task.fragments_json.some(f=>current.get(f.id)?.sourceVersion!==f.sourceVersion||current.get(f.id)?.text!==f.text))fail(409,'Translation input changed');
      return fragments;
    },
  };
  return runtime;
}
export type ContentTranslationRuntime=ReturnType<typeof createContentTranslationRuntime>;

export async function readTranslationTask(pool:Pool,runtime:ContentTranslationRuntime,actor:Actor,id:string){
  const {rows:[task]}=await pool.query<TranslationTask>('SELECT * FROM content_translation_task WHERE id=$1 AND user_id=$2 AND expires_at>now()',[id,actor.userId]);
  if(!task)fail(404,'Translation task not found');
  // Read with the current caller identity; a renewed session can inspect its own request.
  const fragments=await runtime.validate(pool,{...task,actor_json:actor});
  const selected=task.fragments_json.map(f=>fragments.find(current=>current.id===f.id)!);
  await runtime.read(pool,selected,task.version);
  const readyCount=selected.filter(f=>f.status==='ready'||f.status==='not_needed').length;
  const status=readyCount===selected.length?'ready':readyCount?'partial':selected.some(f=>f.status==='pending')?'pending':'failed';
  const {rows:[usage]}=await pool.query<{characters:string;attempts:string}>(`SELECT COALESCE(SUM(characters),0)::text characters,COALESCE(SUM(attempts),0)::text attempts FROM content_translation_work WHERE key=ANY($1::text[])`,[task.work_keys]);
  return {taskId:id,status,readyCount,totalCount:selected.length,provider:task.provider,characters:Number(usage.characters),attempts:Number(usage.attempts),errorCode:task.error_code,fragments:selected};
}

export function startContentTranslationWorker(pool:Pool,runtime:ContentTranslationRuntime,onError:(error:unknown)=>void){
  let stopped=false,pending:Promise<void>|undefined;const runs=new Set<Promise<void>>();let backgroundActive=false;
  const controllers=new Set<AbortController>();
  async function rejectTask(task:TranslationTask,error:unknown){await pool.query("UPDATE content_translation_task SET status='failed',error_code=$2 WHERE id=$1",[task.id,(error as {statusCode?:number}).statusCode===409?'input_changed':'access_revoked']);}
  async function execute(work:Work,background:boolean){
    const controller=new AbortController();controllers.add(controller);
    try{
      const {rows:tasks}=await pool.query<TranslationTask>(`SELECT * FROM content_translation_task WHERE $1=ANY(work_keys) AND status IN ('pending','partial') AND expires_at>now() ORDER BY background,created_at`,[work.key]);
      const valid:TranslationTask[]=[];
      for(const task of tasks){try{await runtime.validate(pool,task);valid.push(task);}catch(error){await rejectTask(task,error);}}
      if(!valid.length)throw Object.assign(new Error('Translation access revoked'),{code:'access_revoked'});
      controller.signal.throwIfAborted();
      const dispatched=await pool.query(`UPDATE content_translation_work SET started_at=clock_timestamp(),attempts=attempts+1 WHERE key=$1 AND lease_token=$2 AND status='running' RETURNING key`,[work.key,work.lease_token]);
      if(!dispatched.rowCount)return;
      const [text]=await runtime.translator.translateTexts({texts:[work.text],from:work.source_lang,to:work.target_lang,signal:controller.signal});
      if(!text?.trim())throw new Error('Empty translation');
      const authorized:TranslationTask[]=[];
      for(const task of valid){try{await runtime.validate(pool,task);authorized.push(task);}catch(error){await rejectTask(task,error);}}
      if(!authorized.length)throw Object.assign(new Error('Translation access revoked'),{code:'access_revoked'});
      await transaction(pool,async db=>{
        const updated=await db.query(`UPDATE content_translation_work SET status='ready',translated_text=$3,translated_at=now(),lease_token=NULL,lease_until=NULL,updated_at=now()
          WHERE key=$1 AND lease_token=$2 AND status='running' RETURNING key`,[work.key,work.lease_token,text]);
        if(!updated.rowCount)return;
        const f=authorized[0].fragments_json.find(f=>runtime.key(f)===work.key)!;
        await db.query(`INSERT INTO content_translation(content_hash,target_lang,variant,prompt_version,content_id,source_lang,status,provider,key_points_translated,source_key_points)
          VALUES($1,'zh-CN','fragment',$2,$3,$4,'ready',$5,$6,$7) ON CONFLICT(content_hash,target_lang,variant,prompt_version)
          DO UPDATE SET key_points_translated=EXCLUDED.key_points_translated,provider=EXCLUDED.provider,updated_at=now()`,
          [work.key,runtime.version,f.contentId,work.source_lang,work.provider,JSON.stringify([text]),JSON.stringify([work.text])]);
        await db.query(`UPDATE content_translation_usage SET succeeded_characters=succeeded_characters+$1,calls=calls+1 WHERE day=(now() AT TIME ZONE 'UTC')::date`,[work.characters]);
      });
    }catch(error){
      const unknown=controller.signal.aborted||(error as Error).name==='TimeoutError'||(error as Error).name==='AbortError'||(error as Error).name==='TypeError';
      const code=(error as {code?:string}).code??(unknown?'provider_unknown':'provider_failed');
      await transaction(pool,async db=>{
        const updated=await db.query(`UPDATE content_translation_work SET status=$3,error_code=$4,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE key=$1 AND lease_token=$2 AND status='running' RETURNING started_at`,[work.key,work.lease_token,unknown?'unknown':'failed',code]);
        if(updated.rows[0]?.started_at)await db.query(`UPDATE content_translation_usage SET calls=calls+1,failed_calls=failed_calls+$1,unknown_calls=unknown_calls+$2 WHERE day=(now() AT TIME ZONE 'UTC')::date`,[unknown?0:1,unknown?1:0]);
      });
    }finally{controllers.delete(controller);if(background)backgroundActive=false;}
  }
  const wake=()=>{if(stopped||pending||runs.size>=runtime.maxConcurrency||!runtime.enabled)return;
    pending=(async()=>{
      await pool.query("UPDATE content_translation_work SET status='failed',error_code='provider_changed' WHERE status='queued' AND version<>$1",[runtime.version]);
      // A lost in-flight request keeps its charge reservation and requires explicit resubmission.
      await pool.query(`UPDATE content_translation_work SET status='unknown',error_code='lease_lost',lease_token=NULL,lease_until=NULL WHERE status='running' AND lease_until<clock_timestamp()`);
      await pool.query(`UPDATE content_translation_task t SET status=CASE
        WHEN NOT EXISTS(SELECT 1 FROM content_translation_work w WHERE w.key=ANY(t.work_keys) AND w.status<>'ready') THEN 'ready'
        WHEN EXISTS(SELECT 1 FROM content_translation_work w WHERE w.key=ANY(t.work_keys) AND w.status='ready') THEN 'partial'
        WHEN NOT EXISTS(SELECT 1 FROM content_translation_work w WHERE w.key=ANY(t.work_keys) AND w.status IN ('queued','running')) THEN 'failed' ELSE 'pending' END
        WHERE t.status IN ('pending','partial')`);
      const token=randomUUID();const {rows:[work]}=await pool.query<Work&{background:boolean}>(`WITH candidate AS (
        SELECT w.key, bool_and(t.background) background FROM content_translation_work w JOIN content_translation_task t ON w.key=ANY(t.work_keys)
        WHERE w.status='queued' AND w.version=$1 AND t.status IN ('pending','partial') AND t.expires_at>now() GROUP BY w.key,w.created_at
        HAVING NOT bool_and(t.background) OR NOT $3::boolean ORDER BY bool_and(t.background),w.created_at,w.key LIMIT 1
      ) UPDATE content_translation_work w SET status='running',lease_token=$2,lease_until=clock_timestamp()+interval '60 seconds',started_at=NULL
        FROM candidate c WHERE w.key=c.key AND w.status='queued' RETURNING w.*,c.background`,[runtime.version,token,backgroundActive]);
      if(work){if(work.background)backgroundActive=true;const run=execute(work,work.background).catch(onError).finally(()=>runs.delete(run));runs.add(run);}
    })().catch(onError).finally(()=>{pending=undefined;});
  };
  const timer=setInterval(wake,250);timer.unref();wake();
  return {wake,async stop(){stopped=true;clearInterval(timer);await pending;for(const controller of controllers)controller.abort();await Promise.all(runs);}};
}

export async function pruneContentTranslations(pool:Pool){
  await pool.query(`DELETE FROM content_translation_task WHERE id IN (SELECT id FROM content_translation_task WHERE expires_at<=now() ORDER BY expires_at LIMIT 500)`);
  await pool.query(`DELETE FROM content_translation_work WHERE key IN (SELECT w.key FROM content_translation_work w WHERE w.updated_at<now()-interval '30 days' AND NOT EXISTS(SELECT 1 FROM content_translation_task t WHERE w.key=ANY(t.work_keys)) LIMIT 500)`);
  await pool.query(`DELETE FROM content_translation WHERE (content_hash,target_lang,variant,prompt_version) IN (SELECT content_hash,target_lang,variant,prompt_version FROM content_translation WHERE variant='fragment' AND updated_at<=now()-interval '30 days' ORDER BY updated_at LIMIT 500)`);
}
