import { useState } from "react";
import { useCommunityShortcuts } from "./useCommunityDirectory";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { apiRequest, ApiError } from "@/api/client";
import type { ResearchPlanPreviewRequest as Plan } from "@/api/contracts";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Button } from "@/ui/Button";
import { pending, type Job } from "../explore/collectionModel";
import { Receipt } from "../explore/CollectionReceipt";
import {
  pricePlan,
  startExploration, canExplore, QuoteChanged,
  QuoteActions,
} from "../explore/CollectionQuote";
import { withinDay, type Range } from "./community";

function UpdateOffer({
  name,
  range,
  comments,
  onJob,
}: {
  name: string;
  range: Range;
  comments: boolean;
  onJob: (id: string) => void;
}) {
  const { authGeneration } = useAuthSession();
  const [goal, setGoal] = useState(10000);
  const [request, setRequest] = useState<Plan>({
    ...range,
    platform: "reddit",
    targetType: "community",
    targetValue: name,
    limit: 10000,
    queryHints:{sort:"new",timeRange:"all",replaceEngagementFilters:true},
    ...(comments
      ? { includeComments: true, maxCommentPosts: 25, maxCommentsPerPost: 15 }
      : {}),
  });
  const preview = useQuery({
    queryKey: ["community-offer", authGeneration, name, request],
    queryFn: () => pricePlan(request, authGeneration),
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const paid = useMutation({
    mutationFn: (plan: Awaited<ReturnType<typeof pricePlan>>) =>
      startExploration(plan, authGeneration),
    onSuccess: (result) => onJob(result.jobId),
    retry: false,
  });
  const plan = preview.data;
  function reprice(body: Plan) {
    paid.reset();
    if (body === plan?.body) void preview.refetch();
    else setRequest(body);
  }
  if (
    preview.isError || paid.error instanceof QuoteChanged ||
    (paid.error instanceof ApiError && paid.error.status === 409)
  )
    return (
      <Button
        onClick={() => {
          paid.reset();
          void preview.refetch();
        }}
      >
        报价不可用 · 重新报价
      </Button>
    );
  if (!plan || preview.isFetching)
    return <p role="status">正在核对渠道与费用，库存可继续阅读…</p>;
  const { data, body } = plan;
  return (
    <div className="space-y-2">
      <p>
        更新 r/{name} · {range.from.slice(0, 16).replace("T", " ")} 至{" "}
        {range.to.slice(0, 16).replace("T", " ")} UTC
        {data.matchedSource?.provider === "kaix" &&
          " · 按最新排序，采集后按时间去重筛选；渠道单次最多请求 10,000 帖，历史可能有缺口"}
      </p>
      {body.limit < goal && (
        <p>
          原目标 {goal} 帖 · 本批 {body.limit} 帖 · 剩余目标 {goal - body.limit}{" "}
          帖
        </p>
      )}
      {!canExplore(plan) && (
        <p>
          当前方案受限 · 继续阅读已有样本
          {data.restrictions.includes("charge_unresolved") && " · 等待费用对账"}
          {data.restrictions.includes("target_unavailable") &&
            " · 暂无可用来源"}
        </p>
      )}
      {!paid.isError && <div className="flex flex-wrap items-center gap-1">
        <span className="mr-2">本批请求</span>
        {[100, 1000, 10000].map(n => <Button key={n} size="sm"
          variant={body.limit === n ? "primary" : "ghost"}
          disabled={paid.isPending || body.limit === n}
          onClick={() => {
            setGoal(n);
            reprice({...body,limit:n,maxCommentPosts:body.maxCommentPosts ? Math.min(n,body.maxCommentPosts) : undefined});
          }}>{n.toLocaleString()} 帖</Button>)}
      </div>}
      <QuoteActions
        plan={plan}
        busy={paid.isPending || paid.isSuccess}
        failed={paid.isError}
        reprice={reprice}
        confirm={() => paid.mutate(plan)}
      />
      {paid.isError ? (
        <Link className="underline" to="/explore?view=collect&tab=jobs">
          提交结果待查 · 查看任务
        </Link>
      ) : (
        <details>
          <summary className="cursor-pointer">调整本批规模</summary>
          <form
            key={plan.idempotencyKey}
            className="flex flex-wrap items-center gap-2 py-2"
            onSubmit={(e) => {
              e.preventDefault();
              const values = new FormData(e.currentTarget);
              const target = Number(values.get("posts"));
              setGoal(target);
              const limit = Math.min(target, 10000);
              const threads = Math.min(limit, Number(values.get("threads")));
              reprice({
                ...body,
                limit,
                includeComments: threads > 0,
                maxCommentPosts: threads || undefined,
                maxCommentsPerPost: threads
                  ? Number(values.get("depth"))
                  : undefined,
              });
            }}
          >
            <label>
              帖子{" "}
              <input
                className="w-20 rounded border p-1"
                name="posts"
                type="number"
                required
                min={1}
                max={Number.MAX_SAFE_INTEGER}
                defaultValue={goal}
              />
            </label>
            <label>
              抽样串（0 仅取帖）{" "}
              <input
                className="w-16 rounded border p-1"
                name="threads"
                type="number"
                required
                min={0}
                max={1000}
                defaultValue={body.maxCommentPosts ?? 0}
              />
            </label>
            <label>
              每串回复{" "}
              <input
                className="w-16 rounded border p-1"
                name="depth"
                type="number"
                required
                min={1}
                max={500}
                defaultValue={body.maxCommentsPerPost ?? 15}
              />
            </label>
            <Button type="submit" disabled={paid.isPending}>
              重新报价
            </Button>
          </form>
        </details>
      )}
    </div>
  );
}

export function useCommunityUpdate(
  name: string,
  range: Range,
  day: string | undefined,
  comments: boolean,
) {
  const { authGeneration, user } = useAuthSession();
  const jobKey = [
    "community-job",
    user?.userId,
    name,
    range.from,
    range.to,
  ].join(":");
  const [jobId, setJobId] = useState(() => sessionStorage.getItem(jobKey));
  const job = useQuery({
    queryKey: ["collection", authGeneration, "jobs", jobId],
    enabled: !!jobId && !!user,
    retry: false,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<{ jobs: Job[] }>("/source-jobs/recent", {
          query: { jobId, mine: true },
          authGeneration,
          signal,
        })
      ).data.jobs,
    refetchInterval: (q) =>
      q.state.data?.some((j) => pending(j.status) && j.phase !== "unknown")
        ? 3500
        : false,
  });
  const { following } = useCommunityShortcuts();
  const client = useQueryClient();
  const follow = useMutation({
    onSuccess: () => client.invalidateQueries({queryKey:["intelligence", "monitors", authGeneration]}),
    mutationFn: async () =>
      (
        await apiRequest<{ monitorId: string; enabled: boolean }>(
          "/intelligence/communities/" + encodeURIComponent(name) + "/monitor",
          { method: "POST", authGeneration, body: { mode: "bind_existing" } },
        )
      ).data,
  });
  const binding = following.get(name) ?? follow.data;
  const j = job.data?.[0];
  const busy = !!j && pending(j.status) && !j.paused && j.phase !== "unknown";
  const controls = (
    <section className="space-y-3 text-sm" aria-label="更新社区">
      {jobId ? (
        <>
          {j ? (
            <>
              <p role="status">
                {j.paused
                  ? "已暂停"
                  : j.phase === "unknown"
                    ? "费用待核对"
                    : busy
                      ? "正在更新"
                      : j.status === "succeeded"
                        ? "本轮更新完成"
                        : "本轮更新中止，已保留收录内容"}
                {" · 新增 "}
                {j.recordsInserted} · 修订 {j.recordsUpdated} ·{" "}
                <a className="underline" href="#originals">
                  查看当前选区原文
                </a>
              </p>
              <Receipt job={j} />
            </>
          ) : job.isPending ? (
            "正在读取进度…"
          ) : (
            <Button onClick={() => void job.refetch()}>
              进度不可用 · 重读回执
            </Button>
          )}
          <Link
            className="underline"
            to={"/explore?view=collect&tab=jobs&jobId=" + jobId}
          >
            查看任务与批次
          </Link>
        </>
      ) : (
        <UpdateOffer
          key={day + ":" + comments}
          name={name}
          range={day ? withinDay(range, day) : range}
          comments={comments}
          onJob={(id) => {
            sessionStorage.setItem(jobKey, id);
            setJobId(id);
          }}
        />
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Link
          className="underline"
          to="/explore?view=collect"
          state={{ term: "r/" + name, platform: "reddit" }}
        >
          批量采集与评论抽样
        </Link>
      </div>
    </section>
  );
  return {
    controls,
    following: <div className="flex items-center gap-2 text-sm">
        {binding ? (
          <Link
            className="underline"
            to={"/monitors?m=" + binding.monitorId}
          >
            {binding.enabled ? "查看跟踪" : "已关注 · 设置跟踪"}
          </Link>
        ) : (
          <Button
            size="sm"
            disabled={follow.isPending}
            onClick={() => follow.mutate()}
          >
            关注社区
          </Button>
        )}
        {follow.isError && <span>保存失败，请检查可绑定的库存来源</span>}

    </div>,
    hasJob: !!jobId,
    busy,
    version:
      j && (j.pagesCommitted || !pending(j.status))
        ? [j.id, j.pagesCommitted, j.status].join(":")
        : undefined,
  };
}
