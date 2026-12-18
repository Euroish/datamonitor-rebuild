import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ComponentType } from "react";
import { Link, useSearchParams } from "react-router";
import { Tracking } from "../monitors/Tracking";
import { AnalysisStream } from "./AnalysisStream";
import { Globe2, Search, ArrowUpRight, History } from "lucide-react";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { apiRequest, ApiError } from "@/api/client";
import { Button } from "@/ui/Button";
import { pricePlan, startExploration, canExplore, QuoteChanged } from "./CollectionQuote";
import { Receipt } from "./CollectionReceipt";
import { analysisWindows, collectionMessage, dateLabel, pending, type Job } from "./collectionModel";
import { livePlan, liveScope } from "./discoveryScope";
import { ReportComposer } from "./ReportComposer";
import "./studio.css";

type Scope = ReturnType<typeof liveScope>;
type Results = {
  overview: ComponentType<{scope: Scope; change: (fields:Record<string,string>) => void}>;
  originals: ComponentType<{scope: Scope}>;
};

function LiveSearch({jobId}: {jobId: string | null}) {
  const { isAuthenticated, authGeneration, openAuthPrompt } = useAuthSession();
  const [params,set] = useSearchParams();
  const [text, edit] = useState(jobId ? "" : params.get("q") || (params.get("community") ? "r/"+params.get("community") : ""));
  const [site, choose] = useState<"reddit"|"x">(params.get("platform") === "x" ? "x" : "reddit");
  const [days, period] = useState(["30","90","365"].includes(params.get("days") ?? "") ? Number(params.get("days")) : 7);
  const [limit,size] = useState(10_000);
  const [comments, sample] = useState(params.get("kind") === "comment");
  const input = JSON.stringify([text.trim(),site,days,limit,comments]);
  const [draft, prepare] = useState<{input:string;at:number}>();
  useEffect(() => {
    if (!text.trim() || !isAuthenticated) return;
    const timer = setTimeout(() => prepare({input,at:Date.now()}),450);
    return () => clearTimeout(timer);
  },[input,isAuthenticated,text]);
  const enabled = isAuthenticated && !!text.trim() && draft?.input === input;
  const quote = useQuery({
    queryKey:["live-quote",authGeneration,input,draft?.at],
    enabled, retry:false, gcTime:0, refetchOnWindowFocus:false, refetchOnReconnect:false,
    queryFn:() => pricePlan(livePlan(text,site,days,limit,comments,draft!.at),authGeneration),
  });
  const plan = enabled ? quote.data : undefined;
  const start = useMutation({
    mutationFn:(priced:Awaited<ReturnType<typeof pricePlan>>) => startExploration(priced, authGeneration),
    retry:false,
    onSuccess:({jobId}) => {
      set({liveJob:jobId,q:text.trim(),platform:site,days:String(days)});
    },
  });
  const busy = start.isPending || start.isSuccess;
  useEffect(() => {
    if (!plan || busy || start.isError) return;
    const expiry = plan.data.expiresAt && Date.parse(plan.data.expiresAt);
    const wait = expiry ? Math.min(120_000,expiry-Date.now()) : 120_000;
    const timer = setTimeout(() => prepare({input,at:Date.now()}),Math.max(1000,wait));
    return () => clearTimeout(timer);
  },[plan,input,busy,start.isError]);
  const purchase = plan?.data.purchase;
  const executable = !!plan && canExplore(plan) && !quote.isFetching;
  const failed = start.error;
  const expired = failed instanceof QuoteChanged || (failed instanceof ApiError && failed.status === 409);
  const fresh = () => { start.reset(); prepare({input,at:Date.now()}); };
  const stock = "/explore?" + new URLSearchParams({view:"stock",q:text.trim(),platform:site,days:String(days)});
  return <header className="live-search">
    <div className="flex flex-wrap items-center gap-4">
      <h1 className="mr-auto">研究工作台</h1>
      <Link to="/topics">社区行情</Link>
      <Link to={stock}>历史库存</Link>
      <Link to="/explore?view=advanced">高级研究</Link>
      <Link to="/explore?view=collect&tab=jobs">采集记录</Link>
    </div>
    <form onSubmit={e => {
      e.preventDefault();
      if (!isAuthenticated) return openAuthPrompt("登录后从社交平台采集最新讨论");
      if (!plan || busy || !executable || failed) return;
      if (plan.data.expiresAt && Date.parse(plan.data.expiresAt) <= Date.now()) return fresh();
      start.mutate(plan);
    }}>
      <fieldset disabled={busy}>
        <div className="live-query">
          <Search size={19}/>
          <input type="search" required maxLength={200} aria-label="联网探索关键词"
            placeholder={site === "reddit" ? "搜索 Reddit 关键词、r/社区或社区链接" : "搜索 X 关键词"}
            value={text} onChange={e=>edit(e.target.value)}/>
          <Button type="submit" variant="primary" disabled={!text.trim() || (isAuthenticated && (!executable || !!failed))}>
            <Globe2 size={16}/>{busy ? "正在提交…" : !isAuthenticated ? "登录探索" :
              !text.trim() ? "联网探索" : !plan && !quote.isError ? "自动核价中…" :
              purchase ? "联网探索 · 最高 "+ Number(purchase.maximum)+" "+purchase.unit : "联网探索"}
          </Button>
        </div>
        <div className="discovery-controls">
          {(["reddit","x"] as const).map(s => <button key={s} type="button" aria-pressed={site===s}
            onClick={()=>{choose(s);size(10_000);}}>{s==="x"?"X":"Reddit"}</button>)}
          <select aria-label="采集范围" value={days} onChange={e=>period(Number(e.target.value))}>
            {[7,30,90,365].map(d=><option key={d} value={d}>{d===365?"过去一年":"近 "+d+" 天"}</option>)}
          </select>
          {(limit!==10000 || plan && !canExplore(plan)) && <label>本批规模 <select value={limit} onChange={e=>size(Number(e.target.value))}>
            {[100,500,1000,2500,5000,10000].map(n=><option key={n} value={n}>{n.toLocaleString()} 帖</option>)}
          </select></label>}
          {site==="reddit" && <label><input type="checkbox" checked={comments} onChange={e=>sample(e.target.checked)}/> 同采评论 · 25 串 × 30 条</label>}
        </div>
      </fieldset>
    </form>
    <div className="discovery-meta" aria-live="polite">
      {failed ? expired ? <button className="underline" onClick={fresh}>报价或来源状态变化，重新核价</button> :
        <Link to="/explore?view=collect&tab=jobs">提交结果待核对 · 查看任务</Link> :
        quote.isError ? <button className="underline" onClick={fresh}>核价失败 · 重试</button> :
        plan && !canExplore(plan) ? <>{plan.data.blockers.map(collectionMessage).join(" · ")} <Link className="underline" to="/explore?view=collect" state={{term:text,platform:site,days}}>调整方案</Link></> :
        plan ? <>{dateLabel(plan.body.from!)} 至 {dateLabel(plan.body.to!)} · 本批上限 {limit.toLocaleString()} 帖，最多 {plan.data.estimate.requests} 次请求 · {site==="x"?"按时间分片翻页":"上游按列表返回，历史可能有缺口"}</> :
        <>输入后自动报价 · 确认采集后分析主题、情绪与需求</>}
      {jobId && <Link className="ml-3 underline" to="/explore">采集历史</Link>}
    </div>
  </header>;
}

export function LiveExplore({overview:Overview,originals:Originals}:Results) {
  const {authGeneration,isAuthenticated} = useAuthSession();
  const [params,set] = useSearchParams();
  const id = params.get("liveJob");
  const client = useQueryClient();
  const [compose, show] = useState(false);
  const history = useQuery({
    queryKey:["live-jobs",authGeneration,null], enabled:isAuthenticated, staleTime:60_000, retry:false,
    queryFn:async ({signal}) => (await apiRequest<{jobs:Job[]}>("/source-jobs/recent",{
      query:{mine:true,limit:20},signal,authGeneration,
    })).data.jobs,
    refetchInterval:q => !id && q.state.data?.some(j=>pending(j.status) && !j.paused && j.phase!=="unknown") ? 3500 : 60_000,
  });
  const detail = useQuery({
    queryKey:["live-jobs",authGeneration,id,"selected"], enabled:!!id && isAuthenticated, retry:false,
    queryFn:async ({signal}) => (await apiRequest<{jobs:Job[]}>("/source-jobs/recent",{
      query:{jobId:id!,mine:true,limit:1},signal,authGeneration,
    })).data.jobs,
    refetchInterval:q => q.state.data?.some(j=>pending(j.status) && !j.paused && j.phase!=="unknown") ? 3500 : false,
  });
  const jobs = id ? detail : history;
  const recent = history.data?.map(j=>j.id===id ? jobs.data?.[0] ?? j : j).filter(j=>["reddit","x"].includes(j.platform) && ["collect","scheduled"].includes(j.purpose)) ?? [];
  const job = id ? jobs.data?.[0] : !params.has("q") && !params.has("community") ?
    recent.find(j=>j.status==="succeeded" && j.batchId && j.recordsProcessed>0 && j.from && j.to) : undefined;
  const running = job && pending(job.status) && !job.paused && job.phase!=="unknown";
  const community = job?.status==="succeeded" && params.get("scope")!=="batch" ? job.communityScope ?? undefined : undefined;
  const partial = job && job.status!=="succeeded" && !running && job.recordsProcessed>0;
  const scope = job?.batchId && job.from && job.to && (job.recordsProcessed > 0 || job.status==="succeeded")
    ? liveScope(job.batchId,job.from,job.to,params.get("kind") ?? "",params.get("day") ?? "",community) : null;
  useEffect(() => {
    if (!job?.batchId) return;
    for (const key of ["discover-counts","discover-originals"]) {
      void client.invalidateQueries({queryKey:[key,authGeneration,{batchIds:job.batchId}]},{cancelRefetch:false});
    }
  },[authGeneration,client,job?.batchId,job?.status,job?.recordsProcessed,job?.pagesCommitted]);
  function change(fields:Record<string,string>) {
    const url = new URLSearchParams(params);
    if (job) url.set("liveJob",job.id);
    url.delete("day");
    for (const [k,v] of Object.entries(fields)) v ? url.set(k,v) : url.delete(k);
    set(url,{replace:true});
  }
  return <main className="discovery research-studio">
    <div className="discovery-inner">
      <LiveSearch key={JSON.stringify([authGeneration,id,params.get("q"),params.get("community"),params.get("platform"),params.get("days")])} jobId={id}/>
      {isAuthenticated && jobs.isError && <button onClick={()=>void jobs.refetch()}>读取任务失败 · 重试</button>}
      {id && isAuthenticated && jobs.isSuccess && !job && <p>当前账户查不到本次任务。</p>}
      <div className="studio-layout">
      <div className="min-w-0">
      {!job && !id && <section className="studio-starters">
          <h2>从研究问题开始</h2>
          {[
            ["选品","水瓶的防漏和清洗，用户更在意什么？","water bottle","reddit"],
            ["竞品","Astra 与 Opus 在哪些任务中被一起提到？","Astra Opus","x"],
            ["社区","r/books 最近在讨论哪些书？","r/books","reddit"],
          ].map(([kind,title,q,platform])=><Link key={kind} to={"/explore?"+new URLSearchParams({q:q!,platform:platform!,days:"30"})}>
            <span>{kind}</span>{title}<ArrowUpRight size={17}/>
          </Link>)}
        </section>}
      {job && <section className="discovery-panel batch-summary">
        <div className="flex items-center gap-3 flex-wrap">
          <h2>{job.sourceLabel}</h2>
          {!id && <Link to={"/explore?liveJob="+job.id} className="inline-flex gap-1 items-center">最近完成 <ArrowUpRight size={14}/></Link>}
        </div>
        <p className="discovery-meta" role="status">
          {job.paused ? "暂停" : job.phase==="unknown" ? "上游请求待对账 · 已收录内容可用" : running ? "正在采集，自动更新" :
            job.status==="succeeded" ? "本次采集完成" : "本次采集已停止"} · {dateLabel(job.createdAt)} · 新增 {job.recordsInserted} · 修订 {job.recordsUpdated}
        </p>
        {job.communityScope && job.status==="succeeded" && <div className="topic-cloud">
          <button aria-pressed={!!community} onClick={()=>change({scope:"",kind:""})}>社区全部主帖</button>
          <button aria-pressed={!community} onClick={()=>change({scope:"batch",kind:""})}>仅本次采集</button>
          <Link to={"/communities/"+job.communityScope}>研究 r/{job.communityScope} ↗</Link>
        </div>}
        {job.stopReason==="bounded_sample" && <p className="discovery-meta">上游列表有截断，平台历史覆盖待补齐。</p>}
        {running && <Receipt job={job}/>}
      </section>}
      {scope && job && <>
        <Overview scope={scope} change={change}/>
        {job.status==="succeeded" && <Tracking key={job.sourceId} target={{sourceId:job.sourceId,kaix:job.provider==="kaix"}}/>}
        {(job.status==="succeeded" || partial) && (community || job.recordsProcessed>0) && (
          <AnalysisStream label={community ? "社区主帖全量分析" : partial ? "已提交部分 · "+job.recordsProcessed.toLocaleString()+" 条" : "整批洞察"}
            autoJob={id && !partial ? (community ? "community-" : "batch-")+job.id : undefined}
            scope={{window:scope.window,timeBasis:"published",...(community ?
              {communities:[community],filters:{kinds:["post"]}} : {batchIds:[job.batchId!]})}}/>
        )}
        <section className="discovery-panel">
          <div className="flex flex-wrap items-center gap-4">
            <h2 className="mr-auto">{community ? "社区主帖" : "本次采集的证据"} {scope.selected}</h2>
            {(scope.selected || !community && scope.filters.kind) && <button className="underline" onClick={()=>change({kind:""})}>全部记录</button>}
            {job.status==="succeeded" && <Button onClick={()=>show(true)}>自定义分析</Button>}
          </div>
          <Originals key={JSON.stringify(scope.report)} scope={scope}/>
        </section>
        {compose && <ReportComposer scope={scope.report}
          windows={analysisWindows(Date.parse(scope.evidence.from),Date.parse(scope.evidence.to))} sourceLabel={job.sourceLabel}
          initialModules={["trends","topics","evidence"]} onClose={()=>show(false)}/>}
      </>}
      {job && !running && <section className="discovery-panel">
        <h2>采集记录与费用</h2><Receipt job={job}/>
      </section>}
      </div>
      <aside className="studio-index">
        <header><History size={17}/><h2>最近研究</h2><Link to="/explore?view=collect&tab=jobs">全部 ↗</Link></header>
        {recent.length ? <nav aria-label="近期采集">
          {recent.map(j=><Link key={j.id} aria-current={j.id===job?.id?"page":undefined} to={"/explore?liveJob="+j.id}>
            <i data-platform={j.platform}>{j.platform==="x"?"X":"r/"}</i>
            <span><strong>{j.sourceLabel.replace(/^(Reddit · |Subreddit: |X: )/i,"")}</strong>
              <small>{dateLabel(j.createdAt)} · {j.paused?"暂停":j.phase==="unknown"?"待对账":pending(j.status)?"采集中":j.status==="succeeded"?"已收录":"已停止"}</small></span>
            <b>{j.recordsProcessed.toLocaleString()}</b>
          </Link>)}
        </nav> : <p className="discovery-meta">{isAuthenticated?"已执行的研究会出现在这里。":"登录后可读取历史研究。"}</p>}
      </aside>
      </div>
    </div>
  </main>;
}
