import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { useQuery } from "@tanstack/react-query";
import { Command } from "cmdk";
import {
  Activity,
  Bookmark,
  BookOpen,
  Compass,
  Flame,
  HelpCircle,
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
  onOpenGuide: () => void;
}

/**
 * Global `⌘K` / `Ctrl+K` Command Palette powered by `cmdk` + Base UI Dialog.
 */
export function CommandPalette({
  open,
  onOpenChange,
  onToggleSidebar,
  onOpenRssDrawer,
  onOpenMonitorWizard,
  onOpenGuide,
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
            aria-label="快捷搜索与跳转"
            className="w-full max-w-[560px] overflow-hidden rounded-[var(--radius-sheet)] bg-[var(--color-paper)] text-[var(--color-ink)] shadow-[var(--shadow-float)] ring-1 ring-[var(--color-border-strong)] transition-all duration-150 ease-[var(--sift-ease-out)] outline-none data-[ending-style]:scale-[0.98] data-[ending-style]:opacity-0 data-[starting-style]:scale-[0.98] data-[starting-style]:opacity-0"
          >
            <Command label="SIFTLINE 快捷面板" shouldFilter={debouncedQuery.length < 2}>
              <div className="flex items-center gap-2.5 border-b border-[var(--color-border-subtle)] px-4">
                <Search className="size-4 shrink-0 text-[var(--color-ink-muted)]" />
                <Command.Input
                  value={rawQuery}
                  onValueChange={setRawQuery}
                  placeholder="搜已收录帖子、切换页面，或快速新建监测…"
                  className="h-12 w-full bg-transparent text-[14px] text-[var(--color-ink)] placeholder:text-[var(--color-ink-muted)] outline-none"
                />
                <kbd className="shrink-0 rounded-[6px] bg-[var(--color-inset)] px-1.5 py-0.5 font-sans text-[11px] text-[var(--color-ink-muted)]">
                  ESC
                </kbd>
              </div>

              <Command.List className="max-h-[380px] overflow-y-auto p-2">
                <Command.Empty className="px-3 py-8 text-center text-[13px] text-[var(--color-ink-muted)]">
                  {searchQuery.isFetching
                    ? "正在搜索帖子…"
                    : "没有找到匹配的帖子或操作"}
                </Command.Empty>

                {liveHits.length > 0 ? (
                  <Command.Group
                    heading="找到的帖子"
                    className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-[var(--color-ink-muted)]"
                  >
                    {liveHits.map((item) => (
                      <Command.Item
                        key={item.id}
                        value={`${item.title ?? ""} ${item.id}`}
                        onSelect={() => {
                          if (item.url) {
                            window.open(item.url, "_blank", "noopener,noreferrer");
                          } else {
                            void navigate(`/?item=${item.id}`);
                          }
                          onOpenChange(false);
                        }}
                        className="flex cursor-pointer items-center justify-between gap-3 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                      >
                        <span className="truncate font-medium">
                          {item.title ?? item.text?.slice(0, 72) ?? "无标题帖子"}
                        </span>
                        <span className="shrink-0 text-[11.5px] text-[var(--color-ink-muted)]">
                          {item.platform}
                        </span>
                      </Command.Item>
                    ))}
                  </Command.Group>
                ) : null}

                <Command.Group
                  heading="去哪里"
                  className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-[var(--color-ink-muted)]"
                >
                  <Command.Item
                    value="公开话题 7天趋势 探索 免登录"
                    onSelect={() => runAndClose(() => navigate("/topics"))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Compass className="size-4 text-[var(--color-accent)]" />
                    <span>公开话题（免登录看 7 天趋势与原帖）</span>
                  </Command.Item>
                  <Command.Item
                    value="全部推荐 今日阅读 首页"
                    onSelect={() => runAndClose(() => navigate("/"))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Sparkles className="size-4 text-[var(--color-ink-secondary)]" />
                    <span>全部推荐（今日阅读）</span>
                  </Command.Item>
                  <Command.Item
                    value="我的订阅 关注动态"
                    onSelect={() => runAndClose(() => navigate("/?mode=following"))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Inbox className="size-4 text-[var(--color-ink-secondary)]" />
                    <span>我的订阅</span>
                  </Command.Item>
                  <Command.Item
                    value="全网热门"
                    onSelect={() => runAndClose(() => navigate("/?mode=hot"))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Flame className="size-4 text-[var(--color-ink-secondary)]" />
                    <span>全网热门</span>
                  </Command.Item>
                  <Command.Item
                    value="稍后读 收藏"
                    onSelect={() => runAndClose(() => navigate("/?mode=saved"))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Bookmark className="size-4 text-[var(--color-ink-secondary)]" />
                    <span>稍后读</span>
                  </Command.Item>
                  <Command.Item
                    value="监测 话题对比 热力图 趋势"
                    onSelect={() => runAndClose(() => navigate("/monitors"))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Activity className="size-4 text-[var(--color-series-blue)]" />
                    <span>监测与话题对比</span>
                  </Command.Item>
                  <Command.Item
                    value="返回阅读"
                    onSelect={() => runAndClose(() => navigate("/"))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <BookOpen className="size-4 text-[var(--color-ink-secondary)]" />
                    <span>阅读首页</span>
                  </Command.Item>
                </Command.Group>

                <Command.Group
                  heading="常用操作"
                  className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-[var(--color-ink-muted)]"
                >
                  <Command.Item
                    value="新建监测 追踪话题 补抓历史帖子"
                    onSelect={() => runAndClose(onOpenMonitorWizard)}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Radar className="size-4 text-[var(--color-series-blue)]" />
                    <span>新建监测 / 补抓历史帖子</span>
                  </Command.Item>
                  <Command.Item
                    value="添加博客订阅 管理 RSS OPML 导入"
                    onSelect={() => runAndClose(onOpenRssDrawer)}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Rss className="size-4 text-[var(--color-accent)]" />
                    <span>管理博客订阅（RSS / OPML）</span>
                  </Command.Item>
                  <Command.Item
                    value="使用引导 帮助 下一步"
                    onSelect={() => runAndClose(onOpenGuide)}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <HelpCircle className="size-4 text-[var(--color-accent)]" />
                    <span>打开下一步使用引导</span>
                  </Command.Item>
                  <Command.Item
                    value="折叠 展开 侧边栏 专注"
                    onSelect={() => runAndClose(onToggleSidebar)}
                    className="flex cursor-pointer items-center justify-between gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <span className="flex items-center gap-2.5">
                      <PanelLeft className="size-4 text-[var(--color-ink-secondary)]" />
                      <span>收起 / 展开左侧栏</span>
                    </span>
                    <kbd className="rounded-[5px] bg-[var(--color-inset)] px-1.5 py-0.5 font-sans text-[11px] text-[var(--color-ink-muted)]">
                      [
                    </kbd>
                  </Command.Item>
                  {!isAuthenticated ? (
                    <Command.Item
                      value="登录 账号"
                      onSelect={() =>
                        runAndClose(() =>
                          openAuthPrompt("登录后可保存收藏、管理订阅源与新建监测。"),
                        )
                      }
                      className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                    >
                      <LogIn className="size-4 text-[var(--color-ink-secondary)]" />
                      <span>登录账号</span>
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
