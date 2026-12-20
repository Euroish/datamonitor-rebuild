import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  CalendarCheck2,
  Database,
  Layers,
  Pencil,
  ChevronRight,
  CircleAlert,
  Plus,
  RefreshCw,
  Search,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { parseBackfillTarget } from "@/features/monitors/parseMonitorPrompt";
import type { CollectionSource, SourceCoverage } from "@contracts/collection";
import { collectionBatchLimit, KAIX_COMMENT_BATCH_SIZE, KAIX_COMMENT_POST_CAP, KAIX_LARGE_SAMPLE, KAIX_MAX_POSTS } from "@contracts/collection-budget";
import { apiRequest, ApiError } from "@/api/client";
import { pricePlan, startExploration, canExplore, QuoteChanged, QuoteActions } from "./CollectionQuote";
import { Receipt } from "./CollectionReceipt";
import { CollectionOverviewGantt, CollectionQuotaStrip } from "./CollectionAnalyticsWidgets";
import { CoverageGanttStrip } from "@/viz/charts/CoverageGanttStrip";
import { buildCalendarDays } from "@/viz/models/chartModels";
import type {
  ResearchPlanPreviewRequest as Plan,
} from "@/api/contracts";
import {
  rssSubscriptionsQueryOptions,
  subscribeRssSource,
} from "@/api/queries";
import { Drawer } from "@/ui/Drawer";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Button } from "@/ui/Button";
import { SkeletonBlock } from "@/ui/Skeleton";
import { WorkspaceAuthGate } from "@/ui/WorkspaceAuthGate";
import { groupResearch } from "./discoveryScope";
import { batchPage, jobPage, nextHistoryPage } from "./researchHistory";
import { isJobActive } from "./useLiveResearchJobs";
import { ReportComposer } from "./ReportComposer";
import {
  address,
  batchAnalysis,
  batchExploreLink,
  batchTitle,
  collectionMessage as message,
  canStartFree,
  fitSample,
  windowYield,
  analysisWindows,
  dateLabel,
  pending,
  platform,
  type Batch,
} from "./collectionModel";
import "./collection.css";

const tabs = { find: "新建采集", jobs: "任务进度", batches: "采集批次" };
const path = (tab: keyof typeof tabs, filter: Record<string, string> = {}) =>
  "/collect?" + new URLSearchParams({ tab, ...filter });
const titles: Record<string, string> = {
  running: "正在采集",
  queued: "排队中",
  retrying: "等待重试",
  succeeded: "已完成",
  failed: "采集失败",
  cancelled: "已取消",
};
const scheduleLabel = {
  paused: "已暂停",
  blocked: "待核对",
  offline: "调度离线",
  provider_disabled: "渠道停用",
  manual_only: "仅手动采集",
  excluded: "未纳入调度",
  pending: "定时任务处理中",
  overdue: "定时已逾期",
  scheduled: "已排期",
};
function scheduleIssue(s: CollectionSource) {
  const state = s.automation?.status;
  return !!state && state !== "pending" && state !== "scheduled";
}
const reasons: Record<string, string> = {
  max_pages_reached: "已到翻页上限",
  limit_reached: "已到条数上限",
  post_filter_zero: "时间范围内没有匹配内容",
  upstream_empty: "来源返回空列表",
  partial_or_unknown: "仅取得部分快照",
  bounded_sample: "已读完本次采购返回的样本",
  source_inactive: "来源已暂停",
};
const targetTypes = {
  reddit: ["community", "search", "account"],
  x: ["search", "account"],
  web: ["feed"],
} as const;
const names = {
  community: "社区",
  search: "关键词",
  account: "账号",
  feed: "RSS / Atom",
};
function Trouble({ error }: { error: Error }) {
  return (
    <p role="alert">
      <CircleAlert size={15} />
      {message(error.message)}
    </p>
  );
}

type Allowance = {
  bypassPlanLimits: boolean;
  effectivePolicy: {
    maxLookbackDays: number | null;
    maxBatchLimit: number;
    maxCommentsPerPost: number;
    dailyResources: number | null;
    dailyRequests: number | null;
  };
  resetsAtUtc: string;
  myUsage: { resourcesReserved: number; requestsReserved: number };
};

function Coverage({ source }: { source: CollectionSource }) {
  const { authGeneration } = useAuthSession();
  const [days, setDays] = useState("7");
  const { data, isError } = useQuery({
    queryKey: ["collection", authGeneration, "coverage", source.id, days, "published"],
    queryFn: async ({ signal }) => (await apiRequest<SourceCoverage>("/sources/coverage", {
      query: { ids: source.id, days, basis: "published" }, authGeneration, signal,
    })).data,
    refetchInterval: 60_000,
    retry: false,
  });
  if (isError) return <p>收录记录暂时不可用</p>;
  if (!data) return <p>正在读取收录记录…</p>;
  const job = data.scheduled[0];
  const totals = data.daily.reduce<[number, number, number]>((sum, d) =>
    [sum[0] + d.posts, sum[1] + d.comments, sum[2] + d.articles], [0, 0, 0]);
  const calDays = buildCalendarDays(data.from, data.to);
  return (
    <div className="space-y-2.5">
      <div className="cl-filters">
        {["7", "30", "90"].map(n => (
          <button type="button" key={n} aria-pressed={days === n} onClick={() => setDays(n)}>{n} 天</button>
        ))}
      </div>
      <CoverageGanttStrip
        title={`${data.daily.length} 天有内容发布 · ${totals[0]} 帖 / ${totals[1]} 评论 / ${totals[2]} 文章`}
        subtitle="按 UTC 发布日统计，缺少发布时间时按同来源首次抓取日"
        calendarDays={calDays}
        rows={[{
          sourceId: source.id,
          label: source.label,
          statusLabel: source.schedule?.enabled ? "定时" : "手动",
          isHealthy: !source.automaticCollectionBlocked,
          days: data.daily,
        }]}
      />
      {data.progress.map(p => <p key={p.lane}>
        {{scheduled:"定时更新",discovery:"帖子发现",comments:"补评论",metrics:"互动更新"}[p.lane]}
        {" · 最近成功 "}{p.lastSuccessAt ? dateLabel(p.lastSuccessAt) : "暂无"}
        {" · 最近新增 "}{p.lastInsertedAt ? dateLabel(p.lastInsertedAt) : "暂无"}
        {p.pendingReconciliation ? " · 等待费用对账" : p.repeatedSample
          ? " · 连续两轮样本相同且零新增，建议 " + (p.nextCheckAt ? dateLabel(p.nextCheckAt) : "稍后") + " 再检查"
          : p.nextFrom && " · 下次追新起点 " + dateLabel(p.nextFrom)}
      </p>)}
      {source.schedule?.enabled && <p>最近定时任务：{!job ? "暂无记录"
        : job.status === "succeeded" ? "成功 · 新增 " + job.inserted + " 条"
        : job.status === "retrying" ? "等待重试"
        : job.status === "running" ? "执行中"
        : job.status === "queued" ? "排队中"
        : job.status === "cancelled" ? "已取消" : "失败"}
        {job?.nextAttempt && " · 计划 " + dateLabel(job.nextAttempt)}
      </p>}
    </div>
  );
}

function PlanForm({
  fixed,
  source,
  allowance,
  initialSite,
  days,
  term,
  onBack,
  onJob,
}: {
  fixed?: { from: string; to: string; comments: boolean; target: "community" | "search" };
  source?: CollectionSource;
  allowance: Allowance;
  initialSite: keyof typeof targetTypes;
  days: number;
  term: string;
  onBack: () => void;
  onJob: (id: string) => void;
}) {
  const { authGeneration } = useAuthSession();
  const client = useQueryClient();
  const [site, setSite] = useState(initialSite);
  const [comments, setComments] = useState(!!fixed?.comments && (allowance.bypassPlanLimits || allowance.effectivePolicy.maxCommentsPerPost > 0));
  const targetDefault = (s: keyof typeof targetTypes) =>
    s === "web"
      ? "feed"
      : (parseBackfillTarget(term, s)?.targetType ?? targetTypes[s][0]);
  const [type, setType] = useState<string>(fixed?.target ?? targetDefault(initialSite));
  const targetType = source?.target.type ?? type;
  const social = source?.platform ?? site;
  const canFilter =
    (social === "x" || social === "reddit") &&
    (targetType === "search" || targetType === "community");
  const canSample = social === "reddit" && canFilter && (!source || source.primaryProvider === "kaix");
  const [customRange, setCustomRange] = useState(false);
  const [analysis, setAnalysis] = useState(false);
  const isWeb = (source?.platform ?? site) === "web";
  const addingFeed = !source && isWeb;
  const quick = source
    ? source.primaryProvider === "feed"
    : addingFeed;
  const policy = allowance.bypassPlanLimits ? null : allowance.effectivePolicy;
  const remaining =
    policy?.dailyResources == null
      ? null
      : Math.max(
          0,
          policy.dailyResources - allowance.myUsage.resourcesReserved,
        );
  const cap = Math.min(
    policy?.maxBatchLimit ?? KAIX_MAX_POSTS,
    isWeb
      ? Math.min(source?.fetchPolicy.maxItems ?? 100, 100)
      : source?.primaryProvider === "red_crawler"
        ? source.target.type === "post"
          ? 50
          : 100
        : canSample ? KAIX_MAX_POSTS : collectionBatchLimit(source?.primaryProvider ?? (social==="x" ? "twitterapis" : undefined),targetType),
  );
  const large = canSample && allowance.bypassPlanLimits;
  const defaultPosts = large ? KAIX_LARGE_SAMPLE.posts : allowance.bypassPlanLimits ? cap : 100;
  const maxDays = policy?.maxLookbackDays;
  const maxComments = policy?.maxCommentsPerPost ?? 500;
  const [posts, setPosts] = useState(Math.min(defaultPosts, cap));
  const formRef = useRef<HTMLFormElement>(null);
  const autoOpened = useRef(false);
  useEffect(() => {
    if (fixed && !autoOpened.current) {
      autoOpened.current = true;
      formRef.current?.requestSubmit();
    }
  }, [fixed]);
  const [threads, setThreads] = useState<number>(large ? KAIX_LARGE_SAMPLE.threads : 25);
  const [depth, setDepth] = useState(Math.min(large ? KAIX_LARGE_SAMPLE.perThread : 15, maxComments));
  const threadCap = Math.min(posts, cap, KAIX_COMMENT_POST_CAP);
  const fit = canSample && remaining !== null && posts > 0 && (!comments || threads > 0 && depth > 0)
    ? fitSample(targetType, remaining, posts, comments ? threads : 0, depth) : null;
  const preview = useMutation({
    retry: false,
    mutationFn: async ({ body, feedUrl }: { body: Plan; feedUrl?: string }) => {
      if (Date.parse(body.from) >= Date.parse(body.to))
        throw new Error("结束时间应晚于开始时间。");
      if (maxDays != null && (Date.parse(body.to) - Date.parse(body.from)) / 86400000 > maxDays)
        throw new Error(`一次可选择 ${maxDays} 天，请缩短时段。`);
      if (feedUrl) {
        const { subscription } = await subscribeRssSource(
          { url: feedUrl },
          authGeneration,
        );
        body = { ...body, sourceId: subscription.sourceId };
        void client.invalidateQueries({
          queryKey: ["sources", "subscriptions", authGeneration],
        });
        void client.invalidateQueries({
          queryKey: ["collection", authGeneration, "sources"],
        });
      }
      return pricePlan(body, authGeneration);
    },
  });
  const collect = useMutation({
    retry: false,
    mutationFn: (plan: Awaited<ReturnType<typeof pricePlan>>) => startExploration(plan, authGeneration),
    onSuccess: ({ jobId }) => {
      void client.invalidateQueries({
        queryKey: ["collection", authGeneration],
      });
      onJob(jobId);
    },
  });
  const plan = preview.data;
  const result = plan?.data;
  const sourceId = source?.id ?? result?.matchedSource?.id;
  const busy = preview.isPending || collect.isPending;
  function reprice(body: Plan) {
    setPosts(body.limit);
    setComments(!!body.includeComments);
    if (body.maxCommentPosts) setThreads(body.maxCommentPosts);
    if (body.maxCommentsPerPost) setDepth(body.maxCommentsPerPost);
    collect.reset();
    preview.mutate({body});
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (plan || busy) return;
    const form = new FormData(e.currentTarget);
    const to = fixed ? Date.parse(fixed.to) : customRange ? Date.parse(String(form.get("to"))) : Date.now();
    const from = fixed ? Date.parse(fixed.from) : customRange
      ? Date.parse(String(form.get("from")))
      : to - Number(form.get("days")) * 86400000;
    const target = fixed ? term : String(form.get("target") ?? "").trim();
    const queryHints = Object.fromEntries(
      ["minLikes", "minComments", "minCommentScore"]
        .filter((k) => form.get(k))
        .map((k) => [k, Number(form.get(k))]),
    );
    const body: Plan = {
      ...(source?.platform === "reddit" && source.target.type === "community"
        ? { queryHints: { ...queryHints, replaceEngagementFilters: true } }
        : Object.keys(queryHints).length ? { queryHints } : {}),
      ...(source
        ? { sourceId: source.id }
        : site === "web"
          ? {}
          : {
              platform: site,
              targetType: fixed?.target ?? form.get("type") as Plan["targetType"],
              targetValue: target,
            }),
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      limit: posts,
      ...(comments
        ? {
            includeComments: true,
            ...(canSample ? { maxCommentPosts: Number(form.get("threads")) } : {}),
            maxCommentsPerPost: Number(form.get("comments")),
          }
        : {}),
    };
    const start =
      quick &&
      (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ===
        "start";
    preview.mutate(
      { body, feedUrl: addingFeed ? target : undefined },
      {
        onSuccess: (next) => {
          if (start && canStartFree(next.data, addingFeed ? next.body : body))
            collect.mutate(next);
        },
      },
    );
  }
  const windows =
    analysis && plan
      ? analysisWindows(Date.parse(plan.body.from), Date.parse(plan.body.to))
      : undefined;
  return (
    <section className="cl-plan" aria-label="采集设置">
      {!fixed && <button className="cl-back" onClick={onBack}>
        <ArrowLeft size={16} />
        切换来源
      </button>}
      <h2>{fixed ? (fixed.target === "community" ? "r/" : "关键词 · ") + term : source?.label ?? "添加采集目标"}</h2>
      {fixed && <p>{fixed.from.slice(0,16).replace("T"," ")} 至 {fixed.to.slice(0,16).replace("T"," ")} UTC</p>}
      <p className="cl-hint">单次最多 {cap.toLocaleString()} {canSample ? "帖" : "条"}
        {canSample && (maxComments ? ` · 最多抽 ${Math.min(cap, KAIX_COMMENT_POST_CAP)} 帖，每帖 ${maxComments} 条评论` : " · 当前方案仅支持帖子")}
        {remaining !== null && ` · 今日剩余 ${remaining.toLocaleString()} 单位`}
        {policy?.dailyRequests != null && ` · 余 ${Math.max(0,policy.dailyRequests - allowance.myUsage.requestsReserved)} 次`}
        {policy && allowance.resetsAtUtc && ` · ${allowance.resetsAtUtc.slice(0,10)} 00:00 UTC 重置`}</p>
      {source && (
        <p>
          {platform[source.platform]} · {address(source)}
        </p>
      )}
      {source?.automaticCollectionBlocked ? (
        <Link className="cl-link" to={path("jobs")}>
          上次扣费待核对 · 查看任务
        </Link>
      ) : (
        <>
          <form ref={formRef}
            onSubmit={submit}
            onChange={() => {
              preview.reset();
              collect.reset();
            }}
          >
            <fieldset disabled={busy}>
              {!source && !fixed && (
                <>
                  <label className={addingFeed ? "cl-full" : ""}>
                    平台
                    <select
                      value={site}
                      onChange={(e) => {
                        const next = e.target.value as keyof typeof targetTypes;
                        setSite(next);
                        setType(targetDefault(next));
                        setComments(false);
                      }}
                    >
                      {Object.keys(targetTypes).map((p) => (
                        <option key={p} value={p}>
                          {p === "web" ? "RSS / Atom" : platform[p]}
                        </option>
                      ))}
                    </select>
                  </label>
                  {!addingFeed && (
                    <label>
                      目标类型
                      <select
                        key={site}
                        name="type"
                        value={type}
                        onChange={(e) => setType(e.target.value)}
                      >
                        {targetTypes[site].map((t) => (
                          <option key={t} value={t}>
                            {names[t]}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label className="cl-full">
                    {addingFeed ? "订阅地址" : "采集目标"}
                    <input
                      key={site}
                      type={addingFeed ? "url" : "text"}
                      name="target"
                      required
                      maxLength={addingFeed ? 2048 : 512}
                      pattern={addingFeed ? "https://.+" : ".*\\S.*"}
                      defaultValue={term}
                      placeholder={
                        addingFeed
                          ? "https://example.org/feed.xml"
                          : "输入名称或关键词"
                      }
                    />
                  </label>
                </>
              )}
              {!fixed && <label>
                发布时间
                <select
                  name="days"
                  defaultValue={maxDays == null ? days : Math.min(days, maxDays)}
                  onChange={(e) => setCustomRange(e.target.value === "custom")}
                >
                  {Array.from(new Set([1, 3, 7, 14, 30, 90, 365, days, ...(maxDays == null ? [] : [maxDays])]))
                    .filter((d) => maxDays == null || d <= maxDays)
                    .sort((a, b) => a - b)
                    .map((d) => (
                      <option value={d} key={d}>
                        近 {d} 天
                      </option>
                    ))}
                  <option value="custom">自选时段</option>
                </select>
              </label>}
              <label>
                {canSample ? "目标帖子数" : "采集条数"}
                <input
                  key={cap + ":" + defaultPosts}
                  name="limit"
                  type="number"
                  required
                  min={1}
                  max={cap}
                  value={posts || ""}
                  onChange={e => setPosts(Number(e.target.value))}
                />
              </label>
              {posts > cap && <p role="alert">当前方案上限为 {cap.toLocaleString()}，请调整数量后核价。</p>}
              {customRange && (
                <>
                  <label className="cl-full">
                    开始时间
                    <input name="from" type="datetime-local" required />
                  </label>
                  <label className="cl-full">
                    结束时间
                    <input name="to" type="datetime-local" required />
                  </label>
                </>
              )}
              {maxComments > 0 &&
                (source
                  ? source.primaryProvider === "kaix"
                  : site === "reddit") && (
                  <label className="cl-check">
                    <input
                      type="checkbox"
                      checked={comments}
                      onChange={(e) => setComments(e.target.checked)}
                    />
                    {canSample ? "精选评论" : "同时采集评论"}
                  </label>
                )}
              {comments && canSample && (
                <>
                  <label>
                    抽样帖子上限
                    <input name="threads" type="number" min={1} max={threadCap}
                      required value={Math.min(threads, threadCap) || ""} onChange={e => setThreads(Number(e.target.value))} />
                  </label>
                </>
              )}
              {comments && (
                <label>
                  每帖评论上限
                  <input
                    name="comments"
                    type="number"
                    min={1}
                    max={maxComments}
                    required
                    key={String(large)}
                    value={depth || ""} onChange={e => setDepth(Number(e.target.value))}
                  />
                </label>
              )}
              {comments && canSample && <p className="cl-full cl-hint">
                评论独立于帖子上限。优先选讨论多、得分高和近期发布的帖子，每 {KAIX_COMMENT_BATCH_SIZE} 帖一组。
              </p>}
              {canSample && (
                <div className="cl-full cl-actions flex-wrap">
                  <Button type="button" size="sm" onClick={() => {
                    setPosts(cap);
                    preview.reset(); collect.reset();
                  }}>填入 {cap.toLocaleString()} 帖</Button>
                  {fit && fit.posts > 0 && (fit.posts < posts || comments && fit.threads < Math.min(threads,threadCap)) &&
                    <Button type="button" size="sm" onClick={() => {
                      setPosts(fit.posts); setThreads(fit.threads || 1); setComments(fit.threads > 0);
                      preview.reset(); collect.reset();
                    }}>按余额调整：{fit.posts} 帖 · {fit.threads ? `抽 ${fit.threads} 帖` : "仅帖子"} · {fit.resources} 单位</Button>}
                </div>
              )}
              {(canFilter || comments) && (
                <details className="cl-full cl-more">
                  <summary>互动筛选</summary>
                  {canFilter && (
                    <>
                      <label>
                        至少点赞
                        <input
                          type="number"
                          name="minLikes"
                          min={0}
                          max={1000000}
                        />
                      </label>
                      <label>
                        至少评论
                        <input
                          type="number"
                          name="minComments"
                          min={0}
                          max={100000}
                        />
                      </label>
                    </>
                  )}
                  {comments && (
                    <label>
                      评论最低得分
                      <input
                        type="number"
                        name="minCommentScore"
                        min={0}
                        max={1000000}
                      />
                    </label>
                  )}
                </details>
              )}
            </fieldset>
            {!plan && (
              <div className="cl-actions">
                <Button
                  type="submit"
                  variant="primary"
                  value={quick ? "start" : "preview"}
                  disabled={busy}
                  className="cl-action"
                >
                  {preview.isPending
                    ? "处理中…"
                    : addingFeed
                      ? "订阅并采集"
                      : quick
                        ? "开始采集"
                        : "查看费用"}
                  <ArrowRight size={16} />
                </Button>
                {quick && !addingFeed && (
                  <Button
                    type="submit"
                    value="preview"
                    variant="ghost"
                    disabled={busy}
                  >
                    先预览
                  </Button>
                )}
              </div>
            )}
          </form>
          {preview.error && <Trouble error={preview.error} />}
          {collect.isPending ? (
            <p role="status">正在提交…</p>
          ) : (
            result &&
            plan && (
              <div className="cl-estimate" aria-live="polite">
                {result.matchedSource && !source && (
                  <h3>{result.matchedSource.label}</h3>
                )}
                {result.blockers.some(b => b.includes("unresolved paid request")) &&
                  <Link className="cl-link" to={path("jobs")}>查看待对账任务 →</Link>}
                {result.coverage.timeWindowFilterMode === "post_filter" &&
                canExplore(plan) ? (
                  <p>按发布时间筛选来源返回的内容。</p>
                ) : result.coverage.warnings?.length &&
                  result.coverage.sliceCount ? (
                  <p>
                    预计覆盖 {result.coverage.coveredSliceCount} /{" "}
                    {result.coverage.sliceCount} 个时间段。
                  </p>
                ) : null}
                {[...new Set(result.blockers.map(message))].map((w) => (
                  <p role="alert" key={w}>
                    {w}
                  </p>
                ))}
                {canExplore(plan) && (result.purchase?.approval || result.requiresPreparation) && (
                  <p>
                    本次授权一个私有批次，最多发起 {result.estimate.requests} 次付费请求。费用按供应商账单结算。
                  </p>
                )}
                {collect.error instanceof QuoteChanged || collect.error instanceof ApiError && collect.error.status === 409
                  ? <Button onClick={() => reprice(plan.body)}>条件已变化 · 重新报价</Button>
                  : <QuoteActions plan={plan} busy={busy || collect.isSuccess} failed={collect.isError}
                      reprice={reprice} confirm={() => collect.mutate(plan)} />}
                {collect.error && <Trouble error={collect.error} />}
                {!fixed && sourceId && result.coverage.existingItemCount > 0 && (
                  <Button
                    className="cl-action"
                    onClick={() => setAnalysis(true)}
                  >
                    分析已收录的{" "}
                    {result.coverage.existingItemCount.toLocaleString()} 条
                  </Button>
                )}
              </div>
            )
          )}
        </>
      )}
      {!fixed && sourceId && (
        <Link className="cl-link" to={path("batches", { sourceId })}>
          历史批次
          <ArrowRight size={15} />
        </Link>
      )}
      {windows && sourceId && (
        <ReportComposer
          windows={windows}
          scope={{
            universe: "authorized",
            timeBasis: "published_at_or_first_seen",
            filters: {},
            sourceIds: [sourceId],
            window: windows[0]!,
          }}
          sourceLabel={result?.matchedSource?.label}
          onClose={() => setAnalysis(false)}
        />
      )}
      {source && <div className="cl-supply"><h3>来源覆盖与调度</h3>
      <Coverage source={source} />
      {source?.automation && (
        <p>
          {scheduleLabel[source.automation.status]}
          {source.automation.status === "scheduled" && source.nextDueAt
            ? " · 下次 " + dateLabel(source.nextDueAt)
            : source.automation.status === "manual_only"
              ? " · 此渠道未开启周期采集"
              : ""}
          <br />
          定时成功：
          {source.automation.lastSuccessAt
            ? dateLabel(source.automation.lastSuccessAt)
            : "暂无"}
          {" · "}上次定时采到内容：
          {source.automation.lastNonemptyAt
            ? dateLabel(source.automation.lastNonemptyAt)
            : "暂无"}
        </p>
      )}
      </div>}
    </section>
  );
}

function useAllowance() {
  const { authGeneration } = useAuthSession();
  return useQuery({
    queryKey: ["collection", authGeneration, "allowance"],
    queryFn: async ({ signal }) =>
      (
        await apiRequest<Allowance>("/quotas/summary", {
          authGeneration,
          signal,
          query: { mine: true },
        })
      ).data,
  });
}

function Sources({ onJob }: { onJob: (id: string) => void }) {
  const { authGeneration } = useAuthSession();
  const { state } = useLocation();
  const [term, setTerm] = useState<string>(state?.term ?? "");
  const [filter, setFilter] = useState<string>(state?.platform ?? "");
  const [monitorOnly, setMonitorOnly] = useState(Boolean(state?.sourceIds));
  const [gapFixed, setGapFixed] = useState<{ from: string; to: string; comments: boolean; target: "community" | "search" } | undefined>();
  const [selected, select] = useState<string | undefined>(
    state?.sourceIds?.length === 1 ? state.sourceIds[0] :
      state?.term && state?.platform !== "web" ? "new" : undefined,
  );
  const allowance = useAllowance();
  const subscriptions = useQuery(
    rssSubscriptionsQueryOptions(authGeneration, true),
  );
  const subscribed = new Map(
    subscriptions.data?.items.map((item) => [item.sourceId, item.label]),
  );
  const [issuesOnly, setIssuesOnly] = useState(false);
  const [showMatrix, setShowMatrix] = useState(false);
  const sources = useQuery({
    queryKey: ["collection", authGeneration, "sources"],
    refetchInterval: 60_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<{ sources: CollectionSource[] }>(
        "/sources",
        { query: { state: "active" }, authGeneration, signal },
      );
      return res.data.sources
        .filter((s) => s.deliveryMode === "pull" && ["feed", "newsnow", "kaix", "red_crawler", "twitterapis", "scrapebadger"].includes(s.primaryProvider))
        .sort(
          (a, b) =>
            Number(!!a.automaticCollectionBlocked) -
              Number(!!b.automaticCollectionBlocked) ||
            (b.lastSuccessAt ?? "").localeCompare(a.lastSuccessAt ?? ""),
        );
    },
  });
  if (sources.isError) return <Trouble error={sources.error} />;
  if (allowance.isError) return <Trouble error={allowance.error} />;
  if (!sources.data || !allowance.data)
    return <p role="status">正在读取来源…</p>;
  const matching = sources.data.filter(
    (s) =>
      (!monitorOnly || state.sourceIds.includes(s.id)) &&
      (filter === "subscribed"
        ? subscribed.has(s.id)
        : !filter || s.platform === filter) &&
      [
        subscribed.get(s.id),
        s.label,
        address(s),
        platform[s.platform],
        s.sourceGroup,
        ...s.tags,
      ]
        .join(" ")
        .toLowerCase()
        .includes(term.trim().toLowerCase()),
  );
  if (monitorOnly && state.sourceIds.length === 1 && !matching.length && !term && !filter)
    return <p role="status">此来源已停用或不可访问。<Link className="underline" to="/monitors">返回监测</Link></p>;
  const issues = matching.filter(scheduleIssue);
  const available = issuesOnly ? issues : matching;
  const initialSite =
    /^https:\/\//i.test(term.trim()) || filter === "subscribed"
      ? "web"
      : (filter as keyof typeof targetTypes) ||
        parseBackfillTarget(term)?.platform ||
        "reddit";
  const current =
    selected === "new"
      ? undefined
      : (available.find((s) => s.id === selected) ?? available[0]);
  return (
    <>
      <CollectionQuotaStrip allowance={allowance.data} />
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] px-4 py-3 text-[12.5px] shadow-[var(--shadow-xs)]">
        <div className="flex flex-wrap items-center gap-2">
          <strong className="text-[13.5px] text-[var(--color-ink)]">快速开始采集或补采</strong>
          <span className="text-[var(--color-ink-muted)]">在左侧选择已有来源补齐缺口，或点击右侧「新目标」立即添加社区 / 关键词 / RSS。</span>
          {gapFixed?.from ? (
            <span className="rounded-full bg-[var(--color-accent-soft)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--color-primary)]">
              已定位补采日期：{gapFixed.from.slice(0, 10)} UTC
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="primary" onClick={() => { setGapFixed(undefined); select("new"); }}>
            <Plus size={14} /> 新建采集目标
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setShowMatrix((v) => !v)}>
            {showMatrix ? "收起 30 天覆盖矩阵" : "查看 30 天缺口矩阵（点选补采）"}
          </Button>
        </div>
      </div>
      {showMatrix && (
        <div className="mb-3">
          <CollectionOverviewGantt
            sources={available}
            onSelectSource={(sid) => {
              setGapFixed(undefined);
              select(sid);
            }}
            onSelectGap={({ sourceId, day }) => {
              const targetSrc = sources.data.find((x) => x.id === sourceId);
              select(sourceId);
              setGapFixed({
                from: `${day}T00:00:00.000Z`,
                to: new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000).toISOString(),
                comments: false,
                target: targetSrc?.target.type === "community" ? "community" : "search",
              });
              setShowMatrix(false);
            }}
          />
        </div>
      )}
      <div className="cl-grid" data-detail={!!selected}>
      <section className="cl-directory">
        <div className="cl-tools">
          <label>
            <Search size={17} />
            <input
              type="search"
              value={term}
              onChange={(e) => {
                select(undefined);
                setTerm(e.target.value);
              }}
              aria-label="搜索来源"
              placeholder="搜索来源、关键词或订阅地址"
            />
          </label>
          <Button variant="primary" onClick={() => select("new")}>
            <Plus size={16} />
            新目标
          </Button>
        </div>
        {monitorOnly && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              select(undefined);
              setMonitorOnly(false);
            }}
          >
            监测来源 · 显示全部来源
          </Button>
        )}
        <div className="cl-filters">
          {[
            "",
            ...Object.keys(targetTypes),
            ...(subscribed.size ? ["subscribed"] : []),
          ].map((key) => (
            <button
              key={key}
              aria-pressed={key === filter}
              onClick={() => {
                select(undefined);
                if (filter !== key) setTerm("");
                setFilter(key);
              }}
            >
              {key === "subscribed" ? "已订阅" : (platform[key] ?? "全部")}
            </button>
          ))}
          {(issues.length > 0 || issuesOnly) && (
            <button
              aria-pressed={issuesOnly}
              onClick={() => {
                select(undefined);
                setIssuesOnly(!issuesOnly);
              }}
            >
              调度异常 {issues.length}
            </button>
          )}
          <span>{available.length} 个来源</span>
        </div>
        <div className="cl-list">
          {available.map((s) => (
            <button
              key={s.id}
              aria-pressed={s.id === current?.id}
              onClick={(e) => {
                select(s.id);
                e.currentTarget.closest(".cl-page")?.scrollTo(0, 0);
              }}
            >
              <span>
                <b>{subscribed.get(s.id) ?? s.label}</b>
                <small>
                  {platform[s.platform]} · {address(s)} · {s.primaryProvider}
                </small>
              </span>
              <small>
                {s.automaticCollectionBlocked
                  ? "待核对"
                  : s.automation
                    ? scheduleLabel[s.automation.status]
                    : s.lastSuccessAt
                      ? dateLabel(s.lastSuccessAt)
                      : "暂无收录"}
              </small>
              <ChevronRight size={16} />
            </button>
          ))}
          {issuesOnly && !available.length && <p>当前筛选下没有调度异常。</p>}
          {!issuesOnly && !available.length && term.trim() && (
            <Button variant="ghost" onClick={() => select("new")}>
              <Plus size={16} />
              {initialSite === "web" ? "添加 RSS 订阅" : "用这个目标采集"}
            </Button>
          )}
        </div>
      </section>
      <PlanForm
        key={(current?.id ?? initialSite + term) + (gapFixed?.from ?? "")}
        fixed={gapFixed}
        source={current}
        initialSite={initialSite}
        days={state?.days ?? 7}
        term={term.trim()}
        allowance={allowance.data}
        onBack={() => {
          setGapFixed(undefined);
          select(undefined);
        }}
        onJob={onJob}
      />
    </div>
    </>
  );
}

function Jobs({ id, researchId }: { id?: string; researchId?: string }) {
  const { authGeneration } = useAuthSession();
  const grouped = !id && !researchId;
  const jobs = useInfiniteQuery({
    queryKey: ["collection", authGeneration, "jobs", id, researchId],
    initialPageParam: 0,
    getNextPageParam: nextHistoryPage,
    queryFn: ({ signal, pageParam }) => jobPage(authGeneration, signal, {
      jobId: id, researchId, mine: true, groupResearch: grouped,
    }, pageParam),
    refetchInterval: (q) => q.state.data?.pages.some((page) => page.jobs.some(isJobActive)) ? 3500 : false,
  });
  const rows = jobs.data?.pages.flatMap((page) => page.jobs) ?? [];
  return (
    <section>
      <div className="cl-row">
        <h2>{id ? "本次任务" : researchId ? `${rows[0]?.researchKeyword ?? "研究"} · 任务明细` : "最近任务"}</h2>
        {(id || researchId) && (
          <Link className="cl-link" to={path("jobs")}>
            全部任务
          </Link>
        )}
        <Button onClick={() => jobs.refetch()} disabled={jobs.isFetching}>
          <RefreshCw size={14} />
          刷新
        </Button>
      </div>
      {jobs.error && <Trouble error={jobs.error} />}
      <div aria-live="polite">
        {jobs.isPending ? (
          "正在查找任务…"
        ) : rows.length === 0 ? (
          <Link className="cl-link" to={path("find")}>
            选择来源，开始采集 <ArrowRight size={15} />
          </Link>
        ) : (
          rows.map((j) => grouped && j.researchId ? (
            <article key={j.researchId} className="cl-row cl-entry">
              <div className="cl-main">
                <b>{j.researchKeyword}</b>
                <small>最近 {dateLabel(j.createdAt)} · {j.researchPlatforms?.map((p) => platform[p]).join(" + ")}</small>
              </div>
              <div className="cl-main">
                <strong data-active={isJobActive(j)}>
                  {j.researchJobCount} 次采集 · {j.researchTotalItems?.toLocaleString()} 条去重内容
                </strong>
                <small>{j.researchActiveCount ? `${j.researchActiveCount} 次采集中` : `最近任务：${j.paused ? "已暂停" : j.phase === "unknown" ? "收费待核对" : titles[j.status] ?? j.status}`}</small>
              </div>
              <Link className="cl-link" to={`/explore?researchId=${j.researchId}`}>整组研究 ↗</Link>
              <Link className="cl-link" to={path("batches", { researchId: j.researchId })}>全部批次</Link>
              <Link className="cl-link" to={path("jobs", { researchId: j.researchId })}>任务与回执</Link>
            </article>
          ) : (
            <article key={j.id} className="cl-row cl-entry">
              <div className="cl-main">
                <b>{j.sourceLabel}</b>
                <small>
                  {dateLabel(j.createdAt)} · {platform[j.platform]}
                </small>
              </div>
              <div className="cl-main">
                <strong data-active={pending(j.status)}>
                  {j.paused ? "已暂停" : j.phase === "unknown"
                    ? "收费待核对"
                    : (titles[j.status] ?? j.status)}
                </strong>
                <small>
                  {j.requestCount} 次请求 · {j.pagesCommitted} 页
                  {j.rawScanned != null && ` · 扫描 ${j.rawScanned} 行`}
                  {windowYield(j) && " · 扣除窗外后占 " + windowYield(j)}
                </small>
              </div>
              <div className="cl-main">
                <b>
                  {j.acceptedPosts != null && j.acceptedComments != null
                    ? `收录 ${j.acceptedPosts} 帖 · ${j.acceptedComments} 条评论`
                    : `处理 ${j.recordsProcessed} 条`}
                </b>
                <small>
                  新增 {j.recordsInserted} · 更新 {j.recordsUpdated}
                  {j.unchanged != null && " · 未变化 " + j.unchanged}
                  {j.eligibleText != null && " · 有效文本 " + j.eligibleText}
                  {j.commentSample && (
                    <> · 有可读评论的帖子 {j.commentSample.covered}/{j.commentSample.requested}</>
                  )}
                </small>
              </div>
              {id && j.batchId && !pending(j.status) ? null : j.batchId &&
                !pending(j.status) ? (
                <Button
                  render={<Link to={path("batches", { jobId: j.id })} />}
                  variant="primary"
                >
                  查看批次
                  <ChevronRight size={14} />
                </Button>
              ) : (
                <span>{pending(j.status) ? "自动更新中" : "暂无批次"}</span>
              )}
              {id ? <Receipt job={j}/> : <Link className="cl-link" to={path("jobs",{jobId:j.id})}>
                查看回执{j.costPerInsertedEligibleText && " · 每条新增有效文本 " + j.costPerInsertedEligibleText.amount + " " + j.costPerInsertedEligibleText.unit}
              </Link>}
              {j.error && <p role="alert">{message(j.error)}</p>}
              {j.charges?.map(c => <small key={c.unit}>
                {c.settled != null && "已结算 " + c.settled + " " + c.unit}
                {c.pending > 0 && " · " + c.pending + " 笔待结算"}
              </small>)}
              {j.stopReason &&
                reasons[j.stopReason] && (
                  <p className="cl-hint">{reasons[j.stopReason]}</p>
                )}
            </article>
          ))
        )}
      </div>
      {jobs.hasNextPage && (
        <Button disabled={jobs.isFetching} onClick={() => void jobs.fetchNextPage()}>加载更多任务</Button>
      )}
      {id && rows[0]?.batchId && !pending(rows[0].status) && (
        <Batches jobId={id} />
      )}
    </section>
  );
}

function EditBatch({ batch, close }: { batch: Batch; close: () => void }) {
  const { authGeneration } = useAuthSession();
  const client = useQueryClient();
  const [visibility, setVisibility] = useState(batch.visibility);
  const save = useMutation({
    retry: false,
    mutationFn: async (label: string) => {
      await apiRequest("/me/batches/" + batch.id, {
        authGeneration,
        method: "PATCH",
        body: { label, visibility },
      });
    },
    onSuccess: async () => {
      await client.invalidateQueries({
        queryKey: ["collection", authGeneration, "batches"],
      });
      close();
    },
  });
  return (
    <Drawer
      open
      title="编辑批次"
      onOpenChange={(v) => {
        if (!v && !save.isPending) close();
      }}
    >
      <form
        className="cl-edit"
        onSubmit={(e) => {
          e.preventDefault();
          if (!save.isPending)
            save.mutate(
              String(new FormData(e.currentTarget).get("name")).trim(),
            );
        }}
      >
        <label>
          批次名称
          <input
            name="name"
            required
            pattern=".*\S.*"
            maxLength={140}
            defaultValue={batchTitle(batch).slice(0, 140)}
          />
        </label>
        <label>
          可见范围
          <select
            value={visibility}
            onChange={(e) =>
              setVisibility(e.target.value as Batch["visibility"])
            }
          >
            <option value="private">私有</option>
            <option value="shared">共享给其他用户</option>
          </select>
        </label>
        {visibility === "shared" && batch.visibility === "private" && (
          <p>保存后，其他用户可查看并分析这批内容。</p>
        )}
        {save.error && <Trouble error={save.error} />}
        <Button type="submit" variant="primary" disabled={save.isPending}>
          {save.isPending ? "保存中…" : "保存"}
        </Button>
      </form>
    </Drawer>
  );
}

function Batches({ jobId, sourceId, researchId }: { jobId?: string; sourceId?: string; researchId?: string }) {
  const { authGeneration } = useAuthSession();
  const [ids, setIds] = useState<string[]>([]);
  const [term, setTerm] = useState("");
  const [showEmpty, setShowEmpty] = useState(false);
  const [mine, setMine] = useState(!jobId && !sourceId);
  const [editing, setEditing] = useState<Batch>();
  const [analysis, setAnalysis] = useState<ReturnType<typeof batchAnalysis>>();
  const batches = useInfiniteQuery({
    queryKey: ["collection", authGeneration, "batches", jobId, sourceId, researchId, mine],
    initialPageParam: 0,
    getNextPageParam: nextHistoryPage,
    queryFn: ({ signal, pageParam }) => batchPage(authGeneration, signal, {
      jobId, sourceId, researchId, mine,
    }, pageParam),
    refetchInterval: (q) => q.state.data?.pages.some((page) =>
      page.batches.some((b) => b.jobStatus && pending(b.jobStatus))) ? 5000 : false,
  });
  const rows = batches.data?.pages.flatMap((page) => page.batches) ?? [];
  const chosen = rows.filter((b) => ids.includes(b.id));
  const visible = rows.filter(
    (b) =>
      (jobId ||
        sourceId ||
        showEmpty ||
        b.itemCount > 0 ||
        (b.jobStatus && pending(b.jobStatus))) &&
      [b.label, b.sourceLabel, b.researchKeyword, platform[b.platform]]
        .join(" ")
        .toLowerCase()
        .includes(term.toLowerCase().trim()),
  );
  function renderBatch(b: Batch) {
    const ready =
      b.itemCount > 0 && !(b.jobStatus && pending(b.jobStatus));
    return (
      <article key={b.id} className="cl-row cl-entry">
        <label className="cl-check cl-main">
          {!jobId && ready && (
            <input
              type="checkbox"
              checked={ids.includes(b.id)}
              disabled={ids.length >= 100 && !ids.includes(b.id)}
              onChange={(e) =>
                setIds(
                  e.target.checked
                    ? [...ids, b.id]
                    : ids.filter((id) => id !== b.id),
                )
              }
            />
          )}
          <span>
            <b>{batchTitle(b)}</b>
            <small>
              {batchTitle(b) !== b.sourceLabel && b.sourceLabel + " · "}
              {dateLabel(b.createdAt)} · {platform[b.platform]} ·{" "}
              {b.visibility === "shared" ? "共享" : "私有"}
            </small>
          </span>
        </label>
        {b.canManage && (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={"编辑批次：" + batchTitle(b)}
            onClick={() => setEditing(b)}
          >
            <Pencil size={15} />
          </Button>
        )}
        <b>
          {b.itemCount.toLocaleString()} 条
          {b.jobStatus &&
            b.jobStatus !== "succeeded" &&
            ` · ${titles[b.jobStatus] ?? b.jobStatus}`}
        </b>
        {ready && (
          <div className="cl-actions">
            {b.jobStatus === "succeeded" && (
              <Button
                variant="ghost"
                onClick={() => setAnalysis(batchAnalysis([b], true))}
              >
                连同已有内容分析
              </Button>
            )}
            <Link
              to={batchExploreLink([b])}
              className="cl-link mr-2 text-xs"
            >
              研究台深挖 ↗
            </Link>
            <Button
              variant="primary"
              onClick={() => setAnalysis(batchAnalysis([b], false))}
            >
              分析本批
              <ArrowRight size={15} />
            </Button>
          </div>
        )}
      </article>
    );
  }
  return (
    <section>
      <div className="cl-row">
        {jobId || sourceId || researchId ? (
          <h2>{jobId ? "本次结果" : researchId ? `${rows[0]?.researchKeyword ?? "研究"} · 采集批次` : "历史批次"}</h2>
        ) : (
          <div className="cl-filters" aria-label="批次范围">
            {[true, false].map((own) => (
              <button
                key={String(own)}
                aria-pressed={own === mine}
                onClick={() => {
                  if (own !== mine) {
                    setIds([]);
                    setMine(own);
                  }
                }}
              >
                {own ? "我的批次" : "全部可见"}
              </button>
            ))}
          </div>
        )}
        {researchId && <Link className="cl-link" to={`/explore?researchId=${researchId}`}>整组研究 ↗</Link>}
        {(jobId || sourceId || researchId) && (
          <Link className="cl-link" to={path("batches")}>
            全部批次
          </Link>
        )}
        {chosen.length > 1 && (
          <div className="flex items-center gap-2">
            <Link
              to={batchExploreLink(chosen)}
              className="cl-link"
            >
              在研究工作台联立分析 {chosen.length} 批 ↗
            </Link>
            <Button
              variant="primary"
              onClick={() => setAnalysis(batchAnalysis(chosen, false))}
            >
              自定义报告 ({chosen.length} 批)
            </Button>
          </div>
        )}
      </div>
      {!jobId && !sourceId && (
        <div className="cl-batch-search">
          <div className="cl-tools">
            <label>
              <Search size={17} />
              <input
                type="search"
                aria-label="搜索最近批次"
                placeholder="搜索批次、来源或平台"
                value={term}
                onChange={(e) => setTerm(e.target.value)}
              />
            </label>
          </div>
          <label className="cl-check">
            <input
              type="checkbox"
              checked={showEmpty}
              onChange={(e) => setShowEmpty(e.target.checked)}
            />
            显示空批次
          </label>
        </div>
      )}
      {ids.length >= 100 && <p role="status">手选批次最多 100 个，研究同一关键词的全部批次请使用“整组研究”。</p>}
      {editing && (
        <EditBatch batch={editing} close={() => setEditing(undefined)} />
      )}
      {batches.error && <Trouble error={batches.error} />}
      {batches.isPending ? (
        "正在查找批次…"
      ) : visible.length === 0 ? (
        <p className="cl-hint">
          {term ? "找不到匹配的批次，请更换关键词。" : "这里还没有可用批次。"}
          <Link className="cl-link" to={path("find")}>
            查找来源
          </Link>
        </p>
      ) : (
        (researchId || jobId || sourceId ? visible.map((b) => [b]) : groupResearch(visible)).map((group) => {
          const b = group[0]!;
          if (!researchId && !jobId && !sourceId && b.researchId) {
            return (
              <div key={b.researchId} className="cl-entry">
                <div className="cl-row">
                  <div className="cl-main">
                    <b>{b.researchKeyword}</b>
                    <small>最近批次 {dateLabel(b.createdAt)}</small>
                  </div>
                  <Link className="cl-link" to={`/explore?researchId=${b.researchId}`}>整组研究 ↗</Link>
                  <Link className="cl-link" to={path("batches", { researchId: b.researchId })}>查看全部批次</Link>
                </div>
                <details>
                  <summary>展开当前列表中的 {group.length} 个批次</summary>
                  {group.map(renderBatch)}
                </details>
              </div>
            );
          }
          return group.map(renderBatch);
        })
      )}
      {batches.hasNextPage && (
        <Button disabled={batches.isFetching} onClick={() => void batches.fetchNextPage()}>加载更多批次</Button>
      )}
      {analysis && (
        <ReportComposer
          {...analysis}
          scope={{ ...analysis.scope, window: analysis.windows[0]! }}
          initialModules={["trends", "facets", "evidence"]}
          onClose={() => setAnalysis(undefined)}
        />
      )}
    </section>
  );
}

export default function CollectionPage() {
  const [params, setParams] = useSearchParams();
  const { key } = useLocation();
  const {
    authGeneration,
    isAuthenticated,
    status,
    errorMessage,
    openAuthPrompt,
  } = useAuthSession();
  const tab = params.get("tab") ?? "find",
    jobId = params.get("jobId") ?? undefined,
    researchId = params.get("researchId") ?? undefined,
    sourceId = params.get("sourceId") ?? undefined;
  return (
    <div className="cl-page" key={authGeneration + key}>
      <div className="cl-wrap">
        <header>
          <h1>数据采集</h1>
          <Link to="/explore?platform=both" className="cl-link">
            双平台关键词研究
            <ArrowRight size={15} />
          </Link>
        </header>
        <nav aria-label="采集流程">
          {(Object.keys(tabs) as (keyof typeof tabs)[]).map((key) => (
            <Link
              key={key}
              to={path(key)}
              aria-current={key === tab ? "page" : undefined}
            >
              {tabs[key]}
            </Link>
          ))}
        </nav>
        {status === "loading" ? (
          <div className="mt-4 space-y-3">
            <SkeletonBlock className="h-24" />
            <SkeletonBlock className="h-56" />
          </div>
        ) : status === "error" ? (
          <div className="surface-card mt-4 p-5 text-[13px] text-[var(--color-danger)]" role="alert">{errorMessage}</div>
        ) : !isAuthenticated ? (
          <WorkspaceAuthGate
            badge="数据采集工作区"
            title="采集你的专属来源，一键生成研究底库"
            description="登录后即可配置 Reddit / X 批量收录任务、点击 30 天热力缺口精准补采，并实时追踪每个批次的进度。"
            ctaLabel="登录 / 邮箱注册"
            onSignIn={() => openAuthPrompt("登录进入数据采集工作区")}
            features={[
              { icon: Database, title: "多平台来源配置", desc: "支持社区、关键词与账号维度按需或定时采集" },
              { icon: CalendarCheck2, title: "缺口一键定向补采", desc: "直观识别历史覆盖断档，点击日期格即可补齐样本" },
              { icon: Layers, title: "批次归档直通分析", desc: "采集完成即可直接送入研究工作台出图与痛点归因" },
            ]}
          />
        ) : tab === "jobs" ? (
          <Jobs id={jobId} researchId={researchId} />
        ) : tab === "batches" ? (
          <Batches jobId={jobId} sourceId={sourceId} researchId={researchId} />
        ) : (
          <Sources
            onJob={(jobId) =>
              setParams({ view: "collect", tab: "jobs", jobId })
            }
          />
        )}
      </div>
    </div>
  );
}
