import { useInfiniteQuery, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { CommunityPage, CommunityClock } from "@contracts/community";
import type { ContentListResponse } from "@/api/contracts";
import { apiRequest, ApiError } from "@/api/client";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { ArrowDown, PanelLeft, RefreshCw } from "lucide-react";
import { Tracking } from "../monitors/Tracking";
import { AnalysisStream } from "../explore/AnalysisStream";
import { EvidenceTable, EvidenceTools } from "./EvidenceTable";
import { CommunityRail } from "./CommunityRail";
import { CommunityChart } from "./CommunityChart";
import "./workspace.css";
import { Button } from "@/ui/Button";
import {
  DAY,
  communityName,
  compareTags,
  supplyLabel,
  coverage,
  points,
  withinDay,
  type Stored,
  type Published,
  type Range,
  type Report,
} from "./community";
import { ReadingLink } from "./ReadingLink";
import { useCommunityUpdate } from "./CommunityUpdate";

const muted = "text-sm text-[var(--color-ink-muted)]";
const field = "min-w-0 rounded-lg bg-[var(--color-inset)] p-2 text-sm";
const path = (name: string) =>
  "/intelligence/communities/" + encodeURIComponent(name);
const format = (n: number | null) => (n === null ? "缺测" : n.toLocaleString());
type Kind = "post" | "comment";
const utc = (time: string) => time.slice(0,16).replace("T"," ") + " UTC";

function reportQuery(authGeneration: number, name: string, range: Range, timeBasis: CommunityClock, job?: string | null) {
  return {
    queryKey: ["community", authGeneration, name, range, timeBasis, job ?? null],
    retry: false,
    staleTime: 60_000,
    queryFn: async ({signal}: {signal:AbortSignal}) => (
      await apiRequest<Report>(path(name), {
        authGeneration, query: {...range,timeBasis},
        signal: AbortSignal.any([signal,AbortSignal.timeout(15000)]),
      })
    ).data,
  };
}

export function CommunityView({ subreddit }: { subreddit: string }) {
  const [params, set] = useSearchParams();
  const { authGeneration, status } = useAuthSession();
  const [now] = useState(Date.now);
  const [rail, setRail] = useState(() => window.matchMedia("(min-width: 1120px)").matches);
  const at = Number(params.get("at"));
  const end = at >= DAY * 91 && at <= Date.now() + DAY ? at : now;
  const days = [7, 90].includes(Number(params.get("days")))
    ? Number(params.get("days"))
    : 30;
  const to = new Date(end).toISOString();
  const start = Date.parse(params.get("from") ?? "");
  const custom = start < end && end - start <= 90 * DAY;
  const from = new Date(custom ? start : end - days * DAY).toISOString();
  useEffect(() => {
    if (!params.has("at"))
      set(
        (p) => {
          p.set("at", String(now));
          p.set("follow", "1");
          return p;
        },
        { replace: true },
      );
  }, [params, set, now]);
  if (status === "loading") return <p role="status">正在确认可见范围…</p>;
  return (
    <div className="community-desk">
      {rail && <CommunityRail name={subreddit.toLowerCase()} />}
      <Workspace rail={rail} toggleRail={() => setRail(!rail)}
      key={[subreddit, authGeneration, from, to].join(":")}
      name={subreddit.toLowerCase()}
      range={{ from, to }}
      live={!custom}
    />
    </div>
  );
}

function Workspace({
  name,
  range,
  live, rail, toggleRail,
}: {
  rail: boolean;
  toggleRail: () => void;
  name: string;
  range: Range;
  live: boolean;
}) {
  const { authGeneration, isAuthenticated, openAuthPrompt } = useAuthSession();
  const [params, set] = useSearchParams();
  const [showUpdate, setShowUpdate] = useState<boolean>();
  function change(fields: Record<string, string | null>) {
    const next = new URLSearchParams(params);
    if ("kind" in fields && fields.kind !== params.get("kind")) next.delete("order");
    for (const [k, v] of Object.entries(fields))
      if (v) next.set(k, v);
      else next.delete(k);
    if (!("thread" in fields) && ["kind","day","tag","at"].some(k => k in fields)) next.delete("thread");
    set(next);
  }
  const peers = [
    ...new Set(
      (params.get("peers") ?? "")
        .split(",")
        .map(communityName)
        .filter((s): s is string => !!s && s !== name),
    ),
  ].slice(0, 4);
  const selected = params.get("day");
  const day = selected && /^\d{4}-\d{2}-\d{2}$/.test(selected) &&
    Date.parse(selected) < Date.parse(range.to) &&
    Date.parse(selected) + DAY > Date.parse(range.from) ? selected : undefined;
  const update = useCommunityUpdate(name, range, day, params.get("kind") === "comment");
  const updateOpen = showUpdate ?? update.hasJob;
  const timeBasis: CommunityClock = params.get("timeBasis") === "published_at_or_first_seen"
    ? "published_at_or_first_seen" : "published";
  const reports = useQueries({
    queries: [name,...peers].map(sub =>
      reportQuery(authGeneration,sub,range,timeBasis,sub === name ? update.version : null)),
  });
  const main = reports[0]!,
    report = main.data;
  const available = reports.flatMap((q) => (q.data ? [q.data] : []));
  const kind: Kind =
    isAuthenticated && params.get("kind") === "comment" ? "comment" : "post";
  const trend = report ? points(report) : [];
  const tag = isAuthenticated && kind === "post" && !day ? params.get("tag") : null;
  const selection = { day: null, tag: null };
  const scope = report ? coverage(report.window, trend) : null;
  const view = useRef<HTMLElement>(null);
  useEffect(() => {
    const root = view.current;
    const main = root?.closest("main");
    if (!root || !main || !report) return;
    const key = "community-layout:" + location.pathname + location.search;
    const saved = sessionStorage.getItem(key);
    if (saved) {
      sessionStorage.removeItem(key);
      const { top, panels } = JSON.parse(saved);
      root.querySelectorAll("details").forEach((panel, i) => { panel.open = panels.includes(i); });
      main.scrollTop = top;
      const observer = new ResizeObserver(() => {
        main.scrollTop = top;
        if (main.scrollTop >= top - 1) observer.disconnect();
      });
      observer.observe(root);
      const stop = () => observer.disconnect();
      main.addEventListener("wheel", stop, {once:true});
      main.addEventListener("touchstart", stop, {once:true});
      window.setTimeout(stop, 3000);
    }
    const save = () => sessionStorage.setItem(key, JSON.stringify({
      top: main.scrollTop,
      panels: Array.from(root.querySelectorAll("details")).flatMap((p,i) => p.open ? [i] : []),
    }));
    window.addEventListener("pagehide", save);
    return () => window.removeEventListener("pagehide", save);
  }, [report, params]);
  const stored = available.filter((r): r is Stored => !("public" in r));
  const matrix = stored.length > 1 ? compareTags(stored) : null;
  const channel = report && !("public" in report) ? report.supply[kind === "post" ? "posts" : "comments"] : null;
  const activity = report && !("public" in report)
    ? day ? trend.find(p => p.day === day)?.activity : report.activity : undefined;
  const thread = kind === "comment" ? activity?.top.find(t => t.postId === params.get("thread")) : undefined;
  const client = useQueryClient();
  const following = live && params.get("follow") === "1";
  const [history,chooseHistory] = useState(live ? "all" : "window");
  const analysisRange = day ? withinDay(range,day) : history==="window" ? range :
    {from:history==="year" ? new Date(Date.parse(range.to)-365*DAY).toISOString() : "2005-06-23T00:00:00.000Z",to:range.to};
  const [incoming,notify] = useState(false);
  const [zoomed,setZoomed] = useState(false);
  const [area,setArea] = useState(true);
  const rolling = following && !zoomed && !day && !tag && !thread && !peers.length && !updateOpen && !update.hasJob
    && !params.has("find") && !params.has("order");
  useEffect(() => {
    if (!rolling) return;
    const root = view.current!;
    const page = root.closest("main")!;
    let stopped = false;
    const idle = () => !stopped && !document.hidden && page.scrollTop === 0 &&
      !root.querySelector("details[open], input:focus, select:focus, .evidence-grid[data-reading=true]");
    const tick = async () => {
      const at = Date.now();
      const delta = at - Date.parse(range.to);
      if (!idle() || (!incoming && delta < 90_000)) return;
      const next = {from:new Date(Date.parse(range.from)+delta).toISOString(),to:new Date(at).toISOString()};
      const query = reportQuery(authGeneration,name,next,timeBasis);
      await client.prefetchQuery(query);
      if (!idle() || !client.getQueryData(query.queryKey)) return;
      const url = new URLSearchParams(params);
      url.set("at", String(at));
      set(url, {replace:true,preventScrollReset:true});
    };
    if(incoming) void tick();
    const timer = window.setInterval(tick,90_000);
    document.addEventListener("visibilitychange",tick);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange",tick);
    };
  },[incoming,rolling,client,authGeneration,name,params,range.from,range.to,set,timeBasis]);
  const refreshReport = () => void Promise.all(reports.map(q => q.refetch()));
  const refresh = (days: string) =>
    change({ ...selection, from: null, days, follow:"1", at: String(Date.now()) });
  return (
    <section ref={view} className="desk-content">
      <header className="desk-head">
        <button className="desk-icon" onClick={toggleRail} aria-label="切换社区列表" aria-expanded={rail}><PanelLeft size={18}/></button>
        <h1><span>r/</span>{name}</h1>
        {report && !("public" in report) && <Link className="desk-state" to={"/monitors?community=" + encodeURIComponent(name)}>{supplyLabel[report.collectionState]} ↗</Link>}
        <div className="desk-actions">
          <button className="desk-icon" aria-label="刷新可见库存" title="刷新可见库存" disabled={main.isFetching}
            onClick={() => live ? refresh(params.get("days") ?? "30") : refreshReport()}>
            <RefreshCw size={16} className={main.isFetching ? "animate-spin" : ""}/>
          </button>
          {isAuthenticated && <>
            <button className="desk-update" aria-expanded={updateOpen}
              onClick={() => setShowUpdate(!updateOpen)}>{update.hasJob ? "采集进度" : "补采"}</button>
            {update.following}
          </>}
        </div>
      </header>
      {isAuthenticated && !trend.length && <Tracking target={{community:name}} onData={()=>notify(true)}/>}
      {incoming && <button className="desk-update" onClick={()=>refresh(params.get("days") ?? "30")}>有新数据 · 查看最新</button>}
      {isAuthenticated && updateOpen && <div className="desk-offer">{update.controls}</div>}
      <div className="desk-toolbar">
        <div className="desk-tabs" role="group" aria-label="统计窗口">
          {[7,30,90].map(n => <button key={n} aria-pressed={live && (params.get("days") ?? "30") === String(n)}
            onClick={() => refresh(String(n))}>{n} 天</button>)}
        </div>
        <details>
          <summary>{!live ? range.from.slice(5,10) + " — " + new Date(Date.parse(range.to)-1).toISOString().slice(5,10) : "自定义"}</summary>
          <label className="mt-3 flex items-center gap-2">时间依据
            <select aria-label="时间依据" className={field} value={timeBasis}
              onChange={e => change({ timeBasis: e.target.value, thread: null })}>
              <option value="published">按发布时间</option>
              <option value="published_at_or_first_seen">发布优先，缺失按首次发现</option>
            </select>
          </label>
          <form
            className="mt-2 flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              const start = String(data.get("start")),
                end = String(data.get("end"));
              const at = Date.parse(end) + DAY;
              const input = e.currentTarget.elements.namedItem(
                "end",
              ) as HTMLInputElement;
              if (
                at <= Date.parse(start) ||
                at - Date.parse(start) > 90 * DAY
              ) {
                input.setCustomValidity("请选择连续 1 至 90 天");
                input.reportValidity();
                return;
              }
              change({
                ...selection,
                from: new Date(start).toISOString(), follow:null,
                at: String(at),
              });
            }}
          >
            <input
              className={field}
              required
              type="date"
              name="start"
              aria-label="开始日期 UTC"
              onChange={(e) => {
                (
                  e.target.form!.elements.namedItem("end") as HTMLInputElement
                ).setCustomValidity("");
              }}
            />
            <input
              className={field}
              required
              type="date"
              name="end"
              aria-label="结束日期 UTC"
              onChange={(e) => e.target.setCustomValidity("")}
            />
            <Button type="submit" size="sm">
              应用 UTC 日期
            </Button>
          </form>
        </details>
        <span className="desk-window" title={utc(range.from) + " 至 " + utc(range.to) + "（右端不含）"}>
          {range.from.slice(0,10)} — {range.to.slice(0,16).replace("T"," ")} UTC
        </span>
        {live && <button className="text-xs" aria-pressed={following}
          title="停在概览时每 90 秒更新，选日或向下阅读时暂停"
          onClick={() => following ? change({follow:null}) : refresh(params.get("days") ?? "30")}>
          {rolling ? "跟随最新" : following ? "跟随已暂停" : "固定时窗"}
        </button>}
        <a className="desk-jump" href="#originals">原文 <ArrowDown size={13}/></a>
      </div>
      {!isAuthenticated && (
        <p className={muted}>
          公开可读帖子 · <button className="underline" onClick={() => openAuthPrompt("登录后查看授权评论和保存关注")}>登录查看完整概览与评论</button>
        </p>
      )}
      {main.isPending ? (
        <p role="status">正在读取样本…</p>
      ) : main.isError && report ? <p role="status">刷新失败，保留上次可见数据</p> : main.isError ? (
        <p role="alert">
          {main.error instanceof ApiError && main.error.status === 404
            ? "本窗暂无已发布样本，可调整日期"
            : "社区统计读取失败"}{" "}
          ·{" "}
          <button className="underline" onClick={() => void main.refetch()}>
            重读库存
          </button>
        </p>
      ) : null}
      {report && scope && (
        <>
          {"public" in report ? (
            <h2 className="text-xl">公开样本 · {trend.reduce((n, p) => n + p.postCount, 0)} 帖</h2>
          ) : (
            <><CommunityLead report={report} kind={kind} select={d=>change({day:d,tag:null,thread:null})}/>
            <Metrics report={report} kind={kind} select={k => change({ kind: k, tag: null })}/></>
          )}
          {trend.length > 0 && (
            <>
              <div className={isAuthenticated ? "desk-center" : ""}>
              <div className="min-w-0">
                <div className="desk-plot-head">
                  <h2>{kind === "post" ? "发帖趋势" : "回复趋势"}</h2>
                  <div className="plot-choice">
                    <button aria-pressed={area} onClick={()=>setArea(true)}>曲线</button>
                    <button aria-pressed={!area} onClick={()=>setArea(false)}>柱状</button>
                  </div>
                  <span>{timeBasis === "published" ? "按发布时间" : "发布优先"} · UTC</span>
                  <select aria-label="选日查证" value={day ?? ""} onChange={e => change({ day: e.target.value || null, tag: null })}>
                    <option value="">全部日期</option>
                    {trend.map(p => <option key={p.day} value={p.day}>{p.day} · {(kind === "post" ? p.postCount : p.commentCount) || "无样本"}</option>)}
                  </select>
                </div>
                {channel?.observedDays === 0 ? (
                  <div className="desk-empty">
                    <strong>本窗尚未收录{kind === "comment" ? "评论" : "帖子"}</strong>
                    <p>可以切换时间范围，或先核对采集规模和费用。</p>
                    <Button size="sm" onClick={() => setShowUpdate(true)}>{update.hasJob ? "查看采集进度" : "查看补采方案"}</Button>
                  </div>
                ) : <CommunityChart area={area} onZoomChange={setZoomed} buckets={trend} comments={kind === "comment"} selected={day}
                  select={d => change({ day: day === d ? null : d, tag: null })}/>}
                <div className="desk-caption">
                  <span>空白为无样本{channel?.lateCount ? " · 跨日收录 " + format(channel.lateCount) + " 条" : ""}</span>
                  <a href="#originals">{day ?? "本窗"}{kind === "post" ? "原帖" : "评论"} ↓</a>
                </div>
              </div>
              {day && kind === "post" && !("public" in report) ? (
                <aside className="desk-evidence" aria-label="选日帖子">
                  <h3>{day} · 收录帖子</h3>
                  <DailyScores key={day} report={report} day={day}/>
                  <Originals report={report} kind="post" day={day} tag={null} refresh={refreshReport} preview/>
                </aside>
              ) : activity && activity.threadCount > 0 ? (
                <section aria-label="活跃讨论" className="desk-evidence space-y-2">
                  <h3 className="font-semibold">{day ?? "本窗"} · {activity.threadCount} 个活跃讨论串</h3>
                  <p className={muted}>
                    按回复时间，含旧帖 · 前 {activity.top.length} 串 {activity.top.reduce((n,t) => n + t.replies,0)} 条
                    {" "}· 其余 {activity.otherReplies} 条{activity.ungrouped > 0 && ` · 未归组 ${activity.ungrouped} 条`}
                  </p>
                  {!activity.top.length && <p className={muted}>该范围没有已归组的评论样本。</p>}
                  <Contribution activity={activity}/>
                  {activity.top.map(t => (
                    <article key={t.postId} className="border-t border-[var(--color-border-subtle)] py-2">
                      <button className="text-left font-medium hover:underline" aria-pressed={thread === t}
                        onClick={() => {
                          change({ kind: "comment", thread: t.postId, tag: null });
                          requestAnimationFrame(() => document.getElementById("originals")?.focus());
                        }}>
                        {t.title || "查看讨论"} <span className="desk-replies">{t.replies} 条回复 ↓</span>
                      </button>
                      <ReadingLink className="desk-excerpt hover:underline" to={"/read?item=" + t.replyId}>
                        {t.excerpt || "查看楼层与上下文"} ↗
                      </ReadingLink>
                    </article>
                  ))}
                </section>
              ) : !("public" in report) && (
                <aside className="desk-evidence space-y-3">
                  <h3>{day ?? "本窗"} · 讨论</h3>
                  <p>{activity?.ungrouped ? `${activity.ungrouped} 条回复未能关联可见根帖` : "没有可读评论样本"}</p>
                  <h3>收录帖子</h3>
                  <Originals report={report} kind="post" day={day} tag={null} refresh={refreshReport} preview/>
                </aside>
              )}
              </div>
              {!("public" in report) && <>
                {!day && !!report.discussion?.topics.length && <div className="topic-cloud">
                  <span>最近 {report.discussion.sampled} 个标题</span>
                  {report.discussion.topics.slice(0,8).map(t=><button key={t.term} aria-pressed={params.get("find")===t.term}
                    onClick={()=>{
                      change({kind:"post",find:params.get("find")===t.term?null:t.term,tag:null,thread:null});
                      requestAnimationFrame(()=>document.getElementById("originals")?.focus());
                    }}>{t.term} <small>{t.count}</small></button>)}
                </div>}
                <Tracking target={{community:name}} onData={()=>notify(true)}/>
                <div className="research-range">
                  <strong>{kind==="post"?"主帖全量分析":"评论全量分析"}</strong>
                  {!day && <select aria-label="全量分析时段" value={history}
                    onChange={e=>{chooseHistory(e.target.value);change({follow:null})}}>
                    <option value="all">全部已收录历史</option>
                    <option value="year">过去 365 天</option>
                    <option value="window">图表时间范围</option>
                  </select>}
                  <span>{day || (history==="all" ? "最早收录至 "+range.to.slice(0,10) : analysisRange.from.slice(0,10)+" — "+range.to.slice(0,10))} UTC</span>
                </div>
                <AnalysisStream label={"r/"+name+(params.get("find") ? " · "+params.get("find") : "")}
                  scope={{communities:[name],timeBasis,window:analysisRange,
                    filters:{kinds:[kind]},query:params.get("find")?.trim() ?
                      {op:"term",value:params.get("find")!.trim().slice(0,120)} : undefined}}
                  onStart={()=>change({follow:null})}/>
                <p className={muted}>{tag || thread ? "标签和讨论串仅筛选下方原文。" : ""}各来源按帖子和评论 ID 去重。已收录的时间段可能有缺口。</p>
              </>}
              <div className="desk-inspector">
              <details className="desk-method">
                <summary>数据范围与收录时间</summary>
                <p>{utc(range.from)} 至 {utc(range.to)}（右端不含）· 涉及 {scope.partial + scope.missing} 个 UTC 日期 · 版本 {report.version.slice(0,10)}</p>
                <p>首次发现回退 {"public" in report ? report.fallbackCount : report.summary.fallbackCount} 条。跨日收录指首次入库日期晚于发布日期。</p>
                {!("public" in report) && <>{(["posts","comments"] as const).map(k => {
                  const channel = report.supply[k];
                  return <p key={k}>{k === "posts" ? "帖子" : "评论"} · 最新发布 {channel.latestPublishedAt ? utc(channel.latestPublishedAt) : "缺测"} · 最近入库 {channel.latestFirstSeenAt ? utc(channel.latestFirstSeenAt) : "缺测"} · 跨日收录 {format(channel.lateCount)} 条</p>;
                })}</>}
              </details>
              <details>
                <summary className="cursor-pointer text-sm">
                  逐日明细 · UTC
                </summary>
                <table className="w-full text-left text-sm tabular-nums">
                  <thead>
                    <tr>
                      <th>日期</th>
                      <th>帖子</th>
                      {isAuthenticated && (
                        <>
                          <th>评论</th>
                          <th>平台报数</th>
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {trend.map((p) => p.coverage === "unobserved" ? (
                      <tr key={p.day}><td>{p.day}</td><td colSpan={3}>未观测</td></tr>
                    ) : (
                      <tr key={p.day}>
                        <td>{p.day}</td>
                        <td>
                          <button
                            className="py-2 underline"
                            onClick={() =>
                              change({ day: p.day, kind: "post", tag: null })
                            }
                          >
                            {p.postCount || "无样本"}
                            {!!p.postLateCount && <small className="block">跨日 {p.postLateCount}</small>}
                          </button>
                        </td>
                        {isAuthenticated && (
                          <>
                            <td>
                              <button
                                className="underline"
                                onClick={() =>
                                  change({
                                    day: p.day,
                                    kind: "comment",
                                    tag: null,
                                  })
                                }
                              >
                                {p.commentCount || "无样本"}
                                {!!p.commentLateCount && <small className="block">跨日 {p.commentLateCount}</small>}
                              </button>
                            </td>
                            <td>{format(p.sumComments)}</td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
              {!("public" in report) && <Summary report={report}/>}
              </div>
            </>
          )}
        </>
      )}
      {report && !("public" in report) && !day && !tag && report.topPosts.length > 0 && (
        <section className="space-y-2">
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <h2 className="text-lg font-semibold">本窗热门帖子</h2>
            <span className="text-xs text-[var(--color-ink-secondary)]">按互动与增速排序 · 评论为平台累计报数</span>
          </div>
          {report.topPosts.slice(0,5).map(p => (
            <ReadingLink key={p.id} to={"/read?item=" + p.id}
              className="desk-hot-row">
              <span>{p.title ?? "阅读原帖"}</span>
              <span>{format(p.metricScore)} 分</span>
              <span>平台累计评论 {format(p.metricComments)}</span>
              <time dateTime={p.eventAt} title={utc(p.eventAt) + (p.metricsUpdatedAt ? " · 互动观测 " + utc(p.metricsUpdatedAt) : "")}>{p.eventAt.slice(5,10)}</time>
            </ReadingLink>
          ))}
        </section>
      )}
      <details open={peers.length > 0 || undefined}>
        <summary className="cursor-pointer text-sm">与其他社区对比</summary>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const input = e.currentTarget.elements.namedItem(
            "peer",
          ) as HTMLInputElement;
          const peer = communityName(input.value);
          if (!peer || peer === name || peers.includes(peer)) {
            input.setCustomValidity("请输入另一个社区名称或链接");
            input.reportValidity();
            return;
          }
          change({ peers: [...peers, peer].join(","), tag: null });
          input.value = "";
        }}
      >
        {peers.map((s) => (
          <button
            key={s}
            type="button"
            className={field}
            onClick={() =>
              change({
                peers: peers.filter((p) => p !== s).join(","),
                tag: null,
              })
            }
          >
            r/{s} ×
          </button>
        ))}
        {peers.length < 4 && (
          <>
            <input
              className={field + " flex-1"}
              name="peer"
              aria-label="对标社区"
              placeholder="另一个社区名称或链接"
              onChange={(e) => e.target.setCustomValidity("")}
              required
            />
            <Button type="submit" variant="secondary">
              加入对比
            </Button>
          </>
        )}
      </form>
      {peers.length > 0 && (
        <>
          {peers.map((s, i) =>
            reports[i + 1]!.isError ? (
              <button
                key={s}
                className="text-sm underline"
                onClick={() => void reports[i + 1]!.refetch()}
              >
                r/{s} 暂无可用数据 · 重试
              </button>
            ) : reports[i + 1]!.isPending ? (
              <p key={s}>正在读取 r/{s}…</p>
            ) : null,
          )}
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap text-left text-sm tabular-nums [&_td]:p-2 [&_th]:p-2">
              <thead>
                <tr>
                  <th>同窗样本</th>
                  {available.map((r) => (
                    <th key={r.subreddit}>
                      <Link
                        className="underline"
                        to={
                          "/communities/" +
                          r.subreddit +
                          "?" +
                          new URLSearchParams({
                            ...Object.fromEntries(params),
                            peers: [name, ...peers]
                              .filter((n) => n !== r.subreddit)
                              .join(","),
                          })
                        }
                      >
                        r/{r.subreddit}
                      </Link>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {["有样本日", "帖子", "收录评论", "发帖者", "平台评论报数"]
                  .slice(0, isAuthenticated ? 5 : 2)
                  .map((label, i) => (
                    <tr key={label}>
                      <th>{label}</th>
                      {available.map((r) => (
                        <td key={r.subreddit}>
                          {"public" in r
                            ? [
                                r.buckets.length,
                                r.buckets.reduce((n, b) => n + b.count, 0),
                              ][i]
                            : format(
                                [
                                  r.trend.length,
                                  r.summary.postCount,
                                  r.summary.commentCount,
                                  r.summary.uniqueAuthors,
                                  r.summary.totalComments,
                                ][i]!,
                              )}
                        </td>
                      ))}
                    </tr>
                  ))}
                {matrix?.rows.map((row) => (
                  <tr key={row.label}>
                    <th>{row.label}</th>
                    {row.cells.map((c, i) => (
                      <td key={i}>
                        {c ? (
                          <button
                            className="underline"
                            onClick={() =>
                              change({
                                kind: "post",
                                day: null,
                                tag: row.label,
                              })
                            }
                          >
                            {c.count}/{c.total}
                            {matrix.common.length ? " · " + c.rate + "‰" : ""}
                          </button>
                        ) : (
                          "未入榜"
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {matrix && (
            <p className={muted}>
              {matrix.common.length
                ? "标签按共同有帖的 " +
                  matrix.common.length +
                  " 天计算 · 命中 / 帖数 · 每千帖"
                : "没有共同有帖日，仅并列各社区样本"}{" "}
              · 各取前 12 个标签，点击核对两侧原文
            </p>
          )}
        </>
      )}
      </details>
      <section id="originals" className="space-y-3 scroll-mt-4" tabIndex={-1}>
        <h2 className="text-lg font-semibold">
          {kind === "post" ? "原帖" : "收录评论"} {day ?? tag}{" "}
          {thread && <button className="text-sm underline" onClick={() => change({thread:null})}>
            {thread.title ?? "所选讨论"} · 查看全部讨论
          </button>}
          {(day || tag) && (
            <button
              className="text-sm underline"
              onClick={() => change(selection)}
            >
              清除筛选
            </button>
          )}
        </h2>
        {report && ("public" in report
          ? <PublicEvidence report={report} day={day} refresh={refreshReport} />
          : (tag ? stored : [report]).map(r => (
            <Originals key={r.subreddit} report={r} kind={kind} tag={tag} day={day}
              thread={thread?.postId} days={matrix?.common} refresh={refreshReport} />
          )))}
      </section>
      <a className="text-sm underline" href={"https://www.reddit.com/r/" + encodeURIComponent(name) + "/new/"} target="_blank" rel="noreferrer">在 Reddit 查看最新帖子 ↗</a>
      {report && !("public" in report) && (
        <Breakdown
          report={report}
          select={(tag) => change({ tag, day: null, kind: "post" })}
        />
      )}
    </section>
  );
}

function CommunityLead({report,kind,select}:{report:Stored;kind:Kind;select:(day:string)=>void}) {
  const metric = kind==="post" ? "postCount" : "commentCount";
  const observed = report.buckets.filter(p=>p[metric]>0);
  if(!observed.length) return null;
  const peak = observed.reduce((a,b)=>a[metric]>=b[metric]?a:b);
  const most = kind==="post" ? report.buckets.reduce((a,b)=>(b.topScore?.score??-Infinity)>(a.topScore?.score??-Infinity)?b:a) : undefined;
  const top = most?.topScore;
  const single = top && most?.sumScore && most.scoredPosts>1 && top.score>0 && most.sumScore>=top.score
    ? Math.round(100*top.score/most.sumScore) : null;
  const discussion = peak.activity?.top[0];
  const featured = kind==="post" ? top?.title : discussion?.title;
  return <section className="community-lead">
    <div>
      <p>{kind==="post"?"发帖峰值":"回复峰值"} · {peak.day.slice(5)}</p>
      <button onClick={()=>select(peak.day)}>{format(peak[metric])} <span>{kind==="post"?"篇主帖":"条评论"} ↗</span></button>
    </div>
    {featured && <button className="community-featured" onClick={()=>select(most?.day ?? peak.day)}>
      <span>{most && top ? most.day.slice(5)+" 最高分帖 · "+format(top.score)+" 分"+(single!==null?" · 占当日已观测评分和 "+single+"%":"") :
        "峰值日最活跃讨论 · "+discussion?.replies+" 条可读回复"}</span>
      <strong>{featured}</strong>
    </button>}
  </section>;
}

function DailyScores({report,day}:{report:Stored;day:string}) {
  const [exclude,toggle] = useState(false);
  const index = report.buckets.findIndex(p=>p.day===day);
  const p = report.buckets[index];
  if (!p?.postCount) return null;
  const prev = report.buckets[index-1];
  const top = p.topScore;
  const total = p.sumScore;
  const minus = top && total!==null && p.scoredPosts>1 ? total-top.score : null;
  const share = top && total!==null && total>0 && top.score>0 && top.score<=total
    ? Math.round(100*top.score/total) : null;
  return <div className="day-scores">
    <p>原始评分覆盖 · {p.scoredPosts}/{p.postCount} 帖有观测</p>
    <strong>{format(exclude ? minus : total)} 分 · {exclude ? "已排除最高分帖" : "评分快照合计"}</strong>
    {prev && prev.sumScore!==null && <p>前一日 {format(prev.sumScore)} 分 · {prev.scoredPosts}/{prev.postCount} 帖有观测</p>}
    {top && <ReadingLink to={"/read?item="+top.id} className="block hover:underline">
      {share===null ? "最高分" : "占评分和 "+share+"%"} · {format(top.score)} 分 · {top.title || "查看原帖"} ↗
    </ReadingLink>}
    {minus!==null && <button aria-pressed={exclude} onClick={()=>toggle(!exclude)}>
      {exclude ? "恢复全部评分" : "排除最高分帖 · 剩 "+format(minus)+" 分"}
    </button>}
    <p>当日发帖的平台累计评论 {format(p.sumComments)} · {p.reportedPosts}/{p.postCount} 帖有观测</p>
    <p>按回复时间收录 {format(p.commentCount)} 条可读评论，含旧串</p>
  </div>;
}

function Contribution({activity}: {activity: Stored["activity"]}) {
  const top = activity.top.reduce((sum,t) => sum+t.replies,0);
  const total = top + activity.otherReplies + activity.ungrouped;
  if (!top) return null;
  return <div className="desk-contribution">
    <div className="flex h-1.5 gap-px overflow-hidden rounded-sm bg-[var(--color-inset)]" aria-hidden="true">
      {activity.top.map((t,i) => <span key={t.postId} style={{flex:t.replies,background:["#176a64","#48928a","#81b3aa"][i]}}/>)}
      <span style={{flex:total-top}}/>
    </div>
    <small>首串占可读回复 {Math.round(100*activity.top[0]!.replies/total)}% · 前 {activity.top.length} 串占 {Math.round(100*top/total)}%</small>
  </div>;
}

function Metrics({report,kind,select}: {report: Stored; kind: Kind; select: (k:Kind) => void}) {
  const s = report.summary;
  return <div className="desk-metrics">
    {(["post","comment"] as const).map(k => {
      const channel = k === "post" ? report.supply.posts : report.supply.comments;
      return <button key={k} aria-pressed={kind === k} onClick={() => select(k)}>
        <span>{k === "post" ? "收录帖子" : "可读评论"}</span>
        <strong>{format(k === "post" ? s.postCount : s.commentCount)}</strong>
        <small>{channel.observedDays} 天有样本 · {channel.latestPublishedAt ? "最新 " + channel.latestPublishedAt.slice(5,10) : "无发布日期"}</small>
        <span aria-hidden="true" className="desk-strip">
          {report.buckets.map(p => <i key={p.day} className={(k === "post" ? p.postCount : p.commentCount) ? "seen" : ""}/>)}
        </span>
      </button>;
    })}
    <div><span>发帖者</span><strong>{format(s.uniqueAuthors)}</strong><small>可识别账号去重</small></div>
    <div><span>活跃讨论串</span><strong>{format(report.activity.threadCount)}</strong><small>{format(s.replyAuthors)} 位可识别回复者</small></div>
  </div>;
}

function Summary({ report: r }: { report: Stored }) {
  const s = r.summary;
  return (
    <div className="space-y-3">
      <details>
        <summary>标题话题与代表回复</summary>
        <div className="space-y-3 py-3">
          <p className={muted}>
            前一等长窗口收录 {s.previousPosts} 帖、{s.previousComments} 条评论 ·
            本窗首次发现回退 {s.fallbackCount} 条
          </p>
          <p className={muted}>
            样本成员峰值 {format(s.subscribers)} · 平台评论报数{" "}
            {format(s.totalComments)}（{s.reportedPosts} 帖有报数）
            {s.totalComments && !s.commentCount ? " · 暂无可读评论" : ""}
          </p>
          {!!r.discussion?.topics.length && (
            <section>
              <h3 className="font-semibold">反复出现的话题</h3>
              <p className={muted}>按最近 {r.discussion.sampled} 个可读标题统计，展开查看原帖</p>
              {r.discussion.topics.map(t => (
                <details key={t.term}>
                  <summary className="cursor-pointer py-1">{t.term} · {t.count} 帖</summary>
                  {t.examples.map(p => <ReadingLink key={p.id} className="block py-1 pl-4 hover:underline" to={"/read?item=" + p.id}>{p.title}</ReadingLink>)}
                </details>
              ))}
            </section>
          )}
          <p className={muted}>
            本窗 {format(s.postCount)} 个帖子中，{format(s.postsWithReplies)} 个有同期评论样本。
            评论按讨论串抽样，优先收录热门帖的高分回复。
          </p>
          {r.commentHighlights.length > 0 && (
            <details>
              <summary className="cursor-pointer font-medium">
                看看大家怎么说 · {r.commentHighlights.length} 个讨论串
              </summary>
              <p className={muted}>每帖选一条有正文的高分评论，按得分排序。</p>
              {r.commentHighlights.map((reply) => (
                <article key={reply.id} className="space-y-1 border-b border-[var(--color-border-subtle)] py-3">
                  <ReadingLink className="font-medium hover:underline" to={"/read?item=" + reply.postId}>
                    {reply.title ?? "阅读原帖"}
                  </ReadingLink>
                  <blockquote className="break-words leading-relaxed">{reply.excerpt}</blockquote>
                  <ReadingLink className="text-sm underline" to={"/read?item=" + reply.id}>
                    查看评论 · {format(reply.score)} 分
                  </ReadingLink>
                  <span className={muted}> · 本帖收录 {format(reply.sampleCount)} 条回复</span>
                </article>
              ))}
            </details>
          )}
        </div>
      </details>
    </div>
  );
}

function Breakdown({
  report: r,
  select,
}: {
  report: Stored;
  select: (s: string) => void;
}) {
  const max = Math.max(...r.postingHeatmap.map((h) => h.count));
  if (!r.summary.postCount) return null;
  return (
    <section className="space-y-4 border-t border-[var(--color-border-subtle)] pt-4">
      <h2 className="font-semibold">标签与发帖时段</h2>
      <div className="flex flex-wrap gap-3">
        {r.flairs.map((t) => (
          <button
            className="text-sm underline"
            key={t.flair}
            onClick={() => select(t.flair)}
          >
            {t.flair} · {t.count}
          </button>
        ))}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-center text-xs tabular-nums">
          <caption className="text-left">
            发帖量 · UTC 小时 · 空白为未观测
          </caption>
          <thead>
            <tr>
              <th>周</th>
              {Array.from({ length: 24 }, (_, h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[1, 2, 3, 4, 5, 6, 0].map((d) => (
              <tr key={d}>
                <th>{"日一二三四五六"[d]}</th>
                {Array.from({ length: 24 }, (_, hour) => {
                  const h = r.postingHeatmap.find(
                    (x) => x.dow === d && x.hour === hour,
                  );
                  return (
                    <td
                      className="h-7 min-w-6"
                      key={hour}
                      style={{
                        backgroundColor: h
                          ? "color-mix(in srgb, currentColor " +
                            (8 + (30 * h.count) / max) +
                            "%, transparent)"
                          : undefined,
                      }}
                      title={h ? "平均互动 " + h.avgEngagement : undefined}
                    >
                      {h?.count}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h2 className="font-semibold">高互动发帖者</h2>
      <div className="flex flex-wrap gap-3">
        {r.topAuthors.map((a) => (
          <Link
            key={a.handle}
            className="text-sm underline"
            to={"/authors/reddit/" + encodeURIComponent(a.handle)}
          >
            u/{a.handle} · {a.postCount} 帖
          </Link>
        ))}
      </div>
      <details>
        <summary className="cursor-pointer">热帖 · 本站排序</summary>
        {r.topPosts.map((p) => (
          <ReadingLink
            key={p.id}
            className="block py-2 hover:underline"
            to={"/read?item=" + p.id}
          >
            {p.title ?? "阅读原帖"}
          </ReadingLink>
        ))}
      </details>
    </section>
  );
}

function Originals({ report, kind, tag, days, day, thread, refresh, preview }: {
  preview?: boolean;
  report: Stored; kind: Kind; tag: string | null; days?: string[];
  day?: string; thread?: string; refresh: () => void;
}) {
  const { authGeneration } = useAuthSession();
  const { subreddit: name, window: { from, to, timeBasis }, version } = report;
  const [params,setParams] = useSearchParams();
  const term = preview ? "" : (params.get("find") ?? "").slice(0,120);
  const sort = preview ? "recent" : params.get("order") === "score" ? "score"
    : kind === "post" && params.get("order") === "comments" ? "comments" : "recent";
  const filter = { from, to, timeBasis, version, evidenceKind: kind, day, thread,
    evidenceQuery: term.trim() || undefined, evidenceSort: sort === "recent" ? undefined : sort,
    ...(tag ? { flair: tag, utcDays: days?.join(",") || undefined } : {}) };
  const q = useInfiniteQuery({
    queryKey: ["community-originals", name, filter, authGeneration],
    initialPageParam: {offset:0,version},
    retry: false,
    queryFn: async ({ signal, pageParam }) =>
      (await apiRequest<CommunityPage>(path(name), {
        query: { ...filter, ...pageParam }, authGeneration, signal,
      })).data,
    getNextPageParam: p => p.nextOffset === null ? undefined : {offset:p.nextOffset,version:p.version},
  });
  if (q.error instanceof ApiError && q.error.status === 409)
    return <Button onClick={refresh}>可见数据已变化 · 刷新图表与原文</Button>;
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div>
      {tag && <h3>r/{name}</h3>}
      {!preview && <EvidenceTools term={term} sort={sort} posts={kind==="post"}
        total={q.data?.pages[0]?.total} change={(key,value) => {
          const next = new URLSearchParams(params);
          if (value && !(key === "order" && value === "recent")) next.set(key,value);
          else next.delete(key);
          setParams(next, {replace:true,preventScrollReset:true});
        }}/>}
      {q.isPending ? (
        "正在读取原文…"
      ) : q.isError && !items.length ? (
        <Button size="sm" onClick={() => void q.refetch()}>
          读取失败 · 重试
        </Button>
      ) : !items.length ? (
        term.trim() ? "选区内没有匹配的原文" : tag ? "所选范围暂无该标签的可读记录" : <EarlierContent name={name} kind={kind} timeBasis={timeBasis} before={day ? withinDay(report.window, day).from : from} />
      ) : (
        !preview ? <EvidenceTable key={[name,kind,tag,day,thread,term,sort].join(":")}
          items={items} name={name} posts={kind==="post"} more={q.hasNextPage && !q.isFetching}
          load={() => void q.fetchNextPage()}/> :
        <ul className="divide-y divide-[var(--color-border-subtle)]">
          {items.slice(0, 4).map((i) => (
            <li className="py-3" key={i.id}>
              <ReadingLink
                className="line-clamp-3 break-words hover:underline"
                to={"/read?item=" + i.id}
              >
                {(kind === "comment" ? i.text : i.title) ?? "打开原文"}
              </ReadingLink>
              <p className={muted}>
                {format(i.metricScore)} 分 · 平台评论 {format(i.metricComments)}
              </p>
            </li>
          ))}
        </ul>
      )}
      {q.isError && items.length > 0 && <p role="alert">更新失败，已保留加载的原文</p>}
      {preview && <a href="#originals" className="text-sm underline">全部原帖 ↓</a>}
      {!preview && q.isFetchingNextPage && <p role="status">载入更多原文…</p>}
    </div>
  );
}

function EarlierContent({ name, kind, before, timeBasis }: { name: string; kind: Kind; before: string; timeBasis: CommunityClock }) {
  const { authGeneration } = useAuthSession();
  const q = useQuery({
    queryKey: ["earlier-community-content", authGeneration, name, kind, before, timeBasis],
    retry: false,
    queryFn: async ({ signal }) => (await apiRequest<ContentListResponse>("/content", {
      query: { platform: "reddit", community: name, kind, to: before, availableOnly: true,
        timeBasis, sort: "recent", limit: 1 },
      authGeneration, signal,
    })).data.items[0] ?? null,
  });
  const item = q.data;
  const day = item && new Date(item.publishedAt ?? item.firstFetchedAt).toISOString().slice(0, 10);
  return (
    <p className={muted}>
      所选范围暂无可读{kind === "comment" ? "评论" : "帖子"}。{" "}
      {q.isPending ? <span role="status">正在查找较早记录…</span>
        : q.isError ? <button className="underline" onClick={() => void q.refetch()}>历史读取失败 · 重试</button>
        : day ? (
          <Link className="underline" to={{
            pathname: "/communities/" + encodeURIComponent(name),
            search: new URLSearchParams({
              from: day, at: String(Date.parse(day) + DAY), kind, timeBasis,
            }).toString(),
          }}>
            回看最近有记录的一天 · {day} UTC{item.publishedAt ? "" : "（首次收录）"}
          </Link>
        ) : "此前也没有可读记录。"}
    </p>
  );
}

function PublicEvidence({ report, day, refresh }: {
  report: Published; day?: string; refresh: () => void;
}) {
  const { authGeneration } = useAuthSession();
  const q = useInfiniteQuery({
    queryKey: ["published", report.subreddit, report.version, day, authGeneration],
    initialData: day ? undefined : { pages: [report], pageParams: [0] },
    initialPageParam: 0,
    staleTime: 60000,
    retry: false,
    queryFn: async ({ signal, pageParam }) =>
      (await apiRequest<Published>(path(report.subreddit), {
        query: { ...report.window, day, evidenceKind: "post", version: report.version, offset: pageParam },
        authGeneration, signal,
      })).data,
    getNextPageParam: p => p.nextOffset,
  });
  if (q.error instanceof ApiError && q.error.status === 409)
    return <Button onClick={refresh}>公开样本已变化 · 刷新</Button>;
  if (q.isPending) return <p>正在读取公开样本…</p>;
  return (
    <>
      {q.data?.pages.flatMap(p => p.evidence).map((i) => (
        <article key={i.id} className="py-2">
          {i.url ? (
            <a
              className="underline"
              href={i.url}
              target="_blank"
              rel="noreferrer"
            >
              {i.title ?? "打开原帖"}
            </a>
          ) : (
            (i.title ?? "公开帖子")
          )}
          <p className={muted}>{i.excerpt}</p>
        </article>
      ))}
      {q.isError && <Button onClick={() => void q.refetch()}>读取失败 · 重试</Button>}
      {q.hasNextPage && <Button disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>更多公开帖子</Button>}
    </>
  );
}
