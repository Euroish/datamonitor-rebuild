import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ArrowUpRight, Search } from "lucide-react";
import { Clock3, Star } from "lucide-react";
import { communityName } from "./community";
import { useCommunityDirectory, useCommunityShortcuts } from "./useCommunityDirectory";

export function CommunityRail({ name }: { name: string }) {
  const { recent, following } = useCommunityShortcuts(name);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [term, setTerm] = useState("");
  const directory = useCommunityDirectory("direct", "");
  const scope = new URLSearchParams();
  for (const key of ["at", "from", "days", "timeBasis", "kind", "day", "follow"]) {
    const value = params.get(key);
    if (value) scope.set(key, value);
  }
  const url = (sub: string) => "/communities/" + encodeURIComponent(sub) + "?" + scope;
  const query = term.trim().replace(/^r\//i, "").toLowerCase();
  const names = new Set([name, ...following.keys(), ...recent, ...directory.data?.pages.flatMap(p => p.items.map(i => i.subreddit)) ?? []]);
  return <nav className="community-rail" aria-label="切换社区">
    <div className="flex items-center justify-between">
      <strong>社区</strong>
      <Link to="/topics" className="flex items-center gap-1 text-xs hover:underline">全部社区 <ArrowUpRight size={13}/></Link>
    </div>
    <form onSubmit={e => {
      e.preventDefault();
      const target = communityName(term);
      if (target) navigate(url(target));
      else navigate("/topics?q=" + encodeURIComponent(term.trim()));
    }}>
      <Search size={15}/>
      <input type="search" aria-label="查找或打开社区" placeholder="输入社区名" required
        value={term} onChange={e => setTerm(e.target.value)}/>
    </form>
    <div className="community-names">
      {Array.from(names).filter(n => n.includes(query)).map(n =>
        <Link key={n} to={url(n)} aria-current={n === name ? "page" : undefined} title={"r/" + n}>
          {following.has(n) ? <Star size={13} aria-label="已关注" className="mr-1 inline text-amber-700"/> :
            n !== name && recent.includes(n) && <Clock3 size={13} aria-label="最近浏览" className="mr-1 inline"/>}
          <span>r/</span>{n}
        </Link>)}
      {query && <Link to={"/topics?q=" + encodeURIComponent(query)}>搜索全部社区 ↗</Link>}
      {directory.isError ? <button onClick={() => void directory.refetch()}>重读目录</button>
        : directory.hasNextPage && <button disabled={directory.isFetchingNextPage}
          onClick={() => void directory.fetchNextPage()}>更多社区</button>}
    </div>
  </nav>;
}
