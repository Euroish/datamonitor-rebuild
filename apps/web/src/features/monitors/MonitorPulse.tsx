import { lazy, Suspense, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Static } from "@sinclair/typebox";
import type { MonitorOverview } from "@contracts/intelligence";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { apiRequest } from "@/api/client";
import { CossTabs } from "@/ui/Tabs";
import type { PostReaderDrawerSeed } from "../reading/PostReaderDrawer";

const Reader = lazy(()=>import("../reading/PostReaderDrawer").then(m=>({default:m.PostReaderDrawer})));
type Overview = Static<typeof MonitorOverview>;
type Item = {
  id:string; platform:string; title:string|null; cleanExcerpt:string|null; publishedAt:string|null;
  authorHandle:string|null; communityName:string|null; metricComments:number|null; metricScore:number|null; metricLikes:number|null;
};
type Selection = {key:"author"|"community"|"domain"|"intent"; value:string; platform?:string};
const order = [{value:"newest",label:"最新发布"},{value:"heat",label:"热度"},{value:"score",label:"评分 / 点赞"},{value:"comments",label:"平台评论"}] as const;
const stamp = (date:string)=>date.slice(5,16).replace("T"," ");

export function MonitorPulse({data}:{data:Overview}) {
  const [sort,rank] = useState<typeof order[number]["value"]>("newest");
  const [filter,choose] = useState<Selection>();
  return <PulsePage key={JSON.stringify([sort,filter,data.window])} data={data} sort={sort} rank={rank} filter={filter} choose={choose}/>;
}

function PulsePage({data,sort,rank,filter,choose}:{
  data:Overview;sort:typeof order[number]["value"];rank:(s:typeof order[number]["value"])=>void;
  filter?:Selection;choose:(f?:Selection)=>void
}) {
  const [offset,move] = useState(0);
  const [seed,read] = useState<PostReaderDrawerSeed|null>(null);
  const {authGeneration} = useAuthSession();
  const {from,to} = data.window;
  const id = data.monitor.id;
  const q = useQuery({
    queryKey:["monitor","pulse",id,authGeneration,from,to,sort,filter,offset],retry:false,
    queryFn:async({signal})=>(await apiRequest<{totalCount:number;items:Item[]}>("/intelligence/monitors/"+id+"/posts",{
      signal,authGeneration,query:{from,to,limit:10,offset,sort,...(filter && {[filter.key]:filter.value,platform:filter.platform})},
    })).data,
  });
  const chip = (f:Selection,count:number)=>{
    const chosen = f.key===filter?.key && f.value===filter.value && f.platform===filter.platform;
    return <button key={[f.key,f.value,f.platform].join(":")} aria-pressed={chosen}
      onClick={()=>choose(chosen ? undefined : f)}>
      {f.key==="author"?"@":f.key==="community"?"r/":""}{f.value} <small>{count}</small>
    </button>;
  };
  const mentions = data.cooccurringTerms.slice(0,6);
  return <div className="monitor-pulse">
    <div className="stream-head">
      <strong>原帖与证据</strong>
      <span>截至 {stamp(data.freshness.asOf)} UTC · {data.coverage.activeSources}/{data.coverage.totalSources} 个活跃来源</span>
      <CossTabs ariaLabel="讨论排序" options={order} value={sort} onChange={rank}/>
    </div>
    <div className="pulse-columns">
      <div className="pulse-feed">
        {filter && <button className="underline" onClick={()=>choose(undefined)}>{filter.value} · 清除筛选 ×</button>}
        {q.isPending ? <p role="status">正在读取讨论…</p> : q.isError ? <button onClick={()=>void q.refetch()}>重读讨论</button> :
          !q.data.items.length ? <p>当前范围暂无可读原帖。</p> : <>
          <div className="flex items-center gap-3 mb-2 text-xs tabular-nums">
            <span className="mr-auto">{offset+1}–{offset+q.data.items.length} / {q.data.totalCount.toLocaleString()} 篇</span>
            <button disabled={!offset} onClick={()=>move(offset-10)}>上一页</button>
            <button disabled={offset+q.data.items.length>=q.data.totalCount} onClick={()=>move(offset+10)}>下一页</button>
          </div>
          {q.data.items.map(p=><button key={p.id} onClick={()=>read({...p,title:p.title || "原帖",snippet:p.cleanExcerpt,community:p.communityName})}>
            <small>{p.communityName ? "r/"+p.communityName : p.platform} · {p.authorHandle || "匿名"}
              {p.publishedAt && " · "+stamp(p.publishedAt)}{p.platform==="reddit" ? " · 评分 "+(p.metricScore ?? "—") : " · 点赞 "+(p.metricLikes ?? "—")}
              {" · 平台累计评论 "+(p.metricComments ?? "—")}</small>
            <span>{p.title || p.cleanExcerpt || "阅读原文"}</span>
          </button>)}</>}
      </div>
      <aside>
        {!!mentions.length && <><h3>高频共现 · {data.cooccurringTermsMethod.sampleSize} 条样本</h3>
          {mentions.map(t=><div key={t.term} className="pulse-term">
            <i style={{width:100*t.count/mentions[0]!.count+"%"}}/>
            <span>{t.term}</span><small>{t.count}</small>
          </div>)}</>}
        {!!data.communities.length && <><h3>社区 · 发帖数</h3><div className="topic-cloud">
          {data.communities.slice(0,5).map(c=>chip({key:"community",value:c.subreddit},c.postCount))}
        </div></>}
        {!!data.topAuthors.length && <><h3>作者 · 发帖数</h3><div className="topic-cloud">
          {data.topAuthors.slice(0,5).map(a=>chip({key:"author",value:a.handle,platform:a.platform},a.postCount))}
        </div></>}
        {!!data.geoCitedDomains.length && <><h3>引用域名 · 出现次数</h3><div className="topic-cloud">
          {data.geoCitedDomains.slice(0,4).map(d=>chip({key:"domain",value:d.domain},d.count))}
        </div></>}
      </aside>
    </div>
    {seed && <Suspense fallback="正在载入阅读器…"><Reader seed={seed} onClose={()=>read(null)}/></Suspense>}
  </div>;
}
