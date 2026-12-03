import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  FileUp,
  Globe,
  Loader2,
  Pencil,
  Rss,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { toast } from "sonner";
import { ApiError } from "@/api/client";
import type {
  CollectionSourcePreview,
  UserRssSubscriptionDto,
  UserRssSubscriptionQuotaDto,
} from "@/api/contracts";
import {
  deleteRssSubscription,
  patchRssSubscription,
  previewRssSubscription,
  rssSubscriptionsQueryOptions,
  subscribeRssSource,
} from "@/api/queries";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { Drawer } from "@/ui/Drawer";
import { SkeletonBlock } from "@/ui/Skeleton";
import { StateNotice } from "@/ui/StateNotice";
import { CossTabs } from "@/ui/Tabs";
import { normalizeCandidateFeedUrl, parseOpmlXml, type OpmlFeedEntry } from "./parseOpml";

export interface RssSubscriptionsDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const GROUP_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "", label: "自动分组" },
  { value: "ai_ml", label: "AI 与模型" },
  { value: "dev_tools", label: "工程与工具" },
  { value: "tech_news", label: "科技资讯" },
  { value: "research", label: "研究论文" },
  { value: "product", label: "产品设计" },
  { value: "general", label: "综合阅读" },
];

const GROUP_LABELS: Record<string, string> = Object.fromEntries(
  GROUP_OPTIONS.filter((g) => g.value).map((g) => [g.value, g.label]),
);

const LOCALE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "", label: "自动语言" },
  { value: "zh-CN", label: "中文 (zh-CN)" },
  { value: "en-US", label: "English (en-US)" },
  { value: "ja-JP", label: "日本語 (ja-JP)" },
];

const DEMO_SUBSCRIPTIONS: UserRssSubscriptionDto[] = [
  {
    id: "00000000-0000-4000-8000-000000000101",
    sourceId: "00000000-0000-4000-8000-000000000201",
    url: "https://simonwillison.net/atom/everything/",
    label: "Simon Willison's Weblog",
    customLabel: "Simon Willison 工程笔记",
    sourceGroup: "ai_ml",
    locale: "en-US",
    state: "active",
    lastSuccessAt: "2026-12-01T12:40:00.000Z",
    subscriberManaged: true,
    createdAt: "2026-11-18T08:00:00.000Z",
    updatedAt: "2026-12-01T12:40:00.000Z",
  },
  {
    id: "00000000-0000-4000-8000-000000000102",
    sourceId: "00000000-0000-4000-8000-000000000202",
    url: "https://engineering.fb.com/feed/",
    label: "Engineering at Meta",
    customLabel: null,
    sourceGroup: "dev_tools",
    locale: "en-US",
    state: "active",
    lastSuccessAt: "2026-12-01T11:15:00.000Z",
    subscriberManaged: false,
    createdAt: "2026-11-22T09:15:00.000Z",
    updatedAt: "2026-12-01T11:15:00.000Z",
  },
  {
    id: "00000000-0000-4000-8000-000000000103",
    sourceId: "00000000-0000-4000-8000-000000000203",
    url: "https://jvns.ca/atom.xml",
    label: "Julia Evans",
    customLabel: null,
    sourceGroup: "dev_tools",
    locale: "en-US",
    state: "active",
    lastSuccessAt: "2026-12-01T09:30:00.000Z",
    subscriberManaged: true,
    createdAt: "2026-11-25T14:20:00.000Z",
    updatedAt: "2026-12-01T09:30:00.000Z",
  },
];

const DEMO_QUOTA: UserRssSubscriptionQuotaDto = {
  used: 3,
  limit: 20,
  remaining: 17,
};

function formatShortTime(iso: string | null): string {
  if (!iso) return "尚未抓取";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes(),
  ).padStart(2, "0")}`;
}

function buildDemoPreview(normalizedUrl: string): CollectionSourcePreview {
  const host = new URL(normalizedUrl).hostname.replace(/^www\./, "");
  const isFeedLike = /rss|atom|feed|\.xml$/i.test(normalizedUrl);
  return {
    mode: isFeedLike ? "fetched" : "validated",
    target: { type: "feed", url: normalizedUrl },
    providerEnabled: true,
    feeds: isFeedLike
      ? [normalizedUrl]
      : [`https://${host}/feed.xml`, `https://${host}/atom.xml`],
    items: isFeedLike
      ? [
          {
            url: `${normalizedUrl}#entry-1`,
            title: `${host}：低延迟流式索引与边缘缓存实战复盘`,
            publishedAt: "2026-12-01T11:20:00.000Z",
            summary: "分享了在低内存机器上优化查询延迟的实测经验，以及缓存失效时的排查思路。",
          },
          {
            url: `${normalizedUrl}#entry-2`,
            title: `${host}：为什么我们把批处理改成了按需增量更新`,
            publishedAt: "2026-11-29T08:45:00.000Z",
            summary: "记录了从定时全量刷新迁移到增量更新后的资源变化和踩坑总结。",
          },
        ]
      : [],
  };
}

/**
 * Custom RSS Sniffing & Subscriptions Management Drawer.
 * - Aligns strictly with `/v1/sources/subscriptions/*` (`UserRssPreviewInput`, `SourcePreview`,
 *   `UserRssSubscribeInput`, `UserRssSubscribeResponse`, `UserRssSubscriptionList`).
 * - Preview triggers only on explicit submit (never per keystroke), clearly separates `fetched` vs `validated`,
 *   treats `alreadySubscribed` as success, surfaces 409 quota guidance, and supports sequential OPML import.
 */
export default function RssSubscriptionsDrawer({
  open,
  onOpenChange,
}: RssSubscriptionsDrawerProps) {
  const queryClient = useQueryClient();
  const { isAuthenticated, authGeneration, openAuthPrompt } = useAuthSession();

  const [tab, setTab] = useState<"manage" | "opml">("manage");
  const [rawUrl, setRawUrl] = useState("");
  const [selectedFeedUrl, setSelectedFeedUrl] = useState<string | null>(null);
  const [customLabel, setCustomLabel] = useState("");
  const [sourceGroup, setSourceGroup] = useState("");
  const [locale, setLocale] = useState("");

  const [previewState, setPreviewState] = useState<{
    loading: boolean;
    data: CollectionSourcePreview | null;
    isDemo: boolean;
    error: { kind: "policy" | "rate_limit" | "error"; message: string } | null;
  }>({ loading: false, data: null, isDemo: false, error: null });

  const [subscribing, setSubscribing] = useState(false);
  const [quotaConflictMessage, setQuotaConflictMessage] = useState<string | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);

  const [groupFilter, setGroupFilter] = useState<string>("all");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState("");
  const [mutatingId, setMutatingId] = useState<string | null>(null);

  // Demo-only local state when unauthenticated (explicitly labeled 演示预览)
  const [demoItems, setDemoItems] = useState<UserRssSubscriptionDto[]>(DEMO_SUBSCRIPTIONS);

  // OPML import state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [opmlText, setOpmlText] = useState("");
  const [opmlEntries, setOpmlEntries] = useState<OpmlFeedEntry[]>([]);
  const [opmlSkipped, setOpmlSkipped] = useState(0);
  const [opmlSelected, setOpmlSelected] = useState<Record<string, boolean>>({});
  const [opmlImporting, setOpmlImporting] = useState(false);
  const [opmlSummary, setOpmlSummary] = useState<{
    added: number;
    already: number;
    failed: number;
    stoppedReason: string | null;
  } | null>(null);

  const subscriptionsQuery = useQuery(
    rssSubscriptionsQueryOptions(authGeneration, open && isAuthenticated),
  );

  const isDemoMode = !isAuthenticated;
  const items = isDemoMode ? demoItems : (subscriptionsQuery.data?.items ?? []);
  const quota: UserRssSubscriptionQuotaDto = isDemoMode
    ? {
        used: demoItems.length,
        limit: DEMO_QUOTA.limit,
        remaining: Math.max(0, DEMO_QUOTA.limit - demoItems.length),
      }
    : (subscriptionsQuery.data?.quota ?? { used: 0, limit: 20, remaining: 20 });

  const availableGroups = useMemo(() => {
    const set = new Set<string>();
    for (const item of items) {
      if (item.sourceGroup) set.add(item.sourceGroup);
    }
    return [...set];
  }, [items]);

  const filteredItems = useMemo(() => {
    if (groupFilter === "all") return items;
    if (groupFilter === "ungrouped") return items.filter((item) => !item.sourceGroup);
    return items.filter((item) => item.sourceGroup === groupFilter);
  }, [items, groupFilter]);

  const previewAbortRef = useRef<AbortController | null>(null);

  const handlePreview = async (event?: FormEvent) => {
    event?.preventDefault();
    setQuotaConflictMessage(null);
    const normalized = normalizeCandidateFeedUrl(rawUrl);
    if (!normalized) {
      setPreviewState({
        loading: false,
        data: null,
        isDemo: false,
        error: { kind: "error", message: "请输入有效的公开网页或 RSS / Atom 链接（含域名）。" },
      });
      return;
    }

    if (!isAuthenticated) {
      const demoPreview = buildDemoPreview(normalized);
      setSelectedFeedUrl(demoPreview.feeds[0] ?? normalized);
      setPreviewState({ loading: false, data: demoPreview, isDemo: true, error: null });
      return;
    }

    previewAbortRef.current?.abort();
    const controller = new AbortController();
    previewAbortRef.current = controller;
    setPreviewState({ loading: true, data: null, isDemo: false, error: null });

    try {
      const data = await previewRssSubscription(
        { url: normalized },
        authGeneration,
        controller.signal,
      );
      setSelectedFeedUrl(data.feeds[0] ?? normalized);
      setPreviewState({ loading: false, data, isDemo: false, error: null });
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof ApiError) {
        if (err.isAuthError) {
          setPreviewState({ loading: false, data: null, isDemo: false, error: null });
          openAuthPrompt("探测自定义 RSS 需要先登录账号。");
          return;
        }
        if (err.status === 403) {
          setPreviewState({
            loading: false,
            data: null,
            isDemo: false,
            error: {
              kind: "policy",
              message: "当前账号权限策略未开放自定义 RSS 探测，请联系管理员核对套餐策略。",
            },
          });
          return;
        }
        if (err.isRateLimited) {
          const waitSec = Math.max(1, Math.ceil((err.retryAfterMs ?? 3000) / 1000));
          setPreviewState({
            loading: false,
            data: null,
            isDemo: false,
            error: {
              kind: "rate_limit",
              message: `当前已有探测在进行或触发频率限制，请在约 ${waitSec} 秒后重试。`,
            },
          });
          return;
        }
        setPreviewState({
          loading: false,
          data: null,
          isDemo: false,
          error: { kind: "error", message: err.message },
        });
        return;
      }
      setPreviewState({
        loading: false,
        data: null,
        isDemo: false,
        error: { kind: "error", message: "探测链接失败，请检查网络或链接是否可公开访问。" },
      });
    }
  };

  const handleSubscribe = async () => {
    const targetUrl = selectedFeedUrl ?? normalizeCandidateFeedUrl(rawUrl);
    if (!targetUrl) {
      toast.error("请先输入并探测有效的订阅链接");
      return;
    }

    if (!isAuthenticated) {
      const existing = demoItems.find((item) => item.url.toLowerCase() === targetUrl.toLowerCase());
      if (existing) {
        setHighlightedId(existing.id);
        toast.success(`「${existing.customLabel || existing.label}」已在你的订阅列表中（演示预览）`);
        return;
      }
      if (demoItems.length >= DEMO_QUOTA.limit) {
        setQuotaConflictMessage("演示配额已满，请在下方管理列表中移除不常用订阅后再试。");
        return;
      }
      const host = new URL(targetUrl).hostname.replace(/^www\./, "");
      const now = new Date().toISOString();
      const created: UserRssSubscriptionDto = {
        id: `demo-rss-${Date.now()}`,
        sourceId: `demo-src-${Date.now()}`,
        url: targetUrl,
        label: customLabel.trim() || host,
        customLabel: customLabel.trim() || null,
        sourceGroup: sourceGroup || null,
        locale: locale || null,
        state: "active",
        lastSuccessAt: null,
        subscriberManaged: true,
        createdAt: now,
        updatedAt: now,
      };
      setDemoItems((prev) => [created, ...prev]);
      setHighlightedId(created.id);
      setRawUrl("");
      setCustomLabel("");
      setPreviewState({ loading: false, data: null, isDemo: false, error: null });
      toast.success(`已订阅「${created.label}」（演示预览，登录后持久同步）`);
      return;
    }

    setSubscribing(true);
    setQuotaConflictMessage(null);
    try {
      const payload = {
        url: targetUrl,
        ...(customLabel.trim() ? { label: customLabel.trim() } : {}),
        ...(sourceGroup ? { sourceGroup } : {}),
        ...(locale ? { locale } : {}),
      };
      const result = await subscribeRssSource(payload, authGeneration);
      await queryClient.invalidateQueries({ queryKey: ["sources", "subscriptions"] });
      setHighlightedId(result.subscription.id);

      if (result.alreadySubscribed) {
        toast.success(
          `「${result.subscription.customLabel || result.subscription.label}」已在你的订阅列表中`,
        );
      } else {
        toast.success(
          result.sharedSourceReused
            ? `已订阅「${result.subscription.label}」（已复用站点公共源）`
            : `已成功订阅「${result.subscription.label}」`,
        );
      }
      setRawUrl("");
      setCustomLabel("");
      setSelectedFeedUrl(null);
      setPreviewState({ loading: false, data: null, isDemo: false, error: null });
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.isAuthError) {
          openAuthPrompt("添加自定义 RSS 订阅需要先登录账号。");
        } else if (err.isConflict) {
          setQuotaConflictMessage(
            err.message ||
              `已达到当前账号的订阅配额上限（${quota.used}/${quota.limit}），请在下方管理列表中取消不常用订阅后重试。`,
          );
        } else if (err.status === 403) {
          toast.error("当前账号策略不允许写入自定义订阅");
        } else if (err.isRateLimited) {
          toast.error("操作过于频繁，请稍后再试");
        } else {
          toast.error(err.message);
        }
      } else {
        toast.error("订阅失败，请稍后重试");
      }
    } finally {
      setSubscribing(false);
    }
  };

  const handleRenameSubmit = async (item: UserRssSubscriptionDto) => {
    const trimmed = editingDraft.trim();
    const nextLabel = trimmed.length > 0 ? trimmed : null;
    if (!isAuthenticated) {
      setDemoItems((prev) =>
        prev.map((row) => (row.id === item.id ? { ...row, customLabel: nextLabel } : row)),
      );
      setEditingId(null);
      toast.success("已更新自定义名称（演示预览）");
      return;
    }

    setMutatingId(item.id);
    try {
      await patchRssSubscription(item.id, { customLabel: nextLabel }, authGeneration);
      await queryClient.invalidateQueries({ queryKey: ["sources", "subscriptions"] });
      setEditingId(null);
      toast.success("已更新订阅名称");
    } catch (err) {
      if (err instanceof ApiError && err.isAuthError) {
        openAuthPrompt("修改订阅名称需要先登录账号。");
      } else {
        toast.error(err instanceof Error ? err.message : "重命名失败");
      }
    } finally {
      setMutatingId(null);
    }
  };

  const handleUnsubscribe = async (item: UserRssSubscriptionDto) => {
    if (!isAuthenticated) {
      setDemoItems((prev) => prev.filter((row) => row.id !== item.id));
      toast("已取消订阅（演示预览）", {
        action: {
          label: "撤销",
          onClick: () => setDemoItems((prev) => [item, ...prev]),
        },
      });
      return;
    }

    setMutatingId(item.id);
    try {
      const res = await deleteRssSubscription(item.id, authGeneration);
      await queryClient.invalidateQueries({ queryKey: ["sources", "subscriptions"] });
      setQuotaConflictMessage(null);
      toast.success(
        res.sourcePaused
          ? `已取消订阅「${item.customLabel || item.label}」（无其他订阅者，后台已自动暂停抓取）`
          : `已取消订阅「${item.customLabel || item.label}」`,
      );
    } catch (err) {
      if (err instanceof ApiError && err.isAuthError) {
        openAuthPrompt("取消订阅需要先登录账号。");
      } else {
        toast.error(err instanceof Error ? err.message : "取消订阅失败");
      }
    } finally {
      setMutatingId(null);
    }
  };

  const parseOpmlContent = (content: string) => {
    setOpmlText(content);
    setOpmlSummary(null);
    const parsed = parseOpmlXml(content);
    setOpmlEntries(parsed.entries);
    setOpmlSkipped(parsed.skippedCount);
    const initialSelected: Record<string, boolean> = {};
    for (const entry of parsed.entries) {
      initialSelected[entry.url] = true;
    }
    setOpmlSelected(initialSelected);
  };

  const handleOpmlFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    parseOpmlContent(text);
    event.target.value = "";
  };

  const selectedOpmlEntries = useMemo(
    () => opmlEntries.filter((entry) => opmlSelected[entry.url]),
    [opmlEntries, opmlSelected],
  );

  const handleBatchImport = async () => {
    if (selectedOpmlEntries.length === 0) return;

    if (!isAuthenticated) {
      let added = 0;
      let already = 0;
      const existingSet = new Set(demoItems.map((i) => i.url.toLowerCase()));
      const nextAdded: UserRssSubscriptionDto[] = [];
      let stoppedReason: string | null = null;

      for (const entry of selectedOpmlEntries) {
        if (existingSet.has(entry.url.toLowerCase())) {
          already += 1;
          continue;
        }
        if (demoItems.length + nextAdded.length >= DEMO_QUOTA.limit) {
          stoppedReason = `已触达配额上限（${DEMO_QUOTA.limit}），剩余条目未导入。`;
          break;
        }
        const now = new Date().toISOString();
        nextAdded.push({
          id: `demo-opml-${Date.now()}-${added}`,
          sourceId: `demo-src-opml-${Date.now()}-${added}`,
          url: entry.url,
          label: entry.label,
          customLabel: null,
          sourceGroup: entry.sourceGroup,
          locale: null,
          state: "active",
          lastSuccessAt: null,
          subscriberManaged: true,
          createdAt: now,
          updatedAt: now,
        });
        existingSet.add(entry.url.toLowerCase());
        added += 1;
      }

      if (nextAdded.length > 0) {
        setDemoItems((prev) => [...nextAdded, ...prev]);
      }
      setOpmlSummary({ added, already, failed: 0, stoppedReason });
      toast.success(`OPML 演示导入完成：新增 ${added} 条，已存在 ${already} 条`);
      return;
    }

    setOpmlImporting(true);
    setOpmlSummary(null);
    let added = 0;
    let already = 0;
    let failed = 0;
    let stoppedReason: string | null = null;

    try {
      for (const entry of selectedOpmlEntries) {
        try {
          const res = await subscribeRssSource(
            {
              url: entry.url,
              label: entry.label,
              ...(entry.sourceGroup ? { sourceGroup: entry.sourceGroup } : {}),
            },
            authGeneration,
          );
          if (res.alreadySubscribed) already += 1;
          else added += 1;
        } catch (err) {
          if (err instanceof ApiError) {
            if (err.isAuthError) {
              openAuthPrompt("导入 OPML 订阅需要先登录账号。");
              stoppedReason = "会话未认证，已暂停导入。";
              break;
            }
            if (err.isConflict) {
              stoppedReason = err.message || "已触达订阅配额上限（409），已自动暂停后续导入。";
              setQuotaConflictMessage(stoppedReason);
              break;
            }
            if (err.isRateLimited) {
              stoppedReason = "触发写入速率限制（429），已暂停剩余条目，请稍后继续。";
              break;
            }
          }
          failed += 1;
        }
      }
      await queryClient.invalidateQueries({ queryKey: ["sources", "subscriptions"] });
      setOpmlSummary({ added, already, failed, stoppedReason });
      if (added > 0 || already > 0) {
        toast.success(`OPML 导入完成：新增 ${added}，已订阅 ${already}${failed ? `，失败 ${failed}` : ""}`);
      }
    } finally {
      setOpmlImporting(false);
    }
  };

  const quotaPct = quota.limit > 0 ? Math.min(100, Math.round((quota.used / quota.limit) * 100)) : 0;

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      size="wide"
      title="管理订阅源"
      description="粘贴博客或 RSS 链接，先看最近更新的文章再加入订阅；也支持导入 OPML 清单。"
      headerMeta={
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={quota.remaining <= 2 ? "caution" : "neutral"}>
            已用 {quota.used} / {quota.limit} 个 · 还可加 {quota.remaining} 个
          </Badge>
          {isDemoMode ? (
            <Badge variant="accent">演示数据 · 登录后保存</Badge>
          ) : (
            <Badge variant="positive">已同步到账号</Badge>
          )}
        </div>
      }
    >
      <div data-slot="rss-subscriptions-drawer" className="space-y-5">
        <div className="flex items-center justify-between gap-3">
          <CossTabs
            ariaLabel="订阅管理切换"
            value={tab}
            onChange={setTab}
            options={[
              { value: "manage", label: "添加订阅", icon: <Rss className="size-3.5" /> },
              { value: "opml", label: "导入 OPML", icon: <FileUp className="size-3.5" /> },
            ]}
          />
          {isDemoMode ? (
            <Button
              size="xs"
              variant="secondary"
              onClick={() => openAuthPrompt("登录后可把博客订阅和 OPML 同步保存到你的阅读列表。")}
            >
              登录保存
            </Button>
          ) : null}
        </div>

        {/* Quota Meter Bar */}
        <div className="rounded-[var(--radius-tile)] bg-[var(--color-inset)]/75 px-4 py-3">
          <div className="mb-1.5 flex items-center justify-between text-[12px] text-[var(--color-ink-secondary)] tabular-nums">
            <span>订阅数量额度</span>
            <span className="font-medium text-[var(--color-ink)]">
              {quota.used} / {quota.limit}（还可添加 {quota.remaining} 个）
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#1C1917]/[0.08]">
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                quotaPct >= 90 ? "bg-[var(--color-caution)]" : "bg-[var(--color-accent)]"
              }`}
              style={{ width: `${quotaPct}%` }}
            />
          </div>
        </div>

        {quotaConflictMessage ? (
          <div
            data-slot="rss-quota-warning"
            className="rounded-[var(--radius-tile)] bg-[var(--color-caution-soft)] px-4 py-3 text-[12.5px] leading-relaxed text-[var(--color-caution)]"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 size-4 shrink-0" />
              <div>
                <p className="font-semibold">订阅配额已满（409）</p>
                <p className="mt-0.5 text-[var(--color-ink-body)]">{quotaConflictMessage}</p>
              </div>
            </div>
          </div>
        ) : null}

        {tab === "manage" ? (
          <div className="space-y-6">
            {/* Single-Input Sniffer Form */}
            <form onSubmit={handlePreview} className="space-y-3">
              <label
                htmlFor="rss-url-input"
                className="block text-[13px] font-medium text-[var(--color-ink)]"
              >
                粘贴网站首页或 RSS / Atom 地址
              </label>
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Globe className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-[var(--color-ink-muted)]" />
                  <input
                    id="rss-url-input"
                    type="text"
                    value={rawUrl}
                    onChange={(e) => setRawUrl(e.target.value)}
                    placeholder="例如 simonwillison.net/atom/everything/ 或博客主页"
                    className="h-9.5 w-full rounded-[var(--radius-control)] bg-[var(--color-surface)] pr-3 pl-8.5 text-[13px] text-[var(--color-ink)] ring-1 ring-[var(--color-border-strong)] transition-shadow outline-none placeholder:text-[var(--color-ink-muted)] focus:ring-2 focus:ring-[var(--color-accent)]/35"
                  />
                </div>
                <Button
                  type="submit"
                  variant="primary"
                  size="default"
                  disabled={previewState.loading || !rawUrl.trim()}
                  icon={
                    previewState.loading ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="size-3.5" />
                    )
                  }
                >
                  检查链接
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11.5px] text-[var(--color-ink-muted)]">一键试试：</span>
                {[
                  { label: "Cloudflare Blog", url: "https://blog.cloudflare.com/rss/" },
                  { label: "GitHub Blog", url: "https://github.blog/feed/" },
                  { label: "Hugging Face", url: "https://huggingface.co/blog/feed.xml" },
                  { label: "Simon Willison", url: "https://simonwillison.net/atom/everything/" },
                ].map((preset) => (
                  <button
                    key={preset.url}
                    type="button"
                    onClick={() => setRawUrl(preset.url)}
                    className="cursor-pointer rounded-full bg-[var(--color-inset)] px-2.5 py-0.5 text-[11.5px] text-[var(--color-ink-secondary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-ink)]"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <p className="text-[12px] text-[var(--color-ink-muted)]">
                点上方推荐源或粘贴博客链接，先看最近更新的文章，满意后再加入订阅。
              </p>
            </form>

            {/* Preview Error / Policy / Rate Limit */}
            {previewState.error ? (
              <StateNotice
                kind={previewState.error.kind === "rate_limit" ? "rate_limited" : "error"}
                title={
                  previewState.error.kind === "policy"
                    ? "当前账号暂未开通自定义订阅"
                    : previewState.error.kind === "rate_limit"
                      ? "检查太频繁了，请稍候"
                      : "无法读取这个链接"
                }
                description={previewState.error.message}
              />
            ) : null}

            {/* Preview Result Card */}
            {previewState.data ? (
              <section
                data-slot="rss-preview-panel"
                className="space-y-4 rounded-[var(--radius-panel)] bg-[var(--color-inset)]/65 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Badge variant={previewState.data.mode === "fetched" ? "positive" : "caution"}>
                      {previewState.data.mode === "fetched"
                        ? "已读到最新文章"
                        : "链接格式可用"}
                    </Badge>
                    {previewState.isDemo ? <Badge variant="accent">演示数据</Badge> : null}
                  </div>
                  <span className="text-[12px] text-[var(--color-ink-muted)] tabular-nums">
                    最近 {previewState.data.items.length} 篇文章
                  </span>
                </div>

                {previewState.data.mode === "validated" ? (
                  <p className="text-[12.5px] leading-relaxed text-[var(--color-ink-secondary)]">
                    已确认链接格式安全可用（当前未联网试抓）。在下面选一个订阅地址即可直接加入。
                  </p>
                ) : null}

                {previewState.data.feeds.length > 0 ? (
                  <div className="space-y-1.5">
                    <span className="text-[12px] font-medium text-[var(--color-ink-secondary)]">
                      找到的订阅地址
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {previewState.data.feeds.map((feedUrl) => {
                        const chosen = selectedFeedUrl === feedUrl;
                        return (
                          <button
                            key={feedUrl}
                            type="button"
                            onClick={() => setSelectedFeedUrl(feedUrl)}
                            className={`inline-flex max-w-full cursor-pointer items-center gap-1.5 truncate rounded-full px-3 py-1.5 text-[12px] transition-all ${
                              chosen
                                ? "bg-[var(--color-paper)] font-medium text-[var(--color-ink)] shadow-[var(--shadow-xs)] ring-1 ring-[var(--color-accent)]"
                                : "bg-[var(--color-paper)]/70 text-[var(--color-ink-secondary)] ring-1 ring-[var(--color-border)] hover:text-[var(--color-ink)]"
                            }`}
                          >
                            {chosen ? (
                              <Check className="size-3 shrink-0 text-[var(--color-accent)]" />
                            ) : null}
                            <span className="truncate">{feedUrl}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                {previewState.data.items.length > 0 ? (
                  <div className="divide-y divide-[var(--color-border-subtle)] rounded-[var(--radius-tile)] bg-[var(--color-paper)] px-3.5">
                    {previewState.data.items.slice(0, 3).map((entry, idx) => (
                      <div
                        key={entry.url ?? `${idx}`}
                        className="py-2.5"
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <p className="truncate text-[13px] font-medium text-[var(--color-ink)]">
                            {entry.title || "无标题条目"}
                          </p>
                          <span className="shrink-0 text-[11px] text-[var(--color-ink-muted)] tabular-nums">
                            {formatShortTime(entry.publishedAt)}
                          </span>
                        </div>
                        {entry.summary ? (
                          <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-[var(--color-ink-secondary)]">
                            {entry.summary}
                          </p>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : null}

                {/* Subscribe Metadata & Primary CTA */}
                <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-3">
                  <input
                    type="text"
                    value={customLabel}
                    onChange={(e) => setCustomLabel(e.target.value)}
                    placeholder="自定义名称（可选）"
                    className="h-8.5 rounded-[8px] bg-[var(--color-surface)] px-2.5 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none placeholder:text-[var(--color-ink-muted)] focus:ring-[var(--color-accent)]/40"
                  />
                  <select
                    aria-label="订阅分组"
                    value={sourceGroup}
                    onChange={(e) => setSourceGroup(e.target.value)}
                    className="h-8.5 rounded-[8px] bg-[var(--color-surface)] px-2 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none"
                  >
                    {GROUP_OPTIONS.map((opt) => (
                      <option key={opt.value || "auto"} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="内容语言"
                    value={locale}
                    onChange={(e) => setLocale(e.target.value)}
                    className="h-8.5 rounded-[8px] bg-[var(--color-surface)] px-2 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none"
                  >
                    {LOCALE_OPTIONS.map((opt) => (
                      <option key={opt.value || "auto"} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      setPreviewState({ loading: false, data: null, isDemo: false, error: null })
                    }
                  >
                    清除预览
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={subscribing}
                    onClick={() => void handleSubscribe()}
                    icon={
                      subscribing ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="size-3.5" />
                      )
                    }
                  >
                    确认订阅此源
                  </Button>
                </div>
              </section>
            ) : null}

            {/* Managed Subscriptions List */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[13.5px] font-semibold text-[var(--color-ink)]">
                  已管理订阅源（{items.length}）
                </h3>
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setGroupFilter("all")}
                    className={`cursor-pointer rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                      groupFilter === "all"
                        ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                        : "bg-[var(--color-inset)] text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
                    }`}
                  >
                    全部
                  </button>
                  {availableGroups.map((group) => (
                    <button
                      key={group}
                      type="button"
                      onClick={() => setGroupFilter(group)}
                      className={`cursor-pointer rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                        groupFilter === group
                          ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                          : "bg-[var(--color-inset)] text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
                      }`}
                    >
                      {GROUP_LABELS[group] ?? group}
                    </button>
                  ))}
                </div>
              </div>

              {subscriptionsQuery.isLoading ? (
                <div className="space-y-2.5">
                  <SkeletonBlock className="h-16 w-full" />
                  <SkeletonBlock className="h-16 w-full" />
                </div>
              ) : subscriptionsQuery.isError ? (
                <StateNotice
                  kind="error"
                  title="无法加载订阅列表"
                  description={
                    subscriptionsQuery.error instanceof Error
                      ? subscriptionsQuery.error.message
                      : "请检查网络连接后重试"
                  }
                  action={
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => void subscriptionsQuery.refetch()}
                    >
                      重试加载
                    </Button>
                  }
                />
              ) : filteredItems.length === 0 ? (
                <StateNotice
                  kind="empty"
                  title="当前分组暂无自定义订阅"
                  description="在上方粘贴任意公开 RSS / Atom 或博客链接，或切换到 OPML 导入批量迁移你的订阅清单。"
                />
              ) : (
                <div className="space-y-2">
                  {filteredItems.map((item) => {
                    const isEditing = editingId === item.id;
                    const isHighlighted = highlightedId === item.id;
                    const displayTitle = item.customLabel || item.label;

                    return (
                      <div
                        key={item.id}
                        data-slot="rss-subscription-row"
                        className={`rounded-[var(--radius-tile)] px-3.5 py-3 transition-colors ${
                          isHighlighted
                            ? "bg-[var(--color-accent-soft)] ring-1 ring-[var(--color-accent)]/30"
                            : "bg-[var(--color-canvas)] hover:bg-[var(--color-inset)]"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            {isEditing ? (
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  value={editingDraft}
                                  onChange={(e) => setEditingDraft(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") void handleRenameSubmit(item);
                                    if (e.key === "Escape") setEditingId(null);
                                  }}
                                  placeholder={item.label}
                                  className="h-7.5 flex-1 rounded-[7px] bg-[var(--color-surface)] px-2 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border-strong)] outline-none"
                                />
                                <button
                                  type="button"
                                  aria-label="保存名称"
                                  disabled={mutatingId === item.id}
                                  onClick={() => void handleRenameSubmit(item)}
                                  className="inline-flex size-7 cursor-pointer items-center justify-center rounded-[7px] bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                                >
                                  <Check className="size-3.5" />
                                </button>
                                <button
                                  type="button"
                                  aria-label="取消编辑"
                                  onClick={() => setEditingId(null)}
                                  className="inline-flex size-7 cursor-pointer items-center justify-center rounded-[7px] text-[var(--color-ink-secondary)] hover:bg-black/5"
                                >
                                  <X className="size-3.5" />
                                </button>
                              </div>
                            ) : (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate text-[13.5px] font-medium text-[var(--color-ink)]">
                                  {displayTitle}
                                </span>
                                {item.sourceGroup ? (
                                  <Badge variant="outline">
                                    {GROUP_LABELS[item.sourceGroup] ?? item.sourceGroup}
                                  </Badge>
                                ) : null}
                                {item.state !== "active" ? (
                                  <Badge variant="caution">{item.state}</Badge>
                                ) : null}
                              </div>
                            )}
                            <p className="mt-1 truncate font-mono text-[11px] text-[var(--color-ink-muted)]">
                              {item.url}
                            </p>
                            <div className="mt-1.5 flex items-center gap-2 text-[11px] text-[var(--color-ink-muted)] tabular-nums">
                              <span>最近成功：{formatShortTime(item.lastSuccessAt)}</span>
                              {item.locale ? <span>· {item.locale}</span> : null}
                            </div>
                          </div>

                          {!isEditing ? (
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                aria-label={`重命名 ${displayTitle}`}
                                onClick={() => {
                                  setEditingId(item.id);
                                  setEditingDraft(item.customLabel ?? item.label);
                                }}
                                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-[7px] text-[var(--color-ink-muted)] transition-colors hover:bg-black/5 hover:text-[var(--color-ink)]"
                              >
                                <Pencil className="size-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label={`取消订阅 ${displayTitle}`}
                                disabled={mutatingId === item.id}
                                onClick={() => void handleUnsubscribe(item)}
                                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-[7px] text-[var(--color-ink-muted)] transition-colors hover:bg-[var(--color-danger-soft)] hover:text-[var(--color-danger)]"
                              >
                                <Trash2 className="size-3.5" />
                              </button>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        ) : (
          /* OPML Batch Import Tab */
          <div className="space-y-4">
            <div className="rounded-[var(--radius-panel)] bg-[var(--color-canvas)] p-4 ring-1 ring-[var(--color-border)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-[13.5px] font-semibold text-[var(--color-ink)]">
                    从 OPML 文件批量导入
                  </h3>
                  <p className="mt-0.5 text-[12px] text-[var(--color-ink-muted)]">
                    自动识别目录分组与 xmlUrl 去重，导入按剩余配额顺序提交并在触达 409 / 429 时自动停止。
                  </p>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".opml,.xml,text/xml,application/xml"
                  onChange={(e) => void handleOpmlFileChange(e)}
                  className="hidden"
                />
                <Button
                  size="sm"
                  variant="outline"
                  icon={<FileUp className="size-3.5" />}
                  onClick={() => fileInputRef.current?.click()}
                >
                  选择 OPML 文件
                </Button>
              </div>

              <textarea
                rows={4}
                value={opmlText}
                onChange={(e) => parseOpmlContent(e.target.value)}
                placeholder={'也可直接粘贴 OPML XML 内容，例如：\n<opml version="2.0"><body><outline text="AI" title="ai_ml"><outline text="Blog" xmlUrl="https://example.com/feed.xml" /></outline></body></opml>'}
                className="mt-3 w-full rounded-[var(--radius-control)] bg-[var(--color-surface)] p-2.5 font-mono text-[11.5px] leading-relaxed text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none placeholder:text-[var(--color-ink-muted)] focus:ring-[var(--color-accent)]/40"
              />
            </div>

            {opmlSummary ? (
              <div className="rounded-[var(--radius-tile)] bg-[var(--color-positive-soft)] px-4 py-3 text-[12.5px] text-[var(--color-ink)]">
                <p className="font-medium">
                  导入回执：新增 {opmlSummary.added} 条 · 已订阅 {opmlSummary.already} 条
                  {opmlSummary.failed > 0 ? ` · 失败 ${opmlSummary.failed} 条` : ""}
                </p>
                {opmlSummary.stoppedReason ? (
                  <p className="mt-1 text-[12px] text-[var(--color-caution)]">
                    {opmlSummary.stoppedReason}
                  </p>
                ) : null}
              </div>
            ) : null}

            {opmlEntries.length > 0 ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between text-[12px] text-[var(--color-ink-secondary)] tabular-nums">
                  <span>
                    已解析 {opmlEntries.length} 个订阅源
                    {opmlSkipped > 0 ? `（已跳过 ${opmlSkipped} 条重复或无效链接）` : ""}
                  </span>
                  <span>已选 {selectedOpmlEntries.length} 条</span>
                </div>

                <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
                  {opmlEntries.map((entry) => {
                    const checked = Boolean(opmlSelected[entry.url]);
                    return (
                      <label
                        key={entry.url}
                        className="flex cursor-pointer items-start gap-2.5 rounded-[10px] bg-[var(--color-canvas)] px-3 py-2 hover:bg-[var(--color-inset)]"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setOpmlSelected((prev) => ({
                              ...prev,
                              [entry.url]: e.target.checked,
                            }))
                          }
                          className="mt-1 accent-[var(--color-accent)]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[13px] font-medium text-[var(--color-ink)]">
                              {entry.label}
                            </span>
                            {entry.sourceGroup ? (
                              <Badge variant="outline">{entry.sourceGroup}</Badge>
                            ) : null}
                          </div>
                          <p className="truncate font-mono text-[11px] text-[var(--color-ink-muted)]">
                            {entry.url}
                          </p>
                        </div>
                      </label>
                    );
                  })}
                </div>

                <div className="flex items-center justify-end gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setOpmlText("");
                      setOpmlEntries([]);
                      setOpmlSelected({});
                      setOpmlSummary(null);
                    }}
                  >
                    清空列表
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={opmlImporting || selectedOpmlEntries.length === 0}
                    onClick={() => void handleBatchImport()}
                    icon={
                      opmlImporting ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="size-3.5" />
                      )
                    }
                  >
                    顺序导入所选（{selectedOpmlEntries.length}）
                  </Button>
                </div>
              </div>
            ) : (
              <StateNotice
                kind="empty"
                title="等待导入 OPML 清单"
                description="上传从 Feedly、Inoreader、Folo 或 Readwise 导出的 .opml 文件，即可预览并批量订阅。"
              />
            )}
          </div>
        )}
      </div>
    </Drawer>
  );
}
