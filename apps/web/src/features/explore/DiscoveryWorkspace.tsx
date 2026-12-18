import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { Static } from "@sinclair/typebox";
import type { ContentFacets } from "@contracts/content";
import { apiRequest } from "@/api/client";
import type { ContentListResponse, ContentRecordDto } from "@/api/contracts";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Button } from "@/ui/Button";
import { EditorialBars } from "@/viz/EditorialCharts";
import { PostReaderDrawer } from "../reading/PostReaderDrawer";
import { communityName, type Range } from "../reading/community";
import { sumRows, dailyCounts, discoveryScope, kinds, platforms } from "./discoveryScope";
import { ReportComposer, ReportHistory } from "./ReportComposer";
import { moduleInfo, stamp, type ModuleId } from "./reportModel";
import { LiveExplore } from "./LiveExplore";
import { Receipt } from "./CollectionReceipt";
import { analysisWindows, pending, type Batch, type Job } from "./collectionModel";
import "./discovery.css";

const ScopeCollection = lazy(() => import("./CollectionPage").then(m => ({ default: m.ScopeCollection })));

type Scope = ReturnType<typeof discoveryScope>;
const questions: { title: string; modules: ModuleId[] }[] = [
  { title: "讨论量什么时候发生变化？", modules: ["trends", "facets", "evidence"] },
  { title: "大家反复在谈什么？", modules: ["topics", "evidence"] },
  { title: "用户遇到了哪些困难？", modules: ["pain_points", "topics", "evidence"] },
  { title: "哪些观点有分歧？", modules: ["sentiment", "evidence"] },
  { title: "两个产品在哪些方面被提及？", modules: ["comparison", "evidence"] },
];

const label = (key: string) => ({ ...platforms, ...kinds } as Record<string, string>)[key] ?? key;
const number = (n: number) => n.toLocaleString("zh-CN");
const period = (range: Range) => stamp(range.from) + " 至 " + stamp(range.to) + " UTC";

function useCounts(filters: Scope["filters"], range: Range, enabled = true) {
  const { authGeneration } = useAuthSession();
  const query = { ...filters, ...range, bucket: "day" };
  return useQuery({
    enabled,
    queryKey: ["discover-counts", authGeneration, query],
    retry: false, staleTime: 60000,
    queryFn: async ({ signal }) => {
      const parts: Static<typeof ContentFacets>[] = [];
      for (const slice of analysisWindows(Date.parse(range.from),Date.parse(range.to))) {
        const result = await apiRequest<Static<typeof ContentFacets>>("/content/facets", {
          authGeneration, query:{...query,...slice}, signal:AbortSignal.any([signal,AbortSignal.timeout(12000)]),
        });
        parts.push(result.data);
      }
      return {
        count:parts.reduce((sum,p) => sum+p.count,0),
        timeline:sumRows(parts.flatMap(p=>p.timeline.map(t=>({key:t.bucket,count:t.count}))))
          .map(({key,count})=>({bucket:key,count})),
        distributions:{
          kinds:sumRows(parts.flatMap(p=>p.distributions.kinds.map(t=>({key:t.kind,count:t.count}))))
            .map(({key,count})=>({kind:key,count})),
          platforms:sumRows(parts.flatMap(p=>p.distributions.platforms.map(t=>({key:t.platform,count:t.count}))))
            .map(({key,count})=>({platform:key,count})),
        },
      };
    },
  });
}

function Overview({ scope, change }: { scope: Scope; change: (fields: Record<string, string>) => void }) {
  const current = useCounts(scope.filters, scope.window);
  const batch = "batchIds" in scope.filters;
  const whole = batch && !!scope.filters.community;
  const previous = useCounts(scope.filters, scope.previous, !batch);
  const data = current.data;
  if (!data) return (
    <section className="discovery-panel" role="status">
      {current.isError ? <>本窗统计读取失败，原文独立加载。 <button className="underline" onClick={() => void current.refetch()}>重试统计</button></>
        : "正在统计当前范围…"}
    </section>
  );
  const bars = dailyCounts(scope.window, data.timeline);
  const peak = bars.reduce((a,b) => a.value >= b.value ? a : b);
  const delta = previous.data && data.count - previous.data.count;
  const groups = [
    { key: "kind", title: "内容构成", rows: data.distributions.kinds.map(i => ({ name: i.kind, count: i.count })) },
    { key: "platform", title: "平台构成", rows: data.distributions.platforms.map(i => ({ name: i.platform, count: i.count })) },
  ];
  for (const group of groups) group.rows.sort((a,b) => b.count - a.count);
  const top = groups.find(g => g.rows.length > 1)?.rows[0];
  return (
    <section className="discovery-panel">
      {current.isError && <p role="alert">更新失败，保留上次统计。<button className="underline" onClick={() => void current.refetch()}>重试</button></p>}
      <h2 aria-live="polite">
        {data.count ? <>共 {number(data.count)} 条可读记录{top && "，" + label(top.name) + "占 " + (100 * top.count / data.count).toFixed(1) + "%"}</> : "当前范围没有匹配记录"}
      </h2>
      {batch ? <p className="discovery-meta">{whole ? "社区全部已收录主帖 · 跨来源去重" : "本批可见记录"} · {period(scope.window)}</p> : <p className="discovery-meta">
        {previous.data && delta !== undefined
          ? <>前窗 {number(previous.data.count)} 条 · {delta === 0 ? "两窗持平" : (delta > 0 ? "增加 " : "减少 ") + number(Math.abs(delta)) + " 条"}</>
          : previous.isError ? <button className="underline" onClick={() => void previous.refetch()}>前窗读取失败 · 重试</button> : "正在核对前窗…"}
        {" · "}{period(scope.previous)}
      </p>}
      {data.count > 0 && <div className="discovery-plots">
        <div className="min-w-0">
          <h3>哪天发布的内容最多？</h3>
          <p className="discovery-meta">窗内峰值 {peak.key} · {number(peak.value)} 条。选一天核对下方原文。</p>
          <EditorialBars title="每日可读记录" items={bars} selected={scope.selected ?? null}
            onSelect={day => change({ day: scope.selected === day ? "" : day })} height={198}/>
        </div>
        <div className="space-y-4">
          {groups.map(group => <div key={group.key}>
            <h3>{group.title}</h3>
            {group.rows.map(row =>
              <button key={row.name} className="discovery-share"
                disabled={whole || batch && group.key === "platform" || (group.key === "kind" ? !Object.hasOwn(kinds, row.name) : !!scope.filters.community)}
                onClick={() => change({ [group.key]: row.name === (group.key === "kind" ? scope.filters.kind : scope.filters.platform) ? "" : row.name })}>
                <span>{label(row.name)}</span>
                <span aria-hidden="true"><i style={{ width: row.count / data.count * 100 + "%" }}/></span>
                <span>{number(row.count)}</span>
              </button>)}
          </div>)}
        </div>
      </div>}
      <p className="discovery-meta">按发布时间统计{whole ? "社区主帖" : batch ? "本批可读内容" : "可读库存"}，首尾日按窗口截取。空白日无匹配记录。点击构成条筛选全窗；选日只限定原文和新报告。统计与原文分别实时读取。</p>
    </section>
  );
}

function Originals({ scope }: { scope: Scope }) {
  const { authGeneration } = useAuthSession();
  const [item, setItem] = useState<ContentRecordDto>();
  const query = { ...scope.filters, ...scope.evidence, limit: 12 };
  const results = useInfiniteQuery({
    queryKey: ["discover-originals", authGeneration, query],
    initialPageParam: null as string | null, retry: false, staleTime: 60000,
    queryFn: async ({ signal, pageParam }) => (await apiRequest<ContentListResponse>("/content", {
      authGeneration, signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
      query: { ...query, cursor: pageParam ?? undefined },
    })).data,
    getNextPageParam: page => page.nextCursor ?? undefined,
  });
  const items = results.data?.pages.flatMap(page => page.items) ?? [];
  return (
    <>
      {results.isPending && <p role="status">正在读取原文…</p>}
      {results.isError && <button className="underline" onClick={() => void (results.isFetchNextPageError ? results.fetchNextPage() : results.refetch())}>原文读取失败 · 重试</button>}
      {results.isSuccess && !items.length && <p>没有匹配的原文。试试清除选日、放宽关键词或扩大时间范围。</p>}
      {items.map(i => <button key={i.id} className="discovery-story" onClick={() => setItem(i)}>
        <small>{label(i.platform)} · {label(i.kind)} · {i.platformDetails.platform === "reddit" && "r/" + i.platformDetails.community.replace(/^r\//i, "") + " · "}
          {stamp(i.publishedAt!)} UTC {i.author?.handle && " · " + i.author.handle}</small>
        <strong className="line-clamp-2">{i.title || i.text || "打开原文"}</strong>
        {i.title && i.text && <span className="line-clamp-2">{i.text}</span>}
      </button>)}
      {results.hasNextPage && !results.isFetchNextPageError && <Button size="sm" disabled={results.isFetchingNextPage} onClick={() => void results.fetchNextPage()}>更多原文</Button>}
      {item && <PostReaderDrawer seed={{ id: item.id, platform: item.platform, title: item.title || label(item.kind),
        publishedAt: item.publishedAt, snippet: item.text, url: item.url }} onClose={() => setItem(undefined)}/>}
    </>
  );
}

function JobProgress({ id, dismiss, analyze }: { id: string; dismiss: () => void; analyze: (batchId: string) => void }) {
  const { authGeneration } = useAuthSession();
  const client = useQueryClient();
  const jobs = useQuery({
    queryKey: ["collection", authGeneration, "jobs", id],
    queryFn: async ({ signal }) => (await apiRequest<{ jobs: Job[] }>("/source-jobs/recent", {
      authGeneration, signal, query: { jobId: id, mine: true, limit: 1 },
    })).data.jobs,
    refetchInterval: q => q.state.data?.some(j => pending(j.status) && j.phase !== "unknown") ? 3500 : false,
  });
  const job = jobs.data?.[0];
  const running = job && pending(job.status) && job.phase !== "unknown";
  const batch = useQuery({
    queryKey: ["collection", authGeneration, "supplement", id],
    enabled: job?.status === "succeeded" && !!job.batchId,
    retry: false,
    queryFn: async ({signal}) => (await apiRequest<{ batches: Batch[] }>("/batches", {
      authGeneration, signal, query: { jobId: id, mine: true, limit: 1 },
    })).data.batches[0] ?? null,
  });
  useEffect(() => {
    if (job && (!pending(job.status) || job.pagesCommitted > 0)) {
      for (const key of ["discover-originals", "discover-counts"]) {
        void client.invalidateQueries({ queryKey: [key, authGeneration] }, { cancelRefetch: false });
      }
    }
  }, [client, authGeneration, job?.id, job?.pagesCommitted, job?.status]);
  return (
    <div className="discovery-meta" role="status">
      {job ? <>
        <strong>{job.sourceLabel} · {job.paused ? "已暂停" : job.phase === "unknown" ? "费用待核对" : running ? "采集中，每 3.5 秒检查进度" :
          job.status === "succeeded" ? "采集完成" : job.status === "cancelled" ? "已取消" : "采集失败"}</strong>
        {" · 已提交 "}{job.pagesCommitted} 页 · 新增 {job.recordsInserted} · 更新 {job.recordsUpdated}
        {job.eligibleText != null && " · 批次有效文本 " + job.eligibleText}
        {job.stopReason === "bounded_sample" && " · 已读完供应商返回的样本"}
        {job.commentSample && ` · 有回复的帖子 ${job.commentSample.covered}/${job.commentSample.requested}`}
        {job.charges?.map(c => <span key={c.unit}> · {c.settled !== null && "已结算 " + c.settled + " " + c.unit} {c.pending > 0 && c.pending + " 笔待结算"}</span>)}
        {" · 提交后自动刷新当前筛选结果。"}
        <Receipt job={job}/>
      </> : jobs.isPending ? "正在读取采集进度…" : "当前账户查不到这次任务。"}
      {jobs.isError && <button className="underline" onClick={() => void jobs.refetch()}>进度读取失败 · 重试</button>}
      <Link className="underline" to={"/explore?view=collect&tab=jobs&jobId=" + encodeURIComponent(id)}>查看任务与批次</Link>
      {job?.status === "succeeded" && batch.data && batch.data.itemCount > 0 &&
        <button className="ml-3 underline" onClick={() => analyze(batch.data!.id)}>分析当前范围，标明这批的贡献</button>}
      {!running && !jobs.isPending && <button className="ml-3 underline" onClick={dismiss}>收起</button>}
    </div>
  );
}

export default function DiscoveryWorkspace() {
  const [params] = useSearchParams();
  if (params.get("view") === "stock" || params.has("jobId") || ["web","bluesky"].includes(params.get("platform") ?? ""))
    return <StockWorkspace/>;
  return <LiveExplore overview={Overview} originals={Originals}/>;
}

function StockWorkspace() {
  const { status, authGeneration, isAuthenticated, openAuthPrompt } = useAuthSession();
  const [params, setParams] = useSearchParams();
  const [now] = useState(Date.now);
  const scope = discoveryScope(params, params.has("at") ? Date.now() : now);
  const { platform, community, query, kind } = scope.filters;
  const [question, setQuestion] = useState(0);
  const [compose, setCompose] = useState<{ batchId?: string }>();
  const [collect, setCollect] = useState(false);
  const jobId = params.get("jobId");
  const term = (!platform || platform === "reddit") && kind !== "article" && (community || query);
  function trackJob(id?: string) {
    setCollect(false);
    const next = new URLSearchParams(params);
    next.set("view","stock");
    if (id) next.set("jobId", id);
    else next.delete("jobId");
    setParams(next, { replace: true });
  }
  const intent = questions[question]!;
  useEffect(() => {
    if (!params.has("at")) setParams({ ...(!params.size ? { kind: "post" } : {}), ...Object.fromEntries(params), at: String(now) }, { replace: true });
  }, [params, now, setParams]);
  function change(fields: Record<string, string>) {
    const next = new URLSearchParams(params);
    next.set("view","stock");
    if (query === undefined && community && params.get("q")?.includes("/")) {
      next.delete("q");
      next.set("community", community);
    }
    next.delete("day");
    for (const [key, value] of Object.entries(fields)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setParams(next);
  }
  const title = [community && "r/" + community, query && "“" + query + "”", platform && label(platform), kind && label(kind)].filter(Boolean).join(" · ") || "全部平台与类型";
  return (
    <main className="discovery">
      <div className="discovery-inner">
        <header>
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h1>历史库存</h1><Link className="underline" to={"/explore?" + new URLSearchParams({q:query ?? (community ? "r/"+community : ""),days:String(scope.days)})}>联网探索 →</Link>
            <Link className="text-sm underline" to={"/explore?" + new URLSearchParams({view:"advanced", q:query ?? "", community:community ?? "", days:String(scope.days), platform:platform ?? "", kind:kind ?? ""})}>组合条件与历史研究</Link>
          </div>
          <form className="discovery-search" key={JSON.stringify([query,community])} onSubmit={e => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const text = String(data.get("q")).trim();
            const name = (text.includes("/") && communityName(text)) || communityName(String(data.get("community")));
            change({ q: text.includes("/") && communityName(text) ? "" : text, community: name || "",
              platform: name ? "reddit" : community ? "" : platform ?? "", at: String(Date.now()) });
          }}>
            <input name="q" maxLength={200} aria-label="关键词" defaultValue={query} placeholder="关键词、r/社区或 Reddit 链接"/>
            <input name="community" maxLength={200} aria-label="限定社区" defaultValue={community}
              onChange={e => e.target.setCustomValidity(e.target.value.trim() && !communityName(e.target.value) ? "请输入社区名或 Reddit 社区链接" : "")}
              placeholder="限定社区（可选）"/>
            <Button type="submit" variant="primary">查看分析</Button>
          </form>
          <div className="discovery-controls">
            <select aria-label="时间范围" value={scope.days} onChange={e => change({ days: e.target.value })}>
              {[7,30,90].map(n => <option key={n} value={n}>近 {n} 天</option>)}
            </select>
            <select aria-label="平台" value={platform ?? ""} onChange={e => change({ platform: e.target.value, community: "" })}>
              <option value="">全部平台</option>
              {Object.entries(platforms).map(([key, value]) => <option value={key} key={key}>{value}</option>)}
            </select>
            <select aria-label="内容类型" value={kind ?? ""} onChange={e => change({ kind: e.target.value })}>
              <option value="">全部类型</option>
              {Object.entries(kinds).map(([key, value]) => <option value={key} key={key}>{value}</option>)}
            </select>
            <button className="underline" onClick={() => setParams({ view:"stock", at: String(Date.now()), ...(jobId ? { jobId } : {}) })}>重置</button>
            {jobId && isAuthenticated ? null : term ?
              <button className="underline" onClick={() => isAuthenticated ? setCollect(true) : openAuthPrompt("登录后查看补采范围和费用")}>补采 Reddit {community ? "社区" : "关键词"}</button>
              : <Link className="underline" to="/explore?view=collect" state={{ term: query ?? "", platform, days: scope.days }}>查找采集来源</Link>}
          </div>
          <p className="discovery-meta">{isAuthenticated ? "授权库存" : "公开库存"} · {title} · {period(scope.window)}</p>
        </header>
        {jobId && isAuthenticated && <JobProgress id={jobId} dismiss={() => trackJob()} analyze={batchId => setCompose({batchId})}/>}
        {collect && isAuthenticated && term && <Suspense fallback={<p role="status">正在读取采集设置…</p>}>
          <ScopeCollection target={community ? "community" : "search"} term={term} range={scope.evidence}
            comments={kind === "comment"} onJob={trackJob} onClose={() => setCollect(false)}/>
        </Suspense>}
        {status === "loading" || !params.has("at") ? <p role="status">正在确认可见范围…</p> : <>
          <Overview scope={scope} change={change}/>
          <div className="discovery-detail">
            <section className="discovery-panel">
              <h2>原文 · {scope.selected || "整个窗口"}</h2>
              {scope.selected && <button className="underline text-sm" onClick={() => change({ day: "" })}>清除选日</button>}
              <Originals key={JSON.stringify([scope.evidence,scope.filters,authGeneration])} scope={scope}/>
            </section>
            <aside className="discovery-panel">
              <h2>继续分析</h2>
              <p className="discovery-meta">{title} · {scope.selected || "近 " + scope.days + " 天"}</p>
              <select aria-label="研究问题" value={question} onChange={e => setQuestion(Number(e.target.value))}>
                {questions.map((q,i) => <option key={q.title} value={i}>{q.title}</option>)}
              </select>
              <p className="discovery-meta">{intent.modules.map(id => moduleInfo[id][0]).join(" · ")}</p>
              <Button onClick={() => isAuthenticated ? setCompose({}) : openAuthPrompt("登录后根据当前条件生成报告")}>
                {isAuthenticated ? "确认分析范围" : "登录生成报告"}
              </Button>
              {community && <Link className="block underline text-sm" to={"/communities/" + community + "?days=" + scope.days + "&at=" + Date.parse(scope.window.to) + (scope.selected ? "&day=" + scope.selected : "") + (scope.filters.kind === "comment" ? "&kind=comment" : "")}>查看 r/{community} 全貌与社区对比</Link>}
              {isAuthenticated && <details><summary>我的报告</summary><ReportHistory/></details>}
            </aside>
          </div>
          {compose && isAuthenticated && <ReportComposer scope={scope.report} initialModules={intent.modules} question={intent.title}
            sourceLabel={title} supplementBatchId={compose.batchId} onClose={() => setCompose(undefined)}/>}
        </>}
      </div>
    </main>
  );
}
