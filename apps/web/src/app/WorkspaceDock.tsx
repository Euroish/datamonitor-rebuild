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
      className="hidden h-full min-h-0 w-[66px] shrink-0 flex-col items-center justify-between overflow-y-auto bg-[var(--color-shell)] pt-3.5 pb-10 select-none lg:flex"
    >
      <div className="flex flex-col items-center gap-2.5">
        <Link
          reloadDocument
          to="/"
          aria-label="Openfield 首页"
          className="tactile-press flex size-10 items-center justify-center rounded-[13px] bg-white/75 shadow-[var(--shadow-xs)] hover:bg-white hover:shadow-[var(--shadow-tile)]"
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
                className={`tactile-press relative flex w-[52px] flex-col items-center gap-0.5 rounded-[12px] py-1.5 text-[10.5px] font-medium transition-colors ${
                  active
                    ? "text-[var(--color-ink)]"
                    : "text-[var(--color-ink-muted)] hover:bg-white/55 hover:text-[var(--color-ink)]"
                }`}
              >
                {active ? (
                  <m.span
                    layoutId="dock-active-pill"
                    transition={SPRING_SNAPPY}
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 rounded-[12px] bg-[var(--color-paper)] shadow-[var(--shadow-pill-active)]"
                  />
                ) : null}
                <Icon className={`relative z-10 size-[17px] ${active ? "text-[var(--color-accent)]" : ""}`} />
                <span className="relative z-10 leading-tight">{item.label}</span>
              </Link>
            );
          })}
        </nav>
      </div>

      {/* Lifted utility + account dock with generous bottom clearance so login/account is never clipped */}
      <div className="mt-4 flex flex-col items-center gap-1.5">
        <div className="mb-1 h-px w-7 bg-[var(--color-border-strong)]" />

        {!user ? (
          <button
            type="button"
            aria-label="登录"
            title="登录 Openfield"
            onClick={() => openAuthPrompt("登录以查看历史研究、跟踪监测与数据采集")}
            className="tactile-press flex w-[50px] cursor-pointer flex-col items-center gap-0.5 rounded-[12px] bg-gradient-to-b from-[#6955d1] to-[#523fb6] py-1.5 text-[10px] font-semibold text-white shadow-[var(--shadow-primary-btn)] hover:from-[#5e4ac7] hover:to-[#4735a3]"
          >
            <LogIn className="size-[15px]" />
            <span className="leading-none">登录</span>
          </button>
        ) : (
          <PopoverMenu
            align="start"
            side="right"
            trigger={
              <button
                type="button"
                aria-label="账号菜单"
                title={user.email}
                className="tactile-press relative flex size-9 cursor-pointer items-center justify-center rounded-full bg-[var(--color-paper)] text-[var(--color-accent)] shadow-[var(--shadow-tile)] hover:shadow-[var(--shadow-card-hover)]"
              >
                <User className="size-[15px]" />
                <span className="absolute right-0.5 bottom-0.5 size-2 rounded-full border-[1.5px] border-white bg-[var(--color-positive)]" />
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

        <button
          type="button"
          onClick={onOpenCommand}
          aria-label="全局搜索"
          title="全局搜索与直达 (⌘K)"
          className="tactile-press flex size-8 cursor-pointer items-center justify-center rounded-[10px] text-[var(--color-ink-muted)] hover:bg-white/70 hover:text-[var(--color-ink)]"
        >
          <Search className="size-[15px]" />
        </button>
        <button
          type="button"
          onClick={onOpenMonitorWizard}
          aria-label="新建跟踪"
          title="新建持续跟踪"
          className="tactile-press flex size-8 cursor-pointer items-center justify-center rounded-[10px] text-[var(--color-ink-muted)] hover:bg-white/70 hover:text-[var(--color-ink)]"
        >
          <Radar className="size-[15px]" />
        </button>
        <button
          type="button"
          onClick={onOpenRssDrawer}
          aria-label="管理订阅源"
          title="管理 RSS 订阅源"
          className="tactile-press flex size-8 cursor-pointer items-center justify-center rounded-[10px] text-[var(--color-ink-muted)] hover:bg-white/70 hover:text-[var(--color-ink)]"
        >
          <Rss className="size-[14px]" />
        </button>
        <a
          href="/guides/community-research"
          aria-label="阅读研究指南"
          title="研究指南"
          className="flex size-8 items-center justify-center rounded-[10px] text-[var(--color-ink-muted)] hover:bg-white/70 hover:text-[var(--color-ink)]"
        >
          <HelpCircle className="size-[15px]" />
        </a>
      </div>
    </aside>
  );
}
