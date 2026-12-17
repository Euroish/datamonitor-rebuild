import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { communityName, supplyLabel, type Stored } from './community';
import { Plaza } from './Plaza';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { useState } from 'react';
import type { StoryFeed, StoryInsights } from '@contracts/content-stories';
import { apiRequest, pollAccepted } from '@/api/client';
import { useAuthSession } from '@/app/AuthSessionProvider';
import { Button } from '@/ui/Button';
import {EditorialBars} from '@/viz/EditorialCharts';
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
  {points.length>0&&<><EditorialBars title="分时收录量" items={points.map(p=>({key:p.bucket,label:label(p.bucket),value:p.count}))} selected={points.find(p=>JSON.stringify(p.evidenceRef)===ref)?.bucket} onSelect={k=>select(points.find(p=>p.bucket===k)!.evidenceRef)}/>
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
function CommunityRows({names}:{names:string[]}) {
 const [top,setTop]=useState(0);
 const [chosen,choose]=useState<string[]>([]);
 const start=Math.max(0,Math.floor(top/44)-5),end=start+24;
 return <>{chosen.length>1&&<Link className="underline" to={'/communities/'+chosen[0]+'?peers='+chosen.slice(1).join(',')}>对比 {chosen.length} 个社区</Link>}<div aria-label="社区搜索结果" className="max-h-[min(60vh,560px)] overflow-y-auto" onScroll={e=>setTop(e.currentTarget.scrollTop)}>
 <ul style={{paddingTop:start*44,paddingBottom:Math.max(0,names.length-end)*44}}>{names.slice(start,end).map((name,index)=><li key={name} aria-posinset={start+index+1} aria-setsize={names.length} className="flex h-11 items-center"><input type="checkbox" aria-label={`选择 r/${name} 对比`} checked={chosen.includes(name)} disabled={chosen.length===5&&!chosen.includes(name)} onChange={e=>choose(e.target.checked?[...chosen,name]:chosen.filter(n=>n!==name))}/><Link className={row+' truncate'} to={'/communities/'+encodeURIComponent(name)}>r/{name}</Link></li>)}</ul></div></>
}
function Directory(){
  const navigate=useNavigate();
  const {authGeneration,isAuthenticated}=useAuthSession();const [params,set]=useSearchParams();const search=params.get('q')??'';
  const view=isAuthenticated&&params.get('view')==='historical'?'historical':'direct';
  const q=useInfiniteQuery({queryKey:['communities',view,search,authGeneration],retry:false,initialPageParam:'',queryFn:async({pageParam,signal})=>(await apiRequest<{items:{subreddit:string}[];nextCursor:string|null}>('/intelligence/communities?'+new URLSearchParams({view,window:'30d',limit:'40',search,after:pageParam}),{signal,authGeneration})).data,getNextPageParam:p=>p.nextCursor??undefined});
  return <>{isAuthenticated&&<nav aria-label="社区目录类型" className="flex gap-4 text-sm"><Link aria-current={view==='direct'?'page':undefined} className="underline" to="/topics">直接采集社区</Link><Link aria-current={view==='historical'?'page':undefined} className="underline" to="/topics?view=historical">历史提及（单列）</Link></nav>}
    <form onSubmit={e=>{e.preventDefault();const data=new FormData(e.currentTarget);const q=String(data.get('q')??'').trim();const name=communityName(q);if(name&&(e.nativeEvent as SubmitEvent).submitter?.getAttribute('value')!=='search')navigate('/communities/'+name);else set({view,q})}} className="flex gap-2"><input key={search} name="q" defaultValue={search} maxLength={200} aria-label="社区名称" placeholder="社区名、r/名称或 Reddit 链接" className="min-w-0 flex-1 rounded-lg bg-[var(--color-inset)] px-3 text-base"/><Button type="submit">打开</Button><Button type="submit" value="search" variant="secondary">搜索</Button></form>
    {view==='direct'&&!search&&<nav className="flex flex-wrap gap-3 text-sm" aria-label="直接浏览 Reddit">{['LocalLLaMA','MachineLearning','programming','technology'].map(name=><Link className="underline" key={name} to={'/communities/'+name.toLowerCase()}>r/{name}</Link>)}</nav>}
    {!search&&view==='direct'&&<Plaza/>}

    {q.isError?<p role="alert">目录读取失败。<Button size="sm" onClick={()=>void q.refetch()}>重新读取</Button></p>:q.isPending?'正在读取目录…':!q.data.pages[0]?.items.length?search?'没有匹配的社区，可直接打开完整名称':<p>{isAuthenticated?'当前目录还没有可见样本':'公开目录暂无上架社区'} · <Link className="underline" to="/stories">浏览可读报道</Link></p>:<CommunityRows key={view+search} names={q.data.pages.flatMap(p=>p.items.map(i=>i.subreddit))}/>}{q.hasNextPage&&<Button disabled={q.isFetchingNextPage} onClick={()=>void q.fetchNextPage()}>更多社区</Button>}</>;
}
function Author({platform,handle}:{platform:string;handle:string}){const q=useRead<{profile:{bio:string|null};topPosts:{id:string;title:string|null}[]}>(`/intelligence/authors/${encodeURIComponent(platform)}/${encodeURIComponent(handle)}?days=30`);return q.isPending?'正在读取作者档案…':q.isError?'当前范围未找到作者':<><p>{q.data.profile.bio}</p><p className={caption}>最近 30 天 · 热门原文</p><Articles items={q.data.topPosts}/></>}
export function Component(){const {subreddit,platform,handle}=useParams();const stories=useLocation().pathname==='/stories';const {isAuthenticated,openAuthPrompt}=useAuthSession();return <main className="h-full overflow-y-auto bg-[var(--color-canvas)] p-2 sm:p-10"><div className={'mx-auto space-y-5 rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-4 break-words shadow-[var(--shadow-sheet)] sm:p-8 '+(subreddit?'max-w-[1440px]':'max-w-3xl')}><Link className={caption} to={subreddit?'/topics':'/read'}>{subreddit?'返回社区广场':'阅读工作区'}</Link><h1 className="text-2xl font-semibold tracking-tight">{stories?'热点故事':handle?'@'+handle:subreddit?'r/'+subreddit:'社区广场'}</h1>{stories?<Stories/>:handle&&platform?isAuthenticated?<Author platform={platform} handle={handle}/>:<Button onClick={()=>openAuthPrompt('登录后查看作者档案')}>登录查看</Button>:subreddit?<CommunityView key={subreddit} subreddit={subreddit}/>:<><p className={caption}>Reddit · {isAuthenticated?'当前授权存量':'公开可读内容'}</p><Directory/><Link className="block text-sm underline" to="/topics/published">浏览已发布专题与示例</Link></>}</div></main>}
