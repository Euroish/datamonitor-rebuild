import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, CornerDownRight, Layers } from "lucide-react";
import { useEffect, useState } from "react";
import type { NeedBucket, NeedFinding } from "@/api/contracts";
import {
  researchDiscoveryEvidenceQueryOptions,
  type ResearchTaskScopeTarget,
} from "@/api/researchApi";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { Drawer } from "@/ui/Drawer";
import { SkeletonBlock } from "@/ui/Skeleton";
import { StateNotice } from "@/ui/StateNotice";
import { formatPlatformName, getNeedBucketMeta } from "./exploreModel";

interface ExploreEvidenceDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scopeTarget: ResearchTaskScopeTarget;
  taskId: string | null;
  bucket: NeedBucket | null;
  sampleFindings?: NeedFinding[];
  onOpenContent: (contentId: string, fallbackTitle?: string) => void;
}

export function ExploreEvidenceDrawer({
  open,
  onOpenChange,
  scopeTarget,
  taskId,
  bucket,
  sampleFindings,
  onOpenContent,
}: ExploreEvidenceDrawerProps) {
  const { authGeneration } = useAuthSession();
  const [deduplicated, setDeduplicated] = useState(true);
  const [offset, setOffset] = useState(0);
  const limit = 25;

  useEffect(() => {
    setOffset(0);
  }, [bucket, taskId, deduplicated]);

  const isSample = !taskId && Boolean(sampleFindings);
  const evidenceQuery = useQuery(
    researchDiscoveryEvidenceQueryOptions(
      scopeTarget,
      taskId,
      {
        needBucket: bucket ?? undefined,
        deduplicated,
        limit,
        offset,
      },
      authGeneration,
      open && Boolean(taskId),
    ),
  );

  const meta = bucket ? getNeedBucketMeta(bucket) : null;
  const items: NeedFinding[] = isSample
    ? (sampleFindings ?? [])
    : (evidenceQuery.data?.items ?? []);
  const total = isSample ? items.length : (evidenceQuery.data?.total ?? 0);

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      title={meta ? `证据焦点 · ${meta.label}` : "证据焦点"}
      description={
        meta
          ? `${meta.description} · 共 ${total.toLocaleString("zh-CN")} 条可追溯原文`
          : "按需求分桶分页追溯真实原文与父评论上下文"
      }
      size="wide"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex cursor-pointer items-center gap-2 text-[12.5px] text-[var(--color-ink-secondary)]">
            <input
              type="checkbox"
              checked={deduplicated}
              onChange={(e) => setDeduplicated(e.target.checked)}
              className="accent-[var(--color-accent)]"
            />
            <span>折叠相似模板重复表达</span>
          </label>
          <span className="text-[12px] text-[var(--color-ink-muted)] tabular-nums">
            第 {total === 0 ? 0 : offset + 1}–{Math.min(offset + items.length, total)} / {total} 条
          </span>
        </div>

        {evidenceQuery.isLoading ? (
          <div className="space-y-3">
            <SkeletonBlock className="h-24 w-full" />
            <SkeletonBlock className="h-24 w-full" />
            <SkeletonBlock className="h-24 w-full" />
          </div>
        ) : evidenceQuery.isError ? (
          <StateNotice
            kind="error"
            title="加载分桶证据失败"
            description={
              evidenceQuery.error instanceof Error
                ? evidenceQuery.error.message
                : "请稍后重试或刷新分析结果。"
            }
            action={
              <Button variant="secondary" size="sm" onClick={() => void evidenceQuery.refetch()}>
                重试
              </Button>
            }
          />
        ) : items.length === 0 ? (
          <StateNotice
            kind="empty"
            title="当前分桶暂无匹配原文"
            description="尝试关闭去重过滤，或切换其他商业痛点分桶。"
          />
        ) : (
          <div className="space-y-3">
            {items.map((item, idx) => (
              <div
                key={`${item.contentId}-${idx}`}
                className="rounded-[var(--radius-tile)] bg-[var(--color-inset)] p-4"
              >
                {item.context.post?.title ? (
                  <div className="mb-1.5 flex items-start gap-1.5 text-[12px] text-[var(--color-ink-secondary)]">
                    <Layers className="mt-0.5 size-3.5 shrink-0 text-[var(--color-ink-muted)]" />
                    <span className="font-medium">{item.context.post.title}</span>
                  </div>
                ) : null}
                {item.context.parent?.body ? (
                  <div className="mb-2 flex items-start gap-1.5 rounded-[8px] bg-black/[0.03] px-2.5 py-1.5 text-[11.5px] text-[var(--color-ink-muted)]">
                    <CornerDownRight className="mt-0.5 size-3 shrink-0" />
                    <span className="line-clamp-3">{item.context.parent.body}</span>
                  </div>
                ) : null}
                <p className="text-[13.5px] leading-[1.65] text-[var(--color-ink-body)]">
                  {item.excerpt.text}
                </p>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--color-ink-muted)]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span>{formatPlatformName(item.platform)}</span>
                    {item.community ? <span>· {item.community}</span> : null}
                    {item.authorHandle ? <span>· @{item.authorHandle}</span> : null}
                    <Badge variant="accent">{item.match.text}</Badge>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenContent(item.contentId, item.context.post?.title ?? undefined)}
                    className="inline-flex cursor-pointer items-center gap-1 font-medium text-[var(--color-ink)] hover:text-[var(--color-accent)]"
                  >
                    <span>打开全文</span>
                    <ArrowUpRight className="size-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {!isSample && total > limit ? (
          <div className="flex items-center justify-between border-t border-[var(--color-border)] pt-3">
            <Button
              variant="ghost"
              size="sm"
              disabled={offset === 0}
              onClick={() => setOffset((prev) => Math.max(0, prev - limit))}
            >
              上一页
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={offset + limit >= total}
              onClick={() => setOffset((prev) => prev + limit)}
            >
              下一页
            </Button>
          </div>
        ) : null}
      </div>
    </Drawer>
  );
}
