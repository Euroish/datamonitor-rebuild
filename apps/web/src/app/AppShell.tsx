import { Menu, Search, User } from "lucide-react";
import { Component, Suspense, lazy, useEffect, useState, type ErrorInfo, type ReactNode } from "react";
import { Link, Outlet, useLocation } from "react-router";
import { AuthDialog } from "@/features/auth/AuthDialog";
import { Button } from "@/ui/Button";
import { CommandPalette } from "@/ui/CommandPalette";
import { Drawer } from "@/ui/Drawer";
import { OpenfieldMark } from "@/ui/OpenfieldMark";
import { StateNotice } from "@/ui/StateNotice";
import { AppContextSidebar, navItems, type WorkspaceMode } from "./AppContextSidebar";
import { useAuthSession } from "./AuthSessionProvider";
import { WorkspaceDock } from "./WorkspaceDock";

const LazyRssSubscriptionsDrawer = lazy(
  () => import("@/features/subscriptions/RssSubscriptionsDrawer"),
);
const LazyMonitorWizardDrawer = lazy(
  () => import("@/features/monitors/MonitorWizardDrawer"),
);

export interface AppShellOutletContext {
  onOpenRssDrawer: () => void;
  onOpenCommand: () => void;
  onOpenMonitorWizard: () => void;
}

class AppErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; message: string }
> {
  state = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error) {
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
  if (
    pathname === "/feed" ||
    pathname === "/stories" ||
    (pathname === "/read" && /[?&](mode|item|lane)=/.test(search))
  ) {
    return "feed";
  }
  if (
    pathname === "/collect" ||
    (pathname === "/explore" && new URLSearchParams(search).get("view") === "collect")
  ) {
    return "collect";
  }
  if (pathname.startsWith("/explore")) return "explore";
  if (pathname.startsWith("/monitors")) return "monitors";
  return "reading";
}

export function AppShell() {
  const { user, openAuthPrompt } = useAuthSession();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [rssDrawerOpen, setRssDrawerOpen] = useState(false);
  const [monitorWizard, setMonitorWizard] = useState(false);

  const mode = useWorkspaceMode();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const ctx: AppShellOutletContext = {
    onOpenRssDrawer: () => setRssDrawerOpen(true),
    onOpenCommand: () => setCommandOpen(true),
    onOpenMonitorWizard: () => setMonitorWizard(true),
  };

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-[var(--color-shell)] lg:flex-row">
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--color-border)] bg-[var(--color-paper)] px-3 lg:hidden">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="打开菜单"
            onClick={() => setMobileNavOpen(true)}
            className="rounded-[9px] p-1.5 text-[var(--color-ink-secondary)] hover:bg-[var(--color-inset)]"
          >
            <Menu className="size-4.5" />
          </button>
          <Link reloadDocument to="/" className="flex items-center gap-1.5 font-semibold text-[var(--color-ink)]">
            <OpenfieldMark />
            <span className="text-[14px]">Openfield</span>
          </Link>
        </div>

        <nav aria-label="主导航" className="flex items-center gap-0.5 overflow-x-auto text-[12px]">
          {navItems.map((tab) => (
            <Link
              key={tab.key}
              to={tab.to}
              className={`rounded-[8px] px-2 py-1 font-medium whitespace-nowrap ${
                mode === tab.key
                  ? "bg-[var(--color-accent-soft)] text-[var(--color-primary)]"
                  : "text-[var(--color-ink-secondary)]"
              }`}
            >
              {tab.label}
            </Link>
          ))}
        </nav>

        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="全局搜索"
            onClick={() => setCommandOpen(true)}
            className="rounded-[9px] p-1.5 text-[var(--color-ink-secondary)] hover:bg-[var(--color-inset)]"
          >
            <Search className="size-4" />
          </button>
          {user ? (
            <Link to="/account" aria-label="我的账户" className="p-1.5">
              <User size={16} />
            </Link>
          ) : (
            <Button variant="ghost" size="sm" onClick={() => openAuthPrompt()}>
              登录
            </Button>
          )}
        </div>
      </header>

      <WorkspaceDock
        mode={mode}
        onOpenCommand={() => setCommandOpen(true)}
        onOpenRssDrawer={() => setRssDrawerOpen(true)}
        onOpenMonitorWizard={() => setMonitorWizard(true)}
      />

      <main className="min-h-0 min-w-0 flex-1 overflow-hidden lg:py-2 lg:pr-2">
        <div className="canvas-ambient h-full w-full overflow-hidden lg:rounded-[var(--radius-frame)] lg:border lg:border-white/75 lg:shadow-[var(--shadow-sheet)]">
          <AppErrorBoundary>
            <Outlet context={ctx} />
          </AppErrorBoundary>
        </div>
      </main>

      <Drawer open={mobileNavOpen} onOpenChange={setMobileNavOpen} title="Openfield 导航">
        <AppContextSidebar
          mode={mode}
          showModeTabs
          onNavigate={() => setMobileNavOpen(false)}
          onOpenRssDrawer={() => setRssDrawerOpen(true)}
        />
      </Drawer>

      <CommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        onOpenRssDrawer={() => setRssDrawerOpen(true)}
        onOpenMonitorWizard={() => setMonitorWizard(true)}
        onToggleSidebar={() => setMobileNavOpen((v) => !v)}
        onOpenGuide={() => window.location.assign("/guides/community-research")}
      />

      <AuthDialog />

      <Suspense fallback={null}>
        {rssDrawerOpen ? (
          <LazyRssSubscriptionsDrawer open={rssDrawerOpen} onOpenChange={setRssDrawerOpen} />
        ) : null}
      </Suspense>

      <Suspense fallback={null}>
        {monitorWizard ? <LazyMonitorWizardDrawer open onOpenChange={setMonitorWizard} /> : null}
      </Suspense>
    </div>
  );
}
