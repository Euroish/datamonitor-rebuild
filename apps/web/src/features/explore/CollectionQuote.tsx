import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type {
  ResearchPlanPreviewRequest as Plan,
  ResearchPlanCollectResponse,
} from "@/api/contracts";
import type { SourceCoverage } from "@contracts/collection";
import { apiRequest, createIdempotencyKey } from "@/api/client";
import {
  previewResearchCollectionPlan,
  collectResearchPlan,
} from "@/api/queries";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Button } from "@/ui/Button";
import { resizePlan } from "./collectionModel";

export async function pricePlan(request: Plan, authGeneration: number) {
  // A registered monitoring source can have a rolling "week" filter even on a year-long request.
  if (request.platform === "reddit" && request.targetType === "community") {
    request = { ...request, queryHints: { timeRange: "all", replaceEngagementFilters: true, ...request.queryHints } };
  }
  const data = await previewResearchCollectionPlan(request, authGeneration);
  const {
    from,
    to,
    limit,
    queryHints,
    includeComments,
    maxCommentPosts,
    maxCommentsPerPost,
  } = request;
  const body = data.matchedSource
    ? {
        sourceId: data.matchedSource.id,
        from,
        to,
        limit,
        queryHints,
        includeComments,
        maxCommentPosts,
        maxCommentsPerPost,
      }
    : request;
  return { body, data, idempotencyKey: createIdempotencyKey("collect") };
}
type Priced = Awaited<ReturnType<typeof pricePlan>>;

export class QuoteChanged extends Error {
  constructor() { super("来源、范围或价格已变化，请重新核价"); }
}

export function canExplore({data}: Priced) {
  return data.executable || !!(data.requiresPreparation && data.purchase && !data.blockers.length && !data.restrictions.length);
}

export async function startExploration(plan: Priced, authGeneration: number) {
  if (!plan.data.requiresPreparation) return confirmPlan(plan,authGeneration);
  if (!canExplore(plan)) throw new QuoteChanged();
  const { platform, targetType, targetValue, ...request } = plan.body;
  const {data:source} = await apiRequest<{sourceId:string;sourceRevision:number}>(
    "/research/collection-plans/prepare-source",
    {method:"POST",body:{platform,targetType,targetValue},authGeneration},
  );
  const priced = await pricePlan({...request,sourceId:source.sourceId},authGeneration);
  const {matchedSource, purchase, estimate, resolvedTarget, quoteId, executable} = priced.data;
  const expected = plan.data.resolvedTarget;
  if (!executable || !quoteId || matchedSource?.id !== source.sourceId || matchedSource.provider !== "kaix"
    || !expected || !resolvedTarget || resolvedTarget.platform !== expected.platform ||
    resolvedTarget.type !== expected.type || resolvedTarget.value !== expected.value ||
    !purchase?.approval || purchase.sourceRevision !== source.sourceRevision ||
    purchase.unit !== plan.data.purchase!.unit || !(Number(purchase.maximum) <= Number(plan.data.purchase!.maximum)) ||
    estimate.requests > plan.data.estimate.requests) throw new QuoteChanged();
  return confirmPlan({...priced,idempotencyKey:plan.idempotencyKey},authGeneration);
}

async function confirmPlan(
  { body, data, idempotencyKey }: Priced,
  authGeneration: number,
) {
  if (!data.executable) throw new Error("请先调整方案并重新报价");
  const purchase = data.purchase;
  if (!purchase?.approval)
    return collectResearchPlan(body, idempotencyKey, authGeneration);
  return (
    await apiRequest<ResearchPlanCollectResponse>(
      "/research/collection-plans/approve-once",
      {
        method: "POST",
        authGeneration,
        idempotencyKey,
        body: {
          ...body,
          quoteId: data.quoteId,
          sourceRevision: purchase.sourceRevision,
          maximumUsd: purchase.maximum,
          maximumStarts:
            purchase.approval === "batch" ? data.estimate.requests : undefined,
        },
      },
    )
  ).data;
}

const stages = {
  personal: "个人额度",
  channel: "渠道容量",
  account: "账户预算",
  source: "来源",
};
const actions = {
  use_stock: "先读库存",
  resize: "缩小本批规模",
  reconcile: "等待对账",
  wait: "等待额度恢复",
  contact_owner: "联系管理员核准预算",
};
const utc = (time: string) => time.slice(0, 16).replace("T", " ") + " UTC";

export function QuoteActions({
  plan,
  busy,
  failed,
  reprice,
  confirm,
}: {
  plan: Priced;
  busy: boolean;
  failed: boolean;
  reprice: (body: Plan) => void;
  confirm: () => void;
}) {
  const { body, data } = plan;
  const {
    purchase,
    limits,
    blockersByStage,
    alternatives,
    expiresAt,
    matchedSource,
  } = data;
  const { authGeneration } = useAuthSession();
  const id = matchedSource?.id;
  const coverage = useQuery({
    queryKey: ["collection", authGeneration, "coverage", id, "7"],
    enabled: !!id && matchedSource?.provider === "kaix" && !!purchase,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<SourceCoverage>("/sources/coverage", {
          query: { ids: id, days: "7" },
          signal,
          authGeneration,
        })
      ).data,
    retry: false,
  });
  const repeated = coverage.data?.progress.find(
    (p) => p.lane === "discovery" && p.repeatedSample,
  );
  const [, rerender] = useState(0);
  const expiry = expiresAt ? Date.parse(expiresAt) : Infinity;
  useEffect(() => {
    if (expiry === Infinity || expiry <= Date.now()) return;
    const timer = setTimeout(
      () => rerender((n) => n + 1),
      expiry - Date.now() + 1,
    );
    return () => clearTimeout(timer);
  }, [expiry]);
  const sample = data.estimate.commentSample;
  return (
    <div className="space-y-2 text-sm">
      {matchedSource?.provider === "kaix" && matchedSource.target.type === "community" && (
        <p>按上游列表取样，再按所选日期过滤。目标是单批最多请求的帖子数，实际返回可能更少。
          {plan.body.queryHints?.replaceEngagementFilters && "仅使用本次填写的互动筛选，留空即不限分数和评论数。"}
          {sample ? "评论只采抽中的讨论串。" : "当前仅取帖子，平台评论数与可读回复分开统计。"}</p>
      )}
      {repeated && (
        <p>
          连续两轮样本相同、零新增，建议先读库存。 最近新增{" "}
          {repeated.lastInsertedAt ? utc(repeated.lastInsertedAt) : "暂无记录"}
          {repeated.nextCheckAt &&
            " · 建议下次检查 " + utc(repeated.nextCheckAt)}
        </p>
      )}
      {blockersByStage?.map((b, i) => (
        <p key={i}>
          {stages[b.stage]} · {actions[b.nextAction]}
          {b.retryAt && " · " + utc(b.retryAt)}
        </p>
      ))}
      {alternatives?.map((a) => (
        <Button
          key={a.requests + ":" + a.includeComments}
          size="sm"
          disabled={busy}
          onClick={() => reprice(resizePlan(body, a))}
        >
          {a.includeComments
            ? "抽 " +
              a.maxCommentPosts +
              " 串 × " +
              a.maxCommentsPerPost +
              " 条"
            : "先取 " + a.limit + " 帖"}
          {" · "}
          {a.requests} 次 · 最高 {a.maximum} {a.unit} · 重新报价
        </Button>
      ))}
      {canExplore(plan) && purchase && (
        <p>
          本批最多 {body.limit}{" "}
          {matchedSource?.platform === "web" ? "条" : "帖"}
          {sample &&
            " · 抽 " + sample.threads + " 串 × " + sample.perThread + " 条回复"}
          {" · 最多 "}
          {data.estimate.requests} 次请求 · 最高 {purchase.maximum}{" "}
          {purchase.unit}
        </p>
      )}
      {limits && (
        <details>
          <summary className="cursor-pointer">
            额度与报价{expiresAt && " · 有效至 " + utc(expiresAt)}
          </summary>
          {limits.personalResources !== null && (
            <p>个人余量 {limits.personalResources} 单位</p>
          )}
          {limits.personalRequests !== null && (
            <p>个人剩余请求 {limits.personalRequests} 次</p>
          )}
          {limits.channelResources != null && (
            <p>渠道余量 {limits.channelResources} 单位</p>
          )}
          {limits.channelRequests != null && (
            <p>渠道剩余请求 {limits.channelRequests} 次</p>
          )}
          {limits.accountRemaining != null && (
            <p>
              账户可用 {limits.accountRemaining} {limits.unit} · 未结预留{" "}
              {limits.pendingReserved} {limits.unit}
            </p>
          )}
          <p>本批预计占个人额度 {data.estimate.personalResources} 单位</p>
        </details>
      )}
      {canExplore(plan) &&
        (coverage.isLoading && !failed ? (
          <span role="status">正在核对最近两轮样本…</span>
        ) : Date.now() >= expiry && !failed ? (
          <Button disabled={busy} onClick={() => reprice(body)}>
            报价已过期 · 重新报价
          </Button>
        ) : repeated &&
          repeated.nextCheckAt &&
          Date.parse(repeated.nextCheckAt) > Date.now() &&
          !failed ? (
          <Button disabled={busy} onClick={() => reprice(body)}>
            重新检查库存与报价
          </Button>
        ) : (
          <Button
            variant="primary"
            disabled={busy}
            onClick={() =>
              Date.now() >= expiry && !failed ? reprice(body) : confirm()
            }
          >
            {failed
              ? "核对原提交"
              : purchase
                ? "确认付费 · 最高 " + purchase.maximum + " " + purchase.unit
                : "开始采集"}
          </Button>
        ))}
    </div>
  );
}
