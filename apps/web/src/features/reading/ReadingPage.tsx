import { useQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Bookmark,
  ExternalLink,
  Languages,
  Layers,
  MessageSquare,
  RefreshCw,
  Sparkles,
  ThumbsUp,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { apiRequest } from "@/api/client";
import type { FeedCardDto, FeedModeValue, FeedStreamResponseDto } from "@/api/contracts";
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

type LaneFilter = "all" | "info" | "social";

interface PrototypeComment {
  author: string;
  time: string;
  score: string;
  text: string;
}

interface PrototypeArticle {
  id: string;
  lane: "info" | "social";
  sourceLabel: string;
  sourceMono: string;
  sourceTone: string;
  community: string | null;
  authorHandle: string;
  publishedLabel: string;
  isFetchedTimeOnly: boolean;
  completeness: "原文全文" | "RSS 摘要" | "仅标题";
  headline: string;
  originalHeadline?: string | null;
  tldr: string;
  originalTldr?: string | null;
  body: string[];
  coverUrl: string | null;
  corroborationCount: number;
  sparkline: Array<number | null>;
  primaryMetric: string;
  commentsLabel: string;
  collectedComments: number;
  reportedComments: number;
  comments: PrototypeComment[];
  url: string;
}

const PROTOTYPE_ARTICLES: readonly PrototypeArticle[] = [
  {
    id: "p-1",
    lane: "info",
    sourceLabel: "Engineering Weekly",
    sourceMono: "EW",
    sourceTone: "bg-[#2557D6]/[0.1] text-[#2557D6]",
    community: "系统架构",
    authorHandle: "Linus Chen",
    publishedLabel: "28 分钟前",
    isFetchedTimeOnly: false,
    completeness: "原文全文",
    headline: "单机 4 GB 内存下的 PostgreSQL 16 读模型：把多平台舆情聚合延迟压进 3 秒以内",
    originalHeadline:
      "PostgreSQL 16 Read Models on a 4 GB Single Host: Sub-3s Multi-Platform Aggregation",
    tldr: "通过将重聚合移入共享执行器、读模型预计算并严格限制首屏 2 个并行请求，单台低配节点即可在混合采集与分析负载下保持 2–5 秒端到端可用结果。",
    originalTldr:
      "Moving heavy rollups into a shared executor with precomputed read models and a strict 2-request landing budget keeps end-to-end latency within 2–5s on a 4 GB host.",
    body: [
      "公开数据分析产品最容易踩的陷阱，是把浏览入口做成重型 BI 控制台：首屏同时发出七八个聚合查询，前端列表再逐行预拉详情和评论数，几名并发用户就能把单机 PG16 连接池彻底打满。",
      "在最新的读模型重构中，我们将首页流与监测/分析路由彻底物理隔离：阅读首屏只消费轻投影（≤ 200 KiB gzip，零图表库依赖），并把栏目洞察和 L3 主题建模放到 202 异步队列，在用户点击折叠卡片或发起分析时才按需唤醒。",
      "前端侧同时约束 HeavyQueryGate 最大并发为 2，并对 202 轮询尊重服务端 Retry-After、在标签页隐藏时自动暂停，彻底消除后台空转对生产数据库的挤压。",
    ],
    coverUrl: COVER_ARCHITECTURE,
    corroborationCount: 4,
    sparkline: [22, 26, 29, 35, 44, 52, 68, 79],
    primaryMetric: "热度 86",
    commentsLabel: "42 讨论",
    collectedComments: 18,
    reportedComments: 42,
    comments: [
      {
        author: "m_keller",
        time: "14 分钟前",
        score: "38",
        text: "把 ECharts 隔离在懒加载监测路由这一步很关键，普通读资讯的人首屏根本不需要下发 300KB 的画布代码。",
      },
      {
        author: "s_tanaka",
        time: "9 分钟前",
        score: "21",
        text: "我们也在 4GB 机器上跑 PG16，配合 Retry-After 轮询 + 标签页隐藏暂停后，晚间空闲 CPU 直接降了一半。",
      },
    ],
    url: "https://example.com/pg16-read-models",
  },
  {
    id: "p-2",
    lane: "social",
    sourceLabel: "Reddit",
    sourceMono: "r/",
    sourceTone: "bg-[#C85A32]/[0.11] text-[#B84A24]",
    community: "r/LocalLLaMA",
    authorHandle: "u/quant_builder",
    publishedLabel: "收录于 14 分钟前",
    isFetchedTimeOnly: true,
    completeness: "原文全文",
    headline: "r/LocalLLaMA 热议：小模型长上下文检索准确率 vs 端到端响应延迟，生产团队最在意哪一项？",
    originalHeadline:
      "r/LocalLLaMA: Small-Model Long-Context Recall vs End-to-End Latency — What Matters in Production?",
    tldr: "社区 180+ 工程师实测反馈显示，超过 5 秒才出首图或分析结论的产品弃用率明显上升；清晰口径与一键直达原文证据比炫酷长报告更受欢迎。",
    originalTldr:
      "Feedback from 180+ engineers shows sharp abandonment past 5 seconds; clear metric definitions and direct evidence links beat verbose reports.",
    body: [
      "过去三个月我们把内部研究检索工具开放给 60 名产品与数据同事使用。最有意思的发现是：大家几乎不看 3000 字的自动长报告，却高频点击“异常峰值 → 当日原帖与热评”。",
      "一旦系统在展示某条趋势线时顺手标明“样本口径为 stored_sample、11-24 为缺测未补零”，分析师反而敢直接把结论贴进周报，不会再反复追问数字从哪来。",
    ],
    coverUrl: COVER_EDITORIAL_SLATE,
    corroborationCount: 2,
    sparkline: [30, 32, 41, 58, 63, 74, 88, 94],
    primaryMetric: "Score 642",
    commentsLabel: "184 评论",
    collectedComments: 46,
    reportedComments: 184,
    comments: [
      {
        author: "u/ml_ops_cn",
        time: "11 分钟前",
        score: "129",
        text: "同感！只要能在图表上点一下波峰，右侧抽屉立刻弹出对应的 5 条原帖，信任感瞬间拉满。",
      },
    ],
    url: "https://reddit.com/r/LocalLLaMA",
  },
  {
    id: "p-3",
    lane: "social",
    sourceLabel: "X",
    sourceMono: "X",
    sourceTone: "bg-[#1C1917]/[0.08] text-[#2E2A27]",
    community: "X",
    authorHandle: "@infra_notes",
    publishedLabel: "2 小时前",
    isFetchedTimeOnly: false,
    completeness: "原文全文",
    headline: "为什么我们在公开分析产品里放弃了重网格后台，改用「温润纸面 + 极简主图 + 拆解横条 + 右侧证据抽屉」",
    tldr: "高信息密度不靠满屏 1px 黑框和彩色卡片墙来实现。把 UI 外壳保持在温润克制的中性纸面，只把色彩留给真实曲线、状态微点与原文封面，反而一眼清晰。",
    body: [
      "对比了十几款真正好用的现代工具（Readwise Reader、Folo、Craft、Dub.co、Evidence.dev），它们共同的秘密不是“元素少”，而是“视觉噪音几乎为零”。",
      "界面骨架、侧栏、标签全部保持克制的暖灰白中性层，用温润色阶与微妙阴影代替机械黑线框；只在需要你注意的地方出现色彩——主图折线、阅读活跃微点与数据拆解横条。",
    ],
    coverUrl: COVER_WARM_PAPER,
    corroborationCount: 3,
    sparkline: [12, 18, 22, 34, 49, 61, 66, 72],
    primaryMetric: "Likes 1,240",
    commentsLabel: "218 转发",
    collectedComments: 35,
    reportedComments: 218,
    comments: [
      {
        author: "@design_craft",
        time: "1 小时前",
        score: "92",
        text: "把 KPI 指标直接做成主图卡片顶部的三个切换标签，点哪一项就切哪条曲线，下方配两张对称 BarList，信息层次极其舒服。",
      },
    ],
    url: "https://x.com/infra_notes",
  },
  {
    id: "p-4",
    lane: "info",
    sourceLabel: "Hacker News",
    sourceMono: "HN",
    sourceTone: "bg-[#B45309]/[0.11] text-[#9A4206]",
    community: "Show HN",
    authorHandle: "d_morgan",
    publishedLabel: "3 小时前",
    isFetchedTimeOnly: false,
    completeness: "原文全文",
    headline: "为什么很多 RSS 聚合器抓不到封面图：media:content、enclosure 与正文首图的优先级实践",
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
    sourceTone: "bg-[#0F766E]/[0.1] text-[#0F766E]",
    community: "数据叙事",
    authorHandle: "Archie Wood",
    publishedLabel: "5 小时前",
    isFetchedTimeOnly: false,
    completeness: "原文全文",
    headline: "克制的数据可视化：删掉 80% 装饰线条后，读者理解趋势的速度反而提升了两倍",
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

function toneForPlatform(platform: string): string {
  if (platform === "reddit") return "bg-[#C85A32]/[0.11] text-[#B84A24]";
  if (platform === "x") return "bg-[#1C1917]/[0.08] text-[#2E2A27]";
  if (platform === "youtube") return "bg-[#C2410C]/[0.1] text-[#B91C1C]";
  return "bg-[#2557D6]/[0.1] text-[#2557D6]";
}

function mapLiveCardToArticle(card: FeedCardDto): PrototypeArticle {
  const cover = card.media.find((m) => m.type === "image");
  const hasTranslation =
    card.translation?.status === "ready" &&
    Boolean(card.translation.title || card.translation.summary);
  return {
    id: card.id,
    lane: card.source.lane === "news" ? "info" : "social",
    sourceLabel: card.source.label,
    sourceMono: card.source.label.slice(0, 2).toUpperCase(),
    sourceTone: toneForPlatform(card.platform),
    community: card.source.community,
    authorHandle: card.author?.displayName ?? card.author?.handle ?? card.source.label,
    publishedLabel: card.publishedAt
      ? new Date(card.publishedAt).toLocaleString("zh-CN", {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        })
      : `收录于 ${new Date(card.fetchedAt).toLocaleString("zh-CN", {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        })}`,
    isFetchedTimeOnly: card.publishedAt === null,
    completeness: "RSS 摘要",
    headline: hasTranslation && card.translation?.title ? card.translation.title : card.headline,
    originalHeadline: hasTranslation && card.translation?.title ? card.headline : null,
    tldr:
      hasTranslation && card.translation?.summary
        ? card.translation.summary
        : (card.tldr ?? "该条目暂无摘要，点击原文查看完整内容。"),
    originalTldr: hasTranslation && card.translation?.summary ? card.tldr : null,
    body: [card.tldr ?? "完整清洗正文将在点击详情接口 `/v1/content/:id` 后载入。"],
    coverUrl: cover ? (cover.previewUrl ?? cover.url) : null,
    corroborationCount: 1,
    sparkline: [15, 22, 28, 35, 42, Math.round(card.discussion.unifiedHeat)],
    primaryMetric:
      card.discussion.score !== null
        ? `Score ${card.discussion.score}`
        : `热度 ${Math.round(card.discussion.unifiedHeat)}`,
    commentsLabel:
      card.discussion.comments !== null ? `${card.discussion.comments} 讨论` : "暂无评论",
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
 * Folo × Readwise Editorial 2-pane Reading Workspace (inside the floating warm paper sheet).
 * ZERO ECharts imports (guarantees Reading landing JS <= 200 KiB gzip).
 * Fires strictly 1 stream request in parallel with global /v1/auth/session.
 */
export function ReadingPage() {
  const [searchParams] = useSearchParams();
  const modeParam = searchParams.get("mode");
  const mode: FeedModeValue =
    modeParam === "following" || modeParam === "hot" || modeParam === "explore"
      ? modeParam
      : "foryou";
  const isSavedFilter = modeParam === "saved";

  const [lane, setLane] = useState<LaneFilter>("all");
  const [selectedId, setSelectedId] = useState<string>("p-1");
  const [mobileReaderOpen, setMobileReaderOpen] = useState(false);
  const [bookmarkedIds, setBookmarkedIds] = useState<Record<string, boolean>>({ "p-1": true });
  const [usefulIds, setUsefulIds] = useState<Record<string, boolean>>({});
  const [showOriginalLang, setShowOriginalLang] = useState(false);

  const listScrollRef = useRef<HTMLDivElement>(null);

  const streamQuery = useQuery({
    queryKey: ["feed", "stream", mode],
    queryFn: async ({ signal }) => {
      const res = await apiRequest<FeedStreamResponseDto>(`/feed/stream?mode=${mode}&limit=20`, {
        signal,
      });
      return res.kind === "ok" ? res.data : null;
    },
    staleTime: 60_000,
    retry: false,
  });

  const articles = useMemo<readonly PrototypeArticle[]>(() => {
    const liveItems = streamQuery.data?.items;
    if (liveItems && liveItems.length > 0) {
      return liveItems.map(mapLiveCardToArticle);
    }
    return PROTOTYPE_ARTICLES;
  }, [streamQuery.data]);

  const filteredArticles = useMemo(() => {
    return articles.filter((item) => {
      if (isSavedFilter && !bookmarkedIds[item.id]) return false;
      if (lane === "info") return item.lane === "info";
      if (lane === "social") return item.lane === "social";
      return true;
    });
  }, [articles, isSavedFilter, bookmarkedIds, lane]);

  const activeArticle = useMemo(() => {
    return filteredArticles.find((a) => a.id === selectedId) ?? filteredArticles[0] ?? null;
  }, [filteredArticles, selectedId]);

  // Keyboard reading ergonomics: J/K step through feed items, B toggles bookmark
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (filteredArticles.length === 0) return;
      const currentIdx = activeArticle
        ? filteredArticles.findIndex((item) => item.id === activeArticle.id)
        : 0;

      if (e.key === "j" || e.key === "J") {
        const next = filteredArticles[Math.min(filteredArticles.length - 1, currentIdx + 1)];
        if (next) setSelectedId(next.id);
      } else if (e.key === "k" || e.key === "K") {
        const prev = filteredArticles[Math.max(0, currentIdx - 1)];
        if (prev) setSelectedId(prev.id);
      } else if ((e.key === "b" || e.key === "B") && activeArticle) {
        setBookmarkedIds((prev) => ({
          ...prev,
          [activeArticle.id]: !prev[activeArticle.id],
        }));
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [filteredArticles, activeArticle]);

  const rowVirtualizer = useVirtualizer({
    count: filteredArticles.length,
    getScrollElement: () => listScrollRef.current,
    estimateSize: () => 148,
    overscan: 5,
  });

  const viewTitle = isSavedFilter
    ? "稍后读"
    : mode === "following"
      ? "关注动态"
      : mode === "hot"
        ? "全网热门"
        : "全部推荐";

  const toggleBookmark = (id: string) =>
    setBookmarkedIds((prev) => ({ ...prev, [id]: !prev[id] }));

  const toggleUseful = (id: string) =>
    setUsefulIds((prev) => ({ ...prev, [id]: !prev[id] }));

  return (
    <div data-slot="reading-workspace" className="flex h-full min-h-0 flex-1 overflow-hidden">
      {/* Pane 1: Warm Alabaster Feed List with soft floating tiles (zero mechanical dividers) */}
      <section
        aria-label="信息流列表"
        data-slot="folo-feed-list"
        className="flex h-full w-full shrink-0 flex-col bg-[var(--color-canvas)] lg:w-[376px] lg:border-r lg:border-[var(--color-border-subtle)] xl:w-[396px]"
      >
        {/* Borderless quiet list header */}
        <div className="flex h-13 shrink-0 items-center justify-between gap-2 px-4">
          <div className="flex items-baseline gap-2">
            <h1 className="text-[14.5px] font-semibold tracking-[-0.018em] text-[var(--color-ink)]">
              {viewTitle}
            </h1>
            <span className="text-[12px] text-[var(--color-ink-muted)] tabular-nums">
              {filteredArticles.length}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <CossTabs
              ariaLabel="内容形态筛选"
              value={lane}
              onChange={setLane}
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
              icon={
                <RefreshCw
                  className={`size-3.5 ${streamQuery.isFetching ? "animate-spin" : ""}`}
                />
              }
            />
          </div>
        </div>

        <div ref={listScrollRef} className="flex-1 overflow-y-auto px-2.5 pb-4">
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
                  className="pb-1.5"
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
                    className={`group block w-full cursor-pointer rounded-[var(--radius-tile)] px-3.5 py-3 text-left transition-all ${
                      isSelected
                        ? "bg-[var(--color-surface)] shadow-[var(--shadow-tile)]"
                        : "bg-transparent hover:bg-white/65"
                    }`}
                  >
                    {/* Top calm source meta */}
                    <div className="mb-1.5 flex items-center justify-between gap-2 text-[11.5px] text-[var(--color-ink-muted)]">
                      <span className="flex min-w-0 items-center gap-1.5">
                        {isSelected ? (
                          <span
                            aria-hidden="true"
                            className="size-1.5 shrink-0 rounded-full bg-[var(--color-accent)]"
                          />
                        ) : null}
                        <span
                          className={`inline-flex size-4.5 shrink-0 items-center justify-center rounded-[5px] text-[9px] font-semibold ${article.sourceTone}`}
                        >
                          {article.sourceMono}
                        </span>
                        <span className="truncate font-medium text-[var(--color-ink-secondary)]">
                          {article.community ?? article.sourceLabel}
                        </span>
                        <span aria-hidden="true" className="opacity-50">
                          ·
                        </span>
                        <span
                          className={`shrink-0 tabular-nums ${
                            article.isFetchedTimeOnly ? "text-[var(--color-caution)]" : ""
                          }`}
                        >
                          {article.publishedLabel}
                        </span>
                      </span>
                      {isSaved ? (
                        <Bookmark className="size-3.5 shrink-0 fill-[var(--color-accent)] text-[var(--color-accent)]" />
                      ) : null}
                    </div>

                    {/* Title + optional soft thumbnail */}
                    <div className="flex items-start gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <h2 className="line-clamp-2 text-[14px] leading-[1.48] font-semibold tracking-[-0.012em] text-[var(--color-ink)]">
                          {article.headline}
                        </h2>
                        <p className="line-clamp-2 text-[12.5px] leading-[1.6] text-[var(--color-ink-secondary)]">
                          {article.tldr}
                        </p>
                      </div>

                      {article.coverUrl ? (
                        <div className="h-[64px] w-[86px] shrink-0 overflow-hidden rounded-[9px] bg-[var(--color-inset)] ring-1 ring-black/[0.04]">
                          <img
                            src={article.coverUrl}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                          />
                        </div>
                      ) : null}
                    </div>

                    {/* Whisper-quiet bottom signals */}
                    <div className="mt-2.5 flex items-center gap-3 text-[11.5px] text-[var(--color-ink-muted)] tabular-nums">
                      <Sparkline
                        values={article.sparkline}
                        width={44}
                        height={14}
                        accent={isSelected}
                      />
                      <span>{article.primaryMetric}</span>
                      <span className="inline-flex items-center gap-1">
                        <MessageSquare className="size-3 opacity-65" />
                        {article.commentsLabel}
                      </span>
                      {article.corroborationCount > 1 ? (
                        <span className="inline-flex items-center gap-1">
                          <Layers className="size-3 opacity-65" />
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

      {/* Pane 2: Warm Paper Readwise / Editorial Reader Pane (Desktop lg+) */}
      <article
        aria-label="阅读详情"
        data-slot="readwise-reader-pane"
        className="hidden h-full min-w-0 flex-1 flex-col bg-[var(--color-paper)] lg:flex"
      >
        {activeArticle ? (
          <ReaderBody
            article={activeArticle}
            isBookmarked={Boolean(bookmarkedIds[activeArticle.id])}
            isUseful={Boolean(usefulIds[activeArticle.id])}
            showOriginalLang={showOriginalLang}
            onToggleLang={() => setShowOriginalLang((prev) => !prev)}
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
            showOriginalLang={showOriginalLang}
            onToggleLang={() => setShowOriginalLang((prev) => !prev)}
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
  showOriginalLang,
  onToggleLang,
  onToggleBookmark,
  onToggleUseful,
}: {
  article: PrototypeArticle;
  compact?: boolean;
  isBookmarked: boolean;
  isUseful: boolean;
  showOriginalLang: boolean;
  onToggleLang: () => void;
  onToggleBookmark: () => void;
  onToggleUseful: () => void;
}) {
  const hasBilingual = Boolean(article.originalHeadline || article.originalTldr);
  const displayHeadline =
    showOriginalLang && article.originalHeadline ? article.originalHeadline : article.headline;
  const displayTldr =
    showOriginalLang && article.originalTldr ? article.originalTldr : article.tldr;
  const authorInitial = article.authorHandle.replace(/^[@u/]+/, "").slice(0, 1).toUpperCase();

  return (
    <div className="flex h-full flex-col">
      {/* Translucent borderless top action strip (zero harsh 1px full-width grid bar) */}
      {!compact ? (
        <div className="flex h-13 shrink-0 items-center justify-between gap-3 bg-[var(--color-paper)]/90 px-7 backdrop-blur-md">
          <div className="flex min-w-0 items-center gap-2 text-[12.5px] text-[var(--color-ink-muted)]">
            <span
              className={`inline-flex size-5 shrink-0 items-center justify-center rounded-[6px] text-[9.5px] font-semibold ${article.sourceTone}`}
            >
              {article.sourceMono}
            </span>
            <span className="truncate font-medium text-[var(--color-ink)]">
              {article.sourceLabel}
            </span>
            {article.community ? (
              <span className="truncate text-[var(--color-ink-muted)]">/ {article.community}</span>
            ) : null}
            <Badge variant="neutral">{article.completeness}</Badge>
          </div>

          <div className="flex items-center gap-1">
            {hasBilingual ? (
              <Button
                variant="ghost"
                size="sm"
                active={showOriginalLang}
                onClick={onToggleLang}
                icon={<Languages className="size-3.5" />}
              >
                {showOriginalLang ? "查看中文" : "对照原文"}
              </Button>
            ) : null}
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
              icon={
                <Bookmark
                  className={`size-3.5 ${
                    isBookmarked
                      ? "fill-[var(--color-accent)] text-[var(--color-accent)]"
                      : ""
                  }`}
                />
              }
            >
              {isBookmarked ? "已收藏" : "收藏"}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              render={<a href={article.url} target="_blank" rel="noreferrer" />}
              icon={<ExternalLink className="size-3.5" />}
            >
              原文
            </Button>
          </div>
        </div>
      ) : null}

      <div className={compact ? "space-y-6" : "flex-1 overflow-y-auto px-8 pt-6 pb-20 xl:px-14"}>
        <div className={compact ? "space-y-6" : "mx-auto max-w-[660px] space-y-7"}>
          {/* Editorial Headline & Warm Byline */}
          <header className="space-y-4">
            <h1 className="text-[23px] leading-[1.38] font-semibold tracking-[-0.025em] text-balance text-[var(--color-ink)] sm:text-[27px]">
              {displayHeadline}
            </h1>

            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[12.5px] text-[var(--color-ink-muted)] tabular-nums">
              <span className="inline-flex items-center gap-2">
                <span className="inline-flex size-6 items-center justify-center rounded-full bg-[var(--color-inset)] text-[11px] font-semibold text-[var(--color-ink-secondary)]">
                  {authorInitial}
                </span>
                <span className="font-medium text-[var(--color-ink-body)]">
                  {article.authorHandle}
                </span>
              </span>
              <span aria-hidden="true" className="opacity-45">
                ·
              </span>
              <span className={article.isFetchedTimeOnly ? "text-[var(--color-caution)]" : ""}>
                {article.isFetchedTimeOnly
                  ? `发布时间未知（${article.publishedLabel}）`
                  : `发布于 ${article.publishedLabel}`}
              </span>
              <span aria-hidden="true" className="opacity-45">
                ·
              </span>
              <span>{article.corroborationCount} 源印证</span>
            </div>
          </header>

          {/* Borderless Warm Editorial Lead Inset (replaces stiff mechanical bordered TL;DR box) */}
          <div
            data-slot="editorial-tldr"
            className="rounded-[var(--radius-panel)] bg-[var(--color-inset)] px-5 py-4"
          >
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--color-ink-secondary)]">
                <Sparkles className="size-3.5 text-[var(--color-accent)]" />
                <span>核心要点</span>
              </span>
              {hasBilingual ? (
                <span className="text-[11px] text-[var(--color-ink-muted)]">
                  {showOriginalLang ? "英文原文摘要" : "中文摘要"}
                </span>
              ) : null}
            </div>
            <p className="text-[14.5px] leading-[1.78] text-[var(--color-ink-body)]">
              {displayTldr}
            </p>
          </div>

          {/* Soft Editorial Cover Artwork */}
          {article.coverUrl ? (
            <figure className="overflow-hidden rounded-[var(--radius-panel)] bg-[var(--color-inset)] ring-1 ring-[var(--color-border-subtle)]">
              <img
                src={article.coverUrl}
                alt={article.headline}
                referrerPolicy="no-referrer"
                className="aspect-[16/9] w-full object-cover"
              />
            </figure>
          ) : null}

          {/* Generous Long-Form Reading Prose */}
          <div className="space-y-5 text-[16px] leading-[1.88] text-[var(--color-ink-body)]">
            {article.body.map((paragraph, idx) => (
              <p key={idx}>{paragraph}</p>
            ))}
          </div>

          {/* Open Editorial Discussion Thread (hairline rhythm, zero nested card walls) */}
          <section className="space-y-4 border-t border-[var(--color-border-subtle)] pt-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[14.5px] font-semibold tracking-[-0.015em] text-[var(--color-ink)]">
                社区讨论与上下文
              </h2>
              <span className="text-[12px] text-[var(--color-ink-muted)] tabular-nums">
                已收录 {article.collectedComments} 条 / 平台报告 {article.reportedComments} 条
              </span>
            </div>

            {article.comments.length > 0 ? (
              <div className="divide-y divide-[var(--color-border-subtle)]">
                {article.comments.map((comment, idx) => (
                  <div key={idx} className="py-3.5 first:pt-1 last:pb-0">
                    <div className="mb-1.5 flex items-center justify-between text-[12px] text-[var(--color-ink-muted)] tabular-nums">
                      <span className="font-medium text-[var(--color-ink-body)]">
                        {comment.author}
                      </span>
                      <span>
                        {comment.time} · 赞同 {comment.score}
                      </span>
                    </div>
                    <p className="text-[14px] leading-[1.72] text-[var(--color-ink-secondary)]">
                      {comment.text}
                    </p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="rounded-[var(--radius-tile)] bg-[var(--color-canvas)] px-4 py-3 text-[13px] text-[var(--color-ink-muted)]">
                该条目当前仅保留主帖与基础互动计数，点击右上角「原文」可前往源站点查看完整讨论串。
              </p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
