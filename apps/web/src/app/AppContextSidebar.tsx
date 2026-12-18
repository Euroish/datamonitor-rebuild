import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  Library,
  ChartNoAxesCombined,
  ArrowRight,
  Bookmark,
  Compass,
  Flame,
  Inbox,
  Rss,
  Sparkles,
} from "lucide-react";
import { Link, useLocation } from "react-router";
import { rssSubscriptionsQueryOptions } from "@/api/queries";
import { useAuthSession } from "./AuthSessionProvider";


export const navItems = [
  { key: "reading", to: "/read", label: "发现", icon: Compass },
  { key: "explore", to: "/explore", label: "研究", icon: ChartNoAxesCombined },
  { key: "monitors", to: "/monitors", label: "跟踪", icon: Activity },
] as const;
export type WorkspaceMode = (typeof navItems)[number]["key"];

const READING_VIEWS = [
  { key: "foryou", label: "全部推荐", icon: Inbox, to: "/read" },
  { key: "topics", label: "社区行情", icon: ChartNoAxesCombined, to: "/topics" },
  { key: "hot", label: "热门讨论", icon: Flame, to: "/read?mode=hot&lane=social" },
  { key: "stories", label: "热点故事", icon: Sparkles, to: "/stories" },
  { key: "saved", label: "已收藏", icon: Library, to: "/read?mode=saved" },
  { key: "following", label: "我的关注", icon: Bookmark, to: "/read?mode=following" },
] as const;

export function AppContextSidebar({
  mode,
  showModeTabs = false,
  onNavigate,
  onOpenRssDrawer,
}: {
  mode: WorkspaceMode;
  showModeTabs?: boolean;
  onNavigate?: () => void;
  onOpenRssDrawer?: () => void;
}) {
  const location = useLocation();
  const { authGeneration, isAuthenticated } = useAuthSession();
  const params = new URLSearchParams(location.search);
  const currentMode = location.pathname === "/read" ? params.get("mode") ?? "foryou" : location.pathname.split("/")[1];
  const rssQuery = useQuery(
    rssSubscriptionsQueryOptions(authGeneration, isAuthenticated),
  );

  const liveSubscriptions = rssQuery.data?.items ?? [];

  return (
    <div
      data-slot="context-navigator"
      className="flex h-full flex-col bg-[var(--color-sidebar)] select-none"
    >
      <div className="flex h-12 shrink-0 items-center justify-between px-4">
        <div className="flex items-baseline gap-2">
          <span className="text-[14px] font-semibold tracking-[-0.02em] text-[var(--color-ink)]">
            Openfield
          </span>
          <span className="text-[11.5px] text-[var(--color-ink-muted)]">发现</span>
        </div>
      </div>

      {showModeTabs ? (
        <div className="grid grid-cols-3 gap-1 px-3 pb-3">
          {navItems.map((tab) => (
            <Link
              key={tab.key}
              to={tab.to}
              onClick={onNavigate}
              className={`rounded-[9px] py-1.5 text-center text-[12px] font-medium transition-colors ${
                mode === tab.key
                  ? "bg-[var(--color-surface)] text-[var(--color-ink)] shadow-[var(--shadow-tile)]"
                  : "text-[var(--color-ink-secondary)] hover:bg-white/50"
              }`}
            >
              {tab.label}
            </Link>
          ))}
        </div>
      ) : null}

      <div className="flex-1 space-y-5 overflow-y-auto px-2.5 pb-4">
            <nav aria-label="阅读分类" className="space-y-0.5">
              {READING_VIEWS.map((item) => {
                const Icon = item.icon;
                const active = currentMode === item.key;
                return (
                  <Link
                    key={item.key}
                    to={item.to}
                    onClick={onNavigate}
                    className={`flex h-9 items-center justify-between rounded-[10px] px-2.5 text-[13px] transition-all ${
                      active
                        ? "bg-[var(--color-surface)] font-medium text-[var(--color-ink)] shadow-[var(--shadow-tile)]"
                        : "text-[var(--color-ink-secondary)] hover:bg-white/55 hover:text-[var(--color-ink)]"
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon
                        className={`size-[15px] ${
                          active ? "text-[var(--color-accent)]" : "text-[var(--color-ink-muted)]"
                        }`}
                      />
                      <span>{item.label}</span>
                    </span>
                  </Link>
                );
              })}
            </nav>

            {/* Curiosity Exploration fast entry right inside Reading */}
            <Link
              to="/explore"
              onClick={onNavigate}
              className="group block rounded-[var(--radius-tile)] bg-[var(--color-paper)] p-3 shadow-[var(--shadow-xs)] ring-1 ring-[var(--color-border)] transition-all hover:ring-[var(--color-border-strong)]"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--color-ink)]">
                  <Sparkles className="size-3.5 text-[var(--color-accent)]" />
                  探索讨论
                </span>
                <ArrowRight className="size-3.5 text-[var(--color-ink-muted)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--color-accent)]" />
              </div>
              <p className="mt-1 text-[11.5px] leading-[1.45] text-[var(--color-ink-muted)]">
                搜一个话题，看看大家经常提到哪些问题。
              </p>
            </Link>

            {/* Open Topics entry */}
            <Link
              to="/topics"
              onClick={onNavigate}
              className="group flex items-center justify-between rounded-[var(--radius-tile)] px-3 py-2 text-[12.5px] font-medium text-[var(--color-ink-secondary)] transition-colors hover:bg-white/60 hover:text-[var(--color-ink)]"
            >
              <span className="inline-flex items-center gap-2">
                <Compass className="size-3.5 text-[var(--color-ink-muted)]" />
                <span>社区广场</span>
              </span>
              <ArrowRight className="size-3 text-[var(--color-ink-muted)] transition-transform group-hover:translate-x-0.5" />
            </Link>

            {/* Real RSS subscriptions (zero hardcoded fake counts) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between px-2">
                <span className="text-[11.5px] font-medium text-[var(--color-ink-muted)]">
                  我的订阅源
                </span>
                <button
                  type="button"
                  onClick={() => {
                    onNavigate?.();
                    onOpenRssDrawer?.();
                  }}
                  aria-label="管理订阅源"
                  className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium text-[var(--color-accent)] transition-colors hover:bg-[var(--color-accent-soft)]"
                >
                  <Rss className="size-3" />
                  <span>+ 订阅</span>
                </button>
              </div>
              {liveSubscriptions.length > 0 ? (
                <div className="space-y-0.5">
                  {liveSubscriptions.slice(0, 8).map((sub) => (
                    <button
                      key={sub.id}
                      type="button"
                      onClick={() => {
                        onNavigate?.();
                        onOpenRssDrawer?.();
                      }}
                      className="flex h-8.5 w-full cursor-pointer items-center justify-between rounded-[9px] px-2 text-left text-[12.5px] text-[var(--color-ink-secondary)] transition-colors hover:bg-white/55 hover:text-[var(--color-ink)]"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-[6px] bg-[var(--color-inset)] text-[10px] font-semibold text-[var(--color-ink)]">
                          {(sub.label || "R").slice(0, 1).toUpperCase()}
                        </span>
                        <span className="truncate">{sub.label}</span>
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    onNavigate?.();
                    onOpenRssDrawer?.();
                  }}
                  className="w-full cursor-pointer rounded-[10px] bg-white/55 px-3 py-2.5 text-left text-[12px] text-[var(--color-ink-muted)] transition-colors hover:bg-white hover:text-[var(--color-ink)]"
                >
                  {isAuthenticated
                    ? "还没有 RSS 订阅，点此添加或导入 OPML"
                    : "登录后可订阅个人 RSS 源并导入 OPML"}
                </button>
              )}
            </div>
      </div>
      <div className="shrink-0 px-3.5 py-3 text-[11px] text-[var(--color-ink-subtle)]">
        ⌘K 搜索 · J/K 切帖 · [ 收起栏
      </div>
    </div>
  );
}
