import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MonitorSyncDto } from "@contracts/intelligence";
import type { IntelMonitorDto, MonitorCreateRequest, MonitorPlanPreviewDto } from "@/api/contracts";
import { apiRequest, createIdempotencyKey } from "@/api/client";
import { createMonitor, monitorsListQueryOptions, previewMonitorPlan } from "@/api/queries";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { MicroSparkline } from "@/viz/tv/MicroSparkline";
import { monitorBlocker } from "./parseMonitorPrompt";

const root = "/intelligence/monitors";
const reasons:Record<string,string> = {
  schedule_confirmation_required:"旧计划待确认，确认后才会自动采集",
  schedule_disabled:"已停止定时派发",worker_offline:"采集服务离线",automatic_disabled:"自动采集已关闭",
  owner_inactive:"任务所属账号暂停使用",no_sources:"还没有绑定来源",source_not_pull:"来源不支持定时拉取",
  source_schedule_disabled:"来源尚未启用定时拉取",unresolved_purchase:"上次采购待对账",
  provider_disabled:"采集渠道已关闭",provider_budget_wait:"等待渠道额度或限流恢复",
  monitor_daily_budget_exhausted:"当日追踪额度不足",system_daily_budget_exhausted:"系统当日额度不足",
  owner_policy_revoked:"账号权限已变更，请重新核对授权",purchase_authorization_required:"等待定时采购授权",
  purchase_budget_exhausted:"本次采购授权额度不足",account_budget_exhausted:"采购账户额度不足",
  source_scope_changed:"来源已变更，请核对跟踪目标",job_deferred:"渠道延迟，等待下次执行",last_run_failed:"上次更新中断，查看更新记录",
  personal_quota_exhausted:"已用完账号当日额度",purchase_blocked:"请核对采购条件",
  tariff_required:"请先设置渠道价格",source_paused:"来源已暂停",source_archived:"来源已归档",
};
const time = (s:string|null)=>s ? s.slice(5,16).replace("T"," ") : "—";
function active(d:MonitorSyncDto) {
  return d.activeJobs.running+d.activeJobs.queued+d.activeJobs.retrying;
}

function useSubmissionKey(prefix: string, authGeneration: number) {
  const last = useRef<{ request: string; key: string }>(null);
  return (path: string, body: unknown) => {
    const request = JSON.stringify([authGeneration, path, body]);
    if (last.current?.request !== request) {
      last.current = { request, key: createIdempotencyKey(prefix) };
    }
    return last.current.key;
  };
}

function ConfirmSchedule({monitor}:{monitor:IntelMonitorDto}) {
  const {authGeneration} = useAuthSession();
  const client = useQueryClient();
  const {kind,name,config,scheduleIntervalHours,dailyItemBudget,revision,id} = monitor;
  const preview = useQuery({
    queryKey:["resume-plan",id,revision,authGeneration],retry:false,
    queryFn:({signal})=>previewMonitorPlan({kind,name,config,scheduleIntervalHours,dailyItemBudget,enabled:true},authGeneration,signal),
  });
  const enable = useMutation({
    retry:false,
    mutationFn:()=>apiRequest(root+"/"+id,{method:"PATCH",authGeneration,body:{revision,enabled:true}}),
    onSuccess:async()=>{
      await client.invalidateQueries({queryKey:["intelligence","monitors"]});
      await client.invalidateQueries({queryKey:["monitor","sync",id]});
      void client.invalidateQueries({queryKey:["monitor","admission",id]});
    },
  });
  if(!preview.data) return preview.isError ? <button onClick={()=>void preview.refetch()}>重新读取定时计划</button> : <span>核对定时计划…</span>;
  return <div className="tracking-line">
    <span>每 {scheduleIntervalHours} 小时 · {preview.data.sources.length} 个来源 · 每天约 {preview.data.estimatedDaily.requests} 次请求 · 启用后消耗渠道额度</span>
    <button disabled={enable.isPending || enable.isSuccess} onClick={()=>enable.mutate()}>确认启用定时采集</button>
    {enable.isError && <span role="alert">{enable.error.message}</span>}
  </div>;
}

function Authorization({monitor}:{monitor:IntelMonitorDto}) {
  const {authGeneration,user} = useAuthSession();
  const client = useQueryClient();
  const [cap,edit] = useState("");
  const keyFor = useSubmissionKey("schedule", authGeneration);
  const path = root+"/"+monitor.id+"/schedule-authorization";
  const body = {revision:monitor.revision,maximumUsd:cap};
  const request = useMutation({
    retry:false,
    mutationFn:()=>apiRequest(path,{
      method:"POST",authGeneration,body,idempotencyKey:keyFor(path,body),
    }),
    onSuccess:()=>{
      void client.invalidateQueries({queryKey:["intelligence","monitors"]});
      void client.invalidateQueries({queryKey:["monitor","sync",monitor.id]});
      void client.invalidateQueries({queryKey:["monitor","admission",monitor.id]});
    },
  });
  if(user?.role==="viewer") return <span>请管理员设置采购上限</span>;
  return request.isSuccess ? <span role="status">已提交定时授权，正在更新派发状态</span> :
    <form className="tracking-line" onSubmit={e=>{e.preventDefault();request.mutate()}}>
      <label>定时采购总上限（USD） <input type="number" required min="0.000001" step="0.000001"
        value={cap} onChange={e=>edit(e.target.value)}/></label>
      <button disabled={request.isPending || !cap}>授权持续付费采集</button>
      {request.isError && <span role="alert">{request.error.message}</span>}
    </form>;
}

function useSync(id:string,selected:boolean) {
  const {authGeneration} = useAuthSession();
  const client = useQueryClient();
  const key = ["monitor","sync",id,authGeneration];
  return useQuery({
    queryKey:key,retry:false,refetchOnWindowFocus:true,staleTime:10_000,
    queryFn:async({signal})=>(await apiRequest<MonitorSyncDto>(root+"/"+id+"/sync",{
      signal,authGeneration,query:{cursor:client.getQueryData<MonitorSyncDto>(key)?.cursor},
    })).data,
    refetchInterval:q=>!selected?60_000:q.state.data && (active(q.state.data) || q.state.data.analysis.state==="pending") ? 5000:20000,
  });
}

function status(d:MonitorSyncDto) {
  if (!d.enabled) return "已暂停";
  const has = (code:string)=>d.blockers.some(b=>b.code===code);
  if (has("schedule_confirmation_required")) return "待确认计划";
  if (has("purchase_authorization_required") || has("purchase_budget_exhausted")) return "待批准费用";
  if (has("unresolved_purchase")) return "待对账";
  if (has("worker_offline") || has("automatic_disabled")) return "更新受阻";
  if (d.activeJobs.running) return "正在更新";
  if (d.activeJobs.retrying) return "等待重试";
  if (has("job_deferred")) return "派发延迟";
  if (d.activeJobs.queued && !d.blockers.length) return "排队中";
  if (d.blockers.length) return "更新受阻";
  return d.nextDueAt ? "按计划更新" : "等待排期";
}

export function useMarkMonitorRead() {
  const { authGeneration } = useAuthSession();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (payload: { id: string; dataVersion?: string | null }) =>
      apiRequest(`${root}/${payload.id}/read`, {
        method: "POST",
        authGeneration,
        body: {
          readAt: new Date().toISOString(),
          ...(payload.dataVersion ? { dataVersion: payload.dataVersion } : {}),
        },
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["intelligence", "monitors"] }),
  });
}

export function MonitorRow({monitor,selected,onSelect}:{monitor:IntelMonitorDto;selected:boolean;onSelect:()=>void}) {
  const unread = monitor.unreadDelta?.insertedPosts ?? 0;
  const delta = monitor.unreadDelta?.deltaPct ?? null;
  const spark = monitor.unreadDelta?.sparkline ?? [];
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={`flex w-full cursor-pointer flex-col gap-1 rounded-[var(--radius-control)] border px-2.5 py-2 text-left text-[12px] transition-colors ${
        selected
          ? "border-[var(--color-primary)] bg-[var(--color-accent-soft)]/65"
          : "border-transparent hover:bg-[var(--color-paper)]"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5 font-semibold text-[var(--color-ink)]">
          {unread > 0 && <i className="h-2 w-2 shrink-0 rounded-full bg-teal-600" aria-label="有未读新增" />}
          <span className="truncate">{monitor.name}</span>
        </span>
        {unread > 0 ? (
          <span className="shrink-0 rounded bg-teal-700/12 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-teal-800 tabular-nums">
            +{unread}
          </span>
        ) : delta !== null ? (
          <span className={`shrink-0 font-mono text-[10.5px] tabular-nums ${delta >= 0 ? "text-emerald-700" : "text-rose-700"}`}>
            {delta >= 0 ? `+${Math.round(delta)}%` : `${Math.round(delta)}%`}
          </span>
        ) : null}
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[11px] text-[var(--color-ink-muted)]">
          {monitor.enabled ? `已启用 · ${monitor.sourceCount} 源 / ${monitor.scheduleIntervalHours}h` : `已暂停 · ${monitor.sourceCount} 源`}
        </span>
        {spark.length > 1 && (
          <MicroSparkline
            values={spark}
            width={54}
            height={16}
            tone={(delta ?? 0) > 5 ? "up" : (delta ?? 0) < -5 ? "down" : "accent"}
          />
        )}
      </div>
    </button>
  );
}

export function SyncStrip({monitor,kaix,onData,selected=false}:{monitor:IntelMonitorDto;kaix?:boolean;onData?:()=>void;selected?:boolean}) {
  const {authGeneration} = useAuthSession();
  const client = useQueryClient();
  const id = monitor.id;
  const query = useSync(id,true);
  const d = query.data;
  const previous = useRef<MonitorSyncDto | undefined>(undefined);
  useEffect(()=>{
    if(!d) return;
    const old = previous.current;
    previous.current=d;
    if(!old || old.monitorId!==id || old.cursor===d.cursor) return;
    if(old.analysis.revision!==d.analysis.revision || old.analysis.state!==d.analysis.state || old.dataVersion!==d.dataVersion)
      void client.invalidateQueries({queryKey:["monitor","v3",id]});
    if(old.dataVersion!==d.dataVersion || old.latestScheduled?.finishedAt!==d.latestScheduled?.finishedAt) {
      for(const key of [["monitor","trend-sheet",id],["monitor","supply",authGeneration],["live-jobs",authGeneration,null],["communities"]])
        void client.invalidateQueries({queryKey:key});
      onData?.();
    }
  },[d,id,authGeneration,client,onData]);
  if(!d) return query.isError ? <button onClick={()=>void query.refetch()}>重新读取同步状态</button> : <p role="status">正在同步采集记录…</p>;
  const last = d.latestScheduled;
  const busy = active(d);
  const state = status(d);
  const confirm = d.enabled && d.blockers.some(b=>b.code==="schedule_confirmation_required");
  const issues = d.blockers.filter(b=>!["schedule_disabled","schedule_confirmation_required","purchase_authorization_required"].includes(b.code));
  return <div className="tracking-strip" data-busy={!!busy}>
    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold ${d.enabled ? "bg-[var(--color-positive-soft)] text-[var(--color-positive)]" : "bg-[var(--color-inset)] text-[var(--color-ink-secondary)]"}`}>
          <i className={`inline-block size-1.5 rounded-full ${d.enabled ? "bg-[var(--color-positive)]" : "bg-[var(--color-ink-muted)]"}`} />
          {query.isError ? "同步异常" : state}
        </span>
        <span className="text-[var(--color-ink-secondary)]">
          {busy ? `执行 ${d.activeJobs.running} · 排队 ${d.activeJobs.queued} · 重试 ${d.activeJobs.retrying}` : last?.status==="succeeded"
            ? `最近更新：新增 ${last.inserted.toLocaleString("zh-CN")} 条${last.revised > 0 ? ` · 刷新 ${last.revised} 条` : ""}`
            : last ? "最近一次未完成" : "等待首次自动更新"}
        </span>
        {!busy && last?.listing && <span className="text-[11px] text-[var(--color-ink-secondary)]">
          本轮扫描 {last.listing.scanned} / {last.listing.limit} 帖
          {last.listing.scanned >= last.listing.limit && " · 已达上限，可能漏帖，建议缩短采集间隔"}
        </span>}
        {d.uncappedSchedule && <span className="text-[11px] text-[var(--color-ink-muted)]">本版计划无费用上限</span>}
        {d.lastScheduledSuccessAt && (
          <span className="text-[11px] text-[var(--color-ink-muted)]">
            · 上次同步 {time(d.lastScheduledSuccessAt)} UTC
          </span>
        )}
        {d.enabled && d.nextDueAt && !d.blockers.length && (
          <span className="text-[11px] text-[var(--color-ink-muted)]">
            · 下次计划 {time(d.nextDueAt)}
          </span>
        )}
        {!selected && <Link className="font-medium text-[var(--color-primary)] hover:underline" to={"/monitors?m="+id}>{monitor.name} ↗</Link>}
      </div>
      <span className="text-[11px] text-[var(--color-ink-muted)]">
        分析状态：{({ready:"已就绪",pending:"计算中",failed:"需重试",not_requested:"待生成"})[d.analysis.state]}
      </span>
    </div>
    {d.enabled && !confirm && !!issues.length && <p className="sync-block">{[...new Set(issues.map(b=>{
      const http = b.message.match(/HTTP (\d{3})/);
      if (b.code==="job_deferred" && http) return `渠道返回 HTTP ${http[1]}，等待重试`;
      if (b.message.startsWith("Scheduled collection is overdue")) return "已超过派发时间 5 分钟";
      return reasons[b.code] ?? monitorBlocker(b.message);
    }))].join(" · ")}</p>}
    {confirm ? <ConfirmSchedule key={monitor.revision} monitor={monitor}/> :
      kaix && d.enabled && (!d.scheduleAuthorization || state==="待批准费用") ? <Authorization key={monitor.revision} monitor={monitor}/> : null}
  </div>;
}

type Target = {sourceId:string;kaix:boolean}|{community:string};
export function Tracking({target,onData}:{target:Target;onData?:()=>void}) {
  const {authGeneration,user} = useAuthSession();
  const q = useQuery(monitorsListQueryOptions(authGeneration,true));
  const client = useQueryClient();
  const [open,show] = useState(false);
  const [hours,period] = useState(8);
  const [score,setScore] = useState("");
  const [replies,setReplies] = useState("");
  const community = "community" in target ? target.community : undefined;
  const sourceId = "sourceId" in target ? target.sourceId : undefined;
  const list = q.data?.monitors ?? [];
  const monitor = list.find(m=>sourceId ? m.config.sourceId===sourceId :
    m.kind==="community_bundle" && !m.config.bindingMode && m.config.subreddits?.length===1 && m.config.subreddits[0]===community);
  const base = {enabled:true,scheduleIntervalHours:hours,dailyItemBudget:user?.role==="viewer" ? 2000 : null};
  const body = {...base,sourceId};
  const bundle = ():MonitorCreateRequest => ({...base,name:"r/"+community+" · 新讨论",kind:"community_bundle",
    config:{platforms:["reddit"],subreddits:[community!],sort:"new",scheduleMode:"per_source",
      ...(score ? {minCommentScore:Number(score)} : {}),
      ...(replies ? {minCommentReplies:Number(replies)} : {})}});
  const preview = useQuery({
    queryKey:["track-preview",authGeneration,target,hours,score,replies],enabled:open && !monitor,retry:false,
    queryFn:async({signal})=>sourceId ? (await apiRequest<MonitorPlanPreviewDto>(root+"/from-source/preview",{
      method:"POST",authGeneration,signal,body,
    })).data : previewMonitorPlan(bundle(),authGeneration,signal),
  });
  const keyFor = useSubmissionKey("track", authGeneration);
  const create = useMutation({
    retry:false,
    mutationFn:async()=>{
      if (sourceId) {
        const path = root+"/from-source";
        return (await apiRequest<{monitor:IntelMonitorDto}>(path,{
          method:"POST",authGeneration,body,idempotencyKey:keyFor(path,body),
        })).data.monitor;
      }
      const request = bundle();
      return createMonitor(request,keyFor(root,request),authGeneration);
    },
    onSuccess:()=>{
      void client.invalidateQueries({queryKey:["intelligence","monitors"]});
    },
  });
  const current = monitor || create.data;
  const plan = preview.data;
  const paid = "kaix" in target ? target.kaix : true;
  if(current) return <SyncStrip key={current.id} monitor={current} kaix={paid} onData={onData}/>;
  return <div className="tracking-line track-create">
    <button aria-expanded={open} onClick={()=>show(!open)}>{open?"收起计划":"持续追踪"}</button>
    {!open ? <span>{community?"定期收录社区新帖":"按原来源定期采集，保留本批样本"}</span> : <>
      <label>每 <select disabled={create.isPending} value={hours} onChange={e=>period(Number(e.target.value))}>
        {[1,4,8,12,24].map(h=><option key={h}>{h}</option>)}
      </select> 小时</label>
      {community && <>
        <label>评论最低得分 <select disabled={create.isPending} value={score} onChange={e=>setScore(e.target.value)}>
          <option value="">不限</option>{[0,1,3,5,10,20,50].map(n=><option key={n}>{n}</option>)}
        </select></label>
        <label>最少直接回复 <select disabled={create.isPending} value={replies} onChange={e=>setReplies(e.target.value)}>
          <option value="">不限</option>{[1,2,3,5,10].map(n=><option key={n}>{n}</option>)}
        </select></label>
      </>}
      {preview.isError ? <button onClick={()=>void preview.refetch()}>预览失败 · 重试</button> :
        plan ? <>
          <span>{plan.sources.map(s=>s.targetLabel).join("、")} · 预计每天 {plan.estimatedDaily.requests} 次请求{plan.dailyItemBudget===null ? " · 无个人日上限" : " · 每日资源上限 "+plan.dailyItemBudget}
          {paid?" · 付费派发须有有效授权":" · 启用后自动消耗渠道额度"}</span>
          <button disabled={create.isPending || preview.isFetching || preview.isError || !plan.sources.length} onClick={()=>create.mutate()}>确认创建追踪</button>
          {!!plan.blockers.length && <p className="sync-block">{plan.blockers.map(monitorBlocker).join(" · ")}</p>}
        </> : "正在核对来源…"}
      {create.isError && <span role="alert">{create.error.message}</span>}
    </>}
  </div>;
}
