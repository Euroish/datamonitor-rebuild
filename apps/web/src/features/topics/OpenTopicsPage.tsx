import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowUpRight,
  Bookmark,
  BookOpen,
  Calendar,
  Check,
  Compass,
  Globe,
  Languages,
  Search,
  Share2,
  X,
} from "lucide-react";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { toast } from "sonner";
import type { OpenTopicResponseDto } from "@/api/contracts";
import {
  openTopicDetailQueryOptions,
  openTopicsListQueryOptions,
  saveOpenTopicQuery,
} from "@/api/queries";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { PostReaderDrawer, type PostReaderDrawerSeed } from "@/features/reading/PostReaderDrawer";
import {
  useContentTranslations,
  useTranslationPreference,
} from "@/features/translation/useContentTranslations";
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
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
  return `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")} ${String(
    date.getHours(),
  ).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function platformLabel(platform: string): string {
  if (platform === "reddit") return "Reddit";
  if (platform === "x") return "X";
  if (platform === "web") return "文章";
  return platform;
}

/**
 * R Open: Zero-login public topic exploration workspace (`/topics` and `/topics/:slug`).
 * - Backed by GET /v1/open/topics and GET /v1/open/topics/:slug.
 * - Includes batch Chinese translation via /v1/content/translations and in-app PostReaderDrawer.
 */
export default function OpenTopicsPage() {
  const { slug: routeSlug } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { authGeneration, isAuthenticated, openAuthPrompt } = useAuthSession();
  const { preferChinese, toggleMode } = useTranslationPreference();

  const activeCommunity = searchParams.get("community") || null;
  const activeDay = searchParams.get("day") || null;
  const activeQuery = searchParams.get("query") || "";

  const [searchDraft, setSearchDraft] = useState(activeQuery);
  const [cursor, setCursor] = useState<string | null>(null);
  const [extraEvidence, setExtraEvidence] = useState<OpenTopicResponseDto["evidence"]>([]);
  const [saving, setSaving] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [readerSeed, setReaderSeed] = useState<PostReaderDrawerSeed | null>(null);

  useEffect(() => {
    setSearchDraft(activeQuery);
  }, [activeQuery]);

  const [sampleTopicsMode, setSampleTopicsMode] = useState(false);
  const listQuery = useQuery(openTopicsListQueryOptions(authGeneration));
  const liveTopics = listQuery.data?.topics ?? [];
  const hasLiveTopics = liveTopics.length > 0;
  const isDemoMode = sampleTopicsMode && !hasLiveTopics;

  const topicSummaries = hasLiveTopics
    ? liveTopics
    : sampleTopicsMode
      ? DEMO_OPEN_TOPIC_LIST.topics
      : [];
  const activeSlug =
    routeSlug && topicSummaries.some((t) => t.slug === routeSlug)
      ? routeSlug
      : (topicSummaries[0]?.slug ?? null);

  const dayRange = useMemo(() => {
    if (!activeDay) return { from: undefined, to: undefined };
    return {
      from: `${activeDay}T00:00:00.000Z`,
      to: `${activeDay}T23:59:59.999Z`,
    };
  }, [activeDay]);

  useEffect(() => {
    setCursor(null);
    setExtraEvidence([]);
  }, [activeSlug, activeCommunity, activeDay, activeQuery]);

  const detailQuery = useQuery(
    openTopicDetailQueryOptions(
      hasLiveTopics ? activeSlug : null,
      {
        from: dayRange.from,
        to: dayRange.to,
        community: activeCommunity ?? undefined,
        query: activeQuery || undefined,
        cursor: cursor ?? undefined,
        limit: 20,
      },
      authGeneration,
    ),
  );

  useEffect(() => {
    if (!cursor || !detailQuery.data) return;
    setExtraEvidence((prev) => {
      const seen = new Set(prev.map((item) => item.id));
      const fresh = detailQuery.data.evidence.filter((item) => !seen.has(item.id));
      return fresh.length > 0 ? [...prev, ...fresh] : prev;
    });
  }, [cursor, detailQuery.data]);

  const demoDetail = useMemo<OpenTopicResponseDto | null>(() => {
    if (!isDemoMode || !activeSlug) return null;
    const base =
      DEMO_OPEN_TOPICS[activeSlug] ?? Object.values(DEMO_OPEN_TOPICS)[0] ?? null;
    if (!base) return null;
    return filterDemoOpenTopic(base, {
      day: activeDay,
      community: activeCommunity,
      query: activeQuery,
    });
  }, [isDemoMode, activeSlug, activeDay, activeCommunity, activeQuery]);

  const topicDetail: OpenTopicResponseDto | null = hasLiveTopics
    ? (detailQuery.data ?? null)
    : demoDetail;

  const visibleEvidence = useMemo(() => {
    if (!topicDetail) return [];
    if (!cursor) return topicDetail.evidence;
    return extraEvidence.length > 0 ? extraEvidence : topicDetail.evidence;
  }, [topicDetail, cursor, extraEvidence]);

  // Universal batch translation for Open Topics evidence posts
  const evidenceIds = useMemo(() => visibleEvidence.map((item) => item.id), [visibleEvidence]);
  const evidenceTranslations = useContentTranslations({
    ids: evidenceIds,
    variant: "card",
    enabled: !isDemoMode && preferChinese && evidenceIds.length > 0,
  });

  const updateFilterParams = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(searchParams);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setSearchParams(next, { replace: false });
  };

  const handleSelectTopic = (slug: string) => {
    void navigate(`/topics/${encodeURIComponent(slug)}`);
  };

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    updateFilterParams({ query: searchDraft.trim() || null });
  };

  const handleToggleDay = (day: string) => {
    updateFilterParams({ day: activeDay === day ? null : day });
  };

  const handleToggleCommunity = (community: string) => {
    updateFilterParams({ community: activeCommunity === community ? null : community });
  };

  const handleClearFilters = () => {
    setSearchDraft("");
    setSearchParams({}, { replace: false });
  };

  const handleCopyShareLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopiedLink(true);
      toast.success("已复制当前话题链接，可直接分享给他人");
      window.setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      toast.error("复制失败，请手动复制浏览器地址栏");
    }
  };

  const handleSaveQuery = async () => {
    if (!topicDetail) return;
    if (!isAuthenticated) {
      openAuthPrompt("登录后可把当前话题和筛选条件保存到你的工作区");
      return;
    }
    setSaving(true);
    try {
      const labelParts = [topicDetail.topic.question];
      if (activeCommunity) labelParts.push(activeCommunity);
      if (activeQuery) labelParts.push(`「${activeQuery}」`);
      await saveOpenTopicQuery(
        labelParts.join(" · ").slice(0, 120),
        {
          slug: topicDetail.topic.slug,
          from: dayRange.from ?? topicDetail.topic.window.from,
          to: dayRange.to ?? topicDetail.topic.window.to,
          community: activeCommunity ?? undefined,
          query: activeQuery || undefined,
        },
        authGeneration,
      );
      toast.success("已保存到你的工作区查询");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存查询失败");
    } finally {
      setSaving(false);
    }
  };

  const dailyChartOption = useMemo(() => {
    if (!topicDetail) return null;
    return buildChartOption("topic-daily-bar", {
      buckets: topicDetail.buckets.map((b) => ({
        day: b.day,
        label: formatDayShort(b.day),
        count: b.count,
      })),
      focusedDay: activeDay,
    });
  }, [topicDetail, activeDay]);

  const communityRows = useMemo(() => {
    if (!topicDetail) return [];
    const valid = topicDetail.communities.filter(
      (c): c is { community: string; count: number } => Boolean(c.community),
    );
    const total = valid.reduce((acc, c) => acc + c.count, 0) || 1;
    return valid.map((c) => ({
      key: c.community,
      label: c.community,
      value: c.count,
      sharePct: (c.count / total) * 100,
    }));
  }, [topicDetail]);

  const hasActiveFilters = Boolean(activeCommunity || activeDay || activeQuery);
  const showCommunities = communityRows.length > 0;

  return (
    <div
      data-slot="open-topics-workspace"
      className="h-full w-full overflow-y-auto bg-[var(--color-canvas)]"
    >
      <div className="mx-auto max-w-[1160px] space-y-5 px-5 pt-5 pb-16 sm:px-8">
        {/* Clear breadcrumb back to Reading + action controls */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--color-ink-muted)] transition-colors hover:text-[var(--color-ink)]"
          >
            <ArrowLeft className="size-3.5" />
            <span>返回阅读</span>
          </Link>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              active={preferChinese}
              onClick={toggleMode}
              icon={<Languages className="size-3.5" />}
            >
              {preferChinese ? "中文摘要" : "显示原文"}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void handleCopyShareLink()}
              icon={
                copiedLink ? (
                  <Check className="size-3.5 text-[var(--color-positive)]" />
                ) : (
                  <Share2 className="size-3.5" />
                )
              }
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
        </div>

        {/* Clean editorial heading */}
        <header className="space-y-2">
          <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-[var(--color-ink)] sm:text-[25px]">
            {topicDetail?.topic.question ?? "公开话题"}
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--color-accent-soft)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--color-accent)]">
              <Compass className="size-3" />
              免登录公开浏览
            </span>
            {isDemoMode ? (
              <>
                <Badge variant="accent">示例话题</Badge>
                <button
                  type="button"
                  onClick={() => setSampleTopicsMode(false)}
                  className="cursor-pointer text-[12px] font-medium text-[var(--color-accent)] underline"
                >
                  退出示例
                </button>
              </>
            ) : null}
            {topicDetail?.topic.coverage.monitorPaused ? (
              <Badge variant="caution">采集已暂停 · 仍可查已收录帖子</Badge>
            ) : null}
            <span className="text-[13px] text-[var(--color-ink-secondary)]">
              点柱状图某一天或右侧社区，下方直接筛选原帖；点帖子即可在站内看正文与评论
            </span>
          </div>
        </header>

        {/* Honest empty state when no public topics are published yet */}
        {!listQuery.isLoading && !hasLiveTopics && !sampleTopicsMode ? (
          <StateNotice
            kind={listQuery.isError ? "error" : "empty"}
            title={listQuery.isError ? "公开话题加载失败" : "当前尚未上架公开话题"}
            description={
              listQuery.isError
                ? (listQuery.error instanceof Error ? listQuery.error.message : "请稍后重试。")
                : "你可以直接前往「好奇心探索」输入任意感兴趣的问题秒查存量，也可以先体验示例话题了解界面。"
            }
            action={
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="primary" onClick={() => void navigate("/explore")}>
                  去好奇心探索
                </Button>
                <Button size="sm" variant="secondary" onClick={() => setSampleTopicsMode(true)}>
                  体验示例话题
                </Button>
                {listQuery.isError ? (
                  <Button size="sm" variant="ghost" onClick={() => void listQuery.refetch()}>
                    重试
                  </Button>
                ) : null}
              </div>
            }
          />
        ) : null}

        {/* Topic Switcher Pills */}
        {topicSummaries.length > 1 ? (
          <nav aria-label="切换公开话题" className="flex flex-wrap items-center gap-2">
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
          <section
            aria-label="话题趋势与原帖"
            className="overflow-hidden rounded-[var(--radius-sheet)] bg-[var(--color-paper)] shadow-[var(--shadow-sheet)] ring-1 ring-[var(--color-border)]"
          >
            {/* Honest summary strip */}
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
                showCommunities ? "lg:grid-cols-12" : ""
              }`}
            >
              <div
                className={`px-6 py-5 ${
                  showCommunities
                    ? "lg:col-span-8 lg:border-r lg:border-[var(--color-border-subtle)]"
                    : ""
                }`}
              >
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-[14.5px] font-semibold text-[var(--color-ink)]">
                      最近 7 天每天有多少帖子
                    </h2>
                    <p className="text-[12px] text-[var(--color-ink-muted)]">
                      点击任意柱子，只看那一天的讨论原帖
                    </p>
                  </div>
                  {activeDay ? (
                    <button
                      type="button"
                      onClick={() => updateFilterParams({ day: null })}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--color-accent-soft)] px-2.5 py-1 text-[12px] font-medium text-[var(--color-accent)]"
                    >
                      只看 {formatDayShort(activeDay)}
                      <X className="size-3" />
                    </button>
                  ) : null}
                </div>

                {dailyChartOption ? (
                  <EChartView
                    option={dailyChartOption}
                    height={224}
                    ariaLabel="近 7 天每日帖子数柱状图"
                    onPointClick={(point) => {
                      const clickedBucket = topicDetail.buckets[point.dataIndex];
                      if (point.dataIndex >= 0 && clickedBucket) {
                        handleToggleDay(clickedBucket.day);
                      }
                    }}
                  />
                ) : null}
              </div>

              {showCommunities ? (
                <div className="px-6 py-5 lg:col-span-4">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <div>
                      <h2 className="text-[14.5px] font-semibold text-[var(--color-ink)]">
                        讨论集中在哪些社区
                      </h2>
                      <p className="text-[12px] text-[var(--color-ink-muted)]">
                        点社区名筛选下方帖子
                      </p>
                    </div>
                    {topicDetail.communitiesTruncated ? (
                      <Badge variant="neutral">前 8 个</Badge>
                    ) : null}
                  </div>
                  <BarList
                    items={communityRows}
                    accentColor="amber"
                    focusedKey={activeCommunity}
                    onSelect={(key) => handleToggleCommunity(key)}
                  />
                </div>
              ) : null}
            </div>

            {/* Search & Active Filters Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-border-subtle)] px-6 py-3.5">
              <form
                onSubmit={handleSearchSubmit}
                className="flex min-w-[240px] flex-1 items-center gap-2 sm:max-w-[440px]"
              >
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-[var(--color-ink-muted)]" />
                  <input
                    type="search"
                    value={searchDraft}
                    onChange={(e) => setSearchDraft(e.target.value)}
                    placeholder="按帖子标题搜关键词（按回车筛选）…"
                    aria-label="按标题搜索公开帖子"
                    className="h-9 w-full rounded-[var(--radius-control)] bg-[var(--color-canvas)] pr-3 pl-9 text-[13px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] placeholder:text-[var(--color-ink-muted)] focus:ring-2 focus:ring-[var(--color-accent)] focus:outline-none"
                  />
                </div>
                <Button size="sm" variant="secondary" type="submit">
                  筛选
                </Button>
              </form>

              <div className="flex flex-wrap items-center gap-2 text-[12px]">
                {activeDay ? (
                  <button
                    type="button"
                    onClick={() => updateFilterParams({ day: null })}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--color-accent-soft)] px-2.5 py-1 font-medium text-[var(--color-accent)]"
                  >
                    日期：{formatDayShort(activeDay)}
                    <X className="size-3" />
                  </button>
                ) : null}
                {activeCommunity ? (
                  <button
                    type="button"
                    onClick={() => updateFilterParams({ community: null })}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--color-accent-soft)] px-2.5 py-1 font-medium text-[var(--color-accent)]"
                  >
                    社区：{activeCommunity}
                    <X className="size-3" />
                  </button>
                ) : null}
                {activeQuery ? (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchDraft("");
                      updateFilterParams({ query: null });
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--color-accent-soft)] px-2.5 py-1 font-medium text-[var(--color-accent)]"
                  >
                    标题含「{activeQuery}」
                    <X className="size-3" />
                  </button>
                ) : null}
                {hasActiveFilters ? (
                  <button
                    type="button"
                    onClick={handleClearFilters}
                    className="cursor-pointer text-[var(--color-ink-muted)] underline-offset-2 hover:text-[var(--color-ink)] hover:underline"
                  >
                    清除全部
                  </button>
                ) : (
                  <span className="text-[var(--color-ink-muted)] tabular-nums">
                    当前列出 {visibleEvidence.length} 篇帖子
                    {evidenceTranslations.hasPending ? " · 正在翻译标题…" : ""}
                  </span>
                )}
              </div>
            </div>

            {/* Clean divided list of posts — clicking opens in-app PostReaderDrawer */}
            {visibleEvidence.length === 0 ? (
              <div className="p-6">
                <StateNotice
                  kind="empty"
                  title="当前条件下没有匹配的帖子"
                  description="可以清除日期、社区或标题词筛选，重新查看这个话题的全部公开帖子。"
                  action={
                    hasActiveFilters ? (
                      <Button size="sm" variant="primary" onClick={handleClearFilters}>
                        清除筛选
                      </Button>
                    ) : undefined
                  }
                />
              </div>
            ) : (
              <div className="divide-y divide-[var(--color-border-subtle)] px-6">
                {visibleEvidence.map((post) => {
                  const tr = evidenceTranslations.map[post.id];
                  const showZh = preferChinese && tr?.status === "ready";
                  const fallbackTitle = post.title ?? post.excerpt?.slice(0, 84) ?? "无标题帖子";
                  const displayTitle = showZh && tr?.title ? tr.title : fallbackTitle;
                  const displaySummary = (showZh && tr?.summary) || post.excerpt || null;

                  return (
                    <article
                      key={post.id}
                      className="flex flex-col gap-2 py-4 transition-colors sm:flex-row sm:items-start sm:justify-between sm:gap-5"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setReaderSeed({
                            id: post.id,
                            platform: post.platform,
                            title: fallbackTitle,
                            snippet: displaySummary,
                            url: post.url,
                            publishedAt: post.eventAt,
                            community: post.community,
                          })
                        }
                        className="group min-w-0 flex-1 cursor-pointer space-y-1.5 text-left"
                      >
                        <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--color-ink-muted)]">
                          <span className="font-medium text-[var(--color-ink-secondary)]">
                            {platformLabel(post.platform)}
                          </span>
                          {post.community ? (
                            <>
                              <span aria-hidden="true" className="opacity-45">
                                ·
                              </span>
                              <span className="text-[var(--color-ink-secondary)]">
                                {post.community}
                              </span>
                            </>
                          ) : null}
                          <span aria-hidden="true" className="opacity-45">
                            ·
                          </span>
                          <span className="tabular-nums">{formatPostTime(post.eventAt)}</span>
                          {showZh ? <Badge variant="accent">已译中文</Badge> : null}
                        </div>

                        <h3 className="text-[15px] leading-[1.45] font-semibold text-[var(--color-ink)] transition-colors group-hover:text-[var(--color-accent)]">
                          {displayTitle}
                        </h3>
                        {displaySummary ? (
                          <p className="line-clamp-2 text-[13px] leading-[1.6] text-[var(--color-ink-secondary)]">
                            {displaySummary}
                          </p>
                        ) : null}
                      </button>

                      <div className="flex shrink-0 items-center gap-2 text-[12px] text-[var(--color-ink-muted)] tabular-nums sm:pt-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            setReaderSeed({
                              id: post.id,
                              platform: post.platform,
                              title: fallbackTitle,
                              snippet: displaySummary,
                              url: post.url,
                              publishedAt: post.eventAt,
                              community: post.community,
                            })
                          }
                          icon={<BookOpen className="size-3.5" />}
                        >
                          站内读
                        </Button>
                        {post.url ? (
                          <a
                            href={post.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-[var(--radius-control)] bg-[var(--color-inset)] px-2.5 py-1 font-medium text-[var(--color-ink)] transition-colors hover:bg-[var(--color-border-subtle)]"
                          >
                            原帖
                            <ArrowUpRight className="size-3.5" />
                          </a>
                        ) : null}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {hasLiveTopics && topicDetail.nextCursor ? (
              <div className="border-t border-[var(--color-border-subtle)] px-6 py-4 text-center">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={detailQuery.isFetching}
                  onClick={() => setCursor(topicDetail.nextCursor)}
                >
                  {detailQuery.isFetching ? "正在加载更多帖子…" : "加载更多帖子"}
                </Button>
              </div>
            ) : null}
          </section>
        ) : null}
      </div>

      <PostReaderDrawer seed={readerSeed} onClose={() => setReaderSeed(null)} />
    </div>
  );
}
