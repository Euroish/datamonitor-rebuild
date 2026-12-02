import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpRight,
  Bookmark,
  Calendar,
  Check,
  Compass,
  Globe,
  Hash,
  Search,
  Share2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { toast } from "sonner";
import { ApiError } from "@/api/client";
import type { OpenTopicQueryValue, OpenTopicResponseDto } from "@/api/contracts";
import {
  openTopicDetailQueryOptions,
  openTopicsListQueryOptions,
  saveOpenTopicQuery,
} from "@/api/queries";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Badge } from "@/ui/Badge";
import { BarList } from "@/ui/BarList";
import { Button } from "@/ui/Button";
import { SkeletonBlock } from "@/ui/Skeleton";
import { StateNotice } from "@/ui/StateNotice";
import { EChartView } from "@/viz/EChartView";
import { buildChartOption } from "@/viz/registry";
import { DEMO_OPEN_TOPICS, DEMO_OPEN_TOPIC_LIST, filterDemoOpenTopic } from "./demoTopics";

function formatDayShort(day: string): string {
  return day.slice(5);
}

function formatPostTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes(),
  ).padStart(2, "0")}`;
}

function platformLabel(platform: string): string {
  if (platform === "reddit") return "Reddit";
  if (platform === "x") return "X";
  if (platform === "rss") return "博客";
  return platform;
}

/**
 * R Open — Authorized Open Topic Exploration (/topics & /topics/:slug).
 * - Zero login required to browse 7-day post trends, filter communities, search titles, and inspect source posts.
 * - URL query params (`from`, `to`, `community`, `query`) stay in sync for link sharing and mobile back navigation.
 * - Sign-in is requested on demand ONLY when the visitor clicks "保存查询".
 */
export default function OpenTopicsPage() {
  const { slug: routeSlug } = useParams<{ slug?: string }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { isAuthenticated, authGeneration, openAuthPrompt } = useAuthSession();

  const urlCommunity = searchParams.get("community") || null;
  const urlQuery = searchParams.get("query") || "";
  const urlFrom = searchParams.get("from") || undefined;
  const urlTo = searchParams.get("to") || undefined;
  const urlDay = searchParams.get("day") || null;

  const [searchDraft, setSearchDraft] = useState(urlQuery);
  const [extraPosts, setExtraPosts] = useState<OpenTopicResponseDto["evidence"]>([]);
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    setSearchDraft(urlQuery);
  }, [urlQuery]);

  const listQuery = useQuery(openTopicsListQueryOptions());
  const hasLiveTopics = (listQuery.data?.topics.length ?? 0) > 0;
  const isDemoMode = !hasLiveTopics && !listQuery.isLoading;

  const topicSummaries = hasLiveTopics ? listQuery.data!.topics : DEMO_OPEN_TOPIC_LIST.topics;
  const activeSlug =
    routeSlug && topicSummaries.some((t) => t.slug === routeSlug)
      ? routeSlug
      : (topicSummaries[0]?.slug ?? null);

  // Build exact API window: if user clicked a single UTC day bar, narrow `[from, to)` to that UTC day
  const apiParams: OpenTopicQueryValue = useMemo(() => {
    let from = urlFrom;
    let to = urlTo;
    if (urlDay) {
      from = `${urlDay}T00:00:00.000Z`;
      const next = new Date(`${urlDay}T00:00:00.000Z`);
      if (!Number.isNaN(next.getTime())) {
        next.setUTCDate(next.getUTCDate() + 1);
        to = next.toISOString();
      }
    }
    return {
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(urlCommunity ? { community: urlCommunity } : {}),
      ...(urlQuery.trim() ? { query: urlQuery.trim() } : {}),
      ...(cursor ? { cursor } : {}),
      limit: 20,
    };
  }, [urlFrom, urlTo, urlDay, urlCommunity, urlQuery, cursor]);

  const detailQuery = useQuery(
    openTopicDetailQueryOptions(activeSlug, apiParams, hasLiveTopics && Boolean(activeSlug)),
  );

  // Reset pagination when topic or filters change
  useEffect(() => {
    setCursor(undefined);
    setExtraPosts([]);
  }, [activeSlug, urlDay, urlCommunity, urlQuery, urlFrom, urlTo]);

  const topicDetail: OpenTopicResponseDto | null = useMemo(() => {
    if (hasLiveTopics) {
      return detailQuery.data ?? null;
    }
    if (!activeSlug) return null;
    const base = DEMO_OPEN_TOPICS[activeSlug] ?? Object.values(DEMO_OPEN_TOPICS)[0];
    if (!base) return null;
    return filterDemoOpenTopic(base, {
      day: urlDay,
      community: urlCommunity,
      query: urlQuery,
    });
  }, [hasLiveTopics, detailQuery.data, activeSlug, urlDay, urlCommunity, urlQuery]);

  const displayedPosts = useMemo(() => {
    if (!topicDetail) return [];
    if (extraPosts.length === 0) return topicDetail.evidence;
    const seen = new Set(extraPosts.map((p) => p.id));
    return [...extraPosts, ...topicDetail.evidence.filter((p) => !seen.has(p.id))];
  }, [topicDetail, extraPosts]);

  const updateFilterParams = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(searchParams);
    for (const [k, v] of Object.entries(patch)) {
      if (!v) next.delete(k);
      else next.set(k, v);
    }
    setSearchParams(next, { replace: false });
  };

  const handleSelectTopic = (slug: string) => {
    navigate(`/topics/${slug}`);
  };

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    updateFilterParams({ query: searchDraft.trim() || null });
  };

  const handleToggleDay = (day: string) => {
    updateFilterParams({ day: urlDay === day ? null : day, from: null, to: null });
  };

  const handleToggleCommunity = (community: string) => {
    updateFilterParams({ community: urlCommunity === community ? null : community });
  };

  const handleClearFilters = () => {
    setSearchDraft("");
    setSearchParams({}, { replace: false });
  };

  const handleCopyShareLink = async () => {
    if (!topicDetail) return;
    const url = new URL(window.location.href);
    url.pathname = `/topics/${topicDetail.topic.slug}`;
    url.searchParams.set("from", topicDetail.topic.window.from);
    url.searchParams.set("to", topicDetail.topic.window.to);
    if (urlCommunity) url.searchParams.set("community", urlCommunity);
    if (urlQuery.trim()) url.searchParams.set("query", urlQuery.trim());
    try {
      await navigator.clipboard.writeText(url.toString());
      setCopiedLink(true);
      toast.success("已复制分享链接（包含当前时间范围与筛选条件）");
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      toast.info("请直接复制浏览器地址栏链接分享");
    }
  };

  const handleSaveQuery = async () => {
    if (!topicDetail) return;
    if (!isAuthenticated) {
      openAuthPrompt("登录后可保存这个话题查询，下次打开直接续看。");
      return;
    }

    setSaving(true);
    try {
      const nameParts = [topicDetail.topic.question.slice(0, 42)];
      if (urlCommunity) nameParts.push(`r/${urlCommunity}`);
      if (urlQuery.trim()) nameParts.push(`"${urlQuery.trim()}"`);
      await saveOpenTopicQuery(
        nameParts.join(" · ").slice(0, 96),
        {
          slug: topicDetail.topic.slug,
          from: topicDetail.topic.window.from,
          to: topicDetail.topic.window.to,
          ...(urlCommunity ? { community: urlCommunity } : {}),
          ...(urlQuery.trim() ? { query: urlQuery.trim() } : {}),
        },
        authGeneration,
      );
      toast.success("已保存到你的常用查询");
    } catch (err) {
      const message = err instanceof ApiError ? err.message : "保存查询失败，请稍后重试";
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  const dailyBuckets = useMemo(
    () =>
      (topicDetail?.buckets ?? []).map((b) => ({
        day: b.day,
        label: formatDayShort(b.day),
        count: b.count,
      })),
    [topicDetail?.buckets],
  );

  const dailyChartOption = useMemo(
    () =>
      buildChartOption("topic-daily-bar", {
        buckets: dailyBuckets,
        focusedDay: urlDay,
        accentHex: "#C85A32",
      }),
    [dailyBuckets, urlDay],
  );

  const communityRows = useMemo(() => {
    if (!topicDetail) return [];
    const total = topicDetail.communities.reduce((acc, c) => acc + c.count, 0) || 1;
    return topicDetail.communities
      .filter((c): c is { community: string; count: number } => Boolean(c.community))
      .map((c) => ({
        key: c.community,
        label: `r/${c.community}`,
        value: c.count,
        sharePct: (c.count / total) * 100,
        icon: <Hash className="size-3.5 text-[var(--color-ink-muted)]" />,
      }));
  }, [topicDetail]);

  const hasActiveFilters = Boolean(urlDay || urlCommunity || urlQuery.trim());

  return (
    <div
      data-slot="open-topics-workspace"
      className="h-full w-full overflow-y-auto bg-[var(--color-canvas)]"
    >
      <div className="mx-auto max-w-[1160px] space-y-5 px-5 pt-6 pb-16 sm:px-8">
        {/* Top editorial banner: heading leads cleanly without eyebrow kickers */}
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-2">
            <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-[var(--color-ink)] sm:text-[25px]">
              {topicDetail?.topic.question ?? "公开话题"}
            </h1>
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--color-accent-soft)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--color-accent)]">
                <Compass className="size-3" />
                免登录公开浏览
              </span>
              {isDemoMode ? <Badge variant="accent">演示数据</Badge> : null}
              {topicDetail?.topic.coverage.monitorPaused ? (
                <Badge variant="caution">采集已暂停 · 仍可查已收录帖子</Badge>
              ) : null}
              <span className="text-[13px] text-[var(--color-ink-secondary)]">
                点柱状图某一天或右侧社区，下方直接筛选原帖
              </span>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void handleCopyShareLink()}
              icon={copiedLink ? <Check className="size-3.5 text-[var(--color-positive)]" /> : <Share2 className="size-3.5" />}
            >
              {copiedLink ? "已复制链接" : "分享当前视图"}
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={saving || !topicDetail}
              onClick={() => void handleSaveQuery()}
              icon={<Bookmark className="size-3.5" />}
            >
              {saving ? "保存中…" : "保存查询"}
            </Button>
          </div>
        </header>

        {/* Topic Switcher Pills */}
        {topicSummaries.length > 1 ? (
          <nav
            aria-label="切换公开话题"
            className="flex flex-wrap items-center gap-2"
          >
            {topicSummaries.map((item) => {
              const active = item.slug === activeSlug;
              return (
                <button
                  key={item.slug}
                  type="button"
                  onClick={() => handleSelectTopic(item.slug)}
                  aria-current={active ? "page" : undefined}
                  className={`tactile-press inline-flex cursor-pointer items-center gap-2 rounded-full px-3.5 py-2 text-[13px] transition-all ${
                    active
                      ? "bg-[var(--color-primary)] font-medium text-[var(--color-primary-foreground)] shadow-[var(--shadow-xs)]"
                      : "bg-[var(--color-paper)] text-[var(--color-ink-secondary)] ring-1 ring-[var(--color-border)] hover:text-[var(--color-ink)]"
                  }`}
                >
                  <span className="max-w-[260px] truncate">{item.question}</span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[11px] tabular-nums ${
                      active
                        ? "bg-white/15 text-white"
                        : "bg-[var(--color-inset)] text-[var(--color-ink-muted)]"
                    }`}
                  >
                    {item.sampleSize} 篇
                  </span>
                </button>
              );
            })}
          </nav>
        ) : null}

        {listQuery.isLoading || (hasLiveTopics && detailQuery.isLoading) ? (
          <div className="space-y-4 rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-6 shadow-[var(--shadow-sheet)] ring-1 ring-[var(--color-border)]">
            <SkeletonBlock className="h-6 w-48" />
            <SkeletonBlock className="h-[240px] w-full" />
            <SkeletonBlock className="h-24 w-full" />
          </div>
        ) : hasLiveTopics && detailQuery.isError ? (
          <StateNotice
            kind="error"
            title="公开话题加载失败"
            description={
              detailQuery.error instanceof Error
                ? detailQuery.error.message
                : "请稍后重试或切换其他话题。"
            }
            action={
              <Button size="sm" variant="primary" onClick={() => void detailQuery.refetch()}>
                重新加载
              </Button>
            }
          />
        ) : topicDetail ? (
          /* Single unified editorial sheet: Trend + Communities + Search + Posts */
          <section
            aria-label="话题趋势与原帖"
            className="overflow-hidden rounded-[var(--radius-sheet)] bg-[var(--color-paper)] shadow-[var(--shadow-sheet)] ring-1 ring-[var(--color-border)]"
          >
            {/* Honest summary bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-border-subtle)] bg-[var(--color-inset)]/45 px-6 py-3.5 text-[12.5px]">
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[var(--color-ink-secondary)]">
                <span className="inline-flex items-baseline gap-1.5">
                  <strong className="text-[18px] font-semibold text-[var(--color-ink)] tabular-nums">
                    {topicDetail.topic.sampleSize.toLocaleString("zh-CN")}
                  </strong>
                  <span>篇公开帖子（不含评论）</span>
                </span>
                <span className="inline-flex items-center gap-1.5 text-[var(--color-ink-muted)]">
                  <Calendar className="size-3.5" />
                  近 7 天 · 按发布时间统计
                </span>
                <span className="inline-flex items-center gap-1.5 text-[var(--color-ink-muted)]">
                  <Globe className="size-3.5" />
                  {topicDetail.topic.coverage.activeSources} 个公开来源
                  {topicDetail.topic.coverage.lastSuccessAt
                    ? ` · 最近更新 ${formatPostTime(topicDetail.topic.coverage.lastSuccessAt)}`
                    : ""}
                </span>
              </div>
              <span className="text-[11.5px] text-[var(--color-ink-muted)]">
                仅统计已收录公开帖子，不代表全网总量
              </span>
            </div>

            {/* Chart + Community split */}
            <div
              className={`grid grid-cols-1 border-b border-[var(--color-border-subtle)] ${
                communityRows.length > 0 ? "lg:grid-cols-12" : ""
              }`}
            >
              <div
                className={`px-6 py-5 ${
                  communityRows.length > 0
                    ? "lg:col-span-7 lg:border-r lg:border-[var(--color-border-subtle)]"
                    : ""
                }`}
              >
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-[14.5px] font-semibold text-[var(--color-ink)]">
                      每天有多少新帖子
                    </h2>
                    <p className="text-[12px] text-[var(--color-ink-muted)]">
                      点任意一天的柱子，下方只看当天帖子
                    </p>
                  </div>
                  {urlDay ? (
                    <button
                      type="button"
                      onClick={() => updateFilterParams({ day: null })}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--color-accent-soft)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-accent)]"
                    >
                      已选 {urlDay}
                      <X className="size-3" />
                    </button>
                  ) : null}
                </div>

                {dailyBuckets.length > 0 ? (
                  <EChartView
                    option={dailyChartOption}
                    height={232}
                    ariaLabel="近 7 天每日帖子数柱状图"
                    onPointClick={(ev) => {
                      const bucket = dailyBuckets[ev.dataIndex];
                      if (bucket) handleToggleDay(bucket.day);
                    }}
                  />
                ) : (
                  <div className="py-10 text-center text-[13px] text-[var(--color-ink-muted)]">
                    当前筛选范围内没有帖子
                  </div>
                )}
              </div>

              {communityRows.length > 0 ? (
                <div className="px-6 py-5 lg:col-span-5">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <div>
                      <h2 className="text-[14.5px] font-semibold text-[var(--color-ink)]">
                        主要分布在哪些社区
                      </h2>
                      <p className="text-[12px] text-[var(--color-ink-muted)]">
                        点社区名称筛选对应帖子
                      </p>
                    </div>
                    {urlCommunity ? (
                      <button
                        type="button"
                        onClick={() => updateFilterParams({ community: null })}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--color-accent-soft)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-accent)]"
                      >
                        r/{urlCommunity}
                        <X className="size-3" />
                      </button>
                    ) : null}
                  </div>
                  <BarList
                    items={communityRows}
                    accentColor="amber"
                    focusedKey={urlCommunity}
                    onSelect={handleToggleCommunity}
                  />
                </div>
              ) : null}
            </div>

            {/* Search bar + active filters */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-border-subtle)] px-6 py-4">
              <form
                onSubmit={handleSearchSubmit}
                className="flex min-w-[240px] flex-1 items-center gap-2 sm:max-w-[440px]"
              >
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-[var(--color-ink-muted)]" />
                  <input
                    type="search"
                    value={searchDraft}
                    onChange={(e) => setSearchDraft(e.target.value)}
                    placeholder="在这个话题的帖子标题里搜索关键词…"
                    aria-label="在当前话题内搜索帖子标题"
                    className="h-9.5 w-full rounded-[var(--radius-control)] bg-[var(--color-inset)] pr-3 pl-9 text-[13.5px] text-[var(--color-ink)] ring-1 ring-transparent transition-all placeholder:text-[var(--color-ink-muted)] focus:bg-[var(--color-paper)] focus:ring-[var(--color-border-strong)] focus:outline-none"
                  />
                </div>
                <Button type="submit" size="sm" variant="secondary">
                  搜索
                </Button>
              </form>

              <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-[var(--color-ink-muted)]">
                <span className="tabular-nums">
                  显示 <strong className="text-[var(--color-ink)]">{displayedPosts.length}</strong> 篇帖子
                </span>
                {hasActiveFilters ? (
                  <Button size="sm" variant="ghost" onClick={handleClearFilters}>
                    清除筛选
                  </Button>
                ) : null}
              </div>
            </div>

            {/* Source posts list */}
            {displayedPosts.length === 0 ? (
              <div className="p-6">
                <StateNotice
                  kind="empty"
                  title="没有符合条件的帖子"
                  description="当前只在已收录的公开标题内搜索，不会触发额外抓取。你可以换个词或清除日期、社区筛选。"
                  action={
                    hasActiveFilters ? (
                      <Button size="sm" variant="primary" onClick={handleClearFilters}>
                        查看全部帖子
                      </Button>
                    ) : undefined
                  }
                />
              </div>
            ) : (
              <div className="divide-y divide-[var(--color-border-subtle)]">
                {displayedPosts.map((post) => (
                  <article
                    key={post.id}
                    className="group flex flex-col gap-2 px-6 py-4 transition-colors hover:bg-[var(--color-inset)]/40 sm:flex-row sm:items-start sm:justify-between sm:gap-5"
                  >
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--color-ink-muted)]">
                        <span className="font-medium text-[var(--color-ink-secondary)]">
                          {platformLabel(post.platform)}
                        </span>
                        {post.community ? (
                          <button
                            type="button"
                            onClick={() => handleToggleCommunity(post.community!)}
                            className="cursor-pointer rounded-full bg-[var(--color-inset)] px-2 py-0.5 text-[11.5px] text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
                          >
                            r/{post.community}
                          </button>
                        ) : null}
                        <span className="tabular-nums">{formatPostTime(post.eventAt)}</span>
                      </div>
                      <h3 className="text-[15px] font-semibold leading-[1.45] text-[var(--color-ink)]">
                        {post.title || "（无标题帖子）"}
                      </h3>
                      {post.excerpt ? (
                        <p className="line-clamp-2 max-w-[72ch] text-[13.5px] leading-[1.6] text-[var(--color-ink-secondary)]">
                          {post.excerpt}
                        </p>
                      ) : null}
                    </div>

                    {post.url ? (
                      <a
                        href={post.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="tactile-press inline-flex shrink-0 items-center gap-1 self-start rounded-full bg-[var(--color-inset)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--color-ink-secondary)] transition-colors hover:bg-[var(--color-primary)] hover:text-[var(--color-primary-foreground)]"
                      >
                        看原帖
                        <ArrowUpRight className="size-3.5" />
                      </a>
                    ) : null}
                  </article>
                ))}
              </div>
            )}

            {/* Cursor pagination */}
            {topicDetail.nextCursor ? (
              <div className="border-t border-[var(--color-border-subtle)] px-6 py-4 text-center">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={detailQuery.isFetching}
                  onClick={() => {
                    setExtraPosts(displayedPosts);
                    setCursor(topicDetail.nextCursor ?? undefined);
                  }}
                >
                  {detailQuery.isFetching ? "加载中…" : "加载更多帖子"}
                </Button>
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
    </div>
  );
}
