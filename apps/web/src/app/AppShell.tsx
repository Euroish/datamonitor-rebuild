import {
  Activity,
  BookOpen,
  Compass,
  Database,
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

import { OpenfieldMark } from "@/ui/OpenfieldMark";
import { Button } from "@/ui/Button";
import { CommandPalette } from "@/ui/CommandPalette";
import { Drawer } from "@/ui/Drawer";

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

function useWorkspaceMode(): WorkspaceMode {
  const { pathname, search } = useLocation();
  if (pathname === "/explore" && new URLSearchParams(search).get("view") === "collect") return "collect";
  if (pathname.startsWith("/explore")) return "explore";
  if (pathname.startsWith("/topics")) return "topics";
  if (pathname.startsWith("/monitors")) return "monitors";
  return "reading";
}

function WorkspaceDock({
  sidebarCollapsed,

  onToggleSidebar,
  onOpenCommand,

}: {
  sidebarCollapsed: boolean;

  onToggleSidebar: () => void;
  onOpenCommand: () => void;

}) {
  const mode = useWorkspaceMode();
  const { user, openAuthPrompt, signOut } = useAuthSession();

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
    { key: "reading", to: "/read", label: "阅读", icon: BookOpen },
    { key: "collect", to: "/explore?view=collect", label: "采集", icon: Database },
    { key: "explore", to: "/explore", label: "探索", icon: Compass },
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
          reloadDocument to="/"
          aria-label="Openfield 首页"
          className="tactile-press flex size-10 items-center justify-center rounded-[12px] transition-opacity hover:opacity-90"
        >
          <OpenfieldMark />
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

        <a href="/guides/community-research" aria-label="阅读研究指南" className="p-2"><HelpCircle className="size-4" /></a>

        {!user ? <button type="button" aria-label="登录" title="登录 Openfield" onClick={()=>openAuthPrompt()} className="tactile-press rounded-full bg-[var(--color-paper)] p-2.5 text-[var(--color-accent)]"><LogIn size={16}/></button> : (
        <PopoverMenu
          align="start"
          side="right"
          trigger={
            <button
              type="button"
              aria-label="账号菜单"
              title="我的账户"
              className="tactile-press flex size-9 cursor-pointer items-center justify-center rounded-full bg-[var(--color-surface)] text-[var(--color-ink)] shadow-[var(--shadow-tile)] transition-colors hover:bg-white"
            >
              <User className="size-[15px]" />
            </button>
          }
        >
          <div className="w-56 space-y-2 p-2">
                <div className="px-2 py-1">
                  <div className="truncate text-[13px] font-semibold text-[var(--color-ink)]">
                    {user.email}
                  </div>
                  <Link className="block py-2 text-[13px] hover:underline" to="/account">{user.role === "viewer" ? "账户与额度" : "账户与运维"}</Link>
                  <Link className="text-[12px] text-[var(--color-ink-secondary)] hover:underline" to="/explore?view=collect&tab=batches">我的采集批次</Link>
                </div>
                <Button variant="ghost" size="sm" className="w-full justify-start" onClick={() => void handleSignOut()}>
                  退出登录
                </Button>

          </div>
        </PopoverMenu>
        )}
      </div>
    </aside>
  );
}

/**
 * Unified Openfield Editorial App Shell:
 * - 阅读 · 采集 · 探索 · 话题 · 监测
 * - Global CmdK search, On-Demand AuthDialog, Floating Contextual Guide, Lazy Drawers
 */
export function AppShell() {
  const {user,openAuthPrompt} = useAuthSession();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [rssDrawerOpen, setRssDrawerOpen] = useState(false);
  const [monitorWizard,setMonitorWizard]=useState(false);
  const openMonitorWizard=()=>setMonitorWizard(true);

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
      <header className="flex h-12 shrink-0 items-center justify-between bg-[var(--color-shell)] px-1 sm:px-3 lg:hidden">
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="打开导航"
            onClick={() => setMobileNavOpen(true)}
            icon={<Menu className="size-4" />}
          />
          <Link
            reloadDocument to="/"
            className="hidden items-center gap-1.5 text-[14px] font-semibold tracking-[-0.02em] text-[var(--color-ink)] min-[410px]:flex"
          >
            <OpenfieldMark />
            <span className="hidden sm:inline">Openfield</span>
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
              { key: "reading", to: "/read", label: "阅读" },
              { key: "collect", to: "/explore?view=collect", label: "采集" },
              { key: "explore", to: "/explore", label: "探索" },
              { key: "topics", to: "/topics", label: "话题" },
              { key: "monitors", to: "/monitors", label: "监测" },
            ].map((tab) => (
              <Link
                key={tab.key}
                to={tab.to}
                className={`rounded-full px-1.5 py-1.5 text-[12px] sm:px-2 font-medium transition-colors ${
                  mode === tab.key
                    ? "bg-[var(--color-surface)] text-[var(--color-ink)] shadow-[var(--shadow-xs)]"
                    : "text-[var(--color-ink-secondary)]"
                }`}
              >
                {tab.label}
              </Link>
            ))}
          </nav>
          {user ? <Link to="/account" aria-label="我的账户" className="p-2"><User size={16}/></Link> : <Button variant="ghost" size="sm" onClick={()=>openAuthPrompt()}>登录</Button>}
        </div>
      </header>

      <WorkspaceDock
        sidebarCollapsed={sidebarCollapsed}

        onToggleSidebar={() => setSidebarCollapsed((prev) => !prev)}
        onOpenCommand={() => setCommandOpen(true)}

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
        onOpenGuide={() => window.location.assign("/guides/community-research")}
      />



      <AuthDialog />

      <Suspense fallback={null}>
        {rssDrawerOpen ? (
          <LazyRssSubscriptionsDrawer open={rssDrawerOpen} onOpenChange={setRssDrawerOpen} />
        ) : null}
      </Suspense>

      <Suspense fallback={null}>
        {monitorWizard && <LazyMonitorWizardDrawer open onOpenChange={setMonitorWizard} />}
      </Suspense>
    </div>
  );
}
