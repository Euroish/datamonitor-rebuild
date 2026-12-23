import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import type { Actor } from '../../../packages/contracts/src/access';
import type { MonitorSyncDto } from '../../../packages/contracts/src/intelligence';
import { providerResourceReservation } from '../../../packages/contracts/src/collection-budget';
import type { ContentProvider } from '../../connectors/shared/content-provider.interface';
import { getUserRoleStatus } from '../access/index';
import { getGlobalSocialBudget, socialResourcesReservedToday, loadEffectivePolicyForUser, purchaseAdmission, readAutomaticCollectionPolicy, uncappedMonitor } from '../collection/index';
import { authorizedMonitorOwner } from './sql';

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
type Run=NonNullable<MonitorSyncDto['latestScheduled']> & {createdAt:string;nextRunAt:string};
type SourceState={id:string;platform:string;primary_provider:string;target:{type:string};state:string;delivery_mode:string;
  automatic_collection_blocked:boolean;schedule:{enabled?:boolean;pageSize?:number};fetch_policy:{maxItems?:number};
  evidence_revision:string;revision:number;next_due_at:Date|null;monitor_due:Date|null;last_run:Run|null;
  success_at:Date|null;inserted_at:Date|null;revised_at:Date|null;active:{queued:number;running:number;retrying:number};
  ready:boolean;unresolved:boolean;scope_matches:boolean};

export async function readMonitorSync(pool:Pool,actor:Actor,id:string,providers:ContentProvider[],cursor?:string):Promise<MonitorSyncDto> {
  const ownerId=await authorizedMonitorOwner(pool,actor,id);
  const staff=actor.clientKind==='browser' && actor.role!=='viewer';
  const visible=`($2::boolean OR j.requested_by_user_id=$3 OR j.requested_by_user_id IS NULL
    OR EXISTS(SELECT 1 FROM collection_batch cb WHERE cb.job_id=j.id AND cb.discarded_at IS NULL AND cb.visibility='shared'))`;
  const [metadata,states,worker,owner,globalBudget,globalUsed]=await Promise.all([
    pool.query(`SELECT m.enabled,m.automatic_authorized,m.paused_reason,m.revision,m.schedule_interval_hours,m.daily_item_budget,
      m.schedule_purchase_batch_id,COALESCE(u.resources_reserved,0)::int AS used,
      CASE WHEN b.id IS NOT NULL THEN jsonb_build_object('maximumUsd',b.limit_usd::text,
        'remainingUsd',GREATEST(0,b.limit_usd-COALESCE((SELECT sum(COALESCE(actual,reserved)) FROM source_purchase_receipt WHERE purchase_batch_id=b.id),0))::text,'expiresAt',NULL) END AS authorization,
      a.revision::text AS acl_revision,s.revision::text AS scope_revision,s.analysis_data_revision::text AS analysis_revision,s.error_code,s.analysis_refreshed_at,
      COALESCE((SELECT jsonb_object_agg(provider,jsonb_build_object('requests',requests_reserved,'resources',resources_reserved))
        FROM user_provider_usage WHERE user_id=$2 AND day=(now() AT TIME ZONE 'UTC')::date),'{}'::jsonb) AS personal_usage,
      CASE WHEN s.key IS NULL THEN 'not_requested' WHEN s.error_code IS NOT NULL THEN 'failed'
        WHEN NOT s.seeded OR s.acl_revision<>a.revision OR i.revision IS DISTINCT FROM s.revision OR i.acl_revision IS DISTINCT FROM a.revision
          OR s.analysis_data_revision IS DISTINCT FROM s.revision
          OR EXISTS(SELECT 1 FROM intel_rollup_dirty d WHERE d.scope_key=s.key LIMIT 1) THEN 'pending' ELSE 'ready' END AS analysis_state
      FROM intel_monitor m CROSS JOIN intel_precompute_acl a
      LEFT JOIN intel_monitor_usage u ON u.monitor_id=m.id AND u.day=(now() AT TIME ZONE 'UTC')::date
      LEFT JOIN source_purchase_batch b ON b.id=m.schedule_purchase_batch_id
      LEFT JOIN intel_precompute_scope s ON s.kind='monitor' AND s.subject=m.id::text AND s.audience_id=$2
      LEFT JOIN intel_insight_snapshot i ON i.scope_key=s.key AND i.window_days=30 WHERE m.id=$1`,[id,ownerId]),
    pool.query<SourceState>(`SELECT cs.id,p.code AS platform,cs.primary_provider,cs.target,cs.state,cs.delivery_mode,
      cs.automatic_collection_blocked,cs.schedule,cs.fetch_policy,cs.evidence_revision::text,cs.revision,cs.next_due_at,
      ms.authorization_scope=jsonb_build_object('target',cs.target,'provider',cs.primary_provider) AS scope_matches,
      CASE WHEN m.config->>'scheduleMode'='per_source' THEN ms.next_due_at ELSE m.next_due_at END AS monitor_due,
      latest.run AS last_run,success.finished_at AS success_at,inserted.finished_at AS inserted_at,revised.finished_at AS revised_at,
      active.counts AS active,provider_ready_at(cs.primary_provider,CASE WHEN cs.primary_provider IN ('twitterapis','scrapebadger')
        THEN COALESCE(($4::jsonb->>cs.primary_provider)::int,100) ELSE LEAST(COALESCE((cs.schedule->>'pageSize')::int,25),
        COALESCE((cs.fetch_policy->>'maxItems')::int,100),COALESCE(($4::jsonb->>cs.primary_provider)::int,100))+1 END)<=now() AS ready,
      EXISTS(SELECT 1 FROM source_collection_job j WHERE j.collection_source_id=cs.id AND (j.provider_state->>'phase'='unknown'
        OR (j.provider_state->>'phase'='starting' AND (j.status<>'running' OR j.lease_until<=now())))) AS unresolved
      FROM intel_monitor m JOIN intel_monitor_source ms ON ms.monitor_id=m.id
      JOIN collection_source cs ON cs.id=ms.collection_source_id JOIN source p ON p.id=cs.platform_id
      LEFT JOIN LATERAL(SELECT jsonb_build_object('jobId',j.id,'status',j.status,'finishedAt',j.finished_at,
        'inserted',j.records_inserted,'revised',j.records_updated,'error',j.error,'createdAt',j.created_at,'nextRunAt',j.next_run_at,
        'listing',CASE WHEN j.provider='kaix' AND j.status='succeeded' AND cs.target->>'type'='community'
          AND NOT j.request_json ? 'threadPlan' AND j.page_size IS NOT NULL
          AND jsonb_typeof(j.result_summary#>'{accounting,rawScanned}')='number'
          THEN jsonb_build_object('scanned',j.result_summary#>'{accounting,rawScanned}','limit',j.page_size) END) AS run
        FROM source_collection_job j WHERE j.collection_source_id=cs.id AND j.purpose='scheduled' AND j.operation='radar' AND ${visible}
        ORDER BY j.created_at DESC,j.id DESC LIMIT 1) latest ON TRUE
      LEFT JOIN LATERAL(SELECT j.finished_at FROM source_collection_job j WHERE j.collection_source_id=cs.id
        AND j.purpose='scheduled' AND j.operation='radar' AND j.status='succeeded' AND ${visible}
        ORDER BY j.finished_at DESC,j.id DESC LIMIT 1) success ON TRUE
      LEFT JOIN LATERAL(SELECT j.finished_at FROM source_collection_job j WHERE j.collection_source_id=cs.id
        AND j.purpose='scheduled' AND j.operation='radar' AND j.records_inserted>0 AND j.finished_at IS NOT NULL AND ${visible}
        ORDER BY j.finished_at DESC,j.id DESC LIMIT 1) inserted ON TRUE
      LEFT JOIN LATERAL(SELECT j.finished_at FROM source_collection_job j WHERE j.collection_source_id=cs.id
        AND j.purpose='scheduled' AND j.operation='radar' AND j.records_updated>0 AND j.finished_at IS NOT NULL AND ${visible}
        ORDER BY j.finished_at DESC,j.id DESC LIMIT 1) revised ON TRUE
      CROSS JOIN LATERAL(SELECT jsonb_build_object('queued',count(*) FILTER(WHERE status='queued'),
        'running',count(*) FILTER(WHERE status='running'),'retrying',count(*) FILTER(WHERE status='retrying')) AS counts
        FROM source_collection_job j WHERE j.collection_source_id=cs.id AND j.purpose='scheduled'
          AND j.status IN ('queued','running','retrying') AND ${visible}) active
      WHERE m.id=$1 ORDER BY cs.id`,[id,staff,actor.userId,JSON.stringify(Object.fromEntries(providers.map(p=>[p.capability.provider,p.capability.requestResourceUpperBound??100])))]),
    readAutomaticCollectionPolicy(pool),ownerId?getUserRoleStatus(pool,ownerId):undefined,getGlobalSocialBudget(pool),socialResourcesReservedToday(pool),
  ]);
  const m=metadata.rows[0];
  const uncappedSchedule = m.enabled && m.automatic_authorized && uncappedMonitor(id,m.revision);
  const policy=owner?.role==='viewer'&&ownerId?await loadEffectivePolicyForUser(pool,ownerId):null;
  const blockers:MonitorSyncDto['blockers']=[];
  const add=(code:string,message:string,sourceId?:string)=>blockers.push({code,message,...(sourceId?{sourceId}:{})});
  if(!m.enabled) add('schedule_disabled','Enable this monitor to schedule collection');
  else if(!m.automatic_authorized) add('schedule_confirmation_required','Review the schedule, then explicitly enable it again to authorize automatic collection');
  if(!worker?.active) add('worker_offline','Collection worker is unavailable');
  else if(!worker.automatic_enabled) add('automatic_disabled','Automatic collection is disabled on the worker');
  if(!owner || owner.status!=='active') add('owner_inactive','Monitor owner is inactive');
  if(!states.rows.length) add('no_sources','Monitor has no linked sources');
  const costs=new Map<string,number>();
  for(const source of states.rows) {
    const provider=providers.find(p=>p.capability.provider===source.primary_provider&&p.capability.platform===source.platform);
    const pageSize=Math.min(source.schedule.pageSize??25,source.fetch_policy.maxItems??100,provider?.capability.requestResourceUpperBound??100);
    const cost=providerResourceReservation({provider:source.primary_provider,targetType:source.target.type,pageSize,requestResourceUpperBound:provider?.capability.requestResourceUpperBound});
    costs.set(source.primary_provider,Math.max(costs.get(source.primary_provider)??0,cost));
    if(m.automatic_authorized && !source.scope_matches) add('source_scope_changed','Source target or provider changed; restore it or track a new source',source.id);
    if(source.state!=='active') add('source_'+source.state,'Source is '+source.state,source.id);
    if(source.delivery_mode!=='pull') add('source_not_pull','Source does not support scheduled pull',source.id);
    if(!source.schedule.enabled) add('source_schedule_disabled','Source schedule is disabled',source.id);
    if(source.automatic_collection_blocked||source.unresolved) add('unresolved_purchase','Reconcile the original paid request before starting another',source.id);
    if(!provider?.capability.enabled || (worker && !worker.enabled_providers.includes(source.primary_provider))) add('provider_disabled','Provider is disabled on the worker',source.id);
    if(!source.ready) add('provider_budget_wait','Provider budget or rate limit is delaying dispatch',source.id);
    if(owner?.role==='viewer' && m.daily_item_budget!==null && m.used+cost>m.daily_item_budget) add('monitor_daily_budget_exhausted','Monitor daily resource budget cannot admit another run',source.id);
    if(globalBudget.dailySocialItemCeiling!==null && globalUsed+cost>globalBudget.dailySocialItemCeiling) add('system_daily_budget_exhausted','System daily social budget cannot admit another run',source.id);
    if(policy && (!policy.allowAutoSchedule || policy.maxScheduledTasks<=0 || m.schedule_interval_hours<policy.minScheduleIntervalHours ||
      !policy.allowedProviders.includes(source.primary_provider) || (policy.allowedSourceIds!==null&&!policy.allowedSourceIds.includes(source.id))))
      add('owner_policy_revoked','Owner policy does not authorize this scheduled source',source.id);
    const personal=m.personal_usage[source.primary_provider]??{requests:0,resources:0};
    if(policy && ((policy.dailyRequests!==null && personal.requests+1>policy.dailyRequests) || (policy.dailyResources!==null && personal.resources+cost>policy.dailyResources)))
      add('personal_quota_exhausted','Owner daily collection quota cannot admit another run',source.id);
    const run=source.last_run;
    if(run?.error) add(run.status==='queued'||run.status==='retrying'?'job_deferred':'last_run_failed',run.error,source.id);
    else if(run?.status==='retrying') add('job_deferred','Provider request is waiting for retry',source.id);
    else if(run?.status==='queued' && Date.parse(run.nextRunAt)<Date.now()-300_000)
      add('job_deferred','Scheduled collection is overdue by more than five minutes',source.id);
  }
  await Promise.all([...costs].map(async([provider,cost])=>{
    const admission=await purchaseAdmission(pool,provider,cost,{providers,uncappedSchedule,batchId:['kaix','red_crawler'].includes(provider)?m.schedule_purchase_batch_id:null});
    if(admission.blocker) {
      const message=admission.blocker;
      const code=message.includes('approved purchase batch')?'purchase_authorization_required'
        :message.includes('lifetime spend')?'purchase_budget_exhausted':message.includes('account spend')?'account_budget_exhausted'
        :message.includes('tariff')?'tariff_required':'purchase_blocked';
      add(code,message);
    }
  }));
  blockers.sort((a,b)=>(a.sourceId??'').localeCompare(b.sourceId??'')||a.code.localeCompare(b.code));
  const latest=states.rows.flatMap(s=>s.last_run?[s.last_run]:[]).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.jobId.localeCompare(a.jobId))[0];
  const latestAt=(key:'success_at'|'inserted_at'|'revised_at')=>states.rows.map(s=>s[key]?.toISOString()).filter((v):v is string=>Boolean(v)).sort().at(-1)??null;
  const due=states.rows.map(s=>{
    const pending=s.last_run && ['queued','retrying'].includes(s.last_run.status) ? Date.parse(s.last_run.nextRunAt) : NaN;
    return Number.isFinite(pending) ? pending : Math.max(s.next_due_at?.getTime()??0,s.monitor_due?.getTime()??0);
  }).filter(Boolean);
  const activeJobs=states.rows.reduce((sum,s)=>({queued:sum.queued+s.active.queued,running:sum.running+s.active.running,retrying:sum.retrying+s.active.retrying}),{queued:0,running:0,retrying:0});
  const dataVersion=hash([actor.userId,actor.allowedSourceIds,m.revision,m.acl_revision,m.scope_revision,states.rows.map(s=>[s.id,s.evidence_revision,s.revision])]);
  const state={monitorId:id,dataVersion,enabled:m.enabled,scheduleAuthorization:m.authorization,uncappedSchedule,
    lastScheduledSuccessAt:latestAt('success_at'),lastNewContentAt:latestAt('inserted_at'),lastRevisionAt:latestAt('revised_at'),
    nextDueAt:m.enabled&&m.automatic_authorized&&due.length?new Date(Math.min(...due)).toISOString():null,activeJobs,
    latestScheduled:latest?{jobId:latest.jobId,status:latest.status,finishedAt:latest.finishedAt,inserted:latest.inserted,revised:latest.revised,error:latest.error,...(latest.listing ? {listing:latest.listing} : {})}:null,
    blockers,analysis:{state:m.analysis_state,updatedAt:m.analysis_refreshed_at?.toISOString()??null,revision:m.analysis_revision??null}};
  const nextCursor=hash(state);
  return {...state,cursor:nextCursor,changed:cursor!==nextCursor};
}
