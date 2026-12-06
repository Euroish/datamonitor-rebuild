import {
  Activity,
  BookOpen,
  Compass,
  Flame,
  HelpCircle,
  LogIn,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  User,
} from "lucide-react";
import * as m from "motion/react-m";
import { Component, Suspense, lazy, useEffect, useState, type ErrorInfo, type ReactNode } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router";
import { toast } from "sonner";
import { AuthDialog } from "@/features/auth/AuthDialog";
import type { MonitorWizardTab } from "@/features/monitors/MonitorWizardDrawer";
import { Button } from "@/ui/Button";
import { CommandPalette } from "@/ui/CommandPalette";
import { Drawer } from "@/ui/Drawer";
import { FloatingGuide } from "@/ui/FloatingGuide";
import { SPRING_SNAPPY } from "@/ui/MotionShell";
import { PopoverMenu } from "@/ui/PopoverMenu";
import { StateNotice } from "@/ui/StateNotice";
import { AppContextSidebar, type WorkspaceMode } from "./AppContextSidebar";
import { useAuthSession } from "./AuthSessionProvider";

const LazyRssSubscriptionsDrawer = lazy(
  () => import("@/features/subscriptions/RssSubscriptionsDrawer"),
);
const LazyMonitorWizardDrawer = lazy(
  () => import("@/features/monitors/MonitorWizardDrawer"),
);

const GUIDE_DISMISSED_KEY = "siftline-guide-dismissed:v2";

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
            title="页面渲染异常"
            description={this.state.message}
            action={
              <Button variant="primary" size="sm" onClick={() => window.location.reload()}>
                刷新页面
              </Button>
            }
          />
        </div>
      );
    }
    return this.props.children;
  }
}

function SiftlineMark() {
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-7 items-center justify-center rounded-[9px] bg-[var(--color-primary)] text-[var(--color-primary-foreground)] shadow-[var(--shadow-xs)]"
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
        <path
          d="M2.5 4.25H13.5M4.5 8H11.5M6.75 11.75H9.25"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}

function useWorkspaceMode(): WorkspaceMode {
  const { pathname } = useLocation();
  if (pathname.startsWith("/explore")) return "explore";
  if (pathname.startsWith("/topics")) return "topics";
  if (pathname.startsWith("/monitors")) return "monitors";
  return "reading";
}

function WorkspaceDock({
  sidebarCollapsed,
  guideOpen,
  onToggleSidebar,
  onOpenCommand,
  onToggleGuide,
}: {
  sidebarCollapsed: boolean;
  guideOpen: boolean;
  onToggleSidebar: () => void;
  onOpenCommand: () => void;
  onToggleGuide: () => void;
}) {
  const mode = useWorkspaceMode();
  const { session, user, status, errorMessage, isAuthenticated, openAuthPrompt, signOut } = useAuthSession();

  const handleSignOut = async () => {
    try {
      await signOut();
      toast.success("已退出登录");
    } catch {
      toast.error("退出失败，请重试");
    }
  };

  const navItems: Array<{
    key: WorkspaceMode;
    to: string;
    label: string;
    icon: typeof BookOpen;
    dot?: boolean;
  }> = [
    { key: "reading", to: "/", label: "阅读", icon: BookOpen },
    { key: "explore", to: "/explore", label: "探索", icon: Compass, dot: true },
    { key: "topics", to: "/topics", label: "话题", icon: Flame },
    { key: "monitors", to: "/monitors", label: "监测", icon: Activity },
  ];

  return (
    <aside
      aria-label="主功能切换"
      data-slot="workspace-dock"
      className="hidden h-full w-[64px] shrink-0 flex-col items-center justify-between bg-[var(--color-shell)] py-3 select-none lg:flex"
    >
      <div className="flex flex-col items-center gap-3.5">
        <Link
          to="/"
          aria-label="SIFTLINE 首页"
          className="tactile-press flex size-10 items-center justify-center rounded-[12px] transition-opacity hover:opacity-90"
        >
          <SiftlineMark />
        </Link>

        <nav className="flex flex-col items-center gap-1.5">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = mode === item.key;
            return (
              <NavLink
                key={item.key}
                to={item.to}
                end={item.key === "reading"}
                aria-label={item.label}
                className={`relative flex w-12 flex-col items-center gap-1 rounded-[12px] py-2 transition-colors ${
                  active
                    ? "text-[var(--color-ink)]"
                    : "text-[var(--color-ink-muted)] hover:bg-black/[0.035] hover:text-[var(--color-ink)]"
                }`}
              >
                {active ? (
                  <m.span
                    layoutId="dock-active-pill"
                    transition={SPRING_SNAPPY}
                    aria-hidden="true"
                    className="absolute inset-0 rounded-[12px] bg-[var(--color-surface)] shadow-[var(--shadow-tile)]"
                  />
                ) : null}
                <Icon className="relative z-10 size-[17px]" strokeWidth={active ? 2 : 1.75} />
                <span className="relative z-10 text-[10.5px] font-medium leading-none">
                  {item.label}
                </span>
                {item.dot ? (
                  <span
                    aria-hidden="true"
                    className="absolute top-2 right-2.5 z-10 size-1.5 rounded-full bg-[var(--color-accent)]"
                  />
                ) : null}
              </NavLink>
            );
          })}
        </nav>
      </div>

      <div className="flex flex-col items-center gap-1.5">
        <button
          type="button"
          onClick={onOpenCommand}
          title="搜索帖子或跳转 (⌘K)"
          aria-label="全局搜索"
          className="tactile-press flex size-9 cursor-pointer items-center justify-center rounded-[10px] text-[var(--color-ink-muted)] transition-colors hover:bg-black/[0.045] hover:text-[var(--color-ink)]"
        >
          <Search className="size-[16px]" />
        </button>

        {mode === "reading" || mode === "monitors" ? (
          <button
            type="button"
            onClick={onToggleSidebar}
            title={sidebarCollapsed ? "展开侧栏 ([)" : "收起侧栏 ([)"}
            aria-label={sidebarCollapsed ? "展开侧栏" : "收起侧栏"}
            className="tactile-press flex size-9 cursor-pointer items-center justify-center rounded-[10px] text-[var(--color-ink-muted)] transition-colors hover:bg-black/[0.045] hover:text-[var(--color-ink)]"
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="size-[16px]" />
            ) : (
              <PanelLeftClose className="size-[16px]" />
            )}
          </button>
        ) : null}

        <button
          type="button"
          onClick={onToggleGuide}
          title="查看当前页快速指引"
          aria-label="使用指引"
          className={`tactile-press flex size-9 cursor-pointer items-center justify-center rounded-[10px] transition-colors ${
            guideOpen
              ? "bg-[var(--color-surface)] text-[var(--color-accent)] shadow-[var(--shadow-tile)]"
              : "text-[var(--color-ink-muted)] hover:bg-black/[0.045] hover:text-[var(--color-ink)]"
          }`}
        >
          <HelpCircle className="size-[16px]" />
        </button>

        <PopoverMenu
          align="start"
          side="right"
          trigger={
            <button
              type="button"
              aria-label="账号菜单"
              title={user ? user.email : session?.publicRegistration && session.turnstileSiteKey ? "登录 / 邮箱注册" : "登录（注册暂未开放）"}
              className="tactile-press flex size-9 cursor-pointer items-center justify-center rounded-full bg-[var(--color-surface)] text-[var(--color-ink)] shadow-[var(--shadow-tile)] transition-colors hover:bg-white"
            >
              {isAuthenticated ? (
                <User className="size-[15px]" />
              ) : (
                <LogIn className="size-[15px] text-[var(--color-accent)]" />
              )}
            </button>
          }
        >
          <div className="w-56 space-y-2 p-2">
            {isAuthenticated && user ? (
              <>
                <div className="px-2 py-1">
                  <div className="truncate text-[13px] font-semibold text-[var(--color-ink)]">
                    {user.email}
                  </div>
                  <div className="text-[11.5px] text-[var(--color-ink-muted)]">
                    角色：{user.role === "admin" ? "管理员" : "普通用户"}
                  </div>
                </div>
                <Button variant="ghost" size="sm" className="w-full justify-start" onClick={() => void handleSignOut()}>
                  退出登录
                </Button>
              </>
            ) : (
              <>
                <div className="px-2 py-1 text-[12px] text-[var(--color-ink-secondary)]">
                  {status === "error"
                    ? (errorMessage ?? "会话检查失败，仍可浏览公开阅读")
                    : "匿名浏览模式 · 登录后开启探索、监测与收藏"}
                </div>
                <Button
                  variant="primary"
                  size="sm"
                  className="w-full"
                  onClick={() => openAuthPrompt("登录后可发起深度探索、订阅 RSS 与管理监测")}
                >
                  {session?.publicRegistration && session.turnstileSiteKey ? "登录 / 邮箱注册" : "登录（注册暂未开放）"}
                </Button>
              </>
            )}
          </div>
        </PopoverMenu>
      </div>
    </aside>
  );
}

/**
 * Unified SIFTLINE Editorial App Shell:
 * - 4 clear modes: 阅读 (/) · 探索 (/explore) · 话题 (/topics) · 监测 (/monitors)
 * - Global CmdK search, On-Demand AuthDialog, Floating Contextual Guide, Lazy Drawers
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
  const [guideOpen, setGuideOpen] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return window.localStorage.getItem(GUIDE_DISMISSED_KEY) !== "1";
    } catch {
      return false;
    }
  });

  const handleGuideChange = (next: boolean) => {
    setGuideOpen(next);
    if (!next && typeof window !== "undefined") {
      try {
        window.localStorage.setItem(GUIDE_DISMISSED_KEY, "1");
      } catch {}
    }
  };

  const openMonitorWizard = (tab: MonitorWizardTab = "monitor") =>
    setMonitorWizard({ open: true, tab });

  const mode = useWorkspaceMode();
  const showContextNav = (mode === "reading" || mode === "monitors") && !sidebarCollapsed;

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
            aria-label="打开导航"
            onClick={() => setMobileNavOpen(true)}
            icon={<Menu className="size-4" />}
          />
          <Link
            to="/"
            className="flex items-center gap-1.5 text-[14px] font-semibold tracking-[-0.02em] text-[var(--color-ink)]"
          >
            <SiftlineMark />
            <span className="hidden xs:inline">SIFTLINE</span>
          </Link>
        </div>

        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="搜索"
            onClick={() => setCommandOpen(true)}
            icon={<Search className="size-4" />}
          />
          <nav
            aria-label="移动端模式切换"
            className="flex items-center gap-0.5 rounded-full bg-white/75 p-0.5 shadow-[var(--shadow-xs)]"
          >
            {[
              { key: "reading", to: "/", label: "阅读" },
              { key: "explore", to: "/explore", label: "探索" },
              { key: "topics", to: "/topics", label: "话题" },
              { key: "monitors", to: "/monitors", label: "监测" },
            ].map((tab) => (
              <Link
                key={tab.key}
                to={tab.to}
                className={`rounded-full px-2 py-1 text-[11.5px] font-medium transition-colors ${
                  mode === tab.key
                    ? "bg-[var(--color-surface)] text-[var(--color-ink)] shadow-[var(--shadow-xs)]"
                    : "text-[var(--color-ink-secondary)]"
                }`}
              >
                {tab.label}
              </Link>
            ))}
          </nav>
        </div>
      </header>

      <WorkspaceDock
        sidebarCollapsed={sidebarCollapsed}
        guideOpen={guideOpen}
        onToggleSidebar={() => setSidebarCollapsed((prev) => !prev)}
        onOpenCommand={() => setCommandOpen(true)}
        onToggleGuide={() => handleGuideChange(!guideOpen)}
      />

      {showContextNav ? (
        <aside className="hidden h-full w-[224px] shrink-0 lg:block">
          <AppContextSidebar
            mode={mode}
            onOpenRssDrawer={() => setRssDrawerOpen(true)}
            onOpenMonitorWizard={openMonitorWizard}
          />
        </aside>
      ) : null}

      <main className="min-h-0 min-w-0 flex-1 overflow-hidden lg:py-2 lg:pr-2">
        <div className="h-full w-full overflow-hidden bg-[var(--color-canvas)] lg:rounded-[var(--radius-frame)] lg:shadow-[var(--shadow-sheet)]">
          <AppErrorBoundary>
            <Outlet />
          </AppErrorBoundary>
        </div>
      </main>

      <Drawer
        open={mobileNavOpen}
        onOpenChange={setMobileNavOpen}
        title="导航菜单"
      >
        <AppContextSidebar
          mode={mode}
          showModeTabs
          onNavigate={() => setMobileNavOpen(false)}
          onOpenRssDrawer={() => setRssDrawerOpen(true)}
          onOpenMonitorWizard={openMonitorWizard}
        />
      </Drawer>

      <CommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        onOpenRssDrawer={() => setRssDrawerOpen(true)}
        onOpenMonitorWizard={openMonitorWizard}
        onToggleSidebar={() => setSidebarCollapsed((prev) => !prev)}
        onOpenGuide={() => handleGuideChange(true)}
      />

      <FloatingGuide
        open={guideOpen}
        onOpenChange={handleGuideChange}
        onOpenCommand={() => setCommandOpen(true)}
        onOpenRss={() => setRssDrawerOpen(true)}
        onOpenMonitorWizard={() => openMonitorWizard("monitor")}
      />

      <AuthDialog />

      <Suspense fallback={null}>
        {rssDrawerOpen ? (
          <LazyRssSubscriptionsDrawer open={rssDrawerOpen} onOpenChange={setRssDrawerOpen} />
        ) : null}
      </Suspense>

      <Suspense fallback={null}>
        {monitorWizard.open ? (
          <LazyMonitorWizardDrawer
            open={monitorWizard.open}
            initialTab={monitorWizard.tab}
            onOpenChange={(open) => setMonitorWizard((prev) => ({ ...prev, open }))}
          />
        ) : null}
      </Suspense>
    </div>
  );
}
