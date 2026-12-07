import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Pool } from "pg";
import type { CpuExecutor, CpuJob } from "../../platform/cpu-executor";
import { transaction } from "../../storage/db";
import { AppError } from "../../shared/errors";

// Trusted application callers already authorize and bound their projected inputs.
// The Worker uses the same CPU lane for legacy synchronous and durable analysis.
export function createDatabaseCpuExecutor(pool:Pool):CpuExecutor {
  const shutdown=new AbortController();
  return {
    async run<T>(job:CpuJob<T>,outerSignal?:AbortSignal):Promise<T>{
      const signal=AbortSignal.any([shutdown.signal,AbortSignal.timeout(job.timeoutMs),...[job.signal,outerSignal].filter((s):s is AbortSignal=>Boolean(s))]);
      signal.throwIfAborted();const id=randomUUID();
      await transaction(pool,async db=>{
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended('research-cpu-admit',0))");
      const {rows:[admission]}=await db.query<{count:number}>("SELECT COUNT(*)::int count FROM intel_research_task WHERE task_type='cpu_job' AND status IN ('queued','running')");
      if(admission.count>=12)throw new AppError(503,"CPU executor is busy");
      await db.query(`INSERT INTO intel_research_task(id,task_type,scope_kind,scope_hash,scope_json,config_json,data_version,algorithm_version,expires_at)
        VALUES($1::uuid,'cpu_job','internal',$1::uuid::text,'{}',$2,'internal','cpu-v1',now()+make_interval(secs=>$3))`,[id,JSON.stringify({...job,signal:undefined}),Math.ceil(job.timeoutMs/1000)+30]);
      });
      try{
        for(;;){
          await sleep(100,undefined,{signal});
          const {rows:[row]}=await pool.query<{status:string;summary_json:{value?:T;error?:{message:string;statusCode:number}};error_message:string|null}>("SELECT status,summary_json,error_message FROM intel_research_task WHERE id=$1",[id]);
          if(row.status==="succeeded")return row.summary_json.value!;
          if(row.status==="failed")throw new AppError(row.summary_json?.error?.statusCode??503,row.summary_json?.error?.message??row.error_message??"Worker computation failed");
        }
      }catch(error){
        if(signal.aborted)throw new AppError(outerSignal?.aborted || job.signal?.aborted ? 499 : 503,outerSignal?.aborted || job.signal?.aborted ? "CPU work cancelled" : "CPU work timed out");
        throw error;
      }finally{
        await pool.query(`UPDATE intel_research_task SET status='cancelled',lease_token=NULL,lease_until=NULL,finished_at=now() WHERE id=$1 AND status IN ('queued','running')`,[id]);
        await pool.query("DELETE FROM intel_research_task WHERE id=$1 AND task_type='cpu_job' AND status IN ('succeeded','failed','cancelled')",[id]);
      }
    },
    async stop(){shutdown.abort();},
  };
}
