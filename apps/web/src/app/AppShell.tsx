import {
  Bookmark,
  Flame,
  Inbox,
  Menu,
  Plus,
  Radar,
  Rss,
  Search,
  Sparkles,
  User,
} from "lucide-react";
import { Component, useState, type ErrorInfo, type ReactNode } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router";
import { useAuthSession } from "./AuthSessionProvider";
import { Button } from "@/ui/Button";
import { Drawer } from "@/ui/Drawer";
import { PopoverMenu } from "@/ui/PopoverMenu";
import { StateNotice } from "@/ui/StateNotice";

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, message: error.message || "页面渲染遇到意外错误" };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {}

  render() {
    if (this.state.hasError) {
      return (
        <div className="mx-auto max-w-lg px-5 py-12">
          <StateNotice
            kind="error"
            title="当前视图暂时无法显示"
            description={this.state.message}
            action={
              <Button
                size="sm"
                variant="primary"
                onClick={() => this.setState({ hasError: false, message: "" })}
              >
                重新加载视图
              </Button>
            }
          />
        </div>
      );
    }
    return this.props.children;
  }
}

const MONITOR_ITEMS = [
  { id: "latency", label: "端到端低延迟架构", active: true, count: "1.4k" },
  { id: "llama", label: "LocalLLaMA 长上下文", active: true, count: "862" },
  { id: "viz", label: "前端可视化与联动", active: false, count: "暂停" },
] as const;

const SOURCE_ITEMS = [
  { label: "Engineering Weekly", mono: "EW", count: 6 },
  { label: "r/LocalLLaMA", mono: "r/", count: 11 },
  { label: "X · @infra_notes", mono: "X", count: 5 },
  { label: "Hacker News", mono: "HN", count: 2 },
] as const;

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const { session, signOut } = useAuthSession();
  const location = useLocation();
  const searchParams = new URLSearchParams(location.search);
  const currentMode = searchParams.get("mode") ?? "foryou";
  const currentMonitor = searchParams.get("m") ?? "latency";

  const isReading = location.pathname === "/";
  const isMonitors = location.pathname.startsWith("/monitors");

  return (
    <div className="flex h-full flex-col bg-[var(--color-sidebar)] text-[var(--color-ink)] select-none">
      {/* Brand header */}
      <div className="flex h-12 shrink-0 items-center justify-between px-3.5">
        <Link
          to="/"
          onClick={onNavigate}
          className="flex items-center gap-2 text-[14px] font-semibold tracking-[-0.02em] text-[var(--color-ink)]"
        >
          <span className="inline-flex size-5.5 items-center justify-center rounded-[6px] bg-[var(--color-primary)] text-[11px] font-bold text-white shadow-[var(--shadow-xs)]">
            S
          </span>
          <span>SIFTLINE</span>
        </Link>

        <button
          type="button"
          aria-label="全局搜索"
          className="inline-flex h-6.5 items-center gap-1.5 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-[11.5px] text-[var(--color-ink-muted)] shadow-[var(--shadow-xs)] transition-colors hover:text-[var(--color-ink)]"
        >
          <Search className="size-3" />
          <kbd className="font-sans text-[10.5px]">⌘K</kbd>
        </button>
      </div>

      {/* Scrollable navigation groups */}
      <div className="flex-1 space-y-5 overflow-y-auto px-2.5 py-2">
        {/* Primary Reading Group */}
        <nav aria-label="阅读导航" className="space-y-0.5">
          <div className="px-2 pb-1 text-[11px] font-medium text-[var(--color-ink-muted)]">
            阅读
          </div>
          {[
            { to: "/", mode: "foryou", label: "全部推荐", icon: Sparkles, count: 24 },
            { to: "/?mode=following", mode: "following", label: "关注动态", icon: Inbox, count: 8 },
            { to: "/?mode=hot", mode: "hot", label: "全网热门", icon: Flame, count: null },
            { to: "/?mode=saved", mode: "saved", label: "已保存", icon: Bookmark, count: 12 },
          ].map((item) => {
            const active = isReading && currentMode === item.mode;
            const Icon = item.icon;
            return (
              <Link
                key={item.mode}
                to={item.to}
                onClick={onNavigate}
                className={`flex h-8 items-center justify-between rounded-[7px] px-2.5 text-[13px] font-medium transition-colors ${
                  active
                    ? "bg-black/[0.06] text-[var(--color-ink)]"
                    : "text-[var(--color-ink-secondary)] hover:bg-black/[0.035] hover:text-[var(--color-ink)]"
                }`}
              >
                <span className="flex items-center gap-2 truncate">
                  <Icon className={`size-3.5 shrink-0 ${active ? "text-[var(--color-ink)]" : "opacity-70"}`} />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.count !== null ? (
                  <span className="text-[11.5px] font-normal text-[var(--color-ink-muted)] tabular-nums">
                    {item.count}
                  </span>
                ) : null}
              </Link>
            );
          })}
        </nav>

        {/* Continuous Monitors Group */}
        <nav aria-label="监测导航" className="space-y-0.5">
          <div className="flex items-center justify-between px-2 pb-1">
            <span className="text-[11px] font-medium text-[var(--color-ink-muted)]">
              监测与分析
            </span>
            <Link
              to="/monitors"
              onClick={onNavigate}
              aria-label="新建监测"
              className="inline-flex size-5 items-center justify-center rounded-[5px] text-[var(--color-ink-muted)] hover:bg-black/[0.05] hover:text-[var(--color-ink)]"
            >
              <Plus className="size-3.5" />
            </Link>
          </div>
          {MONITOR_ITEMS.map((mon) => {
            const active = isMonitors && currentMonitor === mon.id;
            return (
              <NavLink
                key={mon.id}
                to={mon.id === "latency" ? "/monitors" : `/monitors?m=${mon.id}`}
                onClick={onNavigate}
                className={`flex h-8 items-center justify-between rounded-[7px] px-2.5 text-[13px] font-medium transition-colors ${
                  active
                    ? "bg-black/[0.06] text-[var(--color-ink)]"
                    : "text-[var(--color-ink-secondary)] hover:bg-black/[0.035] hover:text-[var(--color-ink)]"
                }`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className={`size-1.5 shrink-0 rounded-full ${
                      mon.active ? "bg-[var(--color-positive)]" : "bg-neutral-300"
                    }`}
                  />
                  <span className="truncate">{mon.label}</span>
                </span>
                <span className="ml-2 shrink-0 text-[11px] font-normal text-[var(--color-ink-muted)] tabular-nums">
                  {mon.count}
                </span>
              </NavLink>
            );
          })}
        </nav>

        {/* Subscribed Feeds / Sources */}
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5 px-2 pb-1 text-[11px] font-medium text-[var(--color-ink-muted)]">
            <Rss className="size-3 opacity-75" />
            <span>订阅源与社区</span>
          </div>
          {SOURCE_ITEMS.map((src) => (
            <Link
              key={src.label}
              to="/"
              onClick={onNavigate}
              className="flex h-7.5 items-center justify-between rounded-[7px] px-2.5 text-[12.5px] text-[var(--color-ink-secondary)] transition-colors hover:bg-black/[0.035] hover:text-[var(--color-ink)]"
            >
              <span className="flex min-w-0 items-center gap-2">
                <span className="inline-flex size-4.5 shrink-0 items-center justify-center rounded-[4px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[9.5px] font-semibold text-[var(--color-ink-secondary)]">
                  {src.mono}
                </span>
                <span className="truncate">{src.label}</span>
              </span>
              <span className="text-[11px] text-[var(--color-ink-muted)] tabular-nums">
                {src.count}
              </span>
            </Link>
          ))}
        </div>
      </div>

      {/* Bottom single-session footer */}
      <div className="border-t border-[var(--color-border)] p-2.5">
        <PopoverMenu
          align="start"
          trigger={
            <Button
              variant="ghost"
              size="sm"
              className="w-full justify-start px-2"
              icon={<User className="size-3.5" />}
            >
              <span className="truncate text-[12.5px]">
                {session?.authenticated && session.actor ? session.actor.email : "匿名浏览 · 公开只读"}
              </span>
            </Button>
          }
        >
          <div className="space-y-2.5">
            <p className="font-semibold text-[var(--color-ink)]">
              {session?.authenticated ? "当前会话已登录" : "公开只读会话"}
            </p>
            <p className="text-[12px] leading-relaxed text-[var(--color-ink-secondary)]">
              {session?.authenticated
                ? "阅读、监测与分析共享同一会话，退出将立即清空敏感缓存。"
                : "无需登录即可直接浏览公开内容流；收藏、新建监测或持久分析时按需登录。"}
            </p>
            {session?.authenticated ? (
              <Button size="sm" variant="outline" className="w-full" onClick={() => void signOut()}>
                退出当前会话
              </Button>
            ) : null}
          </div>
        </PopoverMenu>
      </div>
    </div>
  );
}

/**
 * Unified Folo + Dub desktop app shell:
 * - Slim 232px neutral rail on desktop (`lg+`) with fixed viewport framing (`h-dvh overflow-hidden`)
 * - Compact mobile header + Vaul navigation drawer on `< lg`
 */
export function AppShell() {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const location = useLocation();
  const isMonitors = location.pathname.startsWith("/monitors");

  return (
    <div
      data-slot="app-shell"
      className="flex h-dvh w-full flex-col overflow-hidden bg-[var(--color-canvas)] lg:flex-row"
    >
      {/* Mobile compact header */}
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--color-border)] bg-[var(--color-surface)] px-3 lg:hidden">
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="打开导航栏"
            onClick={() => setMobileNavOpen(true)}
            icon={<Menu className="size-4" />}
          />
          <span className="text-[14px] font-semibold tracking-[-0.02em] text-[var(--color-ink)]">
            SIFTLINE
          </span>
        </div>

        <div className="flex items-center gap-1">
          <Link
            to="/"
            className={`inline-flex h-7 items-center rounded-[6px] px-2.5 text-[12.5px] font-medium ${
              !isMonitors
                ? "bg-black/[0.06] text-[var(--color-ink)]"
                : "text-[var(--color-ink-secondary)]"
            }`}
          >
            阅读
          </Link>
          <Link
            to="/monitors"
            className={`inline-flex h-7 items-center gap-1 rounded-[6px] px-2.5 text-[12.5px] font-medium ${
              isMonitors
                ? "bg-black/[0.06] text-[var(--color-ink)]"
                : "text-[var(--color-ink-secondary)]"
            }`}
          >
            <Radar className="size-3.5" />
            监测
          </Link>
        </div>
      </header>

      {/* Desktop slim left rail */}
      <aside className="hidden w-[232px] shrink-0 border-r border-[var(--color-border)] lg:block">
        <SidebarContent />
      </aside>

      {/* Mobile navigation drawer */}
      <Drawer
        open={mobileNavOpen}
        onOpenChange={setMobileNavOpen}
        title="SIFTLINE 导航"
        description="阅读、监测与订阅源切换"
      >
        <div className="-mx-5 -my-4 h-[70dvh]">
          <SidebarContent onNavigate={() => setMobileNavOpen(false)} />
        </div>
      </Drawer>

      {/* Main workspace viewport */}
      <main className="min-w-0 flex-1 overflow-hidden">
        <AppErrorBoundary>
          <Outlet />
        </AppErrorBoundary>
      </main>
    </div>
  );
}
