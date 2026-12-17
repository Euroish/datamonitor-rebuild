import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { ArrowUpRight, ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import type { CommunityPage } from "@contracts/community";
import "./evidence.css";

const Reader = lazy(() => import("./PostReaderDrawer").then(m => ({default:m.PostReader})));
type Row = CommunityPage["items"][number];
type Selection = { id: string; trigger: HTMLElement };
const count = (value: number | null) => value == null ? "—" : value.toLocaleString();
const utc = (time: string) => time.slice(0,16).replace("T"," ");

export function EvidenceTools({term, sort, change, posts, total}: {
  term: string; sort: string; posts: boolean; total?: number;
  change: (key: string, value: string) => void;
}) {
  const [draft, setDraft] = useState(term);
  useEffect(() => setDraft(term), [term]);
  useEffect(() => {
    if (draft === term) return;
    const t = setTimeout(() => change("find", draft), 350);
    return () => clearTimeout(t);
  }, [draft, term, change]);
  return <div className="evidence-tools">
    <label><Search size={15}/>
      <input type="search" maxLength={120} aria-label="搜索选区原文"
        placeholder={posts ? "搜索标题或正文" : "搜索评论"} value={draft}
        onChange={e => setDraft(e.target.value)}/>
    </label>
    <select value={sort} aria-label="原文排序" onChange={e => change("order",e.target.value)}>
      <option value="recent">最新发布</option>
      <option value="score">高分优先</option>
      {posts && <option value="comments">平台评论最多</option>}
    </select>
    {total != null && <span>{total.toLocaleString()} 条</span>}
  </div>;
}

export function EvidenceTable({items, name, posts, more, load}: {
  items: Row[]; name: string; posts: boolean; more: boolean; load: () => void;
}) {
  const [picked, select] = useState<Selection>();
  const index = items.findIndex(row => row.id === picked?.id);
  const current = items[index];
  const root = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const refs = useRef(new Map<string,HTMLAnchorElement>());
  useEffect(() => {
    if (!current) return;
    close.current?.focus({preventScroll:true});
    const el = root.current!;
    if (el.getBoundingClientRect().top > innerHeight * .35)
      el.scrollIntoView({block:"start"});
    refs.current.get(current.id)?.scrollIntoView({block:"nearest"});
  }, [current?.id]);
  function dismiss() {
    select(undefined);
    const link = picked?.trigger;
    requestAnimationFrame(() => link?.focus());
  }
  function step(by: number) {
    const next = items[index+by];
    if (next) select({id:next.id,trigger:refs.current.get(next.id)!});
  }
  return <div className="evidence-grid" data-reading={!!current} ref={root}
    onKeyDown={e => {
      if (e.ctrlKey || e.altKey || e.metaKey || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (current && e.key === "Escape") dismiss();
      if (current && (e.key === "j" || e.key === "k")) {
        e.preventDefault();
        step(e.key === "j" ? 1 : -1);
      }
    }}>
    <div className="evidence-list">
      <div className="evidence-row evidence-head">
        <span>{posts ? "标题" : "评论"} / 作者</span><span>发布 · UTC</span><span>评分</span>
        {posts && <span>平台评论</span>}
      </div>
      {items.map(row => <a key={row.id} href={"/read?item="+row.id}
        ref={el => { if (el) refs.current.set(row.id,el); else refs.current.delete(row.id); }}
        className="evidence-row" aria-current={current?.id === row.id ? "true" : undefined}
        onClick={e => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          select({id:row.id,trigger:e.currentTarget});
        }}>
        <span><strong>{(posts ? row.title : row.text) || "打开原文"}</strong>
          <small>{row.handle || "作者不可见"}{row.metricsUpdatedAt && " · 观测 " + utc(row.metricsUpdatedAt)}</small>
        </span>
        <time>{row.publishedAt ? utc(row.publishedAt) : "按首次发现归档"}</time>
        <span>{count(row.metricScore)}<em> 分</em></span>
        {posts && <span>{count(row.metricComments)}<em> 平台评论</em></span>}
      </a>)}
      {more && <button className="w-full py-3 underline" onClick={load}>更多原文</button>}
    </div>
    {current && <aside aria-label="原文阅读器">
      <div className="evidence-controls">
        <button aria-label="返回原文列表" ref={close} onClick={dismiss}><X size={17}/></button>
        <span>{index+1} / {items.length} 已载入</span>
        <button title="上一篇 (K)" disabled={!index} onClick={()=>step(-1)}><ChevronLeft size={17}/></button>
        <button title="下一篇 (J)" disabled={index===items.length-1} onClick={()=>step(1)}><ChevronRight size={17}/></button>
        <Link to={"/read?item="+current.id} target="_blank" aria-label="新标签页阅读"><ArrowUpRight size={17}/></Link>
      </div>
      <div className="min-h-0 flex-1 px-4">
        <Suspense fallback={<p role="status">正在打开原文…</p>}>
          <Reader key={current.id} seed={{id:current.id, platform:"reddit", community:"r/"+name,
            title:current.title || (posts ? "原帖" : "评论"), snippet:current.text,
            authorHandle:current.handle,publishedAt:current.publishedAt}}/>
        </Suspense>
      </div>
    </aside>}
  </div>;
}
