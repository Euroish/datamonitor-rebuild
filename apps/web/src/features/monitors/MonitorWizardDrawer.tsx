import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, Radar, Sparkles } from "lucide-react";
import { Link, useNavigate } from "react-router";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { ApiError } from "@/api/client";
import type { MonitorPlanPreviewDto } from "@/api/contracts";
import { createMonitor, previewMonitorPlan } from "@/api/queries";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { Drawer } from "@/ui/Drawer";
import { StateNotice } from "@/ui/StateNotice";
import {
  buildMonitorCreateBody,
  monitorBlocker,
  createIdempotencyKey,
  parseMonitorPrompt,
  type ParsedMonitorIntent,
  type SocialPlatformChoice,
} from "./parseMonitorPrompt";
interface MonitorWizardDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const MONITOR_EXAMPLES = [
  "vLLM, SGLang vs TensorRT-LLM",
  "r/LocalLLaMA, r/MachineLearning",
  "@karpathy @sama",
  "r/LocalLLaMA: KV cache, speculative decoding",
] as const;

const KIND_LABELS: Record<ParsedMonitorIntent["kind"], string> = {
  keyword: "关键词对比",
  community_bundle: "社区观察包",
  author_list: "作者组追踪",
};

const ROLE_LABELS: Record<"primary" | "competitor" | "bundle_member", string> =
  {
    primary: "主目标",
    competitor: "对照竞品",
    bundle_member: "社区/作者成员",
  };

const FILTER_MODE_LABELS: Record<
  "native" | "post_filter" | "unsupported",
  string
> = {
  native: "直接按词抓取",
  post_filter: "抓取后筛选",
  unsupported: "暂不支持",
};

function parseOptionalFilterInt(raw: string, max: number): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const n = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.min(max, n);
}

export default function MonitorWizardDrawer({
  open,

  onOpenChange,
}: MonitorWizardDrawerProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { isAuthenticated, authGeneration, openAuthPrompt, user } = useAuthSession();
  const staff = user?.role === "admin" || user?.role === "owner";

  const [monitorInput, setMonitorInput] = useState("");
  const [monitorNameOverride, setMonitorNameOverride] = useState("");
  const [preferredPlatforms, setPreferredPlatforms] = useState<
    SocialPlatformChoice[]
  >(["reddit", "x"]);
  const [scheduleIntervalHours, setScheduleIntervalHours] = useState(24);
  const [dailyItemBudget, setDailyItemBudget] = useState<number | null>(null);
  const [monitorSort, setMonitorSort] = useState<"new" | "top" | "hot">("new");
  const [monitorMinLikes, setMonitorMinLikes] = useState("");
  const [monitorMinComments, setMonitorMinComments] = useState("");
  const [monitorMinCommentScore, setMonitorMinCommentScore] = useState("");
  const [monitorMinCommentReplies, setMonitorMinCommentReplies] = useState("");

  const [monitorPreview, setMonitorPreview] = useState<{
    loading: boolean;
    data: MonitorPlanPreviewDto | null;
    error: { kind: "policy" | "error"; message: string } | null;
  }>({ loading: false, data: null, error: null });
  const [monitorIdempotencyKey, setMonitorIdempotencyKey] = useState(() =>
    createIdempotencyKey("mon"),
  );
  const [monitorSubmitting, setMonitorSubmitting] = useState(false);
  const [monitorReceipt, setMonitorReceipt] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const parsedMonitor = useMemo(
    () => parseMonitorPrompt(monitorInput, preferredPlatforms),
    [monitorInput, preferredPlatforms],
  );

  useEffect(() => {
    setMonitorPreview({ loading: false, data: null, error: null });
    setMonitorReceipt(null);
    setMonitorIdempotencyKey(createIdempotencyKey("mon"));
    return () => abortRef.current?.abort();
  }, [
    authGeneration,
    monitorInput,
    monitorNameOverride,
    preferredPlatforms,
    scheduleIntervalHours,
    dailyItemBudget,
    monitorSort,
    monitorMinLikes,
    monitorMinComments,
    monitorMinCommentScore,
    monitorMinCommentReplies,
  ]);

  const togglePreferredPlatform = (platform: SocialPlatformChoice) => {
    setPreferredPlatforms((prev) => {
      if (prev.includes(platform)) {
        return prev.length > 1 ? prev.filter((p) => p !== platform) : prev;
      }
      return [...prev, platform];
    });
  };

  const makeBody = (automatic: boolean) =>
    buildMonitorCreateBody(parsedMonitor!, {
      automatic,
      name: monitorNameOverride,
      scheduleIntervalHours,
      dailyItemBudget,
      sort: monitorSort,
      minLikes: parseOptionalFilterInt(monitorMinLikes, 1_000_000),
      minComments: parseOptionalFilterInt(monitorMinComments, 100_000),
      minCommentReplies: parseOptionalFilterInt(monitorMinCommentReplies, 100_000),
      minCommentScore: parseOptionalFilterInt(
        monitorMinCommentScore,
        1_000_000,
      ),
    });
  const handleMonitorPreview = async () => {
    if (!parsedMonitor) {
      setMonitorPreview({
        loading: false,
        data: null,
        error: {
          kind: "error",
          message: "请输入关键词、r/社区名 或 @作者账号。",
        },
      });
      return;
    }

    setMonitorReceipt(null);

    if (!isAuthenticated) {
      openAuthPrompt("登录后新建监测");
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setMonitorPreview({ loading: true, data: null, error: null });

    try {
      const body = makeBody(true);
      const data = await previewMonitorPlan(
        body,
        authGeneration,
        controller.signal,
      );
      setMonitorPreview({ loading: false, data, error: null });
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof ApiError) {
        if (err.isAuthError) {
          setMonitorPreview({ loading: false, data: null, error: null });
          openAuthPrompt("登录后新建监测");
          return;
        }
        if (err.status === 403) {
          setMonitorPreview({
            loading: false,
            data: null,
            error: {
              kind: "policy",
              message: err.message || "暂时无法新建监测。",
            },
          });
          return;
        }
        setMonitorPreview({
          loading: false,
          data: null,
          error: { kind: "error", message: err.message },
        });
        return;
      }
      setMonitorPreview({
        loading: false,
        data: null,
        error: { kind: "error", message: "获取监测计划预览失败，请稍后重试。" },
      });
    }
  };

  const handleMonitorCreate = async (automatic: boolean) => {
    if (!parsedMonitor || monitorSubmitting || monitorReceipt) return;
    if (
      automatic &&
      (!monitorPreview.data || monitorPreview.data.blockers.length)
    )
      return;
    const body = makeBody(automatic);
    if (!isAuthenticated) return openAuthPrompt("登录后新建监测");
    setMonitorSubmitting(true);
    try {
      const created = await createMonitor(
        body,
        monitorIdempotencyKey + (automatic ? "-auto" : "-manual"),
        authGeneration,
      );
      await queryClient.invalidateQueries({
        queryKey: ["intelligence", "monitors"],
      });
      if (!automatic) {
        onOpenChange(false);
        navigate("/monitors?m=" + created.id);
        return;
      }
      setMonitorReceipt({ id: created.id, name: created.name });
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.isAuthError) {
          openAuthPrompt("创建监测需要先登录账号。");
        } else if (err.status === 403) {
          toast.error(err.message || "当前账号策略不允许创建自动调度监测");
        } else if (err.isConflict) {
          toast.error("请求与已有配置冲突，请重新预览并确认。");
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

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      size="wide"
      title="新建监测"
    >
      <div data-slot="monitor-wizard-drawer" className="space-y-5">
        <div className="space-y-5">
          <form
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              void handleMonitorCreate(false);
            }}
            className="space-y-3.5"
          >
            <fieldset
              disabled={monitorSubmitting || !!monitorReceipt}
              className="min-w-0 space-y-3.5"
            >
              <div className="space-y-1.5">
                <label
                  htmlFor="monitor-single-input"
                  className="block text-[13px] font-medium text-[var(--color-ink)]"
                >
                  追踪目标
                </label>
                <input
                  id="monitor-single-input"
                  type="text"
                  value={monitorInput}
                  onChange={(e) => setMonitorInput(e.target.value)}
                  placeholder="例如 r/books、@作者名或 sourdough"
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
                    <Badge variant="accent">
                      {KIND_LABELS[parsedMonitor.kind]}
                    </Badge>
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
                  筛选与自动采集设置（每 {scheduleIntervalHours} 小时 ·{" "}
                  {staff ? "无个人日上限" : dailyItemBudget === null ? "继承账户额度" : dailyItemBudget + " 条/日"} ·{" "}
                  {monitorSort === "new"
                    ? "最新帖子"
                    : monitorSort === "hot"
                      ? "热门帖子"
                      : "高赞帖子"}
                  ）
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
                      placeholder={
                        parsedMonitor?.suggestedName ?? "自动生成名称"
                      }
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
                      onChange={(e) =>
                        setScheduleIntervalHours(Number(e.target.value))
                      }
                      className="h-8.5 w-full rounded-[8px] bg-[var(--color-surface)] px-2.5 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none tabular-nums"
                    >
                      <option value={6}>每 6 小时</option>
                      <option value={8}>每 8 小时</option>
                      <option value={12}>每 12 小时</option>
                      <option value={24}>每 24 小时</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor={staff ? "monitor-sort" : "monitor-budget"}
                      className="mb-1 block text-[11.5px] font-medium text-[var(--color-ink-muted)]"
                    >
                      {staff ? "采集排序" : "日预算上限 · 采集排序"}
                    </label>
                    <div className="flex gap-1.5">
                      {!staff && <select
                        id="monitor-budget"
                        aria-label="日预算上限"
                        value={dailyItemBudget ?? ""}
                        onChange={(e) =>
                          setDailyItemBudget(e.target.value ? Number(e.target.value) : null)
                        }
                        className="h-8.5 flex-1 rounded-[8px] bg-[var(--color-surface)] px-2 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none tabular-nums"
                      >
                        <option value="">继承账户额度</option>
                        <option value={200}>200 条/日</option>
                        <option value={500}>500 条/日</option>
                        <option value={1000}>1,000 条/日</option>
                      </select>}
                      <select id="monitor-sort"
                        aria-label="采集排序"
                        value={monitorSort}
                        onChange={(e) =>
                          setMonitorSort(
                            e.target.value as "new" | "top" | "hot",
                          )
                        }
                        className="h-8.5 w-24 rounded-[8px] bg-[var(--color-surface)] px-2 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none"
                      >
                        <option value="new">最新帖子</option>
                        <option value="hot">热门帖子</option>
                        <option value="top">高赞帖子</option>
                      </select>
                    </div>
                  </div>

                  <div className="sm:col-span-2 grid grid-cols-1 gap-2.5 border-t border-[var(--color-border-subtle)] pt-2.5 sm:grid-cols-2">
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
                        评论最低得分 · Reddit（选填）
                      </label>
                      <input
                        id="monitor-min-comment-score"
                        type="number"
                        min={0}
                        max={1000000}
                        inputMode="numeric"
                        value={monitorMinCommentScore}
                        onChange={(e) =>
                          setMonitorMinCommentScore(e.target.value)
                        }
                        placeholder="不限，独立过滤评论"
                        className="h-8.5 w-full rounded-[8px] bg-[var(--color-surface)] px-2.5 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none tabular-nums placeholder:text-[var(--color-ink-muted)]"
                      />
                    </div>
                    <label className="block text-[11.5px] font-medium text-[var(--color-ink-muted)]">
                      评论最少直接回复数 · Reddit（选填）
                      <input
                        type="number" min={0} max={100000} inputMode="numeric"
                        value={monitorMinCommentReplies}
                        onChange={(e) => setMonitorMinCommentReplies(e.target.value)}
                        placeholder="不限，仅筛选评论"
                        className="mt-1 h-8.5 w-full rounded-[8px] bg-[var(--color-surface)] px-2.5 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] tabular-nums placeholder:text-[var(--color-ink-muted)]"
                      />
                    </label>
                  </div>
                </div>
              </details>

              <p className="text-sm text-[var(--color-ink-secondary)]">
                创建后即可查看已有数据。需要持续更新时，再配置自动采集。
              </p>
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  onClick={() => void handleMonitorPreview()}
                  variant="outline"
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
                  预览自动采集
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={!parsedMonitor || monitorSubmitting}
                >
                  {monitorSubmitting ? "正在创建…" : "创建监测"}
                </Button>
              </div>
            </fieldset>
          </form>

          {monitorPreview.error ? (
            <StateNotice
              kind="error"
              title={
                monitorPreview.error.kind === "policy"
                  ? "自动采集暂不可用，仍可创建手动监测"
                  : "估算失败"
              }
              description={monitorPreview.error.message}
            />
          ) : null}

          {/* Monitor Preview Panel */}
          {monitorPreview.data && !monitorReceipt ? (
            <section
              data-slot="monitor-preview-panel"
              className="space-y-4 rounded-[var(--radius-panel)] bg-[var(--color-inset)]/65 p-4"
            >
              <h3 className="font-medium">预计每日用量</h3>

              {/* Unified 3-column Metric Strip (zero nested cards) */}
              <div className="grid grid-cols-3 divide-x divide-[var(--color-border-subtle)] rounded-[var(--radius-tile)] bg-[var(--color-paper)] py-3 text-center tabular-nums">
                <div className="px-2">
                  <div className="text-[11.5px] text-[var(--color-ink-muted)]">
                    追踪来源
                  </div>
                  <div className="mt-0.5 text-[18px] font-semibold text-[var(--color-ink)]">
                    {monitorPreview.data.sources.length}
                  </div>
                </div>
                <div className="px-2">
                  <div className="text-[11.5px] text-[var(--color-ink-muted)]">
                    每日请求
                  </div>
                  <div className="mt-0.5 text-[18px] font-semibold text-[var(--color-ink)]">
                    {monitorPreview.data.estimatedDaily.requests}
                  </div>
                </div>
                <div className="px-2">
                  <div className="text-[11.5px] text-[var(--color-ink-muted)]">
                    每日额度
                  </div>
                  <div className="mt-0.5 text-[18px] font-semibold text-[var(--color-ink)]">
                    {monitorPreview.data.estimatedDaily.systemResources}
                  </div>
                </div>
              </div>

              {monitorPreview.data.blockers.length > 0 ? (
                <div className="rounded-[10px] bg-[var(--color-danger-soft)] p-3 text-[12.5px] text-[var(--color-danger)]">
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[var(--color-ink-body)]">
                    {monitorPreview.data.blockers.map((b) => (
                      <li key={b}>{monitorBlocker(b)}</li>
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
                      {src.sampling === "recent_discovery"
                        ? "按最新帖子抓取"
                        : "按热门帖子抓取"}
                      {" · "}
                      关键词筛选：{FILTER_MODE_LABELS[src.filters.query]}
                    </div>
                  </div>
                ))}
              </div>

              {monitorPreview.data.notes.length > 0 && (
                <details className="text-sm">
                  <summary className="cursor-pointer">采集说明</summary>
                  {monitorPreview.data.notes.map((note) => (
                    <p key={note}>{note}</p>
                  ))}
                </details>
              )}
              <div className="flex items-center justify-end gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  disabled={
                    monitorSubmitting || monitorPreview.data.blockers.length > 0
                  }
                  onClick={() => void handleMonitorCreate(true)}
                  icon={
                    monitorSubmitting ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Radar className="size-3.5" />
                    )
                  }
                >
                  创建并开启自动采集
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
                已创建监测
              </p>
              <Link
                className="underline"
                to={"/monitors?m=" + monitorReceipt.id}
                onClick={() => onOpenChange(false)}
              >
                {monitorReceipt.name} · 打开监测
              </Link>
            </div>
          ) : null}
        </div>
      </div>
    </Drawer>
  );
}
