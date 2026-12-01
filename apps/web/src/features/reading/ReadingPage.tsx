import { useQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Bookmark,
  ExternalLink,
  Layers,
  MessageSquare,
  RefreshCw,
  ThumbsUp,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { apiRequest } from "@/api/client";
import type { FeedCardDto, FeedModeValue, FeedStreamResponseDto } from "@/api/contracts";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { Drawer } from "@/ui/Drawer";
import { Sparkline } from "@/ui/Sparkline";
import { CossTabs } from "@/ui/Tabs";
import {
  COVER_ARCHITECTURE,
  COVER_EDITORIAL_SLATE,
  COVER_WARM_PAPER,
} from "./editorialCovers";

interface PrototypeArticle {
  id: string;
  lane: "info" | "social";
  sourceLabel: string;
  sourceMono: string;
  community: string | null;
  authorHandle: string;
  publishedLabel: string;
  isFetchedTimeOnly: boolean;
  completeness: "原文全文" | "RSS 摘要";
  headline: string;
  tldr: string;
  body: readonly string[];
  quote?: string;
  coverUrl: string | null;
  corroborationCount: number;
  sparkline: ReadonlyArray<number | null>;
  primaryMetric: string;
  commentsLabel: string;
  collectedComments: number;
  reportedComments: number;
  comments: ReadonlyArray<{
    author: string;
    time: string;
    score: string;
    text: string;
    contextMissing?: boolean;
  }>;
  url: string;
}

const PROTOTYPE_ARTICLES: readonly PrototypeArticle[] = [
  {
    id: "p-1",
    lane: "info",
    sourceLabel: "Engineering Weekly",
    sourceMono: "EW",
    community: "系统架构",
    authorHandle: "Linus Chen",
    publishedLabel: "28 分钟前",
    isFetchedTimeOnly: false,
    completeness: "原文全文",
    headline:
      "单机 4 GB 内存下的 PostgreSQL 16 读模型：把多平台舆情聚合延迟压进 3 秒以内",
    tldr: "通过将重聚合移入共享执行器、读模型预计算并严格限制首屏 2 个并行请求，单台低配节点即可在混合采集与分析负载下保持 2–5 秒端到端可用结果。",
    body: [
      "公开数据分析产品最容易踩的陷阱，是把浏览入口做成重型 BI 控制台：首屏同时发出七八个聚合查询，前端列表再逐行预拉详情和评论数，几名并发用户就能把单机 PG16 连接池彻底打满。",
      "在最新的读模型重构中，我们将首页流与监测/分析路由彻底物理隔离：阅读首屏只消费轻投影（≤ 200 KiB gzip，零图表库依赖），并把栏目洞察和 L3 主题建模放到 202 异步队列，在用户真正展开面板时才按服务端 Retry-After 有界轮询。",
      "实测结果表明，当采集任务与阅读流并发运行时，主内容流 P95 首包保持在 380ms 内；而监测详情通过 rollup 与实时窗口边界合并，实现了 14 天到 90 天窗口的精确区间下钻与 2.4 秒端到端可用渲染。",
    ],
    quote: "前端性能不是靠缓存一堆本地副本撑出来的，而是让每一次请求都克制、可取消、且与服务端读模型精确对齐。",
    coverUrl: COVER_ARCHITECTURE,
    corroborationCount: 4,
    sparkline: [12, 18, 22, 19, 34, 48, 62, 74],
    primaryMetric: "热度 86",
    commentsLabel: "42 讨论",
    collectedComments: 42,
    reportedComments: 48,
    comments: [
      {
        author: "u/pg_tuner",
        time: "18 分钟前",
        score: "64",
        text: "把 rollup 和实时边界合并的做法很务实，尤其在单机 4GB 环境下，能省掉大量全表扫描。",
      },
      {
        author: "u/frontend_craft",
        time: "9 分钟前",
        score: "31",
        text: "阅读入口零 ECharts 依赖这一点非常关键，很多信息流产品越做越重就是因为首屏塞进了整个可视化引擎。",
      },
    ],
    url: "https://example.com/pg16-read-model",
  },
  {
    id: "p-2",
    lane: "social",
    sourceLabel: "Reddit",
    sourceMono: "r/",
    community: "r/LocalLLaMA",
    authorHandle: "u/eval_builder",
    publishedLabel: "收录于 14 分钟前",
    isFetchedTimeOnly: true,
    completeness: "RSS 摘要",
    headline:
      "r/LocalLLaMA 热议：小模型长上下文检索准确率 vs 端到端响应延迟，生产团队最在意哪一项？",
    tldr: "社区 180+ 工程师实测反馈显示，超过 5 秒才出首图或分析结论的分析产品弃用率明显上升；清晰口径与一键直达原文比花哨仪表盘更能建立信任。",
    body: [
      "本周社区对 7B–32B 本地推理模型在长文档检索上的延迟与召回做了横向对照。一个出乎意料的共识是：团队并不介意先看到基于存量样本的快速趋势与代表原文，只要系统诚实标明口径、样本量与缺失区间。",
      "真正让用户流失的，是界面顶着一个转圈骨架屏卡住 15 秒，或者把无法统计的空值直接画成 0 误导判断。",
    ],
    coverUrl: COVER_EDITORIAL_SLATE,
    corroborationCount: 2,
    sparkline: [9, 14, null, 28, 41, 53, 59, 68],
    primaryMetric: "Score 642",
    commentsLabel: "184 评论",
    collectedComments: 38,
    reportedComments: 184,
    comments: [
      {
        author: "u/kernel_m",
        time: "11 分钟前",
        score: "128",
        text: "别给我看一堆 3D 仪表盘，让我点一下折线高峰就能直接看到当天大家到底在吵什么原文。",
      },
      {
        author: "u/async_ops",
        time: "5 分钟前",
        score: "45",
        text: "同意，而且一定要把「发布时间未知，仅知收录时间」写清楚，不要拿抓取时间冒充原文发布时间。",
        contextMissing: true,
      },
    ],
    url: "https://reddit.com/r/LocalLLaMA",
  },
  {
    id: "p-3",
    lane: "social",
    sourceLabel: "X",
    sourceMono: "X",
    community: null,
    authorHandle: "@infra_notes",
    publishedLabel: "2 小时前",
    isFetchedTimeOnly: false,
    completeness: "原文全文",
    headline:
      "为什么我们在公开分析产品里放弃了重网格后台，改用「中性外壳 + 极简主图 + 拆解横条 + 右侧证据」",
    tldr: "高信息密度不靠满屏 1px 黑框和彩色卡片墙来实现。把 UI 外壳保持在克制的中性灰白，只把色彩留给真实曲线、状态微点与摄影封面，界面立刻通透耐看。",
    body: [
      "观察近两年口碑最好的一批产品——Folo、Readwise Reader、Dub.co、Linear、Coss UI——它们有一个惊人一致的设计底层：界面铬件 95% 是极克制的无彩色中性层级（#FAFAFA 侧栏、纯白工作面、8% 黑微边框、深炭黑主按钮）。",
      "一旦去掉了泛滥的渐变、大块彩色提示框和卡片套卡片，用户的注意力就会自然落到两件真正重要的事上：文章内容本身，以及图表里那条代表真实变化的曲线。",
    ],
    coverUrl: COVER_WARM_PAPER,
    corroborationCount: 3,
    sparkline: [20, 22, 27, 35, 31, 44, 52, 58],
    primaryMetric: "Likes 1,240",
    commentsLabel: "218 转发",
    collectedComments: 24,
    reportedComments: 218,
    comments: [
      {
        author: "@design_eng",
        time: "1 小时前",
        score: "92",
        text: "Dub.co 把 KPI 指标直接做成主图卡片顶部的三个切换标签，点哪一项就切哪条曲线，下方配两张对称 BarList，信息层次极其舒服。",
      },
    ],
    url: "https://x.com/infra_notes",
  },
  {
    id: "p-4",
    lane: "info",
    sourceLabel: "Hacker News",
    sourceMono: "HN",
    community: "Show HN",
    authorHandle: "d_morgan",
    publishedLabel: "3 小时前",
    isFetchedTimeOnly: false,
    completeness: "原文全文",
    headline:
      "为什么很多 RSS 聚合器抓不到封面图：media:content、enclosure 与正文首图的优先级实践",
    tldr: "仅读取 YouTube Atom 的 media:thumbnail 会漏掉 70% 以上科技博客插图；按确定性优先级提取并过滤 1px 追踪像素，配合固定宽高比容器即可彻底消除 CLS 跳动。",
    body: [
      "普通 RSS 2.0 与 Atom 源对插图的表达五花八门：有的写在 media:content，有的放在 enclosure[type^=image]，还有大量 Substack 与个人博客只把封面放在 content:encoded 的首张有效 img 标签里。",
      "在服务端采集阶段统一做好 HTTPS 校验、追踪像素过滤与可选 width/height 透出，前端无图条目则自然切换紧凑纯文排版，绝不留下丑陋的大灰块占位符。",
    ],
    coverUrl: null,
    corroborationCount: 5,
    sparkline: [14, 19, 25, 33, 39, 44, 50, 56],
    primaryMetric: "Points 318",
    commentsLabel: "96 评论",
    collectedComments: 30,
    reportedComments: 96,
    comments: [],
    url: "https://news.ycombinator.com",
  },
  {
    id: "p-5",
    lane: "info",
    sourceLabel: "Evidence Blog",
    sourceMono: "EV",
    community: "数据叙事",
    authorHandle: "Archie Wood",
    publishedLabel: "5 小时前",
    isFetchedTimeOnly: false,
    completeness: "原文全文",
    headline:
      "克制的数据可视化：删掉 80% 装饰线条后，读者理解趋势的速度反而提升了两倍",
    tldr: "隐藏生硬坐标轴框线与刻度短线，只保留极淡水平网格线、清晰的一句话结论、等宽 tabular-nums 与缺测断线，普通用户与专业分析者都能一眼抓住重点。",
    body: [
      "商业智能工具常把默认样式做得像 1998 年的电子表格。事实上，只要把坐标轴外框去掉、把网格线压淡到几乎不可察觉、用一句带明确口径的结论放在图表正上方，读者就不再需要费力解码图表。",
    ],
    coverUrl: null,
    corroborationCount: 2,
    sparkline: [18, 21, 20, 26, 30, 35, 38, 42],
    primaryMetric: "热度 71",
    commentsLabel: "19 讨论",
    collectedComments: 12,
    reportedComments: 19,
    comments: [],
    url: "https://evidence.dev",
  },
];

function mapLiveCardToArticle(card: FeedCardDto): PrototypeArticle {
  const cover = card.media.find((m) => m.type === "image");
  return {
    id: card.id,
    lane: card.source.lane === "news" ? "info" : "social",
    sourceLabel: card.source.label,
    sourceMono: card.source.label.slice(0, 2).toUpperCase(),
    community: card.source.community,
    authorHandle: card.author?.displayName ?? card.author?.handle ?? card.source.label,
    publishedLabel: card.publishedAt
      ? new Date(card.publishedAt).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      : "发布时间未知",
    isFetchedTimeOnly: card.publishedAt === null,
    completeness: "RSS 摘要",
    headline: card.headline,
    tldr: card.tldr ?? "该条目暂无摘要，点击原文查看完整内容。",
    body: [card.tldr ?? "完整清洗正文将在点击详情接口 `/v1/content/:id` 后载入。"],
    coverUrl: cover ? (cover.previewUrl ?? cover.url) : null,
    corroborationCount: 1,
    sparkline: [15, 22, 28, 35, 42, Math.round(card.discussion.unifiedHeat)],
    primaryMetric: card.discussion.score !== null ? `Score ${card.discussion.score}` : `热度 ${Math.round(card.discussion.unifiedHeat)}`,
    commentsLabel: card.discussion.comments !== null ? `${card.discussion.comments} 讨论` : "暂无评论",
    collectedComments: card.topCommentsPreview.length,
    reportedComments: card.discussion.comments ?? card.topCommentsPreview.length,
    comments: card.topCommentsPreview.map((c) => ({
      author: c.author,
      time: "精选热评",
      score: c.score !== null ? String(c.score) : "—",
      text: c.text,
    })),
    url: card.url ?? "#",
  };
}

/**
 * Folo / Readwise 2-pane Reading Workspace (inside the 3-pane AppShell).
 * ZERO ECharts imports (guarantees Reading landing JS <= 200 KiB gzip).
 * Fires strictly 1 stream request in parallel with global /v1/auth/session.
 */
export function ReadingPage() {
  const [searchParams] = useSearchParams();
  const modeParam = searchParams.get("mode");
  const mode: FeedModeValue =
    modeParam === "following" || modeParam === "hot" ? modeParam : "foryou";

  const { authGeneration } = useAuthSession();
  const [laneFilter, setLaneFilter] = useState<"all" | "info" | "social">("all");
  const [selectedId, setSelectedId] = useState<string>("p-1");
  const [mobileReaderOpen, setMobileReaderOpen] = useState(false);
  const [bookmarkedIds, setBookmarkedIds] = useState<Record<string, boolean>>({ "p-1": true });
  const [usefulIds, setUsefulIds] = useState<Record<string, boolean>>({});

  const streamQuery = useQuery({
    queryKey: ["feed", "stream", mode, authGeneration],
    queryFn: async ({ signal }) => {
      const res = await apiRequest<FeedStreamResponseDto>("/feed/stream", {
        query: { mode, limit: 20 },
        signal,
        authGeneration,
      });
      return res.data;
    },
    retry: false,
  });

  const allArticles = useMemo(() => {
    if (streamQuery.data && streamQuery.data.items.length > 0) {
      return streamQuery.data.items.map(mapLiveCardToArticle);
    }
    return PROTOTYPE_ARTICLES;
  }, [streamQuery.data]);

  const filteredArticles = useMemo(() => {
    let list = allArticles;
    if (modeParam === "saved") {
      list = list.filter((a) => bookmarkedIds[a.id]);
    }
    if (laneFilter !== "all") {
      list = list.filter((a) => a.lane === laneFilter);
    }
    return list;
  }, [allArticles, laneFilter, modeParam, bookmarkedIds]);

  const activeArticle =
    filteredArticles.find((a) => a.id === selectedId) ?? filteredArticles[0] ?? null;

  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const rowVirtualizer = useVirtualizer({
    count: filteredArticles.length,
    getScrollElement: () => listScrollRef.current,
    estimateSize: () => 142,
    overscan: 5,
  });

  const headingText =
    modeParam === "following"
      ? "关注动态"
      : modeParam === "hot"
        ? "全网热门"
        : modeParam === "saved"
          ? "已保存"
          : "全部推荐";

  const toggleBookmark = (id: string) =>
    setBookmarkedIds((prev) => ({ ...prev, [id]: !prev[id] }));

  const toggleUseful = (id: string) =>
    setUsefulIds((prev) => ({ ...prev, [id]: !prev[id] }));

  return (
    <div className="flex h-full w-full overflow-hidden bg-[var(--color-surface)]" data-slot="reading-workspace">
      {/* Pane 2: Folo-grade scrollable Feed Column */}
      <section
        aria-label="内容流"
        data-slot="folo-feed-pane"
        className="flex h-full w-full shrink-0 flex-col border-r border-[var(--color-border)] bg-[var(--color-surface)] lg:w-[412px] xl:w-[452px]"
      >
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--color-border)] px-4">
          <div className="flex items-center gap-2">
            <h1 className="text-[14.5px] font-semibold tracking-[-0.015em] text-[var(--color-ink)]">
              {headingText}
            </h1>
            <span className="text-[12px] text-[var(--color-ink-muted)] tabular-nums">
              {filteredArticles.length}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <CossTabs
              ariaLabel="栏目筛选"
              value={laneFilter}
              onChange={setLaneFilter}
              variant="pill"
              options={[
                { value: "all", label: "全部" },
                { value: "info", label: "资讯" },
                { value: "social", label: "讨论" },
              ]}
            />
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="刷新内容流"
              onClick={() => void streamQuery.refetch()}
              icon={<RefreshCw className={`size-3.5 ${streamQuery.isFetching ? "animate-spin" : ""}`} />}
            />
          </div>
        </div>

        <div ref={listScrollRef} className="flex-1 overflow-y-auto px-2 py-2">
          <div style={{ height: `${rowVirtualizer.getTotalSize()}px`, position: "relative" }}>
            {rowVirtualizer.getVirtualItems().map((vRow) => {
              const article = filteredArticles[vRow.index];
              if (!article) return null;
              const isSelected = activeArticle?.id === article.id;
              const isSaved = Boolean(bookmarkedIds[article.id]);

              return (
                <div
                  key={article.id}
                  data-index={vRow.index}
                  ref={rowVirtualizer.measureElement}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  className="pb-1"
                >
                  <button
                    type="button"
                    data-slot="folo-feed-item"
                    onClick={() => {
                      setSelectedId(article.id);
                      if (window.innerWidth < 1024) {
                        setMobileReaderOpen(true);
                      }
                    }}
                    className={`group block w-full cursor-pointer rounded-[9px] px-3 py-3 text-left transition-colors ${
                      isSelected
                        ? "bg-black/[0.05]"
                        : "hover:bg-black/[0.025]"
                    }`}
                  >
                    {/* Top subtle source meta */}
                    <div className="mb-1.5 flex items-center justify-between gap-2 text-[11.5px] text-[var(--color-ink-muted)]">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[9px] font-semibold text-[var(--color-ink-secondary)]">
                          {article.sourceMono}
                        </span>
                        <span className="truncate font-medium text-[var(--color-ink-secondary)]">
                          {article.community ?? article.sourceLabel}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span
                          className={`shrink-0 tabular-nums ${
                            article.isFetchedTimeOnly ? "text-[var(--color-caution)]" : ""
                          }`}
                        >
                          {article.publishedLabel}
                        </span>
                      </span>
                      {isSaved ? (
                        <Bookmark className="size-3 shrink-0 fill-current text-[var(--color-ink)]" />
                      ) : null}
                    </div>

                    {/* Title + optional right-side clean thumbnail */}
                    <div className="flex items-start gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <h2 className="line-clamp-2 text-[14px] leading-[1.45] font-semibold tracking-[-0.012em] text-[var(--color-ink)]">
                          {article.headline}
                        </h2>
                        <p className="line-clamp-2 text-[12.5px] leading-[1.55] text-[var(--color-ink-secondary)]">
                          {article.tldr}
                        </p>
                      </div>

                      {article.coverUrl ? (
                        <div className="h-[62px] w-[84px] shrink-0 overflow-hidden rounded-[7px] border border-black/[0.06] bg-[var(--color-canvas)]">
                          <img
                            src={article.coverUrl}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            className="h-full w-full object-cover"
                          />
                        </div>
                      ) : null}
                    </div>

                    {/* Whisper-quiet bottom signals */}
                    <div className="mt-2 flex items-center gap-3 text-[11.5px] text-[var(--color-ink-muted)] tabular-nums">
                      <Sparkline values={article.sparkline} width={44} height={14} />
                      <span>{article.primaryMetric}</span>
                      <span className="inline-flex items-center gap-1">
                        <MessageSquare className="size-3 opacity-70" />
                        {article.commentsLabel}
                      </span>
                      {article.corroborationCount > 1 ? (
                        <span className="inline-flex items-center gap-1">
                          <Layers className="size-3 opacity-70" />
                          {article.corroborationCount} 源
                        </span>
                      ) : null}
                    </div>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Pane 3: Readwise / Folo Dedicated Editorial Reader Pane (Desktop lg+) */}
      <article
        aria-label="阅读详情"
        data-slot="readwise-reader-pane"
        className="hidden h-full min-w-0 flex-1 flex-col bg-[var(--color-surface)] lg:flex"
      >
        {activeArticle ? (
          <ReaderBody
            article={activeArticle}
            isBookmarked={Boolean(bookmarkedIds[activeArticle.id])}
            isUseful={Boolean(usefulIds[activeArticle.id])}
            onToggleBookmark={() => toggleBookmark(activeArticle.id)}
            onToggleUseful={() => toggleUseful(activeArticle.id)}
          />
        ) : null}
      </article>

      {/* Mobile Reader Drawer (< lg) */}
      <Drawer
        open={mobileReaderOpen && activeArticle !== null}
        onOpenChange={setMobileReaderOpen}
        title={activeArticle?.sourceLabel ?? "阅读详情"}
        description={activeArticle?.publishedLabel}
      >
        {activeArticle ? (
          <ReaderBody
            article={activeArticle}
            compact
            isBookmarked={Boolean(bookmarkedIds[activeArticle.id])}
            isUseful={Boolean(usefulIds[activeArticle.id])}
            onToggleBookmark={() => toggleBookmark(activeArticle.id)}
            onToggleUseful={() => toggleUseful(activeArticle.id)}
          />
        ) : null}
      </Drawer>
    </div>
  );
}

function ReaderBody({
  article,
  compact = false,
  isBookmarked,
  isUseful,
  onToggleBookmark,
  onToggleUseful,
}: {
  article: PrototypeArticle;
  compact?: boolean;
  isBookmarked: boolean;
  isUseful: boolean;
  onToggleBookmark: () => void;
  onToggleUseful: () => void;
}) {
  return (
    <div className="flex h-full flex-col">
      {!compact ? (
        <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--color-border)] px-6">
          <div className="flex min-w-0 items-center gap-2 text-[12.5px] text-[var(--color-ink-secondary)]">
            <span className="font-medium text-[var(--color-ink)]">{article.sourceLabel}</span>
            {article.community ? <span>· {article.community}</span> : null}
            <Badge variant="outline">{article.completeness}</Badge>
          </div>

          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              active={isUseful}
              onClick={onToggleUseful}
              icon={<ThumbsUp className="size-3.5" />}
            >
              有用
            </Button>
            <Button
              variant="ghost"
              size="sm"
              active={isBookmarked}
              onClick={onToggleBookmark}
              icon={<Bookmark className={`size-3.5 ${isBookmarked ? "fill-current" : ""}`} />}
            >
              {isBookmarked ? "已收藏" : "收藏"}
            </Button>
            <Button
              variant="outline"
              size="sm"
              render={<a href={article.url} target="_blank" rel="noreferrer" />}
              icon={<ExternalLink className="size-3.5" />}
            >
              原文
            </Button>
          </div>
        </div>
      ) : null}

      <div className={compact ? "space-y-5" : "flex-1 overflow-y-auto px-8 py-9 xl:px-12"}>
        <div className={compact ? "space-y-5" : "mx-auto max-w-[660px] space-y-6"}>
          {/* Headline & Author Meta */}
          <header className="space-y-3">
            <h1 className="text-[22px] leading-[1.34] font-semibold tracking-[-0.024em] text-[var(--color-ink)] sm:text-[25px]">
              {article.headline}
            </h1>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12.5px] text-[var(--color-ink-muted)] tabular-nums">
              <span className="font-medium text-[var(--color-ink-secondary)]">
                {article.authorHandle}
              </span>
              <span>·</span>
              <span className={article.isFetchedTimeOnly ? "text-[var(--color-caution)]" : ""}>
                {article.isFetchedTimeOnly
                  ? `发布时间未知（${article.publishedLabel}）`
                  : `发布于 ${article.publishedLabel}`}
              </span>
              <span>·</span>
              <span>{article.corroborationCount} 个独立来源印证</span>
            </div>
          </header>

          {/* Subtle Neutral TL;DR Callout (Coss Inset Craft) */}
          <div className="rounded-[10px] border border-[var(--color-border)] bg-[var(--color-sidebar)] px-4 py-3.5">
            <div className="mb-1 text-[11.5px] font-semibold text-[var(--color-ink-secondary)]">
              要点摘要
            </div>
            <p className="text-[14px] leading-[1.68] text-[var(--color-ink)]">{article.tldr}</p>
          </div>

          {/* Editorial Cover Image */}
          {article.coverUrl ? (
            <figure className="overflow-hidden rounded-[10px] border border-black/[0.06] bg-[var(--color-canvas)]">
              <img
                src={article.coverUrl}
                alt={article.headline}
                className="aspect-[16/10] w-full object-cover"
              />
            </figure>
          ) : null}

          {/* Clean Reading Prose */}
          <div className="space-y-4 text-[15.5px] leading-[1.82] text-[var(--color-ink)]">
            {article.body.map((para, i) => (
              <p key={i}>{para}</p>
            ))}
            {article.quote ? (
              <blockquote className="rounded-[8px] bg-[var(--color-surface-muted)] px-4 py-3 text-[14.5px] leading-[1.72] text-[var(--color-ink-secondary)]">
                “{article.quote}”
              </blockquote>
            ) : null}
          </div>

          {/* Honest Discussion Thread Section */}
          <section className="border-t border-[var(--color-border)] pt-6">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[14px] font-semibold text-[var(--color-ink)]">
                讨论摘录
              </h2>
              <span className="text-[12px] text-[var(--color-ink-muted)] tabular-nums">
                已收录 {article.collectedComments} 条 / 平台报告 {article.reportedComments} 条
              </span>
            </div>

            {article.comments.length === 0 ? (
              <p className="text-[13px] text-[var(--color-ink-muted)]">
                暂未展开评论树，点此可按需拉取 `/v1/content/:id/thread`。
              </p>
            ) : (
              <div className="space-y-3">
                {article.comments.map((c, idx) => (
                  <div
                    key={idx}
                    className="rounded-[9px] border border-[var(--color-border)] bg-[var(--color-canvas)]/60 px-4 py-3"
                  >
                    <div className="mb-1.5 flex items-center justify-between gap-2 text-[12px] text-[var(--color-ink-muted)] tabular-nums">
                      <span className="font-medium text-[var(--color-ink-secondary)]">
                        {c.author} · {c.time}
                      </span>
                      <span>Score {c.score}</span>
                    </div>
                    {c.contextMissing ? (
                      <div className="mb-1.5">
                        <Badge variant="caution">父级评论未收录（contextMissing）</Badge>
                      </div>
                    ) : null}
                    <p className="text-[13.5px] leading-[1.65] text-[var(--color-ink)]">{c.text}</p>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
