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
import { groupResearch, livePlan, liveScope } from "./discoveryScope";
import { ReportComposer } from "./ReportComposer";
import { collectionBatchLimit, KAIX_MAX_POSTS } from "@contracts/collection-budget";
import "./studio.css";

type Scope = ReturnType<typeof liveScope>;
type Results = {
  overview: ComponentType<{scope: Scope; change: (fields:Record<string,string>) => void}>;
  originals: ComponentType<{scope: Scope}>;
};

function LiveSearch({jobId}: {jobId: string | null}) {
  const { user, isAuthenticated, authGeneration, openAuthPrompt } = useAuthSession();
  const [params,set] = useSearchParams();
  const [text, edit] = useState(jobId ? "" : params.get("q") || (params.get("community") ? "r/"+params.get("community") : ""));
  const [site, choose] = useState<"reddit"|"x"|"both">(params.get("platform") === "x" ? "x" : params.get("platform")==="both" ? "both" : "reddit");
  const platforms = site==="both" ? ["reddit","x"] as const : [site];
  const client = useQueryClient();
  const [days, period] = useState(["30","90","365"].includes(params.get("days") ?? "") ? Number(params.get("days")) : 7);
  const privileged = user?.role==="owner" || user?.role==="admin";
  const [redditLimit,setRedditLimit] = useState(privileged ? KAIX_MAX_POSTS : 5000);
  const [xLimit,setXLimit] = useState(5000);
  const limits = {reddit:redditLimit, x:xLimit};
  const [comments, sample] = useState(params.get("kind") === "comment");
  const input = JSON.stringify([text.trim(),site,days,redditLimit,xLimit,comments]);
  const [draft, prepare] = useState<{input:string;at:number}>();
  useEffect(() => {
    if (!text.trim() || !isAuthenticated) return;
    const timer = setTimeout(() => prepare({input,at:Date.now()}),450);
    return () => clearTimeout(timer);
  },[input,isAuthenticated,text]);
  const community = site==="both" && livePlan(text,"reddit",days,redditLimit,false,0).targetType==="community";
  const enabled = !community && isAuthenticated && !!text.trim() && draft?.input === input;
  const quote = useQuery({
    queryKey:["live-quote",authGeneration,input,draft?.at],
    enabled, retry:false, gcTime:0, refetchOnWindowFocus:false, refetchOnReconnect:false,
    queryFn:() => Promise.all(platforms.map(platform =>
      pricePlan(livePlan(text,platform,days,limits[platform],comments,draft!.at),authGeneration))),
  });
  const plans = enabled ? quote.data : undefined;
  const start = useMutation({
    mutationFn:async (priced:NonNullable<typeof plans>) => {
      const results = await Promise.allSettled(priced.map(plan=>startExploration(plan,authGeneration)));
      const ids = results.flatMap(r=>r.status==="fulfilled" ? [r.value.jobId] : []);
      if (!ids.length) {
        const errors = results.flatMap(r=>r.status==="rejected" ? [r.reason] : []);
        throw errors.find(e=>!(e instanceof QuoteChanged || e instanceof ApiError && e.status===409)) ?? errors[0];
      }
      return {ids, failed:platforms.filter((_,i)=>results[i]?.status==="rejected")};
    },
    retry:false,
    onSuccess:({ids,failed}) => {
      void client.invalidateQueries({queryKey:["live-jobs",authGeneration]});
      set({liveJob:ids[0]!,q:text.trim(),platform:site,days:String(days),...(failed.length ? {unconfirmed:failed.join(",")} : {})});
    },
  });
  const busy = start.isPending || start.isSuccess;
  useEffect(() => {
    if (!plans || busy || start.isError) return;
    const expiry = Math.min(...plans.map(p=>p.data.expiresAt ? Date.parse(p.data.expiresAt) : Infinity));
    const wait = expiry ? Math.min(120_000,expiry-Date.now()) : 120_000;
    const timer = setTimeout(() => prepare({input,at:Date.now()}),Math.max(1000,wait));
    return () => clearTimeout(timer);
  },[plans,input,busy,start.isError]);
  const executable = plans?.every(canExplore) && !quote.isFetching;
  const failed = start.error;
  const expired = failed instanceof QuoteChanged || (failed instanceof ApiError && failed.status === 409);
  const fresh = () => { start.reset(); prepare({input,at:Date.now()}); };
  const stock = "/explore?" + new URLSearchParams({view:"stock",q:text.trim(),platform:site==="both"?"":site,days:String(days)});
  return <header className="live-search">
    <div className="flex flex-wrap items-center gap-4">
      <h1 className="mr-auto">研究工作台</h1>
      <Link to="/topics">社区行情</Link>
      <Link to={stock}>历史库存</Link>
      <Link to="/explore?view=advanced">高级研究</Link>
    </div>
    <form onSubmit={e => {
      e.preventDefault();
      if (!isAuthenticated) return openAuthPrompt("登录后从社交平台采集最新讨论");
      if (!plans || busy || !executable || failed) return;
      if (plans.some(p=>p.data.expiresAt && Date.parse(p.data.expiresAt) <= Date.now())) return fresh();
      start.mutate(plans);
    }}>
      <fieldset disabled={busy}>
        <div className="live-query">
          <Search size={19}/>
          <input type="search" required maxLength={200} aria-label="联网探索关键词"
            placeholder={site === "reddit" ? "搜索 Reddit 关键词、r/社区或社区链接" : site==="both" ? "搜索 Reddit 和 X 关键词" : "搜索 X 关键词"}
            value={text} onChange={e=>edit(e.target.value)}/>
          <Button type="submit" variant="primary" disabled={!text.trim() || (isAuthenticated && (!executable || !!failed))}>
            <Globe2 size={16}/>{busy ? "正在提交…" : !isAuthenticated ? "登录探索" :
              !text.trim() ? "联网探索" : community ? "仅支持关键词" : !plans && !quote.isError ? "自动核价中…" :
              site==="both" ? "确认双平台采集" : "确认采集"}
          </Button>
        </div>
        <div className="discovery-controls">
          {(["both","reddit","x"] as const).map(s => <button key={s} type="button" aria-pressed={site===s}
            onClick={()=>choose(s)}>{s==="both"?"Reddit + X":s==="x"?"X":"Reddit"}</button>)}
          <select aria-label="采集范围" value={days} onChange={e=>period(Number(e.target.value))}>
            {[7,30,90,365].map(d=><option key={d} value={d}>{d===365?"过去一年":"近 "+d+" 天"}</option>)}
          </select>
          {platforms.map(platform=><label key={platform}>
            {platform==="x"?"X":"Reddit"} 上限
            <select value={limits[platform]} onChange={e=>(platform==="x"?setXLimit:setRedditLimit)(Number(e.target.value))}>
              {[100,250,500,1000,2500,5000,10000,...(privileged?[25000,platform==="x"?collectionBatchLimit("twitterapis"):KAIX_MAX_POSTS]:[])].map(n=>
                <option key={n} value={n}>{n.toLocaleString()} 帖</option>)}
            </select>
          </label>)}
          {site!=="x" && <label><input type="checkbox" checked={comments} onChange={e=>sample(e.target.checked)}/> Reddit 评论 · 25 串 × 30 条</label>}
        </div>
      </fieldset>
    </form>
    <div className="discovery-meta" aria-live="polite">
      {community ? "双平台只支持关键词，采集社区请选择 Reddit。" : failed ? expired ? <button className="underline" onClick={fresh}>报价或来源状态变化，重新核价</button> :
        <Link to="/collect?tab=jobs">提交结果待核对 · 查看任务</Link> :
        quote.isError ? <button className="underline" onClick={fresh}>核价失败 · 重试</button> :
        plans ? <>
          <div className="live-prices">
            {plans.map((p,i)=>{
              const platform=platforms[i]!;
              const {purchase,estimate,blockers,limits:budget}=p.data;
              const ok=canExplore(p);
              return <div key={platform} data-blocked={!ok}>
                <strong>{platform==="x"?"X":"Reddit"} · {p.body.limit.toLocaleString()} 帖</strong>
                <span>最多 {estimate.requests} 次请求</span>
                {purchase && <strong>最高 {Number(purchase.maximum)} {purchase.unit}</strong>}
                {!ok && <span>{blockers.map(collectionMessage).join(" · ") || "当前不可采集"}</span>}
                {!ok && budget?.accountRemaining!=null && <span>可用 {Number(budget.accountRemaining)} {budget.unit} · 待结 {Number(budget.pendingReserved ?? 0)} {budget.unit}</span>}
                {!ok && platform==="x" && xLimit>100 && <button className="underline" type="button" disabled={busy}
                  onClick={()=>setXLimit(xLimit>5000?5000:xLimit>1000?1000:100)}>降低 X 数量并重新核价</button>}
                {!ok && <Link className="underline" to="/collect" state={{term:text,platform,days}}>调整方案</Link>}
              </div>;
            })}
          </div>
          <span>{dateLabel(plans[0]!.body.from!)} 至 {dateLabel(plans[0]!.body.to!)} · 按平台分别计费，实际覆盖取决于上游返回</span>
        </> : <>输入后自动报价 · 同关键词归入一项研究，各平台分别计费</>}
      {jobId && <Link className="ml-3 underline" to="/explore">返回研究首页</Link>}
    </div>
  </header>;
}

function active(j:Job) {
  return pending(j.status) && !j.paused && j.phase!=="unknown";
}
function status(j:Job) {
  return j.paused?"暂停":j.phase==="unknown"?"待对账":pending(j.status)?"采集中":j.status==="succeeded"?"已收录":"已停止";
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
      query:{mine:true,limit:100},signal,authGeneration,
    })).data.jobs,
    refetchInterval:q => q.state.data?.some(j=>pending(j.status) && !j.paused && j.phase!=="unknown") ? 3500 : 60_000,
  });
  const detail = useQuery({
    queryKey:["live-jobs",authGeneration,id,"selected"], enabled:!!id && isAuthenticated, retry:false,
    queryFn:async ({signal}) => (await apiRequest<{jobs:Job[]}>("/source-jobs/recent",{
      query:{jobId:id!,mine:true,limit:1},signal,authGeneration,
    })).data.jobs,
    refetchInterval:q => q.state.data?.some(j=>pending(j.status) && !j.paused && j.phase!=="unknown") ? 3500 : false,
  });
  const jobs = id ? detail : history;
  const rows = (history.data ?? []).map(j=>j.id===id ? detail.data?.[0] ?? j : j)
    .filter(j=>["reddit","x"].includes(j.platform) && ["collect","scheduled"].includes(j.purpose));
  const selected = id ? detail.data?.[0] : undefined;
  if (selected && !rows.some(j=>j.id===id)) rows.unshift(selected);
  const recent = groupResearch(rows);
  const current = (id ? recent.find(g=>g.some(j=>j.id===id)) : !params.has("q") && !params.has("community") ?
    recent.find(g=>g.some(j=>j.status==="succeeded" && j.batchId && j.recordsProcessed>0 && j.from && j.to)) : undefined) ?? [];
  const researchId = current[0]?.researchId;
  const related = useQuery({
    queryKey:["live-jobs",authGeneration,"research",researchId],
    enabled:!!researchId && isAuthenticated, retry:false,
    queryFn:async ({signal}) => (await apiRequest<{jobs:Job[]}>("/source-jobs/recent",{
      query:{researchId,mine:true,limit:100},signal,authGeneration,
    })).data.jobs,
    refetchInterval:q=>q.state.data?.some(active) ? 3500 : 60_000,
  });
  const group = researchId ? related.data ?? [] : current;
  const job = group[0] ?? selected ?? current[0];
  const running = group.some(active);
  const merged = group.length>1;
  const community = job?.status==="succeeded" && params.get("scope")!=="batch" ? job.communityScope ?? undefined : undefined;
  const dual = group.some(j=>j.platform==="reddit") && group.some(j=>j.platform==="x");
  const source = dual && ["reddit","x"].includes(params.get("channel") ?? "") ? params.get("channel") : "";
  const visible = source ? group.filter(j=>j.platform===source) : group;
  const evidence = visible.filter(j=>j.batchId && j.from && j.to && (j.recordsProcessed>0 || j.status==="succeeded")).slice(0,100);
  const batches = evidence.map(j=>j.batchId!).sort();
  const partial = group.some(j=>j.status!=="succeeded");
  const scope = evidence.length ? liveScope(batches.length===1 ? batches[0]! : batches,
    new Date(Math.min(...evidence.map(j=>Date.parse(j.from!)))).toISOString(),
    new Date(Math.max(...evidence.map(j=>Date.parse(j.to!)))).toISOString(),
    params.get("kind") ?? "",params.get("day") ?? "",community) : null;
  const revision = group.map(j=>[j.id,j.status,j.recordsProcessed,j.pagesCommitted].join(":")).join(",");
  useEffect(() => {
    if (!revision) return;
    for (const key of ["discover-counts","discover-originals"]) {
      void client.invalidateQueries({queryKey:[key,authGeneration],type:"active"},{cancelRefetch:false});
    }
  },[authGeneration,client,revision]);
  function change(fields:Record<string,string>) {
    const url = new URLSearchParams(params);
    if (job) url.set("liveJob",job.id);
    url.delete("day");
    for (const [k,v] of Object.entries(fields)) v ? url.set(k,v) : url.delete(k);
    set(url,{replace:true});
  }
  return <main className="discovery research-studio">
    <div className="discovery-inner">
      <LiveSearch key={JSON.stringify([authGeneration,isAuthenticated,id,params.get("q"),params.get("community"),params.get("platform"),params.get("days")])} jobId={id}/>
      {params.has("unconfirmed") && <p role="alert">{params.get("unconfirmed")==="x"?"X":"Reddit"} 提交未确认，请先<Link className="underline" to="/collect?tab=jobs">核对任务记录</Link>，避免重复扣费。</p>}
      {isAuthenticated && jobs.isError && <button onClick={()=>void jobs.refetch()}>读取任务失败 · 重试</button>}
      {researchId && related.isError && <button onClick={()=>void related.refetch()}>合并研究读取失败 · 重试</button>}
      {researchId && related.isPending && <p role="status">正在合并关键词下的批次…</p>}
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
      {job && group.length>0 && <section className="discovery-panel batch-summary">
        <div className="flex items-center gap-3 flex-wrap">
          <h2>{job.researchKeyword || job.sourceLabel}</h2>
          {job.researchKeyword && <Link to={"/explore?"+new URLSearchParams({q:job.researchKeyword,platform:"both"})}>双平台补采 ↗</Link>}
          {!id && <Link to={"/explore?liveJob="+job.id} className="inline-flex gap-1 items-center">打开研究 <ArrowUpRight size={14}/></Link>}
        </div>
        {dual && <div className="topic-cloud" aria-label="研究数据范围">
          {[["","合并"],["reddit","Reddit"],["x","X"]].map(([key,label])=>
            <button key={key} aria-pressed={source===key} onClick={()=>change({channel:key!,kind:""})}>{label}</button>)}
        </div>}
        {merged && <p className="discovery-meta">{batches.length ? batches.length+" 个批次 · 按原文去重" : "当前范围暂无入库记录"} · {running ? "采集中，自动更新" : "点击批次查看费用和进度"}{group.length===100 && " · 仅显示最近 100 次"}</p>}
        {merged ? <div className="research-runs" role="status">
          {visible.map(j=><Link key={j.id} to={"/collect?tab=jobs&jobId="+j.id}>
            <strong>{j.platform==="x"?"X":"Reddit"}</strong> · {dateLabel(j.createdAt)} · {status(j)} · {j.recordsProcessed.toLocaleString()} 条 ↗
          </Link>)}
        </div> : <p className="discovery-meta" role="status">
          {job.paused ? "暂停" : job.phase==="unknown" ? "上游请求待对账 · 已收录内容可用" : running ? "正在采集，自动更新" :
            job.status==="succeeded" ? "本次采集完成" : "本次采集已停止"} · {dateLabel(job.createdAt)} · 新增 {job.recordsInserted} · 修订 {job.recordsUpdated}
        </p>}
        {job.communityScope && job.status==="succeeded" && <div className="topic-cloud">
          <button aria-pressed={!!community} onClick={()=>change({scope:"",kind:""})}>社区全部主帖</button>
          <button aria-pressed={!community} onClick={()=>change({scope:"batch",kind:""})}>仅本次采集</button>
          <Link to={"/communities/"+job.communityScope}>研究 r/{job.communityScope} ↗</Link>
        </div>}
        {visible.some(j=>j.stopReason==="bounded_sample") && <p className="discovery-meta">上游列表有截断，平台历史覆盖待补齐。</p>}
        {!merged && running && <Receipt job={job}/>}
      </section>}
      {scope && job && <>
        <Overview scope={scope} change={change}/>
        {!merged && job.status==="succeeded" && <Tracking key={job.sourceId} target={{sourceId:job.sourceId,kaix:job.provider==="kaix"}}/>}
        {!running && (community || evidence.some(j=>j.recordsProcessed>0)) && (
          <AnalysisStream label={source ? "当前平台分析" : merged ? "关键词合并分析" : community ? "社区主帖全量分析" : partial ? "已提交部分 · "+job.recordsProcessed.toLocaleString()+" 条" : "整批洞察"}
            autoJob={id && !source && !partial && !related.isFetching && history.isSuccess && detail.isSuccess ? merged ? "research-"+group[0]!.id : (community ? "community-" : "batch-")+job.id : undefined}
            scope={{window:scope.window,timeBasis:"published",...(community ?
              {communities:[community],filters:{kinds:["post"]}} : {batchIds:batches})}}/>
        )}
        <section className="discovery-panel">
          <div className="flex flex-wrap items-center gap-4">
            <h2 className="mr-auto">{source ? "平台原文" : merged ? "合并原文" : community ? "社区主帖" : "本次采集的证据"} {scope.selected}</h2>
            {(scope.selected || !community && scope.filters.kind) && <button className="underline" onClick={()=>change({kind:""})}>全部记录</button>}
            {!running && <Button onClick={()=>show(true)}>自定义分析</Button>}
          </div>
          <Originals key={JSON.stringify(scope.report)} scope={scope}/>
        </section>
        {compose && <ReportComposer scope={scope.report}
          windows={analysisWindows(Date.parse(scope.evidence.from),Date.parse(scope.evidence.to))} sourceLabel={job.researchKeyword || job.sourceLabel}
          initialModules={["trends","topics","evidence"]} onClose={()=>show(false)}/>}
      </>}
      {job && group.length===1 && !running && <section className="discovery-panel">
        <h2>采集记录与费用</h2><Receipt job={job}/>
      </section>}
      </div>
      <aside className="studio-index">
        <header><History size={17}/><h2>最近研究</h2><Link to="/collect?tab=jobs">任务记录 ↗</Link></header>
        {recent.length ? <nav aria-label="近期采集">
          {recent.map(g=>{
            const j=g[0]!;
            const both=g.some(row=>row.platform!==j.platform);
            return <Link key={j.id} aria-current={g===current?"page":undefined} to={"/explore?liveJob="+j.id}>
              <i data-platform={both?"both":j.platform}>{both?"双":j.platform==="x"?"X":"r/"}</i>
              <span><strong>{j.researchKeyword || j.sourceLabel.replace(/^(Reddit · |Subreddit: |X: )/i,"")}</strong>
                <small>{both?"Reddit + X · ":""}{both?dateLabel(j.createdAt).slice(0,5):dateLabel(j.createdAt)} · {g.some(active)?"采集中":g.some(row=>row.phase==="unknown")?"待对账":status(j)}</small></span>
              <b>{g.length>1?g.length+" 批":j.recordsProcessed.toLocaleString()}</b>
            </Link>;
          })}
        </nav> : <p className="discovery-meta">{isAuthenticated?"已执行的研究会出现在这里。":"登录后可读取历史研究。"}</p>}
      </aside>
      </div>
    </div>
  </main>;
}
