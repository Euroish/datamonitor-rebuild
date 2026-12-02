import {
  ArrowRight,
  Compass,
  HelpCircle,
  Radar,
  Rss,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import * as m from "motion/react-m";
import { useMemo, type ReactNode } from "react";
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
 * Non-blocking contextual floating guide ("我能做什么 · 下一步做什么 · 怎么用").
 * - Adapts automatically to Reading (`/`), Open Topics (`/topics`), and Monitors (`/monitors`).
 * - Every step triggers a real product action rather than passive lecture text.
 * - Collapses into a quiet pill or closes completely; always reopenable from the rail `?` button.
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

  const workspace = location.pathname.startsWith("/topics")
    ? "topics"
    : location.pathname.startsWith("/monitors")
      ? "monitors"
      : "reading";

  const content = useMemo<{
    heading: string;
    summary: string;
    actions: GuideAction[];
  }>(() => {
    if (workspace === "topics") {
      return {
        heading: "公开话题 · 免登录直接查",
        summary: "先看近 7 天大家都在讨论什么，点图表或社区直接核对原帖。",
        actions: [
          {
            id: "topic-filter",
            step: "1",
            title: "点柱状图或社区筛帖子",
            detail: "点任意一天或社区名称，下方列表会同步只显示对应的原帖。",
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
            detail: "在监测台输入想追的话题、社区或博主，先看预计抓取量再开始。",
            ctaLabel: "去监测台",
            icon: <Radar className="size-3.5 text-[var(--color-series-blue)]" />,
            onClick: () => {
              onOpenChange(false);
              navigate("/monitors");
            },
          },
        ],
      };
    }

    if (workspace === "monitors") {
      return {
        heading: "监测与对比 · 追踪你的关注点",
        summary: "持续收集指定话题的帖子，并对比大家提到不同产品或主题时在聊什么。",
        actions: [
          {
            id: "mon-new",
            step: "1",
            title: "一句话新建监测或补抓帖子",
            detail: "输入关键词、r/社区 或 @博主，先看预计抓取量，确认后才执行。",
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
            title: "先看看公开热门话题",
            detail: "不用配置，直接查看现成的 7 天趋势图与原帖列表。",
            ctaLabel: "逛公开话题",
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
      heading: "欢迎使用 SIFTLINE",
      summary: "在这里集中看全网新帖子和博客，也能随时查趋势、建追踪。",
      actions: [
        {
          id: "read-topics",
          step: "1",
          title: "免登录看公开话题趋势",
          detail: "看看最近 7 天大家都在聊什么，点柱状图直接核对原帖。",
          ctaLabel: "打开话题",
          icon: <Compass className="size-3.5 text-[var(--color-accent)]" />,
          onClick: () => {
            onOpenChange(false);
            navigate("/topics");
          },
        },
        {
          id: "read-rss",
          step: "2",
          title: "添加你常看的博客或 RSS",
          detail: "粘贴网站链接即可检查最新文章，也支持导入 OPML 订阅清单。",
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
          title: "随时按 ⌘K 搜帖子或切页面",
          detail: "输入关键词秒搜已收录帖子，或一键跳转到监测台。",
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
          <p className="text-[12px] leading-[1.5] text-[var(--color-ink-secondary)]">
            {content.summary}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onOpenChange(false)}
          aria-label="收起引导窗口"
          className="tactile-press inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--color-ink-muted)] hover:bg-[var(--color-inset)] hover:text-[var(--color-ink)]"
        >
          <X className="size-3.5" />
        </button>
      </div>

      <div className="space-y-2 p-3">
        {content.actions.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={item.onClick}
            className="group flex w-full cursor-pointer items-start gap-3 rounded-[var(--radius-tile)] bg-[var(--color-inset)]/65 p-3 text-left transition-all hover:bg-[var(--color-inset)]"
          >
            <span className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-[var(--color-paper)] text-[11.5px] font-semibold text-[var(--color-ink)] shadow-[var(--shadow-xs)] ring-1 ring-[var(--color-border)]">
              {item.icon}
            </span>
            <span className="min-w-0 flex-1 space-y-0.5">
              <span className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-medium text-[var(--color-ink)]">
                  {item.title}
                </span>
                <span className="inline-flex shrink-0 items-center gap-0.5 text-[11.5px] font-medium text-[var(--color-accent)] opacity-85 transition-transform group-hover:translate-x-0.5 group-hover:opacity-100">
                  {item.ctaLabel}
                  <ArrowRight className="size-3" />
                </span>
              </span>
              <span className="block text-[12px] leading-[1.45] text-[var(--color-ink-muted)]">
                {item.detail}
              </span>
            </span>
          </button>
        ))}
      </div>

      <div className="flex items-center justify-between border-t border-[var(--color-border-subtle)] px-4 py-2 text-[11.5px] text-[var(--color-ink-muted)]">
        <span>随时可在左下角「?」重新打开</span>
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
