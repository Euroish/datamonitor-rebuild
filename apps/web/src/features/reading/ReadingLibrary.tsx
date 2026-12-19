import { useQuery } from '@tanstack/react-query';
import { supplyLabel, type Stored } from './community';
import { Plaza } from './Plaza';
import { Link, useLocation, useParams, useSearchParams } from 'react-router';
import { useState } from 'react';
import type { StoryFeed, StoryInsights } from '@contracts/content-stories';
import { apiRequest, pollAccepted } from '@/api/client';
import { useAuthSession } from '@/app/AuthSessionProvider';
import { Button } from '@/ui/Button';
import { HorizontalRankBar } from '@/viz/charts/HorizontalRankBar';
import { CommunityView } from './CommunityView';

const row = 'tactile-press block rounded-[var(--radius-tile)] px-4 py-3 hover:bg-[var(--color-inset)] focus-visible:outline-2';
const caption = 'text-xs text-[var(--color-ink-muted)]';
type Overview = {window?:{from:string;to:string};communities?:{subreddit:string;collectionState:Stored["collectionState"]}[];freshness?:{state:string};scopeCoverage:{state:string;totalScopedCount?:number}; trends?:{points:{bucket:string;count:number;evidenceRef:object}[]}};
function useRead<T>(path:string, enabled=true){const {authGeneration}=useAuthSession();return useQuery({queryKey:['library',path,authGeneration],enabled,queryFn:async({signal})=>(await apiRequest<T>(path,{signal,authGeneration})).data});}
function Articles({items}:{items:{id:string;title:string|null}[]}){return <>{items.map(i=><Link className={row} key={i.id} to={'/read?item='+i.id}>{i.title || '打开原文'} →</Link>)}</>}
export function Pulse({path}:{path:string}){const q=useRead<Overview>(path);const [params,setParams]=useSearchParams();const ref=params.get('evidence');const evidence=useRead<{items:{contentId:string;title?:string}[]}>('/analytics/evidence?ref='+encodeURIComponent(ref??''),!!ref);
const points=q.data?.trends?.points??[];
const select=(value:object)=>{const n=new URLSearchParams(params);n.set('evidence',JSON.stringify(value));setParams(n)};
const label=(bucket:string)=>bucket.slice(0,16).replace('T',' ')+' UTC';
return <section className="space-y-4 pt-3">
  <p className={caption} role="status">{q.isError?'概览读取失败':q.isPending?'正在读取概览…':q.data.scopeCoverage.state==='ready'?`窗口内收录 ${q.data.scopeCoverage.totalScopedCount?.toLocaleString()} 条`:'当前范围暂无可用快照'}{q.data?.window && ' · '+q.data.window.from.slice(0,10)+' — '+q.data.window.to.slice(0,10)+' UTC'}{q.data?.freshness?.state==='stale'?' · 上次统计':''}</p>
  {points.length>0&&<><HorizontalRankBar title="分时收录量" items={points.map(p=>({key:p.bucket,label:label(p.bucket),value:p.count}))} selectedKey={points.find(p=>JSON.stringify(p.evidenceRef)===ref)?.bucket ?? null} onSelect={k=>select(points.find(p=>p.bucket===k)!.evidenceRef)}/>
    <details><summary className="cursor-pointer text-sm">查看同值表 · {points.length} 个时间点</summary><table className="w-full text-left text-sm"><thead><tr><th>时间（UTC）</th><th>收录数</th><th>证据</th></tr></thead><tbody>{points.map(p=><tr key={p.bucket}><td>{label(p.bucket)}</td><td>{p.count}</td><td><button className="tactile-press py-1 underline" onClick={()=>select(p.evidenceRef)}>查看原文</button></td></tr>)}</tbody></table></details></>}
  {ref&&<div aria-live="polite">{evidence.isError?'原文读取失败，请重新选择时间点。':evidence.isPending?'正在打开原文…':<Articles items={evidence.data.items.map(i=>({id:i.contentId,title:i.title??null}))}/>}</div>}
  {q.data?.communities && <section aria-label="社区调度情况">
    <h3 className="font-semibold">基准社区 {q.data.communities.length} 个 · 调度可用 {q.data.communities.filter(c=>c.collectionState==='collecting').length} 个</h3>
    <p className={caption}>基准列表用于统计，监测任务按实际绑定来源派发。</p>
    <ul className="mt-2 grid gap-x-5 sm:grid-cols-2 xl:grid-cols-3">{q.data.communities.map(c=><li key={c.subreddit}>
      <Link className="flex flex-wrap justify-between gap-1 border-b border-[var(--color-border-subtle)] py-2 text-sm hover:underline" to={'/communities/'+encodeURIComponent(c.subreddit)}>
        <span>r/{c.subreddit}</span><span className={caption}>{supplyLabel[c.collectionState]}</span>
      </Link></li>)}</ul></section>}
</section>}
function Stories(){
 const [open,setOpen]=useState(false);const {authGeneration}=useAuthSession();
 const [params,setParams]=useSearchParams();const term=params.get('term')??'';
 const q=useQuery({queryKey:['stories','cross-source',term,authGeneration],queryFn:async({signal})=>{
   const load=async(view:'hot'|'latest')=>(await apiRequest<StoryFeed>('/content/stories',{query:{view,crossSource:true,limit:40,term:term||undefined},signal,authGeneration})).data;
   const hot=await load('hot');return hot.items.length?hot:load('latest');
 }});
 const view=q.data?.view;
 const insights=useQuery({queryKey:['stories',view,'insights',authGeneration],enabled:open&&!!view,queryFn:async({signal})=>{
   const result=await pollAccepted<StoryInsights>({signal,fetchStep:s=>apiRequest('/content/stories/insights',{query:{view},authGeneration,signal:s})});
   if(result.status==='timeout')throw new Error('洞察仍在计算');return result.data;}});
 return <>{q.data&&<p className={caption}>{view==='latest'?'近 48 小时暂无匹配的跨源热点，已扩大到近 7 天，按最近更新排列。':'近 48 小时 · 按热度排列'} <span>{q.data.from.slice(0,10)} — {q.data.to.slice(0,10)} UTC</span></p>}<Button variant="secondary" size="sm" disabled={!view} onClick={()=>setOpen(!open)} aria-expanded={open}>故事洞察</Button>{open&&<section aria-live="polite" className="rounded-lg bg-[var(--color-inset)] p-3 text-sm">{insights.isError?<Button size="sm" onClick={()=>void insights.refetch()}>重新读取洞察</Button>:insights.isPending?'正在分析收录样本…':<><p>{insights.data.activityTrend.summaryText}</p><div className="mt-2 flex flex-wrap gap-2">{insights.data.hotKeywords.items.slice(0,10).map(k=><Button size="sm" key={k.term} onClick={()=>setParams({term:k.term})}>{k.term}</Button>)}</div></>}</section>}{term&&<Button size="sm" onClick={()=>setParams({})}>{term} ×</Button>}{q.isPending?'正在整理故事…':q.isError?<Button onClick={()=>q.refetch()}>故事读取失败 · 重试</Button>:!q.data.items.length?'近 7 天没有匹配的跨源报道':q.data.items.map(s=><article className="border-b border-[var(--color-border-subtle)] py-3" key={s.storyKey}><p className={caption}>{s.representative.sourceLabel} · {s.independentCount ?? 0} 个独立出处</p><Articles items={[s.representative]}/>{s.excerpt&&<p className="px-4 text-sm text-[var(--color-ink-secondary)]">{s.excerpt}</p>}{(s.independentEvidence??[]).filter(i=>i.id!==s.representative.id).map(i=><a key={i.id} className="mt-2 block px-4 text-sm underline" href={i.url??'/read?item='+i.id} target="_blank" rel="noreferrer">{i.sourceLabel} · {i.title}</a>)}{s.related.length>0&&<details className="mt-3 px-4 text-sm"><summary className="cursor-pointer">展开相关报道 · {s.relatedCount}</summary><Articles items={s.related}/></details>}</article>)}</>}
function Author({platform,handle}:{platform:string;handle:string}){const q=useRead<{profile:{bio:string|null};topPosts:{id:string;title:string|null}[]}>(`/intelligence/authors/${encodeURIComponent(platform)}/${encodeURIComponent(handle)}?days=30`);return q.isPending?'正在读取作者档案…':q.isError?'当前范围未找到作者':<><p>{q.data.profile.bio}</p><p className={caption}>最近 30 天 · 热门原文</p><Articles items={q.data.topPosts}/></>}
export function Component() {
  const {subreddit,platform,handle} = useParams();
  const {isAuthenticated,openAuthPrompt} = useAuthSession();
  const stories = useLocation().pathname === "/stories";
  if (subreddit) return <div className="h-full w-full overflow-hidden bg-[var(--color-paper)]">
    <CommunityView key={subreddit} subreddit={subreddit}/>
  </div>;
  if (!stories && !handle) return <Plaza/>;
  return <main className="h-full overflow-y-auto bg-[var(--color-canvas)] p-2 sm:p-10">
    <div className="mx-auto max-w-3xl space-y-5 rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-4 break-words shadow-[var(--shadow-sheet)] sm:p-8">
      <Link className={caption} to="/read">发现</Link>
      <h1 className="text-2xl font-semibold tracking-tight">{stories ? "热点故事" : "@"+handle}</h1>
      {stories ? <Stories/> : handle && platform && (isAuthenticated
        ? <Author platform={platform} handle={handle}/>
        : <Button onClick={()=>openAuthPrompt("登录后查看作者档案")}>登录查看</Button>)}
    </div>
  </main>;
}
