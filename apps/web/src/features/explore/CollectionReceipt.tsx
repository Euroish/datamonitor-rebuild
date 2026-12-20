import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { KAIX_COMMENT_BATCH_SIZE } from "@contracts/collection-budget";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { apiRequest } from "@/api/client";
import { Button } from "@/ui/Button";
import { ProvenanceBadge } from "@/ui/EvidenceRail";
import { BatchEvidenceDrawer, CollectionStageFunnel } from "./CollectionAnalyticsWidgets";
import { type Job, windowYield } from "./collectionModel";

const gaps: Record<string, string> = {
  bounded_sample: "供应商只返回有限样本",
  post_target_shortfall: "未达到帖子目标",
  missing_replies: "部分讨论缺回复",
  pending_threads: "评论组尚未完成",
  overflow: "超出本批上限",
  outside_window: "部分内容在窗口外",
};
const costs = {
  unavailable: "暂无可披露的同单位账单",
  pending: "等待费用结算",
  in_progress: "采集中",
  legacy: "旧批次缺少新增与有效文本交集",
  no_new_text: "新增有效文本为零",
  settled: "已结清",
};
const names = { posts: "帖子发现", comments: "评论组", fanout: "扩展搜索" };
const stops: Record<string, string> = {
  bounded_sample: "样本读完",
  limit_reached: "达到上限",
  max_pages_reached: "达到页数上限",
  upstream_empty: "上游为空",
  post_filter_zero: "窗内无匹配",
  in_progress_chunk: "读取中",
  failed: "失败",
  run_committed: "本组已提交",
  partial_or_unknown: "部分样本",
  upstream_exhausted: "来源耗尽",
  source_inactive: "来源暂停",
};
const utc = (date: string | null) =>
  date ? new Date(date).toISOString().slice(0, 19).replace("T", " ") : "—";
export function Receipt({ job: j, compact = false }: { job: Job; compact?: boolean }) {
  const { authGeneration } = useAuthSession();
  const client = useQueryClient();
  const [read, setRead] = useState(false);
  const action = useMutation({
    retry: false,
    mutationFn: (command: "pause" | "resume" | "continue") =>
      apiRequest("/source-jobs/" + j.id + "/" + command, {
        authGeneration,
        method: "POST",
        body:
          command === "continue" && j.resumeAction === "confirm_next_group"
            ? { acknowledgePotentialCharge: true }
            : {},
      }),
    onSuccess: () =>
      client.invalidateQueries({
        queryKey: ["collection", authGeneration, "jobs"],
      }),
  });
  const rate = j.costPerInsertedEligibleText;
  const posts = j.stages?.filter((s) => s.stage !== "comments");
  const first = posts
    ?.flatMap((s) => (s.observedFrom ? [s.observedFrom] : []))
    .sort()[0];
  const last = posts
    ?.flatMap((s) => (s.observedTo ? [s.observedTo] : []))
    .sort()
    .at(-1);
  const remaining = j.remainingThreads;
  if (compact) {
    const totalSaved = j.recordsInserted + j.recordsUpdated;
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] tabular-nums">
        <div className="flex flex-wrap items-center gap-2 text-[var(--color-ink-secondary)]">
          <span>
            已入库 <strong className="font-semibold text-[var(--color-ink)]">{j.recordsInserted.toLocaleString("zh-CN")}</strong> 条新内容
            {j.recordsUpdated > 0 ? ` · 更新 ${j.recordsUpdated.toLocaleString("zh-CN")} 条` : ""}
          </span>
          {j.acceptedPosts != null ? (
            <span className="text-[var(--color-ink-muted)]">
              （主帖 {j.acceptedPosts.toLocaleString("zh-CN")}
              {j.acceptedComments != null ? ` · 评论 ${j.acceptedComments.toLocaleString("zh-CN")}` : ""}）
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {j.batchId && totalSaved > 0 ? (
            <>
              <ProvenanceBadge
                count={totalSaved}
                summary="核对本批原文"
                onClick={() => setRead(true)}
              />
              <BatchEvidenceDrawer batchId={j.batchId} open={read} onClose={() => setRead(false)} />
            </>
          ) : null}
          {j.canPause && (
            <Button size="sm" variant="secondary" disabled={action.isPending} onClick={() => action.mutate("pause")}>
              暂停采集
            </Button>
          )}
          {j.resumeAction === "resume" && (
            <Button size="sm" variant="primary" disabled={action.isPending} onClick={() => action.mutate("resume")}>
              继续采集
            </Button>
          )}
          {j.resumeAction === "continue_run" && (
            <Button size="sm" variant="primary" disabled={action.isPending} onClick={() => action.mutate("continue")}>
              续读下一批
            </Button>
          )}
          {j.resumeAction === "confirm_next_group" && (
            <Button size="sm" variant="primary" disabled={action.isPending} onClick={() => action.mutate("continue")}>
              继续补采剩余 {remaining} 串
            </Button>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="w-full min-w-0 space-y-2 text-sm tabular-nums">
      {j.targetPosts != null && j.acceptedPosts != null && (
        <p>
          目标 {j.targetPosts} 帖 → 实得 {j.acceptedPosts} 帖、
          {j.acceptedComments ?? "—"} 条回复 → 新增 {j.recordsInserted} · 修订{" "}
          {j.recordsUpdated}
        </p>
      )}
      {j.coverageGaps.length > 0 && (
        <p>{j.coverageGaps.map((g) => gaps[g] ?? g).join(" · ")}</p>
      )}
      {j.completedGroups != null &&
      (j.targetThreads || remaining || j.completedGroups) ? (
        <p>
          评论已提交 {j.completedGroups} 组 · 剩余{" "}
          {Math.ceil(remaining / KAIX_COMMENT_BATCH_SIZE)} 组（{remaining} 串）
        </p>
      ) : null}
      <CollectionStageFunnel job={j} />
      <details>
        <summary className="cursor-pointer underline">
          核对范围、费用与分组回执
        </summary>
        <p>
          请求 UTC [{utc(j.from)}, {utc(j.to)})
        </p>
        <p>
          帖子实得 UTC {utc(first ?? null)} 至 {utc(last ?? null)}
        </p>
        <p>
          上游扫描 {j.rawScanned ?? "—"} 行 · 批次唯一内容{" "}
          {j.uniqueItems ?? "—"} 条 · 窗外 {j.filteredOutOfWindow ?? "—"} ·
          重复跳过 {j.duplicatesSkipped ?? "—"} · 超限 {j.overflowCount ?? "—"}
        </p>
        <p>扫描行扣除窗外后占比 {windowYield(j) ?? "—"}</p>
        <p>
          批次有效文本 {j.eligibleText ?? "—"} · 新增有效文本{" "}
          {j.insertedEligibleText ?? "—"} · 单条成本{" "}
          {rate ? rate.amount + " " + rate.unit : costs[j.costStatus]}
        </p>
        {j.charges?.map((c) => (
          <p key={c.unit}>
            已结 {c.settled ?? "—"} {c.unit} · 待结 {c.pending} 笔
          </p>
        ))}
        {j.batchRemainingUsd != null && (
          <p>批次余额 {j.batchRemainingUsd} USD</p>
        )}
        {j.stages?.map((s) => (
          <div
            key={s.run}
            className="border-t border-[var(--color-border-subtle)] py-2"
          >
            <b>
              Run {s.run} · {names[s.stage]} · 目标 {s.target}{" "}
              {s.stage === "comments" ? "条回复" : "帖"}
            </b>
            <p>
              扫描 {s.rawScanned} · 窗外 {s.filteredOutOfWindow}
              {s.rawScanned > 0 &&
                "（" +
                  ((100 * s.filteredOutOfWindow) / s.rawScanned).toFixed(2) +
                  "%）"}
              {" · 条件过滤 "}
              {s.filteredByCondition} · 重取根帖 {s.repeatedRoots} · 重复跳过{" "}
              {s.duplicatesSkipped} · 超限 {s.overflowCount}
            </p>
            <p>
              接收 {s.accepted} · 未变 {s.unchanged} · 新增 {s.inserted} · 修订{" "}
              {s.updated} · 新增有效文本 {s.insertedEligibleText} ·{" "}
              {stops[s.stopReason] ?? s.stopReason}
            </p>
          </div>
        ))}
        {!j.stages && <p>缺少分组记录，以上为整批汇总。</p>}
      </details>
      {j.batchId && (
        <>
          <ProvenanceBadge
            count={j.recordsInserted + j.recordsUpdated}
            summary="在证据栏核对本批可读原文"
            onClick={() => setRead(true)}
          />
          <BatchEvidenceDrawer batchId={j.batchId} open={read} onClose={() => setRead(false)} />
        </>
      )}
      {j.resumeAction === "reconcile" && <p>等待对账 · 保留已收录内容</p>}
      {j.canPause && (
        <Button
          disabled={action.isPending}
          onClick={() => action.mutate("pause")}
        >
          暂停后续认领
        </Button>
      )}
      {j.resumeAction === "resume" && (
        <Button
          disabled={action.isPending}
          onClick={() => action.mutate("resume")}
        >
          恢复原批次授权
        </Button>
      )}
      {j.resumeAction === "continue_run" && (
        <Button
          disabled={action.isPending}
          onClick={() => action.mutate("continue")}
        >
          续读已购 Run{j.datasetOffset != null && " · 偏移 " + j.datasetOffset}
        </Button>
      )}
      {j.resumeAction === "confirm_next_group" && (
        <Button
          disabled={action.isPending}
          onClick={() => action.mutate("continue")}
        >
          确认继续付费采集剩余 {remaining} 串 · 批次剩余上限{" "}
          {j.batchRemainingUsd} USD
        </Button>
      )}
      {action.isError && (
        <p role="alert">操作未确认，请刷新回执核对任务状态。</p>
      )}
    </div>
  );
}
