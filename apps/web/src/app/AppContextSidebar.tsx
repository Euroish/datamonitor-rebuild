import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  Bookmark,
  ChartNoAxesCombined,
  Compass,
  Database,
  Flame,
  Inbox,
  Library,
  Rss,
  Sparkles,
} from "lucide-react";
import { Link, useLocation } from "react-router";
import { rssSubscriptionsQueryOptions } from "@/api/queries";
import { useAuthSession } from "./AuthSessionProvider";

export const navItems = [
  { key: "reading", to: "/read", label: "发现", icon: Compass },
  { key: "feed", to: "/feed", label: "信息流", icon: Inbox },
  { key: "explore", to: "/explore", label: "研究", icon: ChartNoAxesCombined },
  { key: "monitors", to: "/monitors", label: "跟踪", icon: Activity },
  { key: "collect", to: "/collect", label: "采集", icon: Database },
] as const;

export type WorkspaceMode = (typeof navItems)[number]["key"];

export const FEED_CHANNELS = [
  { key: "trending", label: "全网热搜", icon: Flame, to: "/feed?mode=trending" },
  { key: "foryou", label: "为你推荐", icon: Inbox, to: "/feed?mode=foryou" },
  { key: "hot", label: "热门讨论", icon: Sparkles, to: "/read?mode=hot&lane=social" },
  { key: "following", label: "我的关注", icon: Bookmark, to: "/read?mode=following" },
  { key: "saved", label: "已收藏", icon: Library, to: "/read?mode=saved" },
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
  const currentChannel =
    location.pathname === "/stories" ? "stories" : (params.get("mode") ?? "foryou");
  const rssQuery = useQuery(rssSubscriptionsQueryOptions(authGeneration, isAuthenticated));
  const liveSubscriptions = rssQuery.data?.items ?? [];

  return (
    <div data-slot="context-navigator" className="flex h-full flex-col bg-[var(--color-sidebar)] select-none">
      {showModeTabs ? (
        <div className="grid grid-cols-5 gap-1 px-3 pt-2 pb-3">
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

      <div className="flex-1 space-y-4 overflow-y-auto px-2.5 pb-4">
        <nav aria-label="信息流频道" className="space-y-0.5">
          {FEED_CHANNELS.map((item) => {
            const Icon = item.icon;
            const active = currentChannel === item.key;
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
                  <Icon className={`size-[15px] ${active ? "text-[var(--color-accent)]" : "text-[var(--color-ink-muted)]"}`} />
                  <span>{item.label}</span>
                </span>
              </Link>
            );
          })}
        </nav>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between px-2">
            <span className="text-[11.5px] font-medium text-[var(--color-ink-muted)]">RSS 订阅源</span>
            <button
              type="button"
              onClick={() => {
                onNavigate?.();
                onOpenRssDrawer?.();
              }}
              aria-label="管理订阅源"
              className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)]"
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
                  className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-[9px] px-2 text-left text-[12.5px] text-[var(--color-ink-secondary)] hover:bg-white/55 hover:text-[var(--color-ink)]"
                >
                  <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-[6px] bg-[var(--color-inset)] text-[10px] font-semibold text-[var(--color-ink)]">
                    {(sub.label || "R").slice(0, 1).toUpperCase()}
                  </span>
                  <span className="truncate">{sub.label}</span>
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
              className="w-full cursor-pointer rounded-[10px] bg-white/55 px-3 py-2 text-left text-[12px] text-[var(--color-ink-muted)] hover:bg-white hover:text-[var(--color-ink)]"
            >
              {isAuthenticated ? "添加个人 RSS 源或导入 OPML" : "登录后可订阅个人 RSS 源"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
