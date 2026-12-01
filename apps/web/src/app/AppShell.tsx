import {
  Activity,
  ArrowLeft,
  Bookmark,
  BookOpen,
  Flame,
  Inbox,
  LogIn,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Rss,
  Search,
  Sparkles,
  User,
} from "lucide-react";
import * as m from "motion/react-m";
import { Component, Suspense, lazy, useEffect, useState, type ErrorInfo, type ReactNode } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router";
import { toast } from "sonner";
import { useAuthSession } from "./AuthSessionProvider";
import { AuthDialog } from "@/features/auth/AuthDialog";
import { Button } from "@/ui/Button";
import { CommandPalette } from "@/ui/CommandPalette";
import { Drawer } from "@/ui/Drawer";
import { SPRING_SNAPPY } from "@/ui/MotionShell";
import { PopoverMenu } from "@/ui/PopoverMenu";
import { StateNotice } from "@/ui/StateNotice";
import type { MonitorWizardTab } from "@/features/monitors/MonitorWizardDrawer";

const LazyRssSubscriptionsDrawer = lazy(
  () => import("@/features/subscriptions/RssSubscriptionsDrawer"),
);
const LazyMonitorWizardDrawer = lazy(
  () => import("@/features/monitors/MonitorWizardDrawer"),
);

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

const READING_VIEWS = [
  { key: "foryou", label: "全部推荐", to: "/", icon: Sparkles, count: 24 },
  { key: "following", label: "关注动态", to: "/?mode=following", icon: Inbox, count: 8 },
  { key: "hot", label: "全网热门", to: "/?mode=hot", icon: Flame, count: null },
  { key: "saved", label: "稍后读", to: "/?mode=saved", icon: Bookmark, count: 12 },
] as const;

const MONITOR_ITEMS = [
  { id: "latency", label: "端到端低延迟架构", active: true, volume: "1.4k", delta: "+42.8%" },
  { id: "llama", label: "LocalLLaMA 长上下文", active: true, volume: "862", delta: "+18.4%" },
  { id: "viz", label: "前端可视化与联动", active: false, volume: "已暂停", delta: null },
] as const;

const SOURCE_ITEMS = [
  { label: "Engineering Weekly", mono: "EW", tone: "bg-[#2557D6]/[0.1] text-[#2557D6]", count: 6 },
  { label: "r/LocalLLaMA", mono: "r/", tone: "bg-[#C85A32]/[0.11] text-[#B84A24]", count: 11 },
  { label: "X · @infra_notes", mono: "X", tone: "bg-[#1C1917]/[0.08] text-[#2E2A27]", count: 5 },
  { label: "Hacker News", mono: "HN", tone: "bg-[#B45309]/[0.11] text-[#9A4206]", count: 2 },
] as const;

function SiftlineMark() {
  return (
    <span className="relative inline-flex size-8 items-center justify-center rounded-[10px] bg-[var(--color-primary)] text-[var(--color-primary-foreground)] shadow-[var(--shadow-xs)]">
      <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <path
          d="M3.25 6.25C5.5 4.2 8.2 4.2 10.45 6.25C12.2 7.85 13.8 7.85 14.75 7.1"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
        />
        <path
          d="M3.25 11.75C5.5 9.7 8.2 9.7 10.45 11.75C12.2 13.35 13.8 13.35 14.75 12.6"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
          opacity="0.7"
        />
        <circle cx="14.2" cy="5.1" r="1.75" fill="#E06D44" />
      </svg>
    </span>
  );
}

function WorkspaceModeRail({
  sidebarCollapsed,
  onToggleSidebar,
  onOpenCommand,
}: {
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onOpenCommand: () => void;
}) {
  const { user, isAuthenticated, status, errorMessage, openAuthPrompt, signOut } = useAuthSession();
  const location = useLocation();
  const isMonitors = location.pathname.startsWith("/monitors");

  const railItems = [
    { id: "reading", label: "阅读", to: "/", active: !isMonitors, icon: BookOpen },
    { id: "monitors", label: "监测", to: "/monitors", active: isMonitors, icon: Activity },
  ] as const;

  const handleSignOut = async () => {
    const { remoteConfirmed } = await signOut();
    if (remoteConfirmed) {
      toast.success("已安全退出并清空本地私有缓存");
    } else {
      toast.warning("已清空本地私有内容，但服务端登出未确认，请稍后重试");
    }
  };

  return (
    <aside
      aria-label="主工作区切换"
      data-slot="editorial-mode-rail"
      className="hidden h-full w-[62px] shrink-0 flex-col items-center justify-between bg-[var(--color-shell)] py-3.5 select-none lg:flex"
    >
      <div className="flex flex-col items-center gap-4">
        <Link
          to="/"
          aria-label="SIFTLINE 首页"
          className="tactile-press inline-flex items-center justify-center rounded-[10px]"
        >
          <SiftlineMark />
        </Link>

        {/* Streamlined 2-mode primary switcher with spring layoutId pill */}
        <nav aria-label="核心模式" className="flex flex-col items-center gap-1.5">
          {railItems.map((item) => {
            const Icon = item.icon;
            return (
              <Link
                key={item.id}
                to={item.to}
                aria-current={item.active ? "page" : undefined}
                className={`tactile-press relative flex h-[48px] w-[48px] flex-col items-center justify-center gap-1 rounded-[12px] transition-colors ${
                  item.active
                    ? "text-[var(--color-ink)]"
                    : "text-[var(--color-ink-muted)] hover:bg-white/50 hover:text-[var(--color-ink)]"
                }`}
              >
                {item.active ? (
                  <m.span
                    layoutId="rail-active-bg"
                    transition={SPRING_SNAPPY}
                    aria-hidden="true"
                    className="absolute inset-0 rounded-[12px] bg-[var(--color-surface)] shadow-[var(--shadow-tile)]"
                  />
                ) : null}
                {item.active ? (
                  <span
                    aria-hidden="true"
                    className="absolute top-1.5 right-1.5 z-10 size-1.5 rounded-full bg-[var(--color-accent)]"
                  />
                ) : null}
                <Icon className="relative z-10 size-[17px]" strokeWidth={item.active ? 2 : 1.75} />
                <span className="relative z-10 text-[10px] font-medium leading-none">
                  {item.label}
                </span>
              </Link>
            );
          })}
        </nav>
      </div>

      {/* Bottom utilities: CmdK Search, Focus Collapse, Session Popover */}
      <div className="flex flex-col items-center gap-1.5">
        <button
          type="button"
          onClick={onOpenCommand}
          aria-label="全局检索与命令面板 (⌘K)"
          title="全局检索与命令面板 (⌘K)"
          className="tactile-press inline-flex size-9 cursor-pointer items-center justify-center rounded-full text-[var(--color-ink-muted)] transition-colors hover:bg-white/70 hover:text-[var(--color-ink)]"
        >
          <Search className="size-4" />
        </button>

        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label={sidebarCollapsed ? "展开上下文导航 ([)" : "折叠上下文导航 ([)"}
          title={sidebarCollapsed ? "展开导航 ([)" : "折叠导航 ([)"}
          className="tactile-press inline-flex size-9 cursor-pointer items-center justify-center rounded-full text-[var(--color-ink-muted)] transition-colors hover:bg-white/70 hover:text-[var(--color-ink)]"
        >
          {sidebarCollapsed ? (
            <PanelLeftOpen className="size-4" />
          ) : (
            <PanelLeftClose className="size-4" />
          )}
        </button>

        <PopoverMenu
          align="start"
          trigger={
            <button
              type="button"
              aria-label="会话与账号"
              title={user ? user.email : "公开浏览会话"}
              className="tactile-press relative inline-flex size-9 cursor-pointer items-center justify-center rounded-full bg-[var(--color-surface)] text-[var(--color-ink-secondary)] shadow-[var(--shadow-tile)] transition-colors hover:text-[var(--color-ink)]"
            >
              {isAuthenticated && user ? (
                <span className="text-[12px] font-semibold text-[var(--color-ink)]">
                  {user.email.slice(0, 1).toUpperCase()}
                </span>
              ) : (
                <User className="size-4" />
              )}
              {status === "error" ? (
                <span
                  aria-hidden="true"
                  className="absolute right-0.5 bottom-0.5 size-2 rounded-full bg-[var(--color-caution)] ring-2 ring-[var(--color-surface)]"
                />
              ) : null}
            </button>
          }
        >
          <div className="space-y-3">
            <p className="font-semibold text-[var(--color-ink)]">
              {isAuthenticated
                ? user?.email
                : status === "error"
                  ? "会话状态暂时不可用"
                  : "公开浏览模式"}
            </p>
            <p className="text-[12.5px] leading-relaxed text-[var(--color-ink-secondary)]">
              {isAuthenticated
                ? "阅读、收藏、自定义 RSS 与监测分析共享同一会话。"
                : status === "error"
                  ? errorMessage ?? "无法连接会话服务，请确认后端 API 可达。"
                  : "无需登录即可直接阅读公开流；收藏、订阅自定义 RSS 或新建监测时按需登录。"}
            </p>
            {isAuthenticated ? (
              <Button
                size="sm"
                variant="secondary"
                className="w-full"
                onClick={() => void handleSignOut()}
              >
                退出当前会话
              </Button>
            ) : (
              <Button
                size="sm"
                variant="primary"
                className="w-full"
                icon={<LogIn className="size-3.5" />}
                onClick={() => openAuthPrompt()}
              >
                登录账号
              </Button>
            )}
          </div>
        </PopoverMenu>
      </div>
    </aside>
  );
}

function ContextNavigator({
  onNavigate,
  onOpenRssDrawer,
  onOpenMonitorWizard,
  showModeTabs = false,
}: {
  onNavigate?: () => void;
  onOpenRssDrawer?: () => void;
  onOpenMonitorWizard?: (tab?: MonitorWizardTab) => void;
  showModeTabs?: boolean;
}) {
  const location = useLocation();
  const searchParams = new URLSearchParams(location.search);
  const currentMode = searchParams.get("mode") ?? "foryou";
  const currentMonitor = searchParams.get("m") ?? "latency";
  const isMonitors = location.pathname.startsWith("/monitors");

  return (
    <div className="flex h-full flex-col bg-[var(--color-shell)] text-[var(--color-ink)] select-none">
      <div className="flex h-13 shrink-0 items-center justify-between px-3.5">
        <div className="flex items-baseline gap-2">
          <span className="text-[14.5px] font-semibold tracking-[-0.024em] text-[var(--color-ink)]">
            {isMonitors ? "监测工作台" : "SIFTLINE"}
          </span>
          {!isMonitors ? (
            <span className="text-[11.5px] text-[var(--color-ink-muted)]">阅读台</span>
          ) : null}
        </div>

        {isMonitors ? (
          <button
            type="button"
            onClick={() => {
              onNavigate?.();
              onOpenMonitorWizard?.("monitor");
            }}
            aria-label="新建监测"
            className="tactile-press inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-full bg-[var(--color-surface)] px-2.5 text-[11.5px] font-medium text-[var(--color-ink)] shadow-[var(--shadow-tile)] hover:bg-white"
          >
            <Plus className="size-3" />
            <span>新建</span>
          </button>
        ) : null}
      </div>

      {showModeTabs ? (
        <div className="flex gap-1.5 px-3 pb-3">
          <Link
            to="/"
            onClick={onNavigate}
            className={`flex-1 rounded-[9px] py-1.5 text-center text-[12.5px] font-medium transition-colors ${
              !isMonitors
                ? "bg-[var(--color-surface)] text-[var(--color-ink)] shadow-[var(--shadow-tile)]"
                : "text-[var(--color-ink-secondary)] hover:bg-white/50"
            }`}
          >
            阅读台
          </Link>
          <Link
            to="/monitors"
            onClick={onNavigate}
            className={`flex-1 rounded-[9px] py-1.5 text-center text-[12.5px] font-medium transition-colors ${
              isMonitors
                ? "bg-[var(--color-surface)] text-[var(--color-ink)] shadow-[var(--shadow-tile)]"
                : "text-[var(--color-ink-secondary)] hover:bg-white/50"
            }`}
          >
            监测分析
          </Link>
        </div>
      ) : null}

      <div className="flex-1 space-y-6 overflow-y-auto px-2.5 pb-4">
        {isMonitors ? (
          <nav aria-label="监测导航" className="space-y-1.5">
            {MONITOR_ITEMS.map((mon) => {
              const active = currentMonitor === mon.id;
              return (
                <NavLink
                  key={mon.id}
                  to={mon.id === "latency" ? "/monitors" : `/monitors?m=${mon.id}`}
                  onClick={onNavigate}
                  className={`block rounded-[11px] px-3 py-2.5 transition-all ${
                    active
                      ? "bg-[var(--color-surface)] text-[var(--color-ink)] shadow-[var(--shadow-tile)]"
                      : "text-[var(--color-ink-secondary)] hover:bg-white/55 hover:text-[var(--color-ink)]"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={`size-1.5 shrink-0 rounded-full ${
                        mon.active ? "bg-[var(--color-positive)]" : "bg-[var(--color-ink-subtle)]"
                      }`}
                    />
                    <span className="truncate text-[13px] font-medium">{mon.label}</span>
                  </div>
                  <div className="mt-1 flex items-center justify-between pl-3.5 text-[11.5px] tabular-nums">
                    <span className="text-[var(--color-ink-muted)]">{mon.volume}</span>
                    {mon.delta ? (
                      <span className="font-medium text-[var(--color-positive)]">{mon.delta}</span>
                    ) : null}
                  </div>
                </NavLink>
              );
            })}
          </nav>
        ) : (
          <>
            <nav aria-label="阅读导航" className="space-y-0.5">
              {READING_VIEWS.map((item) => {
                const active = !isMonitors && currentMode === item.key;
                const Icon = item.icon;
                return (
                  <Link
                    key={item.key}
                    to={item.to}
                    onClick={onNavigate}
                    aria-current={active ? "page" : undefined}
                    className={`flex h-8.5 items-center justify-between rounded-[10px] px-2.5 text-[13px] font-medium transition-all ${
                      active
                        ? "bg-[var(--color-surface)] text-[var(--color-ink)] shadow-[var(--shadow-tile)]"
                        : "text-[var(--color-ink-secondary)] hover:bg-white/55 hover:text-[var(--color-ink)]"
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon
                        className={`size-4 ${active ? "text-[var(--color-accent)]" : "opacity-70"}`}
                      />
                      <span>{item.label}</span>
                    </span>
                    {item.count !== null ? (
                      <span
                        className={`text-[11.5px] tabular-nums ${
                          active
                            ? "font-medium text-[var(--color-ink)]"
                            : "font-normal text-[var(--color-ink-muted)]"
                        }`}
                      >
                        {item.count}
                      </span>
                    ) : null}
                  </Link>
                );
              })}
            </nav>

            <div className="space-y-1">
              <div className="flex items-center justify-between px-2.5 pb-1">
                <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--color-ink-muted)]">
                  <Rss className="size-3 opacity-75" />
                  <span>订阅源</span>
                </span>
                <button
                  type="button"
                  aria-label="添加自定义 RSS 订阅源"
                  onClick={() => {
                    onNavigate?.();
                    onOpenRssDrawer?.();
                  }}
                  className="tactile-press inline-flex h-5.5 cursor-pointer items-center gap-0.5 rounded-full px-1.5 text-[11px] font-medium text-[var(--color-ink-muted)] transition-colors hover:bg-white/75 hover:text-[var(--color-ink)]"
                >
                  <Plus className="size-3" />
                  <span>订阅</span>
                </button>
              </div>

              {SOURCE_ITEMS.map((src) => (
                <Link
                  key={src.label}
                  to="/"
                  onClick={onNavigate}
                  className="flex h-8 items-center justify-between rounded-[9px] px-2.5 text-[12.5px] text-[var(--color-ink-secondary)] transition-colors hover:bg-white/55 hover:text-[var(--color-ink)]"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      className={`inline-flex size-5 shrink-0 items-center justify-center rounded-[6px] text-[9.5px] font-semibold ${src.tone}`}
                    >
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
          </>
        )}
      </div>

      <div className="px-3.5 py-3">
        {isMonitors ? (
          <Link
            to="/"
            onClick={onNavigate}
            className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--color-ink-muted)] transition-colors hover:text-[var(--color-ink)]"
          >
            <ArrowLeft className="size-3.5" />
            <span>返回今日阅读</span>
          </Link>
        ) : (
          <p className="text-[11px] text-[var(--color-ink-subtle)] tabular-nums">
            ⌘K 检索 · J/K 切换 · [ 专注
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * Unified Folo × Readwise × Craft Editorial App Shell:
 * - Streamlined 2-mode 62px Visual Workspace Dock + collapsible 204px Context Navigator
 * - Global CmdK Command Palette, On-Demand AuthDialog, Floating Warm Paper Sheet
 */
export function AppShell() {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [rssDrawerOpen, setRssDrawerOpen] = useState(false);
  const [monitorWizard, setMonitorWizard] = useState<{ open: boolean; tab: MonitorWizardTab }>({
    open: false,
    tab: "monitor",
  });
  const openMonitorWizard = (tab: MonitorWizardTab = "monitor") =>
    setMonitorWizard({ open: true, tab });
  const location = useLocation();
  const isMonitors = location.pathname.startsWith("/monitors");

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen((prev) => !prev);
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === "[" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        setSidebarCollapsed((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div
      data-slot="app-shell"
      className="flex h-dvh w-full flex-col overflow-hidden bg-[var(--color-shell)] lg:flex-row"
    >
      {/* Mobile compact header */}
      <header className="flex h-12 shrink-0 items-center justify-between bg-[var(--color-shell)] px-3 lg:hidden">
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="打开导航栏"
            onClick={() => setMobileNavOpen(true)}
            icon={<Menu className="size-4" />}
          />
          <Link
            to="/"
            className="flex items-center gap-1.5 text-[14px] font-semibold tracking-[-0.02em] text-[var(--color-ink)]"
          >
            <SiftlineMark />
            <span>SIFTLINE</span>
          </Link>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="全局检索"
            onClick={() => setCommandOpen(true)}
            icon={<Search className="size-4" />}
          />
          <nav
            aria-label="移动端模式切换"
            className="flex items-center gap-1 rounded-full bg-white/70 p-0.5 shadow-[var(--shadow-xs)]"
          >
            <Link
              to="/"
              className={`rounded-full px-3 py-1 text-[12px] font-medium transition-colors ${
                !isMonitors
                  ? "bg-[var(--color-surface)] text-[var(--color-ink)] shadow-[var(--shadow-xs)]"
                  : "text-[var(--color-ink-secondary)]"
              }`}
            >
              阅读
            </Link>
            <Link
              to="/monitors"
              className={`rounded-full px-3 py-1 text-[12px] font-medium transition-colors ${
                isMonitors
                  ? "bg-[var(--color-surface)] text-[var(--color-ink)] shadow-[var(--shadow-xs)]"
                  : "text-[var(--color-ink-secondary)]"
              }`}
            >
              监测
            </Link>
          </nav>
        </div>
      </header>

      <WorkspaceModeRail
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={() => setSidebarCollapsed((prev) => !prev)}
        onOpenCommand={() => setCommandOpen(true)}
      />

      {!sidebarCollapsed ? (
        <aside
          aria-label="侧边导航"
          className="hidden h-full w-[204px] shrink-0 border-l border-[var(--color-border-subtle)] lg:block"
        >
          <ContextNavigator
            onOpenRssDrawer={() => setRssDrawerOpen(true)}
            onOpenMonitorWizard={openMonitorWizard}
          />
        </aside>
      ) : null}

      <Drawer
        open={mobileNavOpen}
        onOpenChange={setMobileNavOpen}
        title="SIFTLINE"
        description="阅读、自定义订阅与公开监测分析"
      >
        <div className="-mx-6 -my-5">
          <ContextNavigator
            showModeTabs
            onNavigate={() => setMobileNavOpen(false)}
            onOpenRssDrawer={() => setRssDrawerOpen(true)}
            onOpenMonitorWizard={openMonitorWizard}
          />
        </div>
      </Drawer>

      <main className="flex min-h-0 min-w-0 flex-1 flex-col lg:py-2 lg:pr-2 lg:pl-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--color-paper)] lg:rounded-[var(--radius-sheet)] lg:shadow-[var(--shadow-sheet)] lg:ring-1 lg:ring-[var(--color-border)]">
          <AppErrorBoundary>
            <Outlet />
          </AppErrorBoundary>
        </div>
      </main>

      <CommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        onToggleSidebar={() => setSidebarCollapsed((prev) => !prev)}
        onOpenRssDrawer={() => setRssDrawerOpen(true)}
        onOpenMonitorWizard={() => openMonitorWizard("monitor")}
      />
      {rssDrawerOpen ? (
        <Suspense fallback={null}>
          <LazyRssSubscriptionsDrawer open={rssDrawerOpen} onOpenChange={setRssDrawerOpen} />
        </Suspense>
      ) : null}
      {monitorWizard.open ? (
        <Suspense fallback={null}>
          <LazyMonitorWizardDrawer
            open={monitorWizard.open}
            initialTab={monitorWizard.tab}
            onOpenChange={(nextOpen) => setMonitorWizard((prev) => ({ ...prev, open: nextOpen }))}
          />
        </Suspense>
      ) : null}
      <AuthDialog />
    </div>
  );
}
