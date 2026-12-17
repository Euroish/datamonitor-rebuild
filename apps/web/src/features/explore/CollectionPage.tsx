import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Pencil,
  ChevronRight,
  CircleAlert,
  Plus,
  RefreshCw,
  Search,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { parseBackfillTarget } from "@/features/monitors/parseMonitorPrompt";
import type { CollectionSource, SourceCoverage } from "@contracts/collection";
import { KAIX_COMMENT_BATCH_SIZE, KAIX_COMMENT_POST_CAP, KAIX_LARGE_SAMPLE } from "@contracts/collection-budget";
import { apiRequest, createIdempotencyKey } from "@/api/client";
import type {
  ResearchPlanPreviewRequest as Plan,
  ResearchPlanPreviewResponse,
  ResearchPlanCollectResponse,
} from "@/api/contracts";
import {
  previewResearchCollectionPlan,
  collectResearchPlan,
  rssSubscriptionsQueryOptions,
  subscribeRssSource,
} from "@/api/queries";
import { Drawer } from "@/ui/Drawer";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Button } from "@/ui/Button";
import { ReportComposer } from "./ReportComposer";
import {
  address,
  batchAnalysis,
  batchTitle,
  canStartFree,
  fitSample,
  analysisWindows,
  dateLabel,
  pending,
  platform,
  type Batch,
  type Job,
} from "./collectionModel";
import "./collection.css";

const tabs = { find: "找来源", jobs: "我的任务", batches: "批次库" };
const path = (tab: keyof typeof tabs, filter: Record<string, string> = {}) =>
  "/explore?" + new URLSearchParams({ view: "collect", tab, ...filter });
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
function message(value: string) {
  if (value.includes("account spend budget is exhausted"))
    return "渠道账户预算已用尽（含待结算预留）。请管理员核对账单和账户预算。";
  if (value.includes("System channel budget")) return "渠道预算已停用或为零，请管理员检查渠道配置。";
  if (value.includes("requires an approved tariff")) return "渠道缺少已核准费率或账户预算，请管理员配置后重新报价。";
  if (value.startsWith("Daily user collection resource"))
    return "今天的额度不够采这么多条，可以减少条数或分析已有内容。";
  if (value.startsWith("Daily user collection request"))
    return "今天的采集次数已用完。";
  if (value.includes("preview again"))
    return "来源或报价已经变化，请重新预览。";
  if (value.includes("requires an approved purchase batch"))
    return "渠道要求批次授权。请由所有者从已绑定的 Reddit 社区或搜索来源确认本次采购。";
  if (value.includes("unresolved paid request")) return "上次扣费正在核对。";
  if (value.startsWith("Target is not registered"))
    return "暂时找不到这个目标，试试其他账号或关键词。";
  if (value.startsWith("Web source returned HTTP"))
    return value.replace("Web source returned", "来源返回");
  if (value.includes("public HTTPS")) return "请粘贴公开的 HTTPS 订阅地址。";
  if (value.startsWith("Custom RSS subscription limit"))
    return "订阅已满，可在阅读页整理订阅。";
  if (
    /not enabled for|disabled|outside your allowed|credentials|missing credential|unavailable|paused or archived/i.test(
      value,
    )
  )
    return "这个来源暂时无法采集。";
  return value;
}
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
    maxLookbackDays: number;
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
    queryKey: ["collection", authGeneration, "coverage", source.id, days],
    queryFn: async ({ signal }) => (await apiRequest<SourceCoverage>("/sources/coverage", {
      query: { ids: source.id, days }, authGeneration, signal,
    })).data,
    refetchInterval: 60_000,
    retry: false,
  });
  if (isError) return <p>收录记录暂时不可用</p>;
  if (!data) return <p>正在读取收录记录…</p>;
  const job = data.scheduled[0];
  const totals = data.daily.reduce<[number, number, number]>((sum, d) =>
    [sum[0] + d.posts, sum[1] + d.comments, sum[2] + d.articles], [0, 0, 0]);
  return (
    <div>
      <div className="cl-filters">
        {["7", "30", "90"].map(n => (
          <button type="button" key={n} aria-pressed={days === n} onClick={() => setDays(n)}>{n} 天</button>
        ))}
      </div>
      <details>
        <summary className="cursor-pointer py-2">
          {data.daily.length} 天有收录 · {totals[0]} 帖 / {totals[1]} 评论 / {totals[2]} 文章
        </summary>
        <p>按本来源首次发现日统计可见内容（UTC，含今天）</p>
        <div className="max-h-48 overflow-y-auto">
          {Array.from({ length: Number(days) }, (_, i) => {
            const date = new Date(Date.parse(data.to) - i * 86400000).toISOString().slice(0, 10);
            const row = data.daily.find(d => d.day === date);
            return <p key={date} className="tabular-nums">{date} · {row
              ? row.posts + " 帖 / " + row.comments + " 评论 / " + row.articles + " 文章"
              : "无可见新增"}</p>;
          })}
        </div>
      </details>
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
    policy?.maxBatchLimit ?? 10000,
    isWeb
      ? Math.min(source?.fetchPolicy.maxItems ?? 100, 100)
      : source?.primaryProvider === "red_crawler"
        ? source.target.type === "post"
          ? 50
          : 100
        : 10000,
  );
  const large = canSample && allowance.bypassPlanLimits;
  const defaultPosts = large ? KAIX_LARGE_SAMPLE.posts : 100;
  const maxDays = policy?.maxLookbackDays ?? 365;
  const maxComments = policy?.maxCommentsPerPost ?? 500;
  const [posts, setPosts] = useState(Math.min(defaultPosts, cap, remaining || cap));
  const [threads, setThreads] = useState<number>(large ? KAIX_LARGE_SAMPLE.threads : 25);
  const [depth, setDepth] = useState(Math.min(large ? KAIX_LARGE_SAMPLE.perThread : 15, maxComments));
  const threadCap = Math.min(posts, KAIX_COMMENT_POST_CAP);
  const fit = canSample && remaining !== null && posts > 0 && (!comments || threads > 0 && depth > 0)
    ? fitSample(targetType, remaining, posts, comments ? threads : 0, depth) : null;
  const preview = useMutation({
    retry: false,
    mutationFn: async ({ body, feedUrl }: { body: Plan; feedUrl?: string }) => {
      if (Date.parse(body.from) >= Date.parse(body.to))
        throw new Error("结束时间应晚于开始时间。");
      if ((Date.parse(body.to) - Date.parse(body.from)) / 86400000 > maxDays)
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
      const data = await previewResearchCollectionPlan(body, authGeneration);
      const {
        from,
        to,
        limit,
        includeComments,
        maxCommentPosts,
        maxCommentsPerPost,
        queryHints,
      } = body;
      const confirmed = data.matchedSource
        ? {
            sourceId: data.matchedSource.id,
            queryHints,
            from,
            to,
            limit,
            includeComments,
            maxCommentPosts,
            maxCommentsPerPost,
          }
        : body;
      return {
        data,
        body: confirmed,
        idempotencyKey: createIdempotencyKey("collect"),
      };
    },
  });
  const collect = useMutation({
    retry: false,
    mutationFn: async ({
      body,
      data,
      idempotencyKey,
    }: {
      body: Plan;
      data: ResearchPlanPreviewResponse;
      idempotencyKey: string;
    }) => {
      if (data.purchase?.approval) {
        const { sourceId, from, to, limit, queryHints, includeComments, maxCommentPosts, maxCommentsPerPost } = body;
        return (
          await apiRequest<ResearchPlanCollectResponse>(
            "/research/collection-plans/approve-once",
            {
              method: "POST",
              authGeneration,
              idempotencyKey,
              body: {
                sourceId,
                from,
                to,
                limit,
                queryHints,
                includeComments,
                maxCommentPosts,
                maxCommentsPerPost,
                maximumStarts: data.purchase.approval === "batch" ? data.estimate.requests : undefined,
                sourceRevision: data.purchase.sourceRevision,
                maximumUsd: data.purchase.maximum,
              },
            },
          )
        ).data;
      }
      return collectResearchPlan(body, idempotencyKey, authGeneration);
    },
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
      ...(Object.keys(queryHints).length ? { queryHints } : {}),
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
      limit: Number(form.get("limit")),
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
      {source && <Coverage source={source} />}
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
      {source?.automaticCollectionBlocked ? (
        <Link className="cl-link" to={path("jobs")}>
          上次扣费待核对 · 查看任务
        </Link>
      ) : (
        <>
          <form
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
                  defaultValue={Math.min(days, maxDays)}
                  onChange={(e) => setCustomRange(e.target.value === "custom")}
                >
                  {Array.from(new Set([1, 3, 7, 14, 30, 90, maxDays]))
                    .filter((d) => d <= maxDays)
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
                {canSample ? "帖子上限" : "采集条数"}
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
                    {canSample ? "帖子采集后，精选评论" : "同时采集评论"}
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
                    setPosts(cap); setThreads(KAIX_COMMENT_POST_CAP); setDepth(maxComments);
                    preview.reset(); collect.reset();
                  }}>填入单批上限</Button>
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
                {result.estimate.commentSample && (
                  <p className="cl-hint">
                    先采最多 {plan.body.limit} 帖，再从其中最多 {result.estimate.commentSample.threads} 帖
                    各取前 {result.estimate.commentSample.perThread} 条评论。
                    最多收录 {(plan.body.limit + result.estimate.commentSample.threads * result.estimate.commentSample.perThread).toLocaleString()} 条内容。
                    评论最多占 {result.estimate.commentSample.requests} 次请求，已计入预估。
                  </p>
                )}
                {result.blockers.some(b => b.includes("unresolved paid request")) &&
                  <Link className="cl-link" to={path("jobs")}>查看待对账任务 →</Link>}
                <dl>
                    <div>
                      <dt>预计请求</dt>
                      <dd>{result.estimate.requests} 次</dd>
                    </div>
                    <div>
                      <dt>个人用量</dt>
                      <dd>
                        {result.estimate.personalResources.toLocaleString()}{" "}
                        单位
                      </dd>
                    </div>
                    {result.purchase && (
                      <div>
                        <dt>费用上限</dt>
                        <dd>
                          {result.purchase.maximum} {result.purchase.unit}
                        </dd>
                      </div>
                    )}
                  </dl>
                {result.coverage.timeWindowFilterMode === "post_filter" &&
                result.executable ? (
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
                {result.executable && result.purchase?.approval && (
                  <p>
                    本次授权一个私有批次，最多发起 {result.estimate.requests} 次付费请求。费用按供应商账单结算。
                  </p>
                )}
                {result.executable && (
                  <Button
                    variant="primary"
                    className="cl-action"
                    disabled={collect.isPending || collect.isSuccess}
                    onClick={() => collect.mutate(plan)}
                  >
                    <Check size={16} />
                    {collect.isError
                      ? "核对原提交"
                      : result.purchase
                        ? "确认付费 · 最高 " +
                          result.purchase.maximum +
                          " " +
                          result.purchase.unit
                        : "开始采集"}
                  </Button>
                )}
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

export function ScopeCollection({ target, term, range, comments, onJob, onClose }: {
  target: "community" | "search"; term: string; range: { from: string; to: string };
  comments: boolean; onJob: (id: string) => void; onClose: () => void;
}) {
  const allowance = useAllowance();
  return <Drawer open title="补采 Reddit 讨论" onOpenChange={open => { if (!open) onClose(); }}>
    <p className="text-sm">按下方目标与时段取数，提交的内容按当前分析条件筛选。报价后由你确认。</p>
    {allowance.isError ? <Trouble error={allowance.error}/> : !allowance.data ? <p role="status">正在读取额度…</p> :
      <PlanForm fixed={{ ...range, comments, target }} initialSite="reddit" term={term} days={7}
        allowance={allowance.data} onBack={onClose} onJob={onJob}/>}
  </Drawer>;
}

function Sources({ onJob }: { onJob: (id: string) => void }) {
  const { authGeneration } = useAuthSession();
  const { state } = useLocation();
  const [term, setTerm] = useState<string>(state?.term ?? "");
  const [filter, setFilter] = useState<string>(state?.platform ?? "");
  const [monitorOnly, setMonitorOnly] = useState(Boolean(state?.sourceIds));
  const [selected, select] = useState<string | undefined>(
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
              placeholder="搜索名称或粘贴订阅地址"
            />
          </label>
          <Button onClick={() => select("new")}>
            <Plus size={16} />
            添加目标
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
          {!issuesOnly && !available.length && (
            <Button variant="ghost" onClick={() => select("new")}>
              <Plus size={16} />
              {initialSite === "web" ? "添加 RSS 订阅" : "用这个目标采集"}
            </Button>
          )}
        </div>
      </section>
      <PlanForm
        key={current?.id ?? initialSite + term}
        source={current}
        initialSite={initialSite}
        days={state?.days ?? 7}
        term={term.trim()}
        allowance={allowance.data}
        onBack={() => select(undefined)}
        onJob={onJob}
      />
    </div>
  );
}

function Jobs({ id }: { id?: string }) {
  const { authGeneration } = useAuthSession();
  const jobs = useQuery({
    queryKey: ["collection", authGeneration, "jobs", id],
    queryFn: async ({ signal }) =>
      (
        await apiRequest<{ jobs: Job[] }>("/source-jobs/recent", {
          authGeneration,
          signal,
          query: { jobId: id, limit: 100, mine: true },
        })
      ).data.jobs,
    refetchInterval: (q) =>
      q.state.data?.some((j) => pending(j.status)) ? 3500 : false,
  });
  return (
    <section>
      <div className="cl-row">
        <h2>{id ? "本次任务" : "最近任务"}</h2>
        {id && (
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
        ) : jobs.data?.length === 0 ? (
          <Link className="cl-link" to={path("find")}>
            选择来源，开始采集 <ArrowRight size={15} />
          </Link>
        ) : (
          jobs.data?.map((j) => (
            <article key={j.id} className="cl-row cl-entry">
              <div className="cl-main">
                <b>{j.sourceLabel}</b>
                <small>
                  {dateLabel(j.createdAt)} · {platform[j.platform]}
                </small>
              </div>
              <div className="cl-main">
                <strong data-active={pending(j.status)}>
                  {j.phase === "unknown"
                    ? "收费待核对"
                    : (titles[j.status] ?? j.status)}
                </strong>
                <small>
                  {j.requestCount} 次请求 · {j.pagesCommitted} 页
                  {j.rawScanned != null && ` · 扫描 ${j.rawScanned} 条`}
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
      {id && jobs.data?.[0]?.batchId && !pending(jobs.data[0].status) && (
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

function Batches({ jobId, sourceId }: { jobId?: string; sourceId?: string }) {
  const { authGeneration } = useAuthSession();
  const [ids, setIds] = useState<string[]>([]);
  const [term, setTerm] = useState("");
  const [showEmpty, setShowEmpty] = useState(false);
  const [mine, setMine] = useState(!jobId && !sourceId);
  const [editing, setEditing] = useState<Batch>();
  const [analysis, setAnalysis] = useState<ReturnType<typeof batchAnalysis>>();
  const batches = useQuery({
    queryKey: ["collection", authGeneration, "batches", jobId, sourceId, mine],
    queryFn: async ({ signal }) =>
      (
        await apiRequest<{ batches: Batch[] }>("/batches", {
          authGeneration,
          signal,
          query: { jobId, sourceId, mine, limit: 100 },
        })
      ).data.batches,
    refetchInterval: (q) =>
      q.state.data?.some((b) => b.jobStatus && pending(b.jobStatus))
        ? 5000
        : false,
  });
  const chosen = batches.data?.filter((b) => ids.includes(b.id)) ?? [];
  const visible = batches.data?.filter(
    (b) =>
      (jobId ||
        sourceId ||
        showEmpty ||
        b.itemCount > 0 ||
        (b.jobStatus && pending(b.jobStatus))) &&
      [b.label, b.sourceLabel, platform[b.platform]]
        .join(" ")
        .toLowerCase()
        .includes(term.toLowerCase().trim()),
  );
  return (
    <section>
      <div className="cl-row">
        {jobId || sourceId ? (
          <h2>{jobId ? "本次结果" : "历史批次"}</h2>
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
        {(jobId || sourceId) && (
          <Link className="cl-link" to={path("batches")}>
            全部批次
          </Link>
        )}
        {chosen.length > 1 && (
          <Button
            variant="primary"
            onClick={() => setAnalysis(batchAnalysis(chosen, false))}
          >
            分析所选 {chosen.length} 批
          </Button>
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
      {editing && (
        <EditBatch batch={editing} close={() => setEditing(undefined)} />
      )}
      {batches.error && <Trouble error={batches.error} />}
      {batches.isPending ? (
        "正在查找批次…"
      ) : visible?.length === 0 ? (
        <p className="cl-hint">
          {term ? "找不到匹配的批次，请更换关键词。" : "这里还没有可用批次。"}
          <Link className="cl-link" to={path("find")}>
            查找来源
          </Link>
        </p>
      ) : (
        visible?.map((b) => {
          const ready =
            b.itemCount > 0 && !(b.jobStatus && pending(b.jobStatus));
          return (
            <article key={b.id} className="cl-row cl-entry">
              <label className="cl-check cl-main">
                {!jobId && ready && (
                  <input
                    type="checkbox"
                    checked={ids.includes(b.id)}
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
        })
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
    sourceId = params.get("sourceId") ?? undefined;
  return (
    <div className="cl-page" key={authGeneration + key}>
      <div className="cl-wrap">
        <header>
          <h1>数据采集</h1>
          <Link to="/explore" className="cl-link">
            探索已有内容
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
          <p>正在读取账户…</p>
        ) : status === "error" ? (
          <p role="alert">{errorMessage}</p>
        ) : !isAuthenticated ? (
          <section>
            <h2>采集你的来源，生成分析报告</h2>
            <Button
              className="mt-5"
              variant="primary"
              onClick={() => openAuthPrompt("登录采集工作区")}
            >
              登录 / 邮箱注册
            </Button>
          </section>
        ) : tab === "jobs" ? (
          <Jobs id={jobId} />
        ) : tab === "batches" ? (
          <Batches jobId={jobId} sourceId={sourceId} />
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
