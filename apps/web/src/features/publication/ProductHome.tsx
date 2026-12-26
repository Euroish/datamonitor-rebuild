import { useEffect, useState } from "react";
import type { Static } from "@sinclair/typebox";
import type { ContentFacets } from "@contracts/content";
import { ArrowUpRight, ArrowRight, Search, RefreshCw, ChartNoAxesCombined, MessageCircle, Newspaper } from "lucide-react";
import type { ContentListResponse, ContentRecordDto } from "../../api/contracts";
import { SignalPlot } from "../../viz/SignalPlot";
import type { Range } from "@contracts/community";
import { DAY, communityName, withinDay } from "../community";
import { dailyCounts } from "../explore/discoveryScope";

type Params = Record<string,string>;
const stamp = (s:string)=>s.slice(5,16).replace("T"," ");
const reddit = {platform:"reddit",kind:"post"};
const source = (i:ContentRecordDto)=>i.platformDetails.platform==="reddit"
  ? "r/"+i.platformDetails.community.replace(/^r\//i,"")
  : i.platformDetails.platform==="web" ? i.platformDetails.publisher || "Web" : i.platform;
const title = (i:ContentRecordDto)=>i.title || i.text?.slice(0,140) || "阅读原文";

function useBoardData<T>(workspace:boolean,path:string,params:Params) {
  const url = "/api/v1/content"+path+"?"+new URLSearchParams({
    availableOnly:"true",timeBasis:"published",...params,
  });
  const [result,save] = useState<{url:string;data?:T;failed?:boolean}>();
  useEffect(()=>{
    const controller = new AbortController();
    fetch(url,{credentials:workspace ? "same-origin":"omit",cache:"no-store",
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(13000)])})
      .then(r=>{if(!r.ok)throw Error(r.statusText);return r.json()})
      .then((data:T)=>save({url,data}))
      .catch(()=>{if(!controller.signal.aborted)save({url,failed:true})});
    return ()=>controller.abort();
  },[url,workspace]);
  return result?.url===url ? result : undefined;
}

function Stream({items,failed}:{items?:ContentRecordDto[];failed?:boolean}) {
  if(!items) return <p className="market-note" role="status">{failed?"加载失败，请刷新数据":"正在读取原文…"}</p>;
  if(!items.length) return <p className="market-note">这个时段暂无可读内容。可切换日期或社区。</p>;
  return <ol className="market-feed">{items.map((item,i)=><li key={item.id}>
    <a href={"/read?item="+item.id}>
      <em>{String(i+1).padStart(2,"0")}</em>
      <div><small>{source(item)}　{item.publishedAt && stamp(item.publishedAt)}</small>
        <h3>{title(item)}</h3></div><ArrowUpRight size={16}/>
    </a>
  </li>)}</ol>;
}

function Board({workspace,range,days,refresh}:{workspace:boolean;range:Range;days:number;refresh:()=>void}) {
  const [selection,select] = useState("");
  const [community,focus] = useState("");
  const [order,sort] = useState("engagement");
  const window = selection ? withinDay(range,selection):range;
  const filter = community ? {...reddit,community} : reddit;
  const timeline = useBoardData<Static<typeof ContentFacets>>(workspace,"/facets",{...range,...filter,bucket:"day"});
  const directory = useBoardData<ContentListResponse>(workspace,"",{...range,...reddit,limit:"100",sort:"recent"});
  const stories = useBoardData<ContentListResponse>(workspace,"",{...window,...filter,limit:"12",sort:order});
  const news = useBoardData<ContentListResponse>(workspace,"",{...window,platform:"web",kind:"article",limit:"8",sort:"recent"});
  const counts = new Map<string,number>();
  for(const item of directory?.data?.items ?? []) {
    const name = source(item).slice(2).toLowerCase();
    counts.set(name,(counts.get(name)??0)+1);
  }
  const groups = [...counts].sort((a,b)=>b[1]-a[1]);
  const points = timeline?.data && dailyCounts(range,timeline.data.timeline);
  const total = timeline?.data?.count;
  const selected = points?.find(p=>p.key===selection);
  const populated = points?.filter(p=>p.value).length;
  const href = community && workspace ? "/communities/"+community+"?"+new URLSearchParams({
    from:range.from,at:String(Date.parse(range.to)),...(selection && {day:selection}),
  }) : "/explore?"+new URLSearchParams({view:"stock",platform:"reddit",kind:"post",
    days:String(days),at:String(Date.parse(range.to)),...(community && {community}),...(selection || days===1 ? {day:selection || range.from.slice(0,10)} : {})});
  return <>
    <div className="market-tools">
      <div><span className="market-date">{workspace?"可见库存":"公开收录"} · {stamp(range.from)} — {stamp(range.to)} UTC</span>
        <button onClick={refresh} title="刷新数据" aria-label="刷新数据"><RefreshCw size={14}/></button>
      </div>
      <nav aria-label="浏览范围">{[7,30,90].map(n=><a key={n} aria-current={days===n?"page":undefined} href={"?days="+n}>{n} 天</a>)}</nav>
    </div>
    <div className="market-grid">
      <section className="market-focus">
        <div className="market-flex">
          <h2><ChartNoAxesCombined size={18}/>{community ? "r/"+community : "Reddit"} · 发帖走势</h2>
          {community ? <button onClick={()=>{focus("");select("")}}>全部社区 ×</button> : <a href={href}>深入研究 <ArrowUpRight size={15}/></a>}
        </div>
        <div className="market-value">
          <strong>{total?.toLocaleString() ?? "—"}</strong>
          <span>篇主帖{points && " · "+populated+" 个日期有收录"}</span>
        </div>
        {points && total ? <SignalPlot rows={points} selected={selection} select={day=>select(selection===day?"":day)} label="每日主帖" unit="帖"/> :
          <div className="market-wait" role="status">{timeline?.failed?"走势暂时不可用，原文可独立阅读":timeline?"当前范围暂无帖子":"正在汇总每日发帖…"}</div>}
        <div className="market-legend">
          <span>{selected ? selected.key+" · "+selected.value+" 帖" : "按发布时间 · 首尾日为选区内数据"}</span>
          <a href={community ? href : "#market-posts"}>{community?"研究该社区":"查看对应原文"} <ArrowRight size={15}/></a>
        </div>
      </section>
      <aside className="market-ranks">
        <div className="market-flex"><h2>最近发帖社区</h2><a href="/topics">社区趋势 <ArrowUpRight size={14}/></a></div>
        <p className="market-note">{directory?.data ? "按窗口内最新 "+directory.data.items.length+" 篇主帖统计" : directory?.failed?"社区分布读取失败":"正在读取社区分布…"}</p>
        <ol>{groups.slice(0,6).map(([name,n],i)=><li key={name}>
          <button aria-pressed={community===name} onClick={()=>{focus(community===name?"":name);select("")}}>
            <i data-tone={i}>{name.slice(0,2).toUpperCase()}</i>
            <span>r/{name}<small><b style={{width:n*100/groups[0]![1]+"%"}}/></small></span>
            <strong>{n}</strong>
          </button>
        </li>)}</ol>
        {groups.length===0 && directory?.data && <p className="market-note">换一个时间范围查看社区分布。</p>}
      </aside>
    </div>
    <div className="market-grid market-lower">
      <section id="market-posts">
        <div className="market-flex">
          <h2><MessageCircle size={19}/>{community?"r/"+community:"社区讨论"}{selection && " · "+selection.slice(5)}</h2>
          <div>{[["engagement","热门"],["recent","最新"]].map(([value,label])=>
            <button key={value} aria-pressed={value===order} onClick={()=>sort(value!)}>{label}</button>)}</div>
        </div>
        <Stream items={stories?.data?.items} failed={stories?.failed}/>
      </section>
      <section>
        <div className="market-flex"><h2><Newspaper size={19}/>同期报道{selection && " · "+selection.slice(5)}</h2><a href="/stories">热点故事 <ArrowUpRight size={14}/></a></div>
        <Stream items={news?.data?.items} failed={news?.failed}/>
      </section>
    </div>
  </>;
}

export function ProductHome({workspace=false}:{workspace?:boolean}) {
  const [range,setRange] = useState<Range>();
  const [version,refresh] = useState(0);
  useEffect(()=>{
    const params=new URLSearchParams(location.search);
    const date=params.get("date");
    const days=Number(params.get("days"));
    const start=date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(date):NaN;
    const now=Date.now();
    const archive=start<=now;
    setRange({from:new Date(archive?start:now-([7,90].includes(days)?days:30)*DAY).toISOString(),
      to:new Date(archive?start+DAY:now).toISOString()});
  },[version]);
  const days=range && (Date.parse(range.to)-Date.parse(range.from))/DAY;
  return <main id="main" className={"market"+(workspace?" market-app":"")}>
    <div className="market-wrap">
      <header className="market-head">
        <h1>{days===1?"历史回看":"发现"}</h1>
        <nav><a href="/feed">信息流</a><a href="/read?mode=saved">已收藏</a><a href="/monitors">我的跟踪</a></nav>
        <form role="search" onSubmit={e=>{
          e.preventDefault();
          const text=String(new FormData(e.currentTarget).get("q")).trim();
          const name=text.includes("/") && communityName(text);
          if(text) location.assign(workspace && name ? "/communities/"+name+"?days="+days : "/explore?"+new URLSearchParams({q:text,days:String(days)}));
        }}>
          <Search size={18}/><input name="q" type="search" required maxLength={200} placeholder="搜索关键词、产品或 r/社区" aria-label="研究对象"/>
          <button>研究 <ArrowRight size={15}/></button>
        </form>
      </header>
      {range && days ? <Board key={range.to} workspace={workspace} range={range} days={days} refresh={()=>refresh(n=>n+1)}/> : <p role="status">正在读取内容…</p>}
    </div>
  </main>;
}
