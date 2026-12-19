import { HelpCircle, LogIn, Radar, Rss, Search, User } from "lucide-react";
import * as m from "motion/react-m";
import { Link } from "react-router";
import { toast } from "sonner";
import { Button } from "@/ui/Button";
import { SPRING_SNAPPY } from "@/ui/MotionShell";
import { OpenfieldMark } from "@/ui/OpenfieldMark";
import { PopoverMenu } from "@/ui/PopoverMenu";
import { navItems, type WorkspaceMode } from "./AppContextSidebar";
import { useAuthSession } from "./AuthSessionProvider";

export function WorkspaceDock({
  mode,
  onOpenCommand,
  onOpenRssDrawer,
  onOpenMonitorWizard,
}: {
  mode: WorkspaceMode;
  onOpenCommand: () => void;
  onOpenRssDrawer: () => void;
  onOpenMonitorWizard: () => void;
}) {
  const { user, openAuthPrompt, signOut } = useAuthSession();

  const handleSignOut = async () => {
    try {
      await signOut();
      toast.success("已退出登录");
    } catch {
      toast.error("退出失败，请重试");
    }
  };

  return (
    <aside
      aria-label="主功能切换"
      data-slot="workspace-dock"
      className="hidden h-full w-[62px] shrink-0 flex-col items-center justify-between bg-[var(--color-shell)] py-3 select-none lg:flex"
    >
      <div className="flex flex-col items-center gap-3">
        <Link
          reloadDocument
          to="/"
          aria-label="Openfield 首页"
          className="tactile-press flex size-10 items-center justify-center rounded-[12px] hover:opacity-90"
        >
          <OpenfieldMark />
        </Link>

        <nav className="flex flex-col items-center gap-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = mode === item.key;
            return (
              <Link
                key={item.key}
                to={item.to}
                title={item.label}
                aria-label={item.label}
                aria-current={active ? "page" : undefined}
                className={`tactile-press relative flex w-[50px] flex-col items-center gap-1 rounded-[11px] py-2 text-[10.5px] font-medium transition-colors ${
                  active
                    ? "text-[var(--color-ink)]"
                    : "text-[var(--color-ink-muted)] hover:bg-black/[0.04] hover:text-[var(--color-ink)]"
                }`}
              >
                {active ? (
                  <m.span
                    layoutId="dock-active-pill"
                    transition={SPRING_SNAPPY}
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 rounded-[11px] bg-[var(--color-paper)] shadow-[var(--shadow-tile)]"
                  />
                ) : null}
                <Icon className={`relative z-10 size-[17px] ${active ? "text-[var(--color-accent)]" : ""}`} />
                <span className="relative z-10 leading-none">{item.label}</span>
              </Link>
            );
          })}
        </nav>
      </div>

      <div className="flex flex-col items-center gap-1.5">
        <button
          type="button"
          onClick={onOpenCommand}
          aria-label="全局搜索"
          title="全局搜索与直达 (⌘K)"
          className="tactile-press flex size-9 cursor-pointer items-center justify-center rounded-[10px] text-[var(--color-ink-muted)] hover:bg-black/[0.045] hover:text-[var(--color-ink)]"
        >
          <Search className="size-[16px]" />
        </button>
        <button
          type="button"
          onClick={onOpenMonitorWizard}
          aria-label="新建跟踪"
          title="新建持续跟踪"
          className="tactile-press flex size-9 cursor-pointer items-center justify-center rounded-[10px] text-[var(--color-ink-muted)] hover:bg-black/[0.045] hover:text-[var(--color-ink)]"
        >
          <Radar className="size-[16px]" />
        </button>
        <button
          type="button"
          onClick={onOpenRssDrawer}
          aria-label="管理订阅源"
          title="管理 RSS 订阅源"
          className="tactile-press flex size-9 cursor-pointer items-center justify-center rounded-[10px] text-[var(--color-ink-muted)] hover:bg-black/[0.045] hover:text-[var(--color-ink)]"
        >
          <Rss className="size-[15px]" />
        </button>
        <a
          href="/guides/community-research"
          aria-label="阅读研究指南"
          className="flex size-8 items-center justify-center rounded-[9px] text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]"
        >
          <HelpCircle className="size-4" />
        </a>

        {!user ? (
          <button
            type="button"
            aria-label="登录"
            title="登录 Openfield"
            onClick={() => openAuthPrompt()}
            className="tactile-press rounded-full bg-[var(--color-paper)] p-2.5 text-[var(--color-accent)] shadow-[var(--shadow-xs)]"
          >
            <LogIn size={15} />
          </button>
        ) : (
          <PopoverMenu
            align="start"
            side="right"
            trigger={
              <button
                type="button"
                aria-label="账号菜单"
                title="我的账户"
                className="tactile-press flex size-9 cursor-pointer items-center justify-center rounded-full bg-[var(--color-surface)] text-[var(--color-ink)] shadow-[var(--shadow-tile)] hover:bg-white"
              >
                <User className="size-[15px]" />
              </button>
            }
          >
            <div className="w-56 space-y-2 p-2">
              <div className="px-2 py-1">
                <div className="truncate text-[13px] font-semibold text-[var(--color-ink)]">{user.email}</div>
                <Link className="block py-1.5 text-[13px] hover:underline" to="/account">
                  {user.role === "viewer" ? "账户与额度" : "账户与运维"}
                </Link>
                <Link className="block text-[12px] text-[var(--color-ink-secondary)] hover:underline" to="/collect?tab=batches">
                  我的采集批次
                </Link>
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
