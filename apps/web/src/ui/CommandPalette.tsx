import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { useQuery } from "@tanstack/react-query";
import { Command } from "cmdk";
import {
  Activity,
  Bookmark,
  BookOpen,
  Flame,
  Inbox,
  LogIn,
  PanelLeft,
  Radar,
  Rss,
  Search,
  Sparkles,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { contentSearchQueryOptions } from "@/api/queries";
import { useAuthSession } from "@/app/AuthSessionProvider";

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onToggleSidebar: () => void;
  onOpenRssDrawer: () => void;
  onOpenMonitorWizard: () => void;
}

/**
 * Global `⌘K` / `Ctrl+K` Command Palette powered by `cmdk` + Base UI Dialog.
 * - Instant zero-latency navigation & actions.
 * - Debounced live `/v1/content?query=...` search (never fires heavy `/facets` on open).
 */
export function CommandPalette({
  open,
  onOpenChange,
  onToggleSidebar,
  onOpenRssDrawer,
  onOpenMonitorWizard,
}: CommandPaletteProps) {
  const navigate = useNavigate();
  const { authGeneration, isAuthenticated, openAuthPrompt } = useAuthSession();
  const [rawQuery, setRawQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");

  useEffect(() => {
    if (!open) {
      setRawQuery("");
      setDebouncedQuery("");
      return;
    }
    const timer = window.setTimeout(() => setDebouncedQuery(rawQuery.trim()), 220);
    return () => window.clearTimeout(timer);
  }, [rawQuery, open]);

  const searchQuery = useQuery(contentSearchQueryOptions(debouncedQuery, authGeneration));
  const liveHits = searchQuery.data?.items ?? [];

  const runAndClose = (fn: () => void) => {
    onOpenChange(false);
    fn();
  };

  return (
    <BaseDialog.Root open={open} onOpenChange={onOpenChange}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="fixed inset-0 z-50 bg-[#1C1917]/24 backdrop-blur-[2px] transition-opacity duration-150 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
        <div className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[13vh]">
          <BaseDialog.Popup
            data-slot="command-palette"
            aria-label="全局命令与检索面板"
            className="w-full max-w-[560px] overflow-hidden rounded-[var(--radius-sheet)] bg-[var(--color-paper)] text-[var(--color-ink)] shadow-[var(--shadow-float)] ring-1 ring-[var(--color-border)] transition-all duration-150 ease-[var(--sift-ease-out)] outline-none data-[ending-style]:scale-[0.98] data-[ending-style]:opacity-0 data-[starting-style]:scale-[0.98] data-[starting-style]:opacity-0"
          >
            <Command label="SIFTLINE 命令面板" shouldFilter={debouncedQuery.length < 2}>
              <div className="flex items-center gap-2.5 border-b border-[var(--color-border-subtle)] px-4">
                <Search className="size-4 shrink-0 text-[var(--color-ink-muted)]" />
                <Command.Input
                  value={rawQuery}
                  onValueChange={setRawQuery}
                  placeholder="搜索已收录内容、切换阅读视图或监测工作台…"
                  className="h-12 w-full bg-transparent text-[14px] text-[var(--color-ink)] placeholder:text-[var(--color-ink-muted)] outline-none"
                />
                <kbd className="shrink-0 rounded-[6px] bg-[var(--color-inset)] px-1.5 py-0.5 font-sans text-[11px] text-[var(--color-ink-muted)]">
                  ESC
                </kbd>
              </div>

              <Command.List className="max-h-[360px] overflow-y-auto p-2">
                <Command.Empty className="px-3 py-8 text-center text-[13px] text-[var(--color-ink-muted)]">
                  {searchQuery.isFetching
                    ? "正在检索已收录内容…"
                    : "没有找到匹配的指令或已收录条目"}
                </Command.Empty>

                {liveHits.length > 0 ? (
                  <Command.Group
                    heading="已收录内容"
                    className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-[var(--color-ink-muted)]"
                  >
                    {liveHits.map((item) => (
                      <Command.Item
                        key={item.id}
                        value={`${item.title ?? ""} ${item.id}`}
                        onSelect={() => runAndClose(() => void navigate(`/?item=${item.id}`))}
                        className="flex cursor-pointer items-center justify-between gap-3 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <BookOpen className="size-3.5 shrink-0 text-[var(--color-ink-muted)]" />
                          <span className="truncate font-medium">
                            {item.title ?? item.text?.slice(0, 60) ?? item.id}
                          </span>
                        </span>
                        <span className="shrink-0 text-[11px] text-[var(--color-ink-muted)]">
                          {item.platform}
                        </span>
                      </Command.Item>
                    ))}
                  </Command.Group>
                ) : null}

                <Command.Group
                  heading="快速跳转"
                  className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-[var(--color-ink-muted)]"
                >
                  <Command.Item
                    value="全部推荐 阅读首页"
                    onSelect={() => runAndClose(() => void navigate("/"))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Sparkles className="size-4 text-[var(--color-accent)]" />
                    <span>阅读 · 全部推荐</span>
                  </Command.Item>
                  <Command.Item
                    value="关注动态 订阅"
                    onSelect={() => runAndClose(() => void navigate("/?mode=following"))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Inbox className="size-4 text-[var(--color-ink-secondary)]" />
                    <span>阅读 · 关注动态</span>
                  </Command.Item>
                  <Command.Item
                    value="全网热门"
                    onSelect={() => runAndClose(() => void navigate("/?mode=hot"))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Flame className="size-4 text-[var(--color-ink-secondary)]" />
                    <span>阅读 · 全网热门</span>
                  </Command.Item>
                  <Command.Item
                    value="稍后读 收藏"
                    onSelect={() => runAndClose(() => void navigate("/?mode=saved"))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Bookmark className="size-4 text-[var(--color-ink-secondary)]" />
                    <span>阅读 · 稍后读</span>
                  </Command.Item>
                  <Command.Item
                    value="监测工作台 数据分析 图表"
                    onSelect={() => runAndClose(() => void navigate("/monitors"))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Activity className="size-4 text-[var(--color-series-blue)]" />
                    <span>监测与分析工作台</span>
                  </Command.Item>
                </Command.Group>

                <Command.Group
                  heading="快捷操作"
                  className="mt-1 [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-[var(--color-ink-muted)]"
                >
                  <Command.Item
                    value="新建监测 补充采集 免项目 关注 估价"
                    onSelect={() => runAndClose(onOpenMonitorWizard)}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Radar className="size-4 text-[var(--color-series-blue)]" />
                    <span>新建监测 / 免项目补采估价向导</span>
                  </Command.Item>
                  <Command.Item
                    value="自定义 RSS 订阅 嗅探 OPML 导入"
                    onSelect={() => runAndClose(onOpenRssDrawer)}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Rss className="size-4 text-[var(--color-accent)]" />
                    <span>管理自定义 RSS 订阅与 OPML 导入</span>
                  </Command.Item>
                  <Command.Item
                    value="折叠 展开 侧边栏 专注阅读"
                    onSelect={() => runAndClose(onToggleSidebar)}
                    className="flex cursor-pointer items-center justify-between gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <span className="flex items-center gap-2.5">
                      <PanelLeft className="size-4 text-[var(--color-ink-secondary)]" />
                      <span>折叠 / 展开左侧导航（专注阅读）</span>
                    </span>
                    <kbd className="rounded-[5px] bg-[var(--color-inset)] px-1.5 py-0.5 font-sans text-[11px] text-[var(--color-ink-muted)]">
                      [
                    </kbd>
                  </Command.Item>
                  {!isAuthenticated ? (
                    <Command.Item
                      value="登录 账号 会话"
                      onSelect={() =>
                        runAndClose(() => openAuthPrompt("登录后可同步收藏、自定义 RSS 订阅与个人监测。"))
                      }
                      className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                    >
                      <LogIn className="size-4 text-[var(--color-ink-secondary)]" />
                      <span>登录 SIFTLINE 账号</span>
                    </Command.Item>
                  ) : null}
                </Command.Group>
              </Command.List>
            </Command>
          </BaseDialog.Popup>
        </div>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}
