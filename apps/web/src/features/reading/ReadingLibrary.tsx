import { useQuery } from '@tanstack/react-query';
import { Plaza } from './Plaza';
import { Link, useParams } from 'react-router';
import { apiRequest } from '@/api/client';
import { useAuthSession } from '@/app/AuthSessionProvider';
import { Button } from '@/ui/Button';
import { CommunityView } from './CommunityView';

const row = 'tactile-press block rounded-[var(--radius-tile)] px-4 py-3 hover:bg-[var(--color-inset)] focus-visible:outline-2';
const caption = 'text-xs text-[var(--color-ink-muted)]';
function useRead<T>(path:string){const {authGeneration}=useAuthSession();return useQuery({queryKey:['library',path,authGeneration],queryFn:async({signal})=>(await apiRequest<T>(path,{signal,authGeneration})).data});}
function Articles({items}:{items:{id:string;title:string|null}[]}){return <>{items.map(i=><Link className={row} key={i.id} to={'/read?item='+i.id}>{i.title || '打开原文'} →</Link>)}</>}
function Author({platform,handle}:{platform:string;handle:string}){const q=useRead<{profile:{bio:string|null};topPosts:{id:string;title:string|null}[]}>(`/intelligence/authors/${encodeURIComponent(platform)}/${encodeURIComponent(handle)}?days=30`);return q.isPending?'正在读取作者档案…':q.isError?'当前范围未找到作者':<><p>{q.data.profile.bio}</p><p className={caption}>最近 30 天 · 热门原文</p><Articles items={q.data.topPosts}/></>}
export function Component() {
  const {subreddit,platform,handle} = useParams();
  const {isAuthenticated,openAuthPrompt} = useAuthSession();
  if (subreddit) return <div className="h-full w-full overflow-hidden bg-[var(--color-paper)]">
    <CommunityView key={subreddit} subreddit={subreddit}/>
  </div>;
  if (!handle) return <Plaza/>;
  return <main className="h-full overflow-y-auto bg-[var(--color-canvas)] p-2 sm:p-10">
    <div className="mx-auto max-w-3xl space-y-5 rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-4 break-words shadow-[var(--shadow-sheet)] sm:p-8">
      <Link className={caption} to="/read">发现</Link>
      <h1 className="text-2xl font-semibold tracking-tight">@{handle}</h1>
      {platform && (isAuthenticated
        ? <Author platform={platform} handle={handle}/>
        : <Button onClick={()=>openAuthPrompt("登录后查看作者档案")}>登录查看</Button>)}
    </div>
  </main>;
}
