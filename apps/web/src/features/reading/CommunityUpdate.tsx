import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { apiRequest, createIdempotencyKey } from "@/api/client";
import {
  previewResearchCollectionPlan,
  collectResearchPlan,
} from "@/api/queries";
import type { ResearchPlanCollectResponse } from "@/api/contracts";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Button } from "@/ui/Button";
import { pending, type Job } from "../explore/collectionModel";
import type { Range } from "./community";

type Refresh =
  | { state: "accepted"; jobId: string; nextDueAt: string | null }
  | { state: "no_native_source" };
export function useCommunityUpdate(
  name: string,
  range: Range,
  round: string,
  live: boolean,
) {
  const { authGeneration, isAuthenticated, user } = useAuthSession();
  const base = "/intelligence/communities/" + encodeURIComponent(name);
  const key = ["community-update", authGeneration, name, round, range];
  const native = useQuery({
    queryKey: key,
    enabled: isAuthenticated && live,
    staleTime: Infinity,
    retry: false,
    queryFn: async () =>
      (
        await apiRequest<Refresh>(base + "/refresh", {
          authGeneration,
          method: "POST",
          body: range,
          idempotencyKey: "native_" + user!.userId + "_" + round,
          signal: AbortSignal.timeout(15000),
        })
      ).data,
  });
  const paid = useMutation({
    retry: false,
    onSuccess: (result) => sessionStorage.setItem(jobKey, result.jobId),
    mutationFn: async (plan: NonNullable<typeof preview.data>) => {
      const { data, body, idempotencyKey } = plan;
      if (data.purchase?.approval === "once") {
        return (
          await apiRequest<ResearchPlanCollectResponse>(
            "/research/collection-plans/approve-once",
            {
              authGeneration,
              method: "POST",
              idempotencyKey,
              body: {
                ...body,
                sourceRevision: data.purchase.sourceRevision,
                maximumUsd: data.purchase.maximum,
              },
            },
          )
        ).data;
      }
      return collectResearchPlan(body, idempotencyKey, authGeneration);
    },
  });
  const preview = useQuery({
    queryKey: [...key, "quote"],
    retry: false,
    staleTime: Infinity,
    enabled:
      isAuthenticated && live && native.data?.state === "no_native_source",
    queryFn: async () => {
      const request = {
        ...range,
        limit: 100,
        platform: "reddit" as const,
        targetType: "community" as const,
        targetValue: name,
      };
      const data = await previewResearchCollectionPlan(request, authGeneration);
      const body = data.matchedSource
        ? { ...range, limit: request.limit, sourceId: data.matchedSource.id }
        : request;
      return { data, body, idempotencyKey: createIdempotencyKey("community") };
    },
  });
  const jobKey = "community-job:" + user?.userId + ":" + name + ":" + round;
  const jobId =
    paid.data?.jobId ??
    (native.data?.state === "accepted"
      ? native.data.jobId
      : (sessionStorage.getItem(jobKey) ?? undefined));
  const job = useQuery({
    queryKey: ["community-job", authGeneration, jobId],
    enabled: !!jobId,
    retry: false,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<{ jobs: Job[] }>("/source-jobs/recent", {
          query: { jobId, mine: true },
          authGeneration,
          signal,
        })
      ).data.jobs.find((j) => j.id === jobId) ?? null,
    refetchInterval: (q) =>
      q.state.data && pending(q.state.data.status) ? 3000 : false,
  });
  const follow = useMutation({
    mutationFn: async () =>
      (
        await apiRequest<{ monitorId: string; enabled: boolean }>(
          base + "/monitor",
          { method: "POST", authGeneration, body: { mode: "bind_existing" } },
        )
      ).data,
  });
  const done = job.data && !pending(job.data.status);
  const quote = preview.data?.data;
  const status = !live ? (
    "历史选区 · 仅读取库存"
  ) : native.isError ? (
    "实时来源请求失败，仍可阅读库存"
  ) : native.isPending ? (
    "正在检查实时来源…"
  ) : jobId ? (
    <>
      {job.isError || job.data === null
        ? "更新状态暂时不可用"
        : !done
          ? "正在更新，先显示原有样本"
          : job.data?.status === "succeeded"
            ? `本轮已更新 · 新增 ${job.data.recordsInserted} 条，修订 ${job.data.recordsUpdated} 条`
            : "本轮更新中止，保留已收录内容"}{" "}
      ·{" "}
      <Link
        className="underline"
        to={"/explore?view=collect&tab=jobs&jobId=" + jobId}
      >
        查看回执
      </Link>
    </>
  ) : preview.isError ? (
    "报价读取失败"
  ) : !quote ? (
    "正在检查可用渠道…"
  ) : !quote.executable ? (
    "实时更新受限 · " +
    quote.restrictions
      .map(
        (r) =>
          (
            ({
              quota_exhausted: "今日额度已用完",
              budget_unavailable: "需核准采购预算",
              charge_unresolved: "等待对账",
              target_unavailable: "暂无授权来源",
              network_disabled: "渠道已停用",
              source_access: "当前权限未开放此来源",
            }) as Record<string, string>
          )[r] ?? r,
      )
      .join("、")
  ) : quote.purchase ? (
    <>
      <span>
        本轮最多 100 帖 · {quote.purchase.unit} {quote.purchase.maximum}{" "}
        封顶{" "}
      </span>
      <Button
        size="sm"
        disabled={paid.isPending || paid.isError}
        onClick={() => paid.mutate(preview.data!)}
      >
        确认付费更新
      </Button>
    </>
  ) : (
    "暂无可自动更新的社区源"
  );
  const controls = (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span role="status">{status}</span>
      {paid.isError && (
        <Link to="/explore?view=collect&tab=jobs" className="underline">
          提交结果待查 · 核对任务
        </Link>
      )}
      {native.data?.state === "accepted" && native.data.nextDueAt && (
        <span>
          来源下次计划 {new Date(native.data.nextDueAt).toLocaleString()}
        </span>
      )}
      {follow.data ? (
        <Link className="underline" to={"/monitors?m=" + follow.data.monitorId}>
          {follow.data.enabled ? "查看跟踪" : "已保存 · 设置持续更新"}
        </Link>
      ) : (
        <Button
          size="sm"
          variant="secondary"
          disabled={follow.isPending}
          onClick={() => follow.mutate()}
        >
          关注社区
        </Button>
      )}
      {follow.isError && <span>保存失败，请检查可绑定的库存来源</span>}
    </div>
  );
  return {
    controls,
    version: done ? jobId : undefined,
    busy:
      paid.isPending || (!!jobId && !done && !job.isError && job.data !== null),
  };
}
