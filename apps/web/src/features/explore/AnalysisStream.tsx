import { lazy, Suspense, useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { Sparkles } from "lucide-react";
import { apiRequest, createIdempotencyKey } from "@/api/client";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { CossTabs } from "@/ui/Tabs";
import { moduleInfo, states, type ModuleId, type Run } from "./reportModel";
import type { Range } from "@contracts/community";
import "./report.css";

const Results = lazy(() => import("./ReportResults").then(m=>({default:m.ReportResults})));
const modules = ["topics","sentiment","pain_points","evidence"] as const;

type Scope = { window:Range; timeBasis:string; communities?:string[]; batchIds?:string[]; monitorIds?:string[]; filters?:{kinds:string[]}; query?:{op:"term";value:string} };
type Props = {scope:Scope; autoJob?:string; label:string; onStart?:()=>void};

export function AnalysisStream(props:Props) {
  const {user} = useAuthSession();
  const storage = "analysis:all-v2:"+user!.userId+":"+JSON.stringify(props.scope);
  return <Analysis key={storage} {...props} storage={storage}/>;
}

function Analysis({storage,scope,label,autoJob,onStart}:Props & {storage:string}) {
  const {authGeneration} = useAuthSession();
  const [id, setId] = useState(()=>sessionStorage.getItem(storage));
  const [active, select] = useState<ModuleId>();
  // A finished purchase can be revisited or remounted while the worker is busy.
  const [key] = useState(()=>autoJob ? "digest-all-v2-"+autoJob : createIdempotencyKey("digest"));
  const {mutate,isPending,isError} = useMutation({
    retry:false,
    mutationFn:async (idempotencyKey:string) => (await apiRequest<Run>("/analytics/runs",{
      method:"POST",authGeneration,idempotencyKey,
      body:{scope:{universe:"authorized",...scope},modules:modules.map(id=>({id,parameters:{}})),
        coverage:"all"},
    })).data,
    onSuccess:run=>{
      sessionStorage.setItem(storage,run.runId);
      setId(run.runId);
    },
  });
  useEffect(()=>{
    if(autoJob && !id) mutate(key);
  },[autoJob,id,key,mutate]);
  const query = useQuery({
    queryKey:["report-status",id,authGeneration],enabled:!!id,retry:false,
    queryFn:async ({signal})=>(await apiRequest<Run>("/analytics/runs/"+id,{authGeneration,signal})).data,
    refetchInterval:q=>["queued","running"].includes(q.state.data?.status ?? "")?2500:false,
  });
  const run = query.data;
  const done = run?.modules.filter(m=>m.status==="succeeded" && m.resultId) ?? [];
  const current = done.find(m=>m.moduleId===active) ?? done.find(m=>m.moduleId==="topics") ?? done[0];
  const running = isPending || (id && query.isPending) || run?.status==="queued" || run?.status==="running";
  const failed = run?.status==="failed" || run?.status==="cancelled";
  return <div className="analysis-stream">
    <div className="stream-head">
      <Sparkles size={17}/><strong>{label}</strong>
      <span role="status">{isError ? "提交分析失败" : running ? "分析中 · "+done.length+"/4" :
        query.isError ? "读取失败" : run ? states[run.status] : "主题、情绪、需求与原文 · 覆盖范围内全部可见记录"}</span>
      {query.isError && <button onClick={()=>void query.refetch()}>重读</button>}
      {(!id || failed || query.isError) && !running && <button onClick={()=>{
        onStart?.(); mutate(id ? createIdempotencyKey("digest") : key);
      }}>{failed || id ? "重新分析" : "全量分析"}</button>}
      {id && <Link to={"/explore/runs/"+id} state={{discoverySearch:location.search}}>完整报告 ↗</Link>}
    </div>
    {failed && <p role="alert">{run?.errorMessage || "全量分析未完成，请在报告中查看各模块状态。"}</p>}
    {running && <progress value={done.length} max={4} aria-label="分析进度"/>}
    {current && id && <>
      <div className="stream-tabs">
        <CossTabs ariaLabel="查看分析结果" value={current.moduleId} onChange={select}
          options={done.map(m=>({value:m.moduleId,label:moduleInfo[m.moduleId][0]}))}/>
      </div>
      <Suspense fallback="正在展开分析…"><Results key={current.resultId} id={id} moduleId={current.moduleId}
        resultId={current.resultId!} focus={false}/></Suspense>
    </>}
  </div>;
}
