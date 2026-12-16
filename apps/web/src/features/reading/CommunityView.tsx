import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import type { ContentListResponse } from '@/api/contracts';
import { apiRequest } from '@/api/client';
import { useAuthSession } from '@/app/AuthSessionProvider';
import {EditorialBars} from '@/viz/EditorialCharts';
import { Button } from '@/ui/Button';

type PublicPage = { public: true; window: {from:string;to:string}; buckets: {day:string;count:number}[];
  evidence: {id:string;title:string|null;excerpt:string|null;url:string|null;eventAt:string}[] };
type Snapshot = {scopeCoverage:{state:string;totalScopedCount?:number};window?:{from:string;to:string};trends?:{points:{bucket:string;count:number}[]}};
type Stored = {trend:{bucketAt:string;postCount:number;commentCount:number}[]};
export function CommunityView({subreddit}:{subreddit:string}) {
  const {authGeneration,isAuthenticated}=useAuthSession();
  const [days,setDays]=useState(30);
  const [day,setDay]=useState<string|null>(null);
  const window=useMemo(()=>{const to=new Date();return {from:new Date(to.getTime()-days*86400000).toISOString(),to:to.toISOString()};},[days]);
  const base='/intelligence/communities/'+encodeURIComponent(subreddit);
  const snapshot=useQuery({queryKey:['community',base,days,authGeneration],retry:false,queryFn:async({signal})=>(await apiRequest<Snapshot|PublicPage>(base+'?window='+days+'d',{signal,authGeneration})).data});
  const publicPage=snapshot.data && 'public' in snapshot.data ? snapshot.data : null;
  const overview=snapshot.data && 'scopeCoverage' in snapshot.data ? snapshot.data : null;
  const stored=useQuery({queryKey:['community','stored',base,days,authGeneration],enabled:isAuthenticated && !!overview && overview.scopeCoverage.state!=='ready',retry:false,queryFn:async({signal})=>(await apiRequest<Stored>(base+'?days='+days,{signal,authGeneration})).data});
  const selectedWindow=overview?.window??window;
  const from=day?day+'T00:00:00.000Z':selectedWindow.from;
  const to=day?new Date(Date.parse(day+'T00:00:00Z')+86400000).toISOString():selectedWindow.to;
  const posts=useInfiniteQuery({queryKey:['community','posts',subreddit,from,to,authGeneration],enabled:isAuthenticated,initialPageParam:null as string|null,retry:false,
    queryFn:async({signal,pageParam})=>(await apiRequest<ContentListResponse>('/content?'+new URLSearchParams({platform:'reddit',community:subreddit,kind:'post',from,to,limit:'30',...(pageParam?{cursor:pageParam}:{})}),{signal,authGeneration})).data,
    getNextPageParam:p=>p.nextCursor??undefined});
  const points=publicPage?.buckets.map(p=>({day:p.day,count:p.count}))??overview?.trends?.points.map(p=>({day:p.bucket.slice(0,10),count:p.count}))??stored.data?.trend.map(p=>({day:p.bucketAt.slice(0,10),count:p.postCount+p.commentCount}))??[];
  const byDay=new Map<string,number>();for(const p of points)byDay.set(p.day,(byDay.get(p.day)??0)+p.count);
  const bars=[...byDay].sort(([a],[b])=>a.localeCompare(b));
  const items=posts.data?.pages.flatMap(p=>p.items)??[];
  return <section className="space-y-5">
    <label className="flex items-center gap-3 text-sm">统计窗口<select value={days} className="rounded-lg bg-[var(--color-inset)] p-2" onChange={e=>{setDays(Number(e.target.value));setDay(null);}}>{[7,30,90].map(n=><option key={n} value={n}>最近 {n} 天</option>)}</select></label>
    <p className="text-sm text-[var(--color-ink-muted)]" role="status">{snapshot.isPending?'正在读取社区…':snapshot.isError?'当前窗口暂无可读记录':publicPage?'公开发布样本 · 仅显示获准字段':overview?.scopeCoverage.state==='ready'?`窗口内收录 ${overview.scopeCoverage.totalScopedCount?.toLocaleString()} 条`:stored.data?`授权窗口内收录 ${bars.reduce((total,[,count])=>total+count,0).toLocaleString()} 条`:'正在读取授权存量…'} · {selectedWindow.from.slice(0,10)} — {selectedWindow.to.slice(0,10)} UTC</p>
    {stored.isError && <p role="alert" className="text-sm">社区统计读取失败。<Button size="sm" onClick={()=>void stored.refetch()}>重新读取</Button></p>}
    {bars.length>0 && <><EditorialBars title="按日收录量" items={bars.map(([at,n])=>({key:at,label:at,value:n}))} selected={day} onSelect={at=>setDay(day===at?null:at)} /><details><summary className="cursor-pointer text-sm">查看每日同值表</summary><table className="w-full text-left text-sm"><thead><tr><th>日期（UTC）</th><th>收录量</th></tr></thead><tbody>{bars.map(([at,n])=><tr key={at}><td><button className="py-2 underline" onClick={()=>setDay(at)}>{at}</button></td><td>{n}</td></tr>)}</tbody></table></details></>}
    {day && <Button size="sm" onClick={()=>setDay(null)}>清除日期筛选 · {day}</Button>}
    <h2 className="text-lg font-semibold">r/{subreddit} · 原帖</h2>
    {isAuthenticated ? posts.isPending?'正在读取原帖…':posts.isError?<p role="alert">原帖读取失败。<Button size="sm" onClick={()=>void posts.refetch()}>重试</Button></p>:<><ul className="divide-y divide-[var(--color-border-subtle)]">{items.map(i=><li key={i.id} className="py-4"><Link className="font-medium hover:underline" to={'/read?item='+i.id}>{i.title??'打开原帖'}</Link><p className="mt-1 text-sm text-[var(--color-ink-muted)]">r/{subreddit} · {i.publishedAt?.slice(0,10)}</p></li>)}</ul>{items.length===0&&<p className="text-sm">此窗口暂无原帖。</p>}{posts.hasNextPage&&<Button disabled={posts.isFetchingNextPage} onClick={()=>void posts.fetchNextPage()}>更多原帖</Button>}</> : <ul className="divide-y divide-[var(--color-border-subtle)]">{publicPage?.evidence.filter(i=>!day||i.eventAt.slice(0,10)===day).map(i=><li key={i.id} className="py-4"><p className="font-medium">{i.title??'公开帖子'}</p>{i.excerpt&&<p className="mt-2 text-sm">{i.excerpt}</p>}{i.url&&<a className="mt-2 inline-block text-sm underline" target="_blank" rel="noreferrer" href={i.url}>打开原帖</a>}</li>)}</ul>}
  </section>;
}
