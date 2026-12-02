import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Bookmark,
  BookOpen,
  Compass,
  Flame,
  HelpCircle,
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
import type { MonitorWizardTab } from "@/features/monitors/MonitorWizardDrawer";
import { Button } from "@/ui/Button";
import { CommandPalette } from "@/ui/CommandPalette";
import { Drawer } from "@/ui/Drawer";
import { FloatingGuide } from "@/ui/FloatingGuide";
import { SPRING_SNAPPY } from "@/ui/MotionShell";
import { PopoverMenu } from "@/ui/PopoverMenu";
import { StateNotice } from "@/ui/StateNotice";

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
            title="当前页面暂时无法显示"
            description={this.state.message}
            action={
              <Button
                size="sm"
                variant="primary"
                onClick={() => this.setState({ hasError: false, message: "" })}
              >
                重新加载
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
  { key: "following", label: "我的订阅", to: "/?mode=following", icon: Inbox, count: 8 },
  { key: "hot", label: "全网热门", to: "/?mode=hot", icon: Flame, count: null },
  { key: "saved", label: "稍后读", to: "/?mode=saved", icon: Bookmark, count: 12 },
] as const;

const MONITOR_ITEMS = [
  { id: "latency", label: "大模型低延迟推理", active: true, volume: "1.4k 篇", delta: "+42.8%" },
  { id: "llama", label: "LocalLLaMA 长上下文", active: true, volume: "862 篇", delta: "+18.4%" },
  { id: "viz", label: "前端数据可视化", active: false, volume: "已暂停", delta: null },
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
          opacity="0.58"
        />
      </svg>
    </span>
  );
}

type WorkspaceMode = "reading" | "topics" | "monitors";

function useWorkspaceMode(): WorkspaceMode {
  const { pathname } = useLocation();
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
  const { user, status, errorMessage, isAuthenticated, openAuthPrompt, signOut } = useAuthSession();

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
    { key: "topics", to: "/topics", label: "话题", icon: Compass },
    { key: "monitors", to: "/monitors", label: "监测", icon: Activity, dot: true },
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

        {mode !== "topics" ? (
          <button
            type="button"
            onClick={onToggleSidebar}
            title={sidebarCollapsed ? "展开左侧栏 ([)" : "收起左侧栏 ([)"}
            aria-label={sidebarCollapsed ? "展开左侧栏" : "收起左侧栏"}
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
          title="使用引导"
          aria-label="切换使用引导"
          aria-pressed={guideOpen}
          className={`tactile-press flex size-9 cursor-pointer items-center justify-center rounded-[10px] transition-colors ${
            guideOpen
              ? "bg-[var(--color-accent-soft)] text-[var(--color-accent)]"
              : "text-[var(--color-ink-muted)] hover:bg-black/[0.045] hover:text-[var(--color-ink)]"
          }`}
        >
          <HelpCircle className="size-[16px]" />
        </button>

        <PopoverMenu
          align="start"
          trigger={
            <button
              type="button"
              aria-label="账号与登录状态"
              className={`tactile-press flex size-9 cursor-pointer items-center justify-center rounded-full shadow-[var(--shadow-xs)] ring-1 transition-colors ${
                isAuthenticated
                  ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)] ring-transparent"
                  : "bg-[var(--color-surface)] text-[var(--color-ink-secondary)] ring-[var(--color-border)] hover:text-[var(--color-ink)]"
              }`}
            >
              {isAuthenticated && user?.email ? (
                <span className="text-[11.5px] font-semibold uppercase">
                  {user.email.slice(0, 1)}
                </span>
              ) : (
                <User className="size-4" />
              )}
            </button>
          }
        >
          <div className="space-y-3">
            <p className="font-semibold text-[var(--color-ink)]">
              {isAuthenticated
                ? user?.email
                : status === "error"
                  ? "无法连接账号服务"
                  : "免登录浏览中"}
            </p>
            <p className="text-[12.5px] leading-relaxed text-[var(--color-ink-secondary)]">
              {isAuthenticated
                ? "你的收藏、订阅源和监测任务会自动同步。"
                : status === "error"
                  ? errorMessage ?? "请确认后端服务正常运行。"
                  : "可以直接看公开帖子和话题趋势；收藏、加订阅或建监测时再登录即可。"}
            </p>
            {isAuthenticated ? (
              <Button
                size="sm"
                variant="secondary"
                className="w-full"
                onClick={() => void handleSignOut()}
              >
                退出登录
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
  const mode = useWorkspaceMode();
  const searchParams = new URLSearchParams(location.search);
  const currentMode = searchParams.get("mode") ?? "foryou";
  const currentMonitor = searchParams.get("m") ?? "latency";
  const isMonitors = mode === "monitors";

  return (
    <div className="flex h-full flex-col bg-[var(--color-shell)] text-[var(--color-ink)] select-none">
      <div className="flex h-13 shrink-0 items-center justify-between px-3.5">
        <div className="flex items-baseline gap-2">
          <span className="text-[14.5px] font-semibold tracking-[-0.024em] text-[var(--color-ink)]">
            {isMonitors ? "监测任务" : "SIFTLINE"}
          </span>
          {!isMonitors ? (
            <span className="text-[11.5px] text-[var(--color-ink-muted)]">阅读</span>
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
            className="tactile-press inline-flex h-7 cursor-pointer items-center gap-1 rounded-full bg-[var(--color-surface)] px-2.5 text-[11.5px] font-medium text-[var(--color-ink)] shadow-[var(--shadow-tile)] hover:bg-white"
          >
            <Plus className="size-3" />
            <span>新建</span>
          </button>
        ) : null}
      </div>

      {showModeTabs ? (
        <div className="grid grid-cols-3 gap-1 px-3 pb-3">
          {[
            { key: "reading", to: "/", label: "阅读" },
            { key: "topics", to: "/topics", label: "话题" },
            { key: "monitors", to: "/monitors", label: "监测" },
          ].map((tab) => (
            <Link
              key={tab.key}
              to={tab.to}
              onClick={onNavigate}
              className={`rounded-[9px] py-1.5 text-center text-[12.5px] font-medium transition-colors ${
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
        {isMonitors ? (
          <div className="space-y-1.5">
            {MONITOR_ITEMS.map((item) => {
              const selected = currentMonitor === item.id;
              return (
                <Link
                  key={item.id}
                  to={`/monitors?m=${item.id}`}
                  onClick={onNavigate}
                  className={`block rounded-[var(--radius-tile)] px-3 py-2.5 transition-all ${
                    selected
                      ? "bg-[var(--color-surface)] shadow-[var(--shadow-tile)]"
                      : "hover:bg-white/55"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={`size-1.5 shrink-0 rounded-full ${
                        item.active ? "bg-[var(--color-positive)]" : "bg-[var(--color-ink-subtle)]"
                      }`}
                    />
                    <span
                      className={`truncate text-[13px] ${
                        selected
                          ? "font-semibold text-[var(--color-ink)]"
                          : "font-medium text-[var(--color-ink-secondary)]"
                      }`}
                    >
                      {item.label}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between pl-3.5 text-[11.5px] tabular-nums">
                    <span className="text-[var(--color-ink-muted)]">{item.volume}</span>
                    {item.delta ? (
                      <span className="font-medium text-[var(--color-positive)]">{item.delta}</span>
                    ) : null}
                  </div>
                </Link>
              );
            })}
          </div>
        ) : (
          <>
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
                    {item.count !== null ? (
                      <span className="text-[11.5px] text-[var(--color-ink-muted)] tabular-nums">
                        {item.count}
                      </span>
                    ) : null}
                  </Link>
                );
              })}
            </nav>

            {/* Open Topics discovery entry right inside Reading */}
            <Link
              to="/topics"
              onClick={onNavigate}
              className="group block rounded-[var(--radius-tile)] bg-[var(--color-paper)] p-3 shadow-[var(--shadow-xs)] ring-1 ring-[var(--color-border)] transition-all hover:ring-[var(--color-border-strong)]"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--color-ink)]">
                  <Compass className="size-3.5 text-[var(--color-accent)]" />
                  公开话题趋势
                </span>
                <ArrowRight className="size-3.5 text-[var(--color-ink-muted)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--color-accent)]" />
              </div>
              <p className="mt-1 text-[11.5px] leading-[1.45] text-[var(--color-ink-muted)]">
                免登录看近 7 天热门讨论趋势，点图直达原帖。
              </p>
            </Link>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between px-2">
                <span className="text-[11.5px] font-medium text-[var(--color-ink-muted)]">
                  订阅源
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
              <div className="space-y-0.5">
                {SOURCE_ITEMS.map((src) => (
                  <button
                    key={src.label}
                    type="button"
                    onClick={() => {
                      onNavigate?.();
                      onOpenRssDrawer?.();
                    }}
                    className="flex h-8.5 w-full cursor-pointer items-center justify-between rounded-[9px] px-2 text-left text-[12.5px] text-[var(--color-ink-secondary)] transition-colors hover:bg-white/55 hover:text-[var(--color-ink)]"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className={`inline-flex size-5 shrink-0 items-center justify-center rounded-[6px] text-[10px] font-semibold ${src.tone}`}
                      >
                        {src.mono}
                      </span>
                      <span className="truncate">{src.label}</span>
                    </span>
                    <span className="text-[11.5px] text-[var(--color-ink-muted)] tabular-nums">
                      {src.count}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
      </div>

      <div className="shrink-0 px-3.5 py-3">
        {isMonitors ? (
          <Link
            to="/"
            onClick={onNavigate}
            className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--color-ink-muted)] transition-colors hover:text-[var(--color-ink)]"
          >
            <ArrowLeft className="size-3.5" />
            <span>返回阅读</span>
          </Link>
        ) : (
          <p className="text-[11px] text-[var(--color-ink-subtle)] tabular-nums">
            ⌘K 搜索 · J/K 切帖 · [ 收起栏
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * Unified SIFTLINE Editorial App Shell:
 * - 3 clear modes: 阅读 (/) · 话题 (/topics) · 监测 (/monitors)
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
  const showContextNav = mode !== "topics" && !sidebarCollapsed;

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
            <span>SIFTLINE</span>
          </Link>
        </div>

        <div className="flex items-center gap-1.5">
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
              { key: "topics", to: "/topics", label: "话题" },
              { key: "monitors", to: "/monitors", label: "监测" },
            ].map((tab) => (
              <Link
                key={tab.key}
                to={tab.to}
                className={`rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors ${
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
        <aside
          aria-label="侧边导航"
          data-slot="context-nav"
          className="hidden h-full w-[210px] shrink-0 lg:block"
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
        description="看新帖、查公开话题，或追踪关心的问题"
      >
        <div className="-mx-6 -my-5 h-[72dvh]">
          <ContextNavigator
            showModeTabs
            onNavigate={() => setMobileNavOpen(false)}
            onOpenRssDrawer={() => setRssDrawerOpen(true)}
            onOpenMonitorWizard={openMonitorWizard}
          />
        </div>
      </Drawer>

      {/* Elevated Warm Editorial Paper Workspace Sheet */}
      <main
        data-slot="workspace-sheet"
        className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden bg-[var(--color-canvas)] lg:my-2 lg:mr-2 lg:rounded-[var(--radius-sheet)] lg:shadow-[var(--shadow-sheet)] lg:ring-1 lg:ring-[var(--color-border)]"
      >
        <AppErrorBoundary>
          <Outlet />
        </AppErrorBoundary>
      </main>

      <FloatingGuide
        open={guideOpen}
        onOpenChange={handleGuideChange}
        onOpenCommand={() => setCommandOpen(true)}
        onOpenRss={() => setRssDrawerOpen(true)}
        onOpenMonitorWizard={() => openMonitorWizard("monitor")}
      />

      <CommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        onToggleSidebar={() => setSidebarCollapsed((prev) => !prev)}
        onOpenRssDrawer={() => setRssDrawerOpen(true)}
        onOpenMonitorWizard={() => openMonitorWizard("monitor")}
        onOpenGuide={() => handleGuideChange(true)}
      />
      <AuthDialog />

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
            onOpenChange={(open) => setMonitorWizard((prev) => ({ ...prev, open }))}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
