import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Loader2,
  Radar,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { ApiError } from "@/api/client";
import type {
  MonitorPlanPreviewDto,
  ResearchPlanCollectRequest,
  ResearchPlanPreviewResponse,
} from "@/api/contracts";
import {
  collectResearchPlan,
  createMonitor,
  previewMonitorPlan,
  previewResearchCollectionPlan,
} from "@/api/queries";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { Drawer } from "@/ui/Drawer";
import { StateNotice } from "@/ui/StateNotice";
import { CossTabs } from "@/ui/Tabs";
import {
  buildMonitorCreateBody,
  createIdempotencyKey,
  parseBackfillTarget,
  parseMonitorPrompt,
  type BackfillPlatformChoice,
  type ParsedMonitorIntent,
  type SocialPlatformChoice,
} from "./parseMonitorPrompt";

export type MonitorWizardTab = "monitor" | "collect";

export interface MonitorWizardDrawerProps {
  open: boolean;
  initialTab?: MonitorWizardTab;
  onOpenChange: (open: boolean) => void;
}

const MONITOR_EXAMPLES = [
  "vLLM, SGLang vs TensorRT-LLM",
  "r/LocalLLaMA, r/MachineLearning",
  "@karpathy @sama",
  "r/LocalLLaMA: KV cache, speculative decoding",
] as const;

const BACKFILL_EXAMPLES = [
  "r/LocalLLaMA",
  "@karpathy",
  "KV cache latency",
] as const;

const KIND_LABELS: Record<ParsedMonitorIntent["kind"], string> = {
  keyword: "关键词对比",
  community_bundle: "社区观察包",
  author_list: "作者组追踪",
};

const ROLE_LABELS: Record<"primary" | "competitor" | "bundle_member", string> = {
  primary: "主目标",
  competitor: "对照竞品",
  bundle_member: "社区/作者成员",
};

const FILTER_MODE_LABELS: Record<"native" | "post_filter" | "unsupported", string> = {
  native: "直接按词抓取",
  post_filter: "抓取后筛选",
  unsupported: "暂不支持",
};

/**
 * Unified Single-Input Monitor Creator & Projectless Follow/Backfill Wizard (df79752).
 * - Aligns with `POST /v1/intelligence/monitors/preview`, `POST /v1/intelligence/monitors`,
 *   `POST /v1/research/collection-plans/preview`, and `POST /v1/research/collection-plans/collect` (no `projectId`).
 * - Enforces explicit read-only preview -> explicit 2nd-step user confirmation -> Idempotency-Key submission.
 */
function parseOptionalFilterInt(raw: string, max: number): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const n = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.min(max, n);
}

export default function MonitorWizardDrawer({
  open,
  initialTab = "monitor",
  onOpenChange,
}: MonitorWizardDrawerProps) {
  const queryClient = useQueryClient();
  const { isAuthenticated, authGeneration, openAuthPrompt } = useAuthSession();

  const [tab, setTab] = useState<MonitorWizardTab>(initialTab);
  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  // --- Tab 1: Single-Input Monitor Creation ---
  const [monitorInput, setMonitorInput] = useState("vLLM, SGLang vs TensorRT-LLM");
  const [monitorNameOverride, setMonitorNameOverride] = useState("");
  const [preferredPlatforms, setPreferredPlatforms] = useState<SocialPlatformChoice[]>([
    "reddit",
    "x",
  ]);
  const [scheduleIntervalHours, setScheduleIntervalHours] = useState(12);
  const [dailyItemBudget, setDailyItemBudget] = useState(500);
  const [monitorSort, setMonitorSort] = useState<"new" | "top" | "hot">("new");
  const [monitorMinLikes, setMonitorMinLikes] = useState("");
  const [monitorMinComments, setMonitorMinComments] = useState("");
  const [monitorMinCommentScore, setMonitorMinCommentScore] = useState("");

  const [monitorPreview, setMonitorPreview] = useState<{
    loading: boolean;
    data: MonitorPlanPreviewDto | null;
    isDemo: boolean;
    error: { kind: "policy" | "error"; message: string } | null;
  }>({ loading: false, data: null, isDemo: false, error: null });
  const [monitorConfirmed, setMonitorConfirmed] = useState(false);
  const [monitorIdempotencyKey, setMonitorIdempotencyKey] = useState(() =>
    createIdempotencyKey("mon"),
  );
  const [monitorSubmitting, setMonitorSubmitting] = useState(false);
  const [monitorReceipt, setMonitorReceipt] = useState<{
    id: string;
    name: string;
    isDemo: boolean;
  } | null>(null);

  const parsedMonitor = useMemo(
    () => parseMonitorPrompt(monitorInput, preferredPlatforms),
    [monitorInput, preferredPlatforms],
  );

  // Reset confirmation & mint fresh Idempotency-Key whenever monitor draft changes
  useEffect(() => {
    setMonitorConfirmed(false);
    setMonitorReceipt(null);
    setMonitorIdempotencyKey(createIdempotencyKey("mon"));
  }, [
    monitorInput,
    monitorNameOverride,
    preferredPlatforms,
    scheduleIntervalHours,
    dailyItemBudget,
    monitorSort,
    monitorMinLikes,
    monitorMinComments,
    monitorMinCommentScore,
  ]);

  // --- Tab 2: Projectless Follow / Backfill Wizard (df79752) ---
  const [backfillInput, setBackfillInput] = useState("r/LocalLLaMA");
  const [backfillPlatform, setBackfillPlatform] = useState<BackfillPlatformChoice>("reddit");
  const [backfillDays, setBackfillDays] = useState<7 | 14 | 30>(14);
  const [backfillLimit, setBackfillLimit] = useState<100 | 300 | 500>(300);
  const [includeComments, setIncludeComments] = useState(false);
  const [backfillMinLikes, setBackfillMinLikes] = useState("");
  const [backfillMinComments, setBackfillMinComments] = useState("");
  const [backfillMinCommentScore, setBackfillMinCommentScore] = useState("");

  const [backfillPreview, setBackfillPreview] = useState<{
    loading: boolean;
    data: ResearchPlanPreviewResponse | null;
    isDemo: boolean;
    error: { kind: "policy" | "error"; message: string } | null;
  }>({ loading: false, data: null, isDemo: false, error: null });
  const [backfillConfirmed, setBackfillConfirmed] = useState(false);
  const [backfillIdempotencyKey, setBackfillIdempotencyKey] = useState(() =>
    createIdempotencyKey("col"),
  );
  const [backfillSubmitting, setBackfillSubmitting] = useState(false);
  const [backfillReceipt, setBackfillReceipt] = useState<{
    jobId: string;
    sourceId: string;
    idempotencyKey: string;
    isDemo: boolean;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);

  const parsedBackfill = useMemo(
    () => parseBackfillTarget(backfillInput, backfillPlatform),
    [backfillInput, backfillPlatform],
  );

  useEffect(() => {
    setBackfillConfirmed(false);
    setBackfillReceipt(null);
    setBackfillIdempotencyKey(createIdempotencyKey("col"));
  }, [
    backfillInput,
    backfillPlatform,
    backfillDays,
    backfillLimit,
    includeComments,
    backfillMinLikes,
    backfillMinComments,
    backfillMinCommentScore,
  ]);

  const abortRef = useRef<AbortController | null>(null);

  const togglePreferredPlatform = (platform: SocialPlatformChoice) => {
    setPreferredPlatforms((prev) => {
      if (prev.includes(platform)) {
        return prev.length > 1 ? prev.filter((p) => p !== platform) : prev;
      }
      return [...prev, platform];
    });
  };

  const handleMonitorPreview = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!parsedMonitor) {
      setMonitorPreview({
        loading: false,
        data: null,
        isDemo: false,
        error: { kind: "error", message: "请输入关键词、r/社区名 或 @作者账号。" },
      });
      return;
    }

    setMonitorConfirmed(false);
    setMonitorReceipt(null);

    if (!isAuthenticated) {
      openAuthPrompt("预览监测范围与配额估算需要先登录账号");
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setMonitorPreview({ loading: true, data: null, isDemo: false, error: null });

    try {
      const body = buildMonitorCreateBody(parsedMonitor, {
        name: monitorNameOverride,
        scheduleIntervalHours,
        dailyItemBudget,
        sort: monitorSort,
        minLikes: parseOptionalFilterInt(monitorMinLikes, 1_000_000),
        minComments: parseOptionalFilterInt(monitorMinComments, 100_000),
        minCommentScore: parseOptionalFilterInt(monitorMinCommentScore, 1_000_000),
      });
      const data = await previewMonitorPlan(body, authGeneration, controller.signal);
      setMonitorPreview({ loading: false, data, isDemo: false, error: null });
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof ApiError) {
        if (err.isAuthError) {
          setMonitorPreview({ loading: false, data: null, isDemo: false, error: null });
          openAuthPrompt("预览实时监测配额与供应商状态需要先登录账号。");
          return;
        }
        if (err.status === 403) {
          setMonitorPreview({
            loading: false,
            data: null,
            isDemo: false,
            error: {
              kind: "policy",
              message: err.message || "当前账号策略未开启监测创建权限。",
            },
          });
          return;
        }
        setMonitorPreview({
          loading: false,
          data: null,
          isDemo: false,
          error: { kind: "error", message: err.message },
        });
        return;
      }
      setMonitorPreview({
        loading: false,
        data: null,
        isDemo: false,
        error: { kind: "error", message: "获取监测计划预览失败，请稍后重试。" },
      });
    }
  };

  const handleMonitorCreate = async () => {
    if (!parsedMonitor || !monitorPreview.data || !monitorConfirmed) return;

    const body = buildMonitorCreateBody(parsedMonitor, {
      name: monitorNameOverride,
      scheduleIntervalHours,
      dailyItemBudget,
      sort: monitorSort,
      minLikes: parseOptionalFilterInt(monitorMinLikes, 1_000_000),
      minComments: parseOptionalFilterInt(monitorMinComments, 100_000),
      minCommentScore: parseOptionalFilterInt(monitorMinCommentScore, 1_000_000),
    });

    if (!isAuthenticated) {
      setMonitorReceipt({
        id: `demo-mon-${Date.now().toString(36)}`,
        name: body.name,
        isDemo: true,
      });
      toast.success(`演示预览：已模拟创建监测「${body.name}」（未触发真实入库与扣费）`);
      return;
    }

    setMonitorSubmitting(true);
    try {
      const created = await createMonitor(body, monitorIdempotencyKey, authGeneration);
      await queryClient.invalidateQueries({ queryKey: ["intelligence", "monitors"] });
      setMonitorReceipt({ id: created.id, name: created.name, isDemo: false });
      toast.success(`已创建监测「${created.name}」`);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.isAuthError) {
          openAuthPrompt("创建监测需要先登录账号。");
        } else if (err.status === 403) {
          toast.error(err.message || "当前账号策略不允许创建自动调度监测");
        } else if (err.isConflict) {
          toast.error("幂等键或配置冲突（409），请重新预览确认后再提交");
        } else {
          toast.error(err.message);
        }
      } else {
        toast.error("创建监测失败，请稍后重试");
      }
    } finally {
      setMonitorSubmitting(false);
    }
  };

  const handleBackfillPreview = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!parsedBackfill) {
      setBackfillPreview({
        loading: false,
        data: null,
        isDemo: false,
        error: { kind: "error", message: "请输入社区（r/...）、作者（@...）或搜索词。" },
      });
      return;
    }

    setBackfillConfirmed(false);
    setBackfillReceipt(null);

    if (!isAuthenticated) {
      openAuthPrompt("预览补采范围与资源估算需要先登录账号");
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBackfillPreview({ loading: true, data: null, isDemo: false, error: null });

    try {
      const now = new Date();
      const from = new Date(now.getTime() - backfillDays * 86_400_000).toISOString();
      const to = now.toISOString();
      const backfillHints = {
        ...(parseOptionalFilterInt(backfillMinLikes, 1_000_000) !== undefined
          ? { minLikes: parseOptionalFilterInt(backfillMinLikes, 1_000_000) }
          : {}),
        ...(parseOptionalFilterInt(backfillMinComments, 100_000) !== undefined
          ? { minComments: parseOptionalFilterInt(backfillMinComments, 100_000) }
          : {}),
        ...(parsedBackfill.platform === "reddit" &&
        parseOptionalFilterInt(backfillMinCommentScore, 1_000_000) !== undefined
          ? { minCommentScore: parseOptionalFilterInt(backfillMinCommentScore, 1_000_000) }
          : {}),
      };
      const data = await previewResearchCollectionPlan(
        {
          platform: parsedBackfill.platform,
          targetType: parsedBackfill.targetType,
          targetValue: parsedBackfill.targetValue,
          from,
          to,
          limit: backfillLimit,
          includeComments,
          ...(includeComments ? { maxCommentsPerPost: 25 } : {}),
          ...(Object.keys(backfillHints).length > 0 ? { queryHints: backfillHints } : {}),
        },
        authGeneration,
        controller.signal,
      );
      setBackfillPreview({ loading: false, data, isDemo: false, error: null });
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof ApiError) {
        if (err.isAuthError) {
          setBackfillPreview({ loading: false, data: null, isDemo: false, error: null });
          openAuthPrompt("查看实时补采存量与费用估算需要先登录账号。");
          return;
        }
        if (err.status === 403) {
          setBackfillPreview({
            loading: false,
            data: null,
            isDemo: false,
            error: {
              kind: "policy",
              message: err.message || "当前账号策略不支持手动补采。",
            },
          });
          return;
        }
        setBackfillPreview({
          loading: false,
          data: null,
          isDemo: false,
          error: { kind: "error", message: err.message },
        });
        return;
      }
      setBackfillPreview({
        loading: false,
        data: null,
        isDemo: false,
        error: { kind: "error", message: "补采估价请求失败，请稍后重试。" },
      });
    }
  };

  const handleBackfillCollect = async () => {
    if (!parsedBackfill || !backfillPreview.data || !backfillConfirmed) return;
    if (!backfillPreview.data.executable) return;

    if (!isAuthenticated) {
      setBackfillReceipt({
        jobId: `demo-job-${Date.now().toString(36)}`,
        sourceId: backfillPreview.data.matchedSource?.id ?? "demo-source",
        idempotencyKey: backfillIdempotencyKey,
        isDemo: true,
      });
      toast.success("演示预览：已模拟提交免项目补采回执（未触发真实付费队列）");
      return;
    }

    setBackfillSubmitting(true);
    try {
      const now = new Date();
      const from = new Date(now.getTime() - backfillDays * 86_400_000).toISOString();
      const to = now.toISOString();
      const backfillHints = {
        ...(parseOptionalFilterInt(backfillMinLikes, 1_000_000) !== undefined
          ? { minLikes: parseOptionalFilterInt(backfillMinLikes, 1_000_000) }
          : {}),
        ...(parseOptionalFilterInt(backfillMinComments, 100_000) !== undefined
          ? { minComments: parseOptionalFilterInt(backfillMinComments, 100_000) }
          : {}),
        ...(parsedBackfill.platform === "reddit" &&
        parseOptionalFilterInt(backfillMinCommentScore, 1_000_000) !== undefined
          ? { minCommentScore: parseOptionalFilterInt(backfillMinCommentScore, 1_000_000) }
          : {}),
      };
      // Per df79752: omit projectId (creates private batch without implicit project); pass matchedSource.id as sourceId
      const payload: ResearchPlanCollectRequest = {
        ...(backfillPreview.data.matchedSource?.id
          ? { sourceId: backfillPreview.data.matchedSource.id }
          : {}),
        platform: parsedBackfill.platform,
        targetType: parsedBackfill.targetType,
        targetValue: parsedBackfill.targetValue,
        from,
        to,
        limit: backfillLimit,
        includeComments,
        ...(includeComments ? { maxCommentsPerPost: 25 } : {}),
        ...(Object.keys(backfillHints).length > 0 ? { queryHints: backfillHints } : {}),
      };
      const receipt = await collectResearchPlan(payload, backfillIdempotencyKey, authGeneration);
      setBackfillReceipt({
        jobId: receipt.jobId,
        sourceId: receipt.sourceId,
        idempotencyKey: backfillIdempotencyKey,
        isDemo: false,
      });
      toast.success("免项目补采任务已入队（私有批次）");
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.isAuthError) {
          openAuthPrompt("发起补采需要先登录账号并重新确认费用。");
        } else if (err.status === 403) {
          toast.error(err.message || "当前账号策略未开启手动补采");
        } else if (err.isConflict) {
          toast.error("幂等键冲突或配额已满（409），请勿盲目重放，重新估价确认");
        } else {
          toast.error(err.message);
        }
      } else {
        toast.error("提交补采失败，请稍后重试");
      }
    } finally {
      setBackfillSubmitting(false);
    }
  };

  const copyIdempotencyKey = (key: string) => {
    navigator.clipboard?.writeText(key).catch(() => {});
    setCopiedKey(true);
    window.setTimeout(() => setCopiedKey(false), 1600);
  };

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      size="wide"
      title="新建监测 / 补抓帖子"
      description="先输入想追的话题、社区或博主，查看预计抓取量，确认后才会开始执行。"
      headerMeta={
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="neutral">先估量 · 确认后再执行</Badge>
          {!isAuthenticated ? (
            <Badge variant="accent">演示数据 · 登录后扣真实额度</Badge>
          ) : (
            <Badge variant="positive">已连接账号额度</Badge>
          )}
        </div>
      }
    >
      <div data-slot="monitor-wizard-drawer" className="space-y-5">
        {/* Visual 3-Step Flow Bar */}
        <ol
          aria-label="操作步骤"
          className="grid grid-cols-3 gap-1.5 rounded-[var(--radius-tile)] bg-[var(--color-inset)]/70 p-2 text-[12px]"
        >
          {[
            { num: "1", label: "输入目标", active: true },
            {
              num: "2",
              label: "看预计抓取量",
              active:
                tab === "monitor"
                  ? Boolean(monitorPreview.data)
                  : Boolean(backfillPreview.data),
            },
            {
              num: "3",
              label: "确认开始",
              active: tab === "monitor" ? monitorConfirmed : backfillConfirmed,
            },
          ].map((step) => (
            <li
              key={step.num}
              className={`flex items-center justify-center gap-1.5 rounded-[8px] px-2 py-1.5 font-medium transition-colors ${
                step.active
                  ? "bg-[var(--color-paper)] text-[var(--color-ink)] shadow-[var(--shadow-xs)]"
                  : "text-[var(--color-ink-muted)]"
              }`}
            >
              <span
                className={`inline-flex size-4.5 items-center justify-center rounded-full text-[10.5px] font-semibold ${
                  step.active
                    ? "bg-[var(--color-accent)] text-white"
                    : "bg-[#1C1917]/10 text-[var(--color-ink-muted)]"
                }`}
              >
                {step.num}
              </span>
              <span className="truncate">{step.label}</span>
            </li>
          ))}
        </ol>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <CossTabs
            ariaLabel="任务类型切换"
            value={tab}
            onChange={setTab}
            options={[
              { value: "monitor", label: "新建追踪", icon: <Radar className="size-3.5" /> },
              { value: "collect", label: "补抓历史帖子", icon: <Download className="size-3.5" /> },
            ]}
          />
          {!isAuthenticated ? (
            <Button
              size="xs"
              variant="secondary"
              onClick={() => openAuthPrompt("登录后可保存长期监测或补抓历史帖子。")}
            >
              登录账号
            </Button>
          ) : null}
        </div>

        {tab === "monitor" ? (
          <div className="space-y-5">
            <form onSubmit={handleMonitorPreview} className="space-y-3.5">
              <div className="space-y-1.5">
                <label
                  htmlFor="monitor-single-input"
                  className="block text-[13px] font-medium text-[var(--color-ink)]"
                >
                  用一句话、关键词、r/ 社区或 @作者 描述要追踪的目标
                </label>
                <input
                  id="monitor-single-input"
                  type="text"
                  value={monitorInput}
                  onChange={(e) => setMonitorInput(e.target.value)}
                  placeholder="例如 vLLM, SGLang vs TensorRT-LLM 或 r/LocalLLaMA, r/MachineLearning"
                  className="h-10 w-full rounded-[var(--radius-control)] bg-[var(--color-surface)] px-3.5 text-[13.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border-strong)] transition-shadow outline-none placeholder:text-[var(--color-ink-muted)] focus:ring-2 focus:ring-[var(--color-accent)]/35"
                />
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {MONITOR_EXAMPLES.map((example) => (
                    <button
                      key={example}
                      type="button"
                      onClick={() => setMonitorInput(example)}
                      className="cursor-pointer rounded-full bg-[var(--color-inset)] px-2.5 py-0.5 text-[11.5px] text-[var(--color-ink-secondary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-ink)]"
                    >
                      {example}
                    </button>
                  ))}
                </div>
              </div>

              {/* Live Intent Recognition Strip */}
              {parsedMonitor ? (
                <div
                  data-slot="monitor-parsed-intent"
                  className="space-y-2 rounded-[var(--radius-tile)] bg-[var(--color-inset)] px-3.5 py-3"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="accent">{KIND_LABELS[parsedMonitor.kind]}</Badge>
                    {parsedMonitor.platforms.map((p) => (
                      <Badge key={p} variant="outline">
                        {p === "x" ? "X" : "Reddit"}
                      </Badge>
                    ))}
                    {parsedMonitor.redditKeywordScope === "subreddits" ? (
                      <Badge variant="neutral">仅限指定板块搜索</Badge>
                    ) : null}
                  </div>
                  <p className="text-[12.5px] text-[var(--color-ink-secondary)]">
                    {parsedMonitor.summary}
                  </p>
                </div>
              ) : null}

              {/* Simplified disclosure: sensible defaults ready out of the box */}
              <details className="rounded-[var(--radius-tile)] bg-[var(--color-inset)]/55 px-3.5 py-2.5">
                <summary className="cursor-pointer list-none text-[12px] font-medium text-[var(--color-ink-secondary)] select-none hover:text-[var(--color-ink)]">
                  高级设置（默认：每 {scheduleIntervalHours} 小时 · {dailyItemBudget} 条/日 ·{" "}
                  {monitorSort === "new" ? "最新帖子" : monitorSort === "hot" ? "热门帖子" : "高赞帖子"}）
                </summary>
                <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="monitor-name-override"
                    className="mb-1 block text-[11.5px] font-medium text-[var(--color-ink-muted)]"
                  >
                    监测名称（可留空自动命名）
                  </label>
                  <input
                    id="monitor-name-override"
                    type="text"
                    value={monitorNameOverride}
                    onChange={(e) => setMonitorNameOverride(e.target.value)}
                    placeholder={parsedMonitor?.suggestedName ?? "自动生成名称"}
                    className="h-8.5 w-full rounded-[8px] bg-[var(--color-surface)] px-2.5 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none"
                  />
                </div>

                <div>
                  <span className="mb-1 block text-[11.5px] font-medium text-[var(--color-ink-muted)]">
                    关键词平台范围
                  </span>
                  <div className="flex h-8.5 items-center gap-1.5">
                    {(["reddit", "x"] as const).map((platform) => {
                      const active = preferredPlatforms.includes(platform);
                      return (
                        <button
                          key={platform}
                          type="button"
                          onClick={() => togglePreferredPlatform(platform)}
                          className={`flex-1 cursor-pointer rounded-[8px] py-1.5 text-[12px] font-medium transition-colors ${
                            active
                              ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                              : "bg-[var(--color-inset)] text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
                          }`}
                        >
                          {platform === "x" ? "X" : "Reddit"}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="monitor-interval"
                    className="mb-1 block text-[11.5px] font-medium text-[var(--color-ink-muted)]"
                  >
                    调度间隔
                  </label>
                  <select
                    id="monitor-interval"
                    value={scheduleIntervalHours}
                    onChange={(e) => setScheduleIntervalHours(Number(e.target.value))}
                    className="h-8.5 w-full rounded-[8px] bg-[var(--color-surface)] px-2.5 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none tabular-nums"
                  >
                    <option value={6}>每 6 小时</option>
                    <option value={12}>每 12 小时</option>
                    <option value={24}>每 24 小时</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="monitor-budget"
                    className="mb-1 block text-[11.5px] font-medium text-[var(--color-ink-muted)]"
                  >
                    日预算上限 · 采样排序
                  </label>
                  <div className="flex gap-1.5">
                    <select
                      id="monitor-budget"
                      aria-label="日预算上限"
                      value={dailyItemBudget}
                      onChange={(e) => setDailyItemBudget(Number(e.target.value))}
                      className="h-8.5 flex-1 rounded-[8px] bg-[var(--color-surface)] px-2 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none tabular-nums"
                    >
                      <option value={200}>200 条/日</option>
                      <option value={500}>500 条/日</option>
                      <option value={1000}>1,000 条/日</option>
                    </select>
                    <select
                      aria-label="采样排序"
                      value={monitorSort}
                      onChange={(e) => setMonitorSort(e.target.value as "new" | "top" | "hot")}
                      className="h-8.5 w-24 rounded-[8px] bg-[var(--color-surface)] px-2 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none"
                    >
                      <option value="new">最新帖子</option>
                      <option value="hot">热门帖子</option>
                      <option value="top">高赞帖子</option>
                    </select>
                  </div>
                </div>

                <div className="sm:col-span-2 grid grid-cols-1 gap-2.5 border-t border-[var(--color-border-subtle)] pt-2.5 sm:grid-cols-3">
                  <div>
                    <label
                      htmlFor="monitor-min-likes"
                      className="mb-1 block text-[11.5px] font-medium text-[var(--color-ink-muted)]"
                    >
                      帖子最低赞（选填）
                    </label>
                    <input
                      id="monitor-min-likes"
                      type="number"
                      min={0}
                      max={1000000}
                      inputMode="numeric"
                      value={monitorMinLikes}
                      onChange={(e) => setMonitorMinLikes(e.target.value)}
                      placeholder="不限"
                      className="h-8.5 w-full rounded-[8px] bg-[var(--color-surface)] px-2.5 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none tabular-nums placeholder:text-[var(--color-ink-muted)]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="monitor-min-comments"
                      className="mb-1 block text-[11.5px] font-medium text-[var(--color-ink-muted)]"
                    >
                      最少评论数（选填）
                    </label>
                    <input
                      id="monitor-min-comments"
                      type="number"
                      min={0}
                      max={100000}
                      inputMode="numeric"
                      value={monitorMinComments}
                      onChange={(e) => setMonitorMinComments(e.target.value)}
                      placeholder="不限"
                      className="h-8.5 w-full rounded-[8px] bg-[var(--color-surface)] px-2.5 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none tabular-nums placeholder:text-[var(--color-ink-muted)]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="monitor-min-comment-score"
                      className="mb-1 block text-[11.5px] font-medium text-[var(--color-ink-muted)]"
                    >
                      评论最低赞 · Reddit（选填）
                    </label>
                    <input
                      id="monitor-min-comment-score"
                      type="number"
                      min={0}
                      max={1000000}
                      inputMode="numeric"
                      value={monitorMinCommentScore}
                      onChange={(e) => setMonitorMinCommentScore(e.target.value)}
                      placeholder="不限，独立过滤评论"
                      className="h-8.5 w-full rounded-[8px] bg-[var(--color-surface)] px-2.5 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none tabular-nums placeholder:text-[var(--color-ink-muted)]"
                    />
                  </div>
                </div>
                </div>
              </details>

              <div className="flex justify-end">
                <Button
                  type="submit"
                  variant="primary"
                  size="default"
                  disabled={monitorPreview.loading || !parsedMonitor}
                  icon={
                    monitorPreview.loading ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="size-3.5" />
                    )
                  }
                >
                  先看预计抓取量
                </Button>
              </div>
            </form>

            {monitorPreview.error ? (
              <StateNotice
                kind="error"
                title={
                  monitorPreview.error.kind === "policy"
                    ? "当前账号暂未开通自动追踪"
                    : "估算失败"
                }
                description={monitorPreview.error.message}
              />
            ) : null}

            {/* Monitor Preview Panel */}
            {monitorPreview.data ? (
              <section
                data-slot="monitor-preview-panel"
                className="space-y-4 rounded-[var(--radius-panel)] bg-[var(--color-inset)]/65 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[13.5px] font-semibold text-[var(--color-ink)]">
                      预计抓取范围与每日消耗
                    </span>
                    {monitorPreview.isDemo ? <Badge variant="accent">演示数据</Badge> : null}
                  </div>
                  <span className="text-[11.5px] text-[var(--color-ink-muted)]">
                    仅估算 · 暂不执行
                  </span>
                </div>

                {/* Unified 3-column Metric Strip (zero nested cards) */}
                <div className="grid grid-cols-3 divide-x divide-[var(--color-border-subtle)] rounded-[var(--radius-tile)] bg-[var(--color-paper)] py-3 text-center tabular-nums">
                  <div className="px-2">
                    <div className="text-[11.5px] text-[var(--color-ink-muted)]">追踪来源</div>
                    <div className="mt-0.5 text-[18px] font-semibold text-[var(--color-ink)]">
                      {monitorPreview.data.sources.length}
                    </div>
                  </div>
                  <div className="px-2">
                    <div className="text-[11.5px] text-[var(--color-ink-muted)]">每日请求</div>
                    <div className="mt-0.5 text-[18px] font-semibold text-[var(--color-ink)]">
                      {monitorPreview.data.estimatedDaily.requests}
                    </div>
                  </div>
                  <div className="px-2">
                    <div className="text-[11.5px] text-[var(--color-ink-muted)]">每日额度</div>
                    <div className="mt-0.5 text-[18px] font-semibold text-[var(--color-ink)]">
                      {monitorPreview.data.estimatedDaily.systemResources}
                    </div>
                  </div>
                </div>

                {monitorPreview.data.blockers.length > 0 ? (
                  <div className="rounded-[10px] bg-[var(--color-danger-soft)] p-3 text-[12.5px] text-[var(--color-danger)]">
                    <p className="flex items-center gap-1.5 font-semibold">
                      <AlertTriangle className="size-3.5" />
                      当前存在阻塞项（暂不可提交）
                    </p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[var(--color-ink-body)]">
                      {monitorPreview.data.blockers.map((b) => (
                        <li key={b}>{b}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {/* Planned Sources List */}
                <div className="divide-y divide-[var(--color-border-subtle)] rounded-[var(--radius-tile)] bg-[var(--color-paper)] px-3.5">
                  {monitorPreview.data.sources.map((src, idx) => (
                    <div
                      key={`${src.targetLabel}-${idx}`}
                      className="py-2.5 text-[12px]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`size-1.5 rounded-full ${
                              src.scheduled.providerReady
                                ? "bg-[var(--color-positive)]"
                                : "bg-[var(--color-caution)]"
                            }`}
                          />
                          <span className="font-medium text-[var(--color-ink)]">
                            {src.targetLabel}
                          </span>
                          <Badge variant="outline">{ROLE_LABELS[src.role]}</Badge>
                        </div>
                        <span className="text-[11.5px] text-[var(--color-ink-muted)] tabular-nums">
                          每次约 {src.scheduled.systemResources} 额度
                        </span>
                      </div>
                      <div className="mt-1 text-[11.5px] text-[var(--color-ink-muted)]">
                        {src.sampling === "recent_discovery" ? "按最新帖子抓取" : "按热门帖子抓取"}
                        {" · "}
                        关键词筛选：{FILTER_MODE_LABELS[src.filters.query]}
                      </div>
                    </div>
                  ))}
                </div>

                {monitorPreview.data.notes.length > 0 ? (
                  <ul className="space-y-1 text-[11.5px] leading-relaxed text-[var(--color-ink-muted)]">
                    {monitorPreview.data.notes.map((note) => (
                      <li key={note}>• {note}</li>
                    ))}
                  </ul>
                ) : null}

                {/* Step 3 Explicit Confirmation */}
                <label className="flex cursor-pointer items-start gap-2.5 rounded-[var(--radius-tile)] bg-[var(--color-paper)] px-3.5 py-3 text-[12.5px] text-[var(--color-ink-body)] ring-1 ring-[var(--color-border)]">
                  <input
                    type="checkbox"
                    checked={monitorConfirmed}
                    disabled={monitorPreview.data.blockers.length > 0}
                    onChange={(e) => setMonitorConfirmed(e.target.checked)}
                    className="mt-0.5 accent-[var(--color-accent)]"
                  />
                  <span>
                    我已确认上面的追踪范围和每日预计额度，开始自动抓取帖子。
                  </span>
                </label>

                <div className="flex items-center justify-end gap-2">
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={
                      !monitorConfirmed ||
                      monitorSubmitting ||
                      monitorPreview.data.blockers.length > 0
                    }
                    onClick={() => void handleMonitorCreate()}
                    icon={
                      monitorSubmitting ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <ShieldCheck className="size-3.5" />
                      )
                    }
                  >
                    确认创建监测
                  </Button>
                </div>
              </section>
            ) : null}

            {monitorReceipt ? (
              <div
                data-slot="monitor-create-receipt"
                className="rounded-[var(--radius-tile)] bg-[var(--color-positive-soft)] px-4 py-3 text-[12.5px] text-[var(--color-ink)]"
              >
                <p className="flex items-center gap-1.5 font-semibold text-[var(--color-positive)]">
                  <CheckCircle2 className="size-4" />
                  {monitorReceipt.isDemo ? "演示回执 · 监测配置校验通过" : "监测已创建并加入调度"}
                </p>
                <p className="mt-1 text-[var(--color-ink-body)]">
                  名称：{monitorReceipt.name} · ID：
                  <code className="font-mono text-[11.5px]">{monitorReceipt.id}</code>
                </p>
              </div>
            ) : null}
          </div>
        ) : (
          /* Tab 2: Projectless Follow / Backfill Wizard (df79752) */
          <div className="space-y-5">
            <div className="rounded-[var(--radius-tile)] bg-[var(--color-inset)] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[var(--color-ink-secondary)]">
              免建项目直接补采（<code className="font-mono text-[11.5px]">df79752</code>）：先查库内可见存量与可免费复用批次，确认后仅产生本人名下的私有批次，不会隐式创建项目。
            </div>

            <form onSubmit={handleBackfillPreview} className="space-y-3.5">
              <div className="space-y-1.5">
                <label
                  htmlFor="backfill-target-input"
                  className="block text-[13px] font-medium text-[var(--color-ink)]"
                >
                  目标社区（r/）、作者（@）或搜索关键词
                </label>
                <input
                  id="backfill-target-input"
                  type="text"
                  value={backfillInput}
                  onChange={(e) => setBackfillInput(e.target.value)}
                  placeholder="例如 r/LocalLLaMA、@karpathy 或 KV cache latency"
                  className="h-10 w-full rounded-[var(--radius-control)] bg-[var(--color-surface)] px-3.5 text-[13.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border-strong)] outline-none placeholder:text-[var(--color-ink-muted)] focus:ring-2 focus:ring-[var(--color-accent)]/35"
                />
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {BACKFILL_EXAMPLES.map((example) => (
                    <button
                      key={example}
                      type="button"
                      onClick={() => setBackfillInput(example)}
                      className="cursor-pointer rounded-full bg-[var(--color-inset)] px-2.5 py-0.5 text-[11.5px] text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-ink)]"
                    >
                      {example}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label
                    htmlFor="backfill-platform"
                    className="mb-1 block text-[11.5px] font-medium text-[var(--color-ink-muted)]"
                  >
                    平台
                  </label>
                  <select
                    id="backfill-platform"
                    value={parsedBackfill?.platform ?? backfillPlatform}
                    onChange={(e) => setBackfillPlatform(e.target.value as BackfillPlatformChoice)}
                    className="h-8.5 w-full rounded-[8px] bg-[var(--color-surface)] px-2 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none"
                  >
                    <option value="reddit">Reddit</option>
                    <option value="x">X</option>
                    <option value="bluesky">Bluesky</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="backfill-days"
                    className="mb-1 block text-[11.5px] font-medium text-[var(--color-ink-muted)]"
                  >
                    回溯窗口
                  </label>
                  <select
                    id="backfill-days"
                    value={backfillDays}
                    onChange={(e) => setBackfillDays(Number(e.target.value) as 7 | 14 | 30)}
                    className="h-8.5 w-full rounded-[8px] bg-[var(--color-surface)] px-2 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none tabular-nums"
                  >
                    <option value={7}>最近 7 天</option>
                    <option value={14}>最近 14 天</option>
                    <option value={30}>最近 30 天</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="backfill-limit"
                    className="mb-1 block text-[11.5px] font-medium text-[var(--color-ink-muted)]"
                  >
                    条数上限
                  </label>
                  <select
                    id="backfill-limit"
                    value={backfillLimit}
                    onChange={(e) => setBackfillLimit(Number(e.target.value) as 100 | 300 | 500)}
                    className="h-8.5 w-full rounded-[8px] bg-[var(--color-surface)] px-2 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none tabular-nums"
                  >
                    <option value={100}>100 条</option>
                    <option value={300}>300 条</option>
                    <option value={500}>500 条</option>
                  </select>
                </div>
              </div>

              <label className="flex cursor-pointer items-center gap-2 text-[12.5px] text-[var(--color-ink-secondary)]">
                <input
                  type="checkbox"
                  checked={includeComments}
                  onChange={(e) => setIncludeComments(e.target.checked)}
                  className="accent-[var(--color-accent)]"
                />
                <span>同时补采评论（单帖最多 25 条，将相应增加资源估算）</span>
              </label>

              <div className="grid grid-cols-1 gap-2.5 rounded-[var(--radius-tile)] bg-[var(--color-inset)]/55 p-3 sm:grid-cols-3">
                <div>
                  <label
                    htmlFor="backfill-min-likes"
                    className="mb-1 block text-[11.5px] font-medium text-[var(--color-ink-muted)]"
                  >
                    帖子最低赞（选填）
                  </label>
                  <input
                    id="backfill-min-likes"
                    type="number"
                    min={0}
                    max={1000000}
                    inputMode="numeric"
                    value={backfillMinLikes}
                    onChange={(e) => setBackfillMinLikes(e.target.value)}
                    placeholder="不限"
                    className="h-8.5 w-full rounded-[8px] bg-[var(--color-surface)] px-2.5 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none tabular-nums placeholder:text-[var(--color-ink-muted)]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="backfill-min-comments"
                    className="mb-1 block text-[11.5px] font-medium text-[var(--color-ink-muted)]"
                  >
                    最少评论数（选填）
                  </label>
                  <input
                    id="backfill-min-comments"
                    type="number"
                    min={0}
                    max={100000}
                    inputMode="numeric"
                    value={backfillMinComments}
                    onChange={(e) => setBackfillMinComments(e.target.value)}
                    placeholder="不限"
                    className="h-8.5 w-full rounded-[8px] bg-[var(--color-surface)] px-2.5 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none tabular-nums placeholder:text-[var(--color-ink-muted)]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="backfill-min-comment-score"
                    className="mb-1 block text-[11.5px] font-medium text-[var(--color-ink-muted)]"
                  >
                    评论最低赞 · Reddit（选填）
                  </label>
                  <input
                    id="backfill-min-comment-score"
                    type="number"
                    min={0}
                    max={1000000}
                    inputMode="numeric"
                    disabled={parsedBackfill?.platform !== "reddit"}
                    value={backfillMinCommentScore}
                    onChange={(e) => setBackfillMinCommentScore(e.target.value)}
                    placeholder={
                      parsedBackfill?.platform === "reddit"
                        ? "不限，独立过滤评论"
                        : "仅 Reddit 支持"
                    }
                    className="h-8.5 w-full rounded-[8px] bg-[var(--color-surface)] px-2.5 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none tabular-nums placeholder:text-[var(--color-ink-muted)] disabled:opacity-50"
                  />
                </div>
              </div>

              <div className="flex justify-end">
                <Button
                  type="submit"
                  variant="primary"
                  size="default"
                  disabled={backfillPreview.loading || !parsedBackfill}
                  icon={
                    backfillPreview.loading ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="size-3.5" />
                    )
                  }
                >
                  查看已有帖子与补抓预计量
                </Button>
              </div>
            </form>

            {backfillPreview.error ? (
              <StateNotice
                kind="error"
                title={
                  backfillPreview.error.kind === "policy"
                    ? "当前账号暂未开通补抓历史帖子权限"
                    : "估算补抓量失败"
                }
                description={backfillPreview.error.message}
              />
            ) : null}

            {backfillPreview.data ? (
              <section
                data-slot="backfill-preview-panel"
                className="space-y-4 rounded-[var(--radius-panel)] bg-[var(--color-inset)]/65 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Badge variant={backfillPreview.data.executable ? "positive" : "caution"}>
                      {backfillPreview.data.executable ? "可以补抓" : "暂不可补抓"}
                    </Badge>
                    {backfillPreview.isDemo ? <Badge variant="accent">演示数据</Badge> : null}
                  </div>
                  <span className="text-[12px] text-[var(--color-ink-muted)] tabular-nums">
                    库里已有 {backfillPreview.data.coverage.existingItemCount} 篇帖子
                  </span>
                </div>

                <p className="text-[12.5px] leading-relaxed text-[var(--color-ink-secondary)]">
                  {backfillPreview.data.coverage.note}
                </p>

                {/* Reusable 0-cost Batches */}
                {backfillPreview.data.reusableBatches.length > 0 ? (
                  <div className="space-y-1.5">
                    <span className="text-[12px] font-medium text-[var(--color-positive)]">
                      可直接看已抓好的历史帖子（不扣额度）
                    </span>
                    {backfillPreview.data.reusableBatches.map((batch) => (
                      <div
                        key={batch.id}
                        className="flex items-center justify-between gap-2 rounded-[10px] bg-[var(--color-surface)] px-3 py-2 text-[12px]"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-medium text-[var(--color-ink)]">{batch.label}</p>
                          <p className="text-[11px] text-[var(--color-ink-muted)] tabular-nums">
                            {batch.itemCount} 条样本 · {batch.visibility === "shared" ? "共享批次" : "个人私有"}
                          </p>
                        </div>
                        <Badge variant="positive">0 费用</Badge>
                      </div>
                    ))}
                  </div>
                ) : null}

                {/* Resource Estimate */}
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-[10px] bg-[var(--color-surface)] px-3 py-2.5 tabular-nums">
                    <div className="text-[11px] text-[var(--color-ink-muted)]">预估请求</div>
                    <div className="mt-0.5 text-[17px] font-semibold text-[var(--color-ink)]">
                      {backfillPreview.data.estimate.requests}
                    </div>
                  </div>
                  <div className="rounded-[10px] bg-[var(--color-surface)] px-3 py-2.5 tabular-nums">
                    <div className="text-[11px] text-[var(--color-ink-muted)]">个人资源</div>
                    <div className="mt-0.5 text-[17px] font-semibold text-[var(--color-ink)]">
                      {backfillPreview.data.estimate.personalResources}
                    </div>
                  </div>
                  <div className="rounded-[10px] bg-[var(--color-surface)] px-3 py-2.5 tabular-nums">
                    <div className="text-[11px] text-[var(--color-ink-muted)]">全站资源</div>
                    <div className="mt-0.5 text-[17px] font-semibold text-[var(--color-ink)]">
                      {backfillPreview.data.estimate.systemResources}
                    </div>
                  </div>
                </div>

                {backfillPreview.data.blockers.length > 0 ? (
                  <div className="rounded-[10px] bg-[var(--color-danger-soft)] p-3 text-[12.5px] text-[var(--color-danger)]">
                    <p className="font-semibold">阻塞说明</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[var(--color-ink-body)]">
                      {backfillPreview.data.blockers.map((b) => (
                        <li key={b}>{b}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                <label className="flex cursor-pointer items-start gap-2.5 rounded-[10px] bg-[var(--color-inset)] px-3 py-2.5 text-[12.5px] text-[var(--color-ink-body)]">
                  <input
                    type="checkbox"
                    checked={backfillConfirmed}
                    disabled={!backfillPreview.data.executable}
                    onChange={(e) => setBackfillConfirmed(e.target.checked)}
                    className="mt-0.5 accent-[var(--color-accent)]"
                  />
                  <span>
                    我已核对存量与资源估价，确认发起免项目一次性补采（产物归属个人私有批次，携带幂等键防重复扣费）。
                  </span>
                </label>

                <div className="flex items-center justify-end gap-2">
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={
                      !backfillConfirmed ||
                      backfillSubmitting ||
                      !backfillPreview.data.executable
                    }
                    onClick={() => void handleBackfillCollect()}
                    icon={
                      backfillSubmitting ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Download className="size-3.5" />
                      )
                    }
                  >
                    确认发起补采
                  </Button>
                </div>
              </section>
            ) : null}

            {backfillReceipt ? (
              <div
                data-slot="backfill-receipt"
                className="space-y-2 rounded-[var(--radius-tile)] bg-[var(--color-positive-soft)] px-4 py-3 text-[12.5px] text-[var(--color-ink)]"
              >
                <p className="flex items-center gap-1.5 font-semibold text-[var(--color-positive)]">
                  <CheckCircle2 className="size-4" />
                  {backfillReceipt.isDemo ? "演示回执 · 免项目补采契约已就绪" : "补采任务已入队"}
                </p>
                <p className="font-mono text-[11.5px] text-[var(--color-ink-body)]">
                  jobId: {backfillReceipt.jobId}
                </p>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--color-ink-muted)]">
                  <span className="truncate font-mono">
                    Idempotency-Key: {backfillReceipt.idempotencyKey}
                  </span>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => copyIdempotencyKey(backfillReceipt.idempotencyKey)}
                    icon={copiedKey ? <Check className="size-3" /> : <Copy className="size-3" />}
                  >
                    {copiedKey ? "已复制" : "复制幂等键"}
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </Drawer>
  );
}
