import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Search, ArrowUpRight, RotateCw, Star } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { apiRequest } from "@/api/client";
import type { ContentListResponse } from "@/api/contracts";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { ReadingLink } from "./ReadingLink";

import { communityName, DAY, supplyLabel, type Range } from "./community";
import { useCommunityShortcuts, useCommunityDirectory, type DirectoryItem } from "./useCommunityDirectory";
import "./plaza.css";

function Daily({ summary, range }: { summary: NonNullable<DirectoryItem["summary"]>; range: Range }) {
  const first = Date.parse(range.from.slice(0, 10));
  const length = Math.ceil((Date.parse(range.to) - first) / DAY);
  const max = Math.max(1, ...summary.trend.map(t => t.postCount));
  return <svg role="img" aria-label={summary.trend.length + " 天有帖子样本"}
    viewBox={"0 0 " + length * 4 + " 32"} preserveAspectRatio="none" className="plaza-trend">
    {summary.trend.map(t => {
      const height = Math.max(1, t.postCount * 31 / max);
      return <rect key={t.day} x={(Date.parse(t.day) - first) / DAY * 4}
        y={32-height} height={height} width={3} rx=".8">
        <title>{t.day} · {t.postCount} 帖</title>
      </rect>;
    })}
  </svg>;
}

function DirectoryRow({ item, range, days, followed }: {
  item: DirectoryItem; range?: Range; days: number; followed: boolean;
}) {
  const {subreddit, collectionState, summary} = item;
  const post = summary?.representativePost;
  const url = "/communities/" + encodeURIComponent(subreddit) + "?days=" + days +
    (range ? "&follow=1&at=" + Date.parse(range.to) : "");
  return <li className="plaza-row">
    <Link to={url} className="plaza-name">
      <strong>{followed && <Star className="mr-1 inline" size={14}/>}r/{subreddit}</strong>
      <small>{collectionState === "published" ? "公开样本" : supplyLabel[collectionState]}</small>
    </Link>
    {summary && <>
      <Link to={url} className="plaza-count" aria-label={subreddit+" 收录帖子 "+summary.postCount}>
        {summary.postCount.toLocaleString()}<small>{summary.latestPostPublishedAt?.slice(5,10) ?? "无样本"}</small>
      </Link>
      <Link to={url + "&kind=comment"} className="plaza-count" aria-label={subreddit+" 可读评论 "+summary.commentCount}>
        {summary.commentCount.toLocaleString()}<small>{summary.latestCommentPublishedAt?.slice(5,10) ?? "无样本"}</small>
      </Link>
      {range && <Link to={url} className="plaza-chart"><Daily summary={summary} range={range}/></Link>}
      {post ? <ReadingLink className="plaza-story" to={"/read?item=" + post.id}>
        {post.title || "查看原帖"}
      </ReadingLink> : <Link className="plaza-history" to={url}>查看历史样本 →</Link>}
    </>}
  </li>;
}

export function Plaza() {
  const { isAuthenticated } = useAuthSession();
  const [params,set] = useSearchParams();
  const navigate = useNavigate();
  const view = isAuthenticated && params.get("view") === "historical" ? "historical" : "direct";
  const days = params.get("days") === "7" ? 7 : params.get("days") === "90" ? 90 : 30;
  const query = params.get("q") ?? "";
  const [term, setTerm] = useState(query);
  const { following, recent } = useCommunityShortcuts();
  useEffect(() => setTerm(query), [query]);
  useEffect(() => {
    if (term === query) return;
    const timer = setTimeout(() => {
      const next = new URLSearchParams(params);
      if (term) next.set("q",term); else next.delete("q");
      set(next,{replace:true});
    }, 280);
    return () => clearTimeout(timer);
  },[term,query,params,set]);
  const search = communityName(query) ?? query.trim().slice(0,80);
  const summary = useCommunityDirectory(view,search,days);
  const directory = useCommunityDirectory(view,search,undefined,!summary.data);
  const q = summary.data ? summary : directory;
  const loadingStats = isAuthenticated && !summary.data && summary.isFetching;
  const retry = () => isAuthenticated ? summary.refetch() : directory.refetch();
  const range = q.data?.pages[0]?.window;
  const items = q.data?.pages.flatMap(p => p.items) ?? [];
  const [order, setOrder] = useState("name");
  if (range && order === "posts") items.sort((a,b) => b.summary!.postCount - a.summary!.postCount);
  if (range && order === "comments") items.sort((a,b) => b.summary!.commentCount - a.summary!.commentCount);
  const shortcuts = [...new Set([...following.keys(), ...recent])];
  return <main className="plaza">
    <div className="plaza-body">
      <header>
        <h1>社区广场</h1>
        <form onSubmit={e => {
          e.preventDefault();
          const sub = communityName(term);
          if (sub) navigate("/communities/" + sub + "?days=" + days);
        }}>
          <Search size={17}/>
          <input type="search" placeholder="查找社区或粘贴 Reddit 链接" aria-label="社区名称" maxLength={200}
            value={term} onChange={e => setTerm(e.target.value)}/>
          {communityName(term) && <button>打开 <ArrowUpRight size={14}/></button>}
        </form>
        <Link to="/topics/published">专题</Link>
        {isAuthenticated && <Link to="/explore?view=collect">采集管理</Link>}
      </header>
      <div className="plaza-grid">
        <section id="directory">
          <div className="plaza-tools">
            {isAuthenticated ? <>
              <nav aria-label="目录范围">
                <Link aria-current={view === "direct" ? "page" : undefined}
                  to={{search:new URLSearchParams({days:String(days),q:query}).toString()}}>直接采集</Link>
                <Link aria-current={view === "historical" ? "page" : undefined}
                  to={{search:new URLSearchParams({view:"historical",days:String(days),q:query}).toString()}}>历史提及</Link>
              </nav>
              <div>{[7,30,90].map(n => <button key={n} aria-pressed={n===days}
                onClick={() => set({view,days:String(n),q:query})}>{n} 天</button>)}</div>
            </> : <h2>已公开社区</h2>}
            <button aria-label="刷新社区目录" disabled={q.isFetching || loadingStats} onClick={() => void retry()}>
              <RotateCw size={15} className={q.isFetching || loadingStats ? "animate-spin" : ""}/>
            </button>
          </div>
          {range && <div className="plaza-scope">
            <span>{range.from.slice(5,10)} — {range.to.slice(5,16).replace("T"," ")} UTC · 数字下方为最新发布日期</span>
            <select value={order} onChange={e => setOrder(e.target.value)} aria-label="已加载社区排序">
              <option value="name">已载入 {items.length} · 名称</option>
              <option value="posts">已载入 · 帖子最多</option>
              <option value="comments">已载入 · 评论最多</option>
            </select>
          </div>}
          {loadingStats && <p role="status" className="plaza-scope">正在统计帖子和评论，社区可直接打开…</p>}
          {isAuthenticated && summary.isError && <button onClick={()=>void summary.refetch()}>趋势更新失败 · 重试统计</button>}
          {q === directory && directory.isError && <button onClick={()=>void directory.refetch()}>目录读取失败 · 重试</button>}
          {q.isPending ? <p role="status">正在读取目录…</p> : items.length ? <>
            {range && <div className="plaza-row plaza-label"><span>社区 / 调度</span><span>帖子</span><span>评论</span><span>每日发帖</span><span>代表帖</span></div>}
            <ul>{items.map(item => <DirectoryRow key={item.subreddit} item={item}
              range={range} days={days} followed={following.has(item.subreddit)}/>)}</ul>
            {!loadingStats && q.hasNextPage && <button className="plaza-more" disabled={q.isFetchingNextPage}
              onClick={()=>void q.fetchNextPage()}>{q.isFetchingNextPage ? "正在读取…" : "更多社区 ↓"}</button>}
          </> : !q.isError && <p className="py-6">{query ? "目录中暂无匹配项" : "当前暂无可见社区"} · <Link to="/stories">浏览近期报道</Link></p>}
        </section>
        <aside>
          {shortcuts.length > 0 && <section className="plaza-shortcuts">
            <h2>关注与最近浏览</h2>
            {shortcuts.map(n => <Link key={n} to={"/communities/"+encodeURIComponent(n)+"?days="+days}>
              {following.has(n) && <Star size={13}/>} r/{n}
            </Link>)}
          </section>}
          <Discussions/>
        </aside>
      </div>
    </div>
  </main>;
}

function Discussions() {
  const { authGeneration, isAuthenticated } = useAuthSession();
  const q = useQuery({
    queryKey: ["community-plaza", authGeneration],
    refetchInterval: 90_000, refetchOnWindowFocus: true,
    retry: false,
    queryFn: async ({ signal }) => {
      const { data } = await apiRequest<ContentListResponse>("/content", {
        authGeneration,
        signal,
        query: {
          platform: "reddit",
          kind: "post",
          availableOnly: true,
          sort: "recent",
          limit: 10,
        },
      });
      return data.items.flatMap((i) =>
        i.platformDetails.platform === "reddit"
          ? [
              {
                id: i.id,
                title: i.title,
                to: "/read?item=" + i.id,
                subreddit: i.platformDetails.community.replace(/^r\//i, ""),
                eventAt: i.publishedAt,
              },
            ]
          : [],
      );
    },
  });
  if (q.isPending) return <p role="status">正在读取讨论…</p>;
  if (q.isError) return <button className="underline" onClick={() => void q.refetch()}>讨论读取失败 · 重试</button>;
  if (!q.data.length) return null;
  return (
    <section className="plaza-discussions">
      <h2 className="font-semibold">
        {isAuthenticated ? "最新讨论" : "公开讨论"}
      </h2>
      {q.data.map((i) => (
        <article key={i.id} className="py-1">
          <p className="text-xs text-[var(--color-ink-muted)]">
            <Link
              className="hover:underline"
              to={"/communities/" + encodeURIComponent(i.subreddit)}
            >
              r/{i.subreddit}
            </Link>{" "}
            · {i.eventAt?.slice(0, 10) ?? "发布日期缺失"}
          </p>
          <ReadingLink className="line-clamp-3 hover:underline" to={i.to}>
            {i.title ?? "打开原帖"}
          </ReadingLink>
        </article>
      ))}
    </section>
  );
}
