import { Compass, HelpCircle, Radar, Rss, Search, Sparkles, X } from "lucide-react";
import * as m from "motion/react-m";
import { type ReactNode, useMemo } from "react";
import { useLocation, useNavigate } from "react-router";
import { SPRING_SNAPPY } from "./MotionShell";

interface GuideAction {
  id: string;
  step: string;
  title: string;
  detail: string;
  ctaLabel: string;
  icon: ReactNode;
  onClick: () => void;
}

interface FloatingGuideProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenCommand: () => void;
  onOpenRss: () => void;
  onOpenMonitorWizard: () => void;
}

/**
 * Non-blocking contextual floating guide card answering:
 * "我能做什么 / 下一步做什么 / 怎么用" without overlapping content or contradicting current route.
 */
export function FloatingGuide({
  open,
  onOpenChange,
  onOpenCommand,
  onOpenRss,
  onOpenMonitorWizard,
}: FloatingGuideProps) {
  const location = useLocation();
  const navigate = useNavigate();

  const workspace = location.pathname.startsWith("/explore")
    ? "explore"
    : location.pathname.startsWith("/topics")
      ? "topics"
      : location.pathname.startsWith("/monitors")
        ? "monitors"
        : "reading";

  const content = useMemo<{
    heading: string;
    summary: string;
    actions: GuideAction[];
  }>(() => {
    if (workspace === "explore") {
      return {
        heading: "好奇心探索与痛点发现 · 怎么玩",
        summary: "无需建项目，输入任意话题先免费预览存量，一键生成四块探索结论与五大商业痛点，点任意词条顺藤摸瓜。",
        actions: [
          {
            id: "explore-monitor",
            step: "1",
            title: "存量不够？显式估价后按需补采",
            detail: "系统绝不暗中触发付费抓取，你可先看预估配额再决定是否补采。",
            ctaLabel: "新建监测 / 补采",
            icon: <Radar className="size-3.5 text-[var(--color-series-blue)]" />,
            onClick: () => {
              onOpenChange(false);
              onOpenMonitorWizard();
            },
          },
          {
            id: "explore-reading",
            step: "2",
            title: "从阅读流顺藤摸瓜",
            detail: "在任意文章或帖子顶部点「深挖话题」，直接把上下文带回探索页。",
            ctaLabel: "去阅读流",
            icon: <Sparkles className="size-3.5 text-[var(--color-accent)]" />,
            onClick: () => {
              onOpenChange(false);
              navigate("/");
            },
          },
        ],
      };
    }

    if (workspace === "topics") {
      return {
        heading: "公开话题 · 3 步快速看懂",
        summary: "免登录浏览 7 天热议趋势，点任何柱子或社区直接看原帖，点帖子可站内读全文与中文摘要。",
        actions: [
          {
            id: "topic-filter",
            step: "1",
            title: "点柱状图或社区筛选原帖",
            detail: "只看某一天或某个社区的帖子，支持右上角切换中文摘要 / 原文。",
            ctaLabel: "回到顶部图表",
            icon: <Compass className="size-3.5 text-[var(--color-accent)]" />,
            onClick: () => {
              document
                .querySelector('[data-slot="open-topics-workspace"]')
                ?.scrollTo({ top: 0, behavior: "smooth" });
            },
          },
          {
            id: "topic-monitor",
            step: "2",
            title: "想长期追自己的关键词？",
            detail: "在监测台输入想追的话题、社区或博主，先看预计抓取量再确认启动。",
            ctaLabel: "新建监测",
            icon: <Radar className="size-3.5 text-[var(--color-series-blue)]" />,
            onClick: () => {
              onOpenChange(false);
              onOpenMonitorWizard();
            },
          },
        ],
      };
    }

    if (workspace === "monitors") {
      return {
        heading: "监测与话题对比 · 怎么用",
        summary: "持续追踪你关心的关键词或社区，点折线波峰看当天原帖，切「话题对比」做并排核对。",
        actions: [
          {
            id: "mon-new",
            step: "1",
            title: "一句话新建监测或补抓帖子",
            detail: "直接点示例或输入关键词、r/社区，默认频率已配好，先看估算再启动。",
            ctaLabel: "新建监测",
            icon: <Radar className="size-3.5 text-[var(--color-series-blue)]" />,
            onClick: () => {
              onOpenChange(false);
              onOpenMonitorWizard();
            },
          },
          {
            id: "mon-topics",
            step: "2",
            title: "先逛公开热门话题",
            detail: "不用任何配置，直接看现成的 7 天帖子趋势与社区分布。",
            ctaLabel: "看公开话题",
            icon: <Compass className="size-3.5 text-[var(--color-accent)]" />,
            onClick: () => {
              onOpenChange(false);
              navigate("/topics");
            },
          },
        ],
      };
    }

    return {
      heading: "今日阅读 · 快速上手",
      summary: "左侧刷图文并茂的新文章与社区帖子，点列表顶部「中文/原文」随时切翻译，点任意条目看全文与评论。",
      actions: [
        {
          id: "read-topics",
          step: "1",
          title: "免登录看公开热门话题",
          detail: "直接查看最近 7 天大家都在讨论什么，按日期和社区筛选原帖。",
          ctaLabel: "去看话题",
          icon: <Compass className="size-3.5 text-[var(--color-accent)]" />,
          onClick: () => {
            onOpenChange(false);
            navigate("/topics");
          },
        },
        {
          id: "read-rss",
          step: "2",
          title: "一键订阅常看的博客或 RSS",
          detail: "直接点推荐源或粘贴链接检查最新文章，也支持导入 OPML 清单。",
          ctaLabel: "添加订阅",
          icon: <Rss className="size-3.5 text-[var(--color-series-teal)]" />,
          onClick: () => {
            onOpenChange(false);
            onOpenRss();
          },
        },
        {
          id: "read-search",
          step: "3",
          title: "按 ⌘K 搜帖子并站内直读",
          detail: "输入关键词搜已收录帖子，点选后直接在阅读区打开，不跳丢页面。",
          ctaLabel: "打开搜索",
          icon: <Search className="size-3.5 text-[var(--color-ink-secondary)]" />,
          onClick: () => {
            onOpenChange(false);
            onOpenCommand();
          },
        },
      ],
    };
  }, [workspace, navigate, onOpenChange, onOpenCommand, onOpenRss, onOpenMonitorWizard]);

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => onOpenChange(true)}
        aria-label="打开下一步使用引导"
        data-slot="floating-guide-trigger"
        className="tactile-press fixed right-5 bottom-5 z-30 hidden cursor-pointer items-center gap-2 rounded-full bg-[var(--color-paper)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--color-ink)] shadow-[var(--shadow-float)] ring-1 ring-[var(--color-border-strong)] transition-all hover:bg-white lg:inline-flex"
      >
        <HelpCircle className="size-3.5 text-[var(--color-accent)]" />
        <span>下一步怎么用</span>
      </button>
    );
  }

  return (
    <m.aside
      initial={{ opacity: 0, y: 12, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={SPRING_SNAPPY}
      aria-label="快捷使用引导"
      data-slot="floating-guide-card"
      className="fixed right-4 bottom-4 z-30 w-[min(352px,calc(100vw-32px))] overflow-hidden rounded-[var(--radius-sheet)] bg-[var(--color-paper)] shadow-[var(--shadow-float)] ring-1 ring-[var(--color-border-strong)]"
    >
      <div className="flex items-start justify-between gap-3 border-b border-[var(--color-border-subtle)] bg-[var(--color-canvas)]/80 px-4 py-3.5">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-1.5 text-[13.5px] font-semibold text-[var(--color-ink)]">
            <Sparkles className="size-3.5 shrink-0 text-[var(--color-accent)]" />
            <span>{content.heading}</span>
          </div>
          <p className="text-[12px] leading-[1.55] text-[var(--color-ink-secondary)]">
            {content.summary}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onOpenChange(false)}
          aria-label="收起使用引导"
          className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[8px] text-[var(--color-ink-muted)] transition-colors hover:bg-[var(--color-inset)] hover:text-[var(--color-ink)]"
        >
          <X className="size-3.5" />
        </button>
      </div>

      <div className="divide-y divide-[var(--color-border-subtle)] px-4 py-1">
        {content.actions.map((item) => (
          <div key={item.id} className="flex items-start justify-between gap-3 py-3">
            <div className="flex min-w-0 items-start gap-2.5">
              <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--color-inset)] text-[11px] font-semibold text-[var(--color-ink-secondary)] tabular-nums">
                {item.step}
              </span>
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--color-ink)]">
                  {item.icon}
                  <span className="truncate">{item.title}</span>
                </div>
                <p className="text-[12px] leading-[1.5] text-[var(--color-ink-muted)]">
                  {item.detail}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={item.onClick}
              className="tactile-press mt-0.5 shrink-0 cursor-pointer rounded-[var(--radius-control)] bg-[var(--color-inset)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--color-ink)] transition-colors hover:bg-[var(--color-primary)] hover:text-[var(--color-primary-foreground)]"
            >
              {item.ctaLabel}
            </button>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between border-t border-[var(--color-border-subtle)] bg-[var(--color-canvas)]/55 px-4 py-2 text-[11.5px] text-[var(--color-ink-muted)]">
        <span>随时点左下角 ? 可再打开</span>
        <button
          type="button"
          onClick={() => onOpenChange(false)}
          className="cursor-pointer font-medium text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
        >
          我知道了
        </button>
      </div>
    </m.aside>
  );
}
