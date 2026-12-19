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
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { communityName } from "@/features/reading/community";
import { contentSearchQueryOptions } from "@/api/queries";
import { useAuthSession } from "@/app/AuthSessionProvider";
import {
  useContentTranslations,
  useTranslationPreference,
} from "@/features/translation/useContentTranslations";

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
 * Clicking any search result opens it cleanly inside Reading (`/read?item=<id>`) with a clear back link.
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
  const { preferChinese } = useTranslationPreference();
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

  const name = communityName(rawQuery);
  const searchQuery = useQuery(contentSearchQueryOptions(name && rawQuery.includes("/") ? "" : debouncedQuery, authGeneration));
  const liveHits = searchQuery.data?.items ?? [];
  const hitIds = useMemo(() => liveHits.map((item) => item.id), [liveHits]);
  const hitTranslations = useContentTranslations({
    ids: hitIds,
    variant: "card",
    enabled: open && preferChinese && hitIds.length > 0,
  });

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
            <Command label="Openfield 快捷面板" shouldFilter={!name && debouncedQuery.length < 2}>
              <div className="flex items-center gap-2.5 border-b border-[var(--color-border-subtle)] px-4">
                <Search className="size-4 shrink-0 text-[var(--color-ink-muted)]" />
                <Command.Input
                  value={rawQuery}
                  onValueChange={setRawQuery}
                  placeholder="输入 r/社区、@作者、关键词、产品对比或粘贴链接…"
                  className="h-12 w-full bg-transparent text-[14px] text-[var(--color-ink)] placeholder:text-[var(--color-ink-muted)] outline-none"
                />
                <kbd className="shrink-0 rounded-[6px] bg-[var(--color-inset)] px-1.5 py-0.5 font-sans text-[11px] text-[var(--color-ink-muted)]">
                  ESC
                </kbd>
              </div>

              <Command.List className="max-h-[380px] overflow-y-auto p-2">
                <Command.Empty className="px-3 py-8 text-center text-[13px] text-[var(--color-ink-muted)]">
                  {searchQuery.isFetching ? "正在搜索帖子…" : "没有找到匹配的帖子或操作"}
                </Command.Empty>

                {name && (
                  <>
                    <Command.Item
                      value={"community:" + name}
                      onSelect={() => runAndClose(() => navigate("/communities/" + name))}
                      className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2.5 text-sm font-medium data-[selected=true]:bg-[var(--color-inset)]"
                    >
                      <Compass className="size-4 text-[var(--color-accent)]" />
                      <span>打开 r/{name} 单标的行情终端</span>
                    </Command.Item>
                    <Command.Item
                      value={"explore-community:" + name}
                      onSelect={() =>
                        runAndClose(() =>
                          navigate(`/explore?communities=${encodeURIComponent(name)}`),
                        )
                      }
                      className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-[13px] data-[selected=true]:bg-[var(--color-inset)]"
                    >
                      <Sparkles className="size-4 text-[var(--color-primary)]" />
                      <span>在研究工作台中深度分析 r/{name}</span>
                    </Command.Item>
                  </>
                )}
                {/^@[a-z0-9_]{2,40}$/i.test(rawQuery.trim()) && (
                  <Command.Item
                    value={"author:" + rawQuery.trim()}
                    onSelect={() =>
                      runAndClose(() =>
                        navigate(
                          `/authors/x/${encodeURIComponent(rawQuery.trim().slice(1))}`,
                        ),
                      )
                    }
                    className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2.5 text-sm font-medium data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Compass className="size-4 text-[var(--color-accent)]" />
                    <span>查看 X 作者档案 {rawQuery.trim()}</span>
                  </Command.Item>
                )}
                {liveHits.length > 0 ? (
                  <Command.Group
                    heading="找到的帖子（点选在站内阅读）"
                    className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-[var(--color-ink-muted)]"
                  >
                    {liveHits.map((item) => {
                      const tr = hitTranslations.map[item.id];
                      const displayTitle =
                        preferChinese && tr?.status === "ready" && tr.title
                          ? tr.title
                          : (item.title ?? item.text?.slice(0, 72) ?? "无标题帖子");
                      return (
                        <Command.Item
                          key={item.id}
                          value={`${displayTitle} ${item.title ?? ""} ${item.id}`}
                          onSelect={() => {
                            onOpenChange(false);
                            void navigate(`/read?item=${encodeURIComponent(item.id)}`);
                          }}
                          className="flex cursor-pointer items-center justify-between gap-3 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                        >
                          <span className="truncate font-medium">{displayTitle}</span>
                          <span className="shrink-0 text-[11.5px] text-[var(--color-ink-muted)]">
                            {item.platform === "web"
                              ? "文章"
                              : item.platform === "reddit"
                                ? "Reddit"
                                : item.platform === "x"
                                  ? "X"
                                  : item.platform}
                          </span>
                        </Command.Item>
                      );
                    })}
                  </Command.Group>
                ) : null}

                <Command.Group
                  heading="去哪里"
                  className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-[var(--color-ink-muted)]"
                >
                  {rawQuery.trim().length >= 2 ? (
                    <Command.Item
                      value={`探索 深挖 痛点 ${rawQuery.trim()}`}
                      onSelect={() =>
                        runAndClose(() =>
                          navigate(`/explore?q=${encodeURIComponent(rawQuery.trim())}`),
                        )
                      }
                      className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] font-medium text-[var(--color-accent)] outline-none data-[selected=true]:bg-[var(--color-accent-soft)]"
                    >
                      <Compass className="size-4" />
                      <span>在探索页深挖「{rawQuery.trim()}」的结论与痛点</span>
                    </Command.Item>
                  ) : null}
                  <Command.Item
                    value="探索讨论 需求 常见问题 explore"
                    onSelect={() => runAndClose(() => navigate("/explore"))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Compass className="size-4 text-[var(--color-accent)]" />
                    <span>探索讨论</span>
                  </Command.Item>
                  <Command.Item
                    value="发现 社区行情 市场筛选器 screener"
                    onSelect={() => runAndClose(() => navigate("/read"))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Compass className="size-4 text-[var(--color-ink-secondary)]" />
                    <span>发现 · 社区行情筛选器</span>
                  </Command.Item>
                  <Command.Item
                    value="全部推荐 信息流"
                    onSelect={() => runAndClose(() => navigate("/feed"))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Sparkles className="size-4 text-[var(--color-ink-secondary)]" />
                    <span>信息流</span>
                  </Command.Item>
                  <Command.Item
                    value="我的订阅 关注动态"
                    onSelect={() => runAndClose(() => navigate("/read?mode=following"))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Inbox className="size-4 text-[var(--color-ink-secondary)]" />
                    <span>我的订阅</span>
                  </Command.Item>
                  <Command.Item
                    value="全网热门"
                    onSelect={() => runAndClose(() => navigate("/read?mode=hot"))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Flame className="size-4 text-[var(--color-accent)]" />
                    <span>全网热门</span>
                  </Command.Item>
                  <Command.Item
                    value="稍后读 收藏"
                    onSelect={() => runAndClose(() => navigate("/read?mode=saved"))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Bookmark className="size-4 text-[var(--color-ink-secondary)]" />
                    <span>稍后读</span>
                  </Command.Item>
                  <Command.Item
                    value="监测工作台 趋势 分析 对比"
                    onSelect={() => runAndClose(() => navigate("/monitors"))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Activity className="size-4 text-[var(--color-ink-secondary)]" />
                    <span>监测台（趋势与话题对比）</span>
                  </Command.Item>
                </Command.Group>

                <Command.Group
                  heading="快捷操作"
                  className="mt-1 [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-[var(--color-ink-muted)]"
                >
                  <Command.Item
                    value="添加订阅 RSS 博客 OPML"
                    onSelect={() => runAndClose(onOpenRssDrawer)}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Rss className="size-4 text-[var(--color-accent)]" />
                    <span>添加订阅（RSS / 博客 / OPML）</span>
                  </Command.Item>
                  <Command.Item value="数据采集 补抓历史帖子 来源" onSelect={()=>runAndClose(()=>navigate("/collect",{state:{term:rawQuery.trim()}}))}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] outline-none data-[selected=true]:bg-[var(--color-inset)]">
                    <Rss className="size-4 text-[var(--color-accent)]"/>采集数据
                  </Command.Item>
                  <Command.Item
                    value="新建监测 关键词"
                    onSelect={() => runAndClose(onOpenMonitorWizard)}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <Radar className="size-4 text-[var(--color-accent)]" />
                    <span>新建监测</span>
                  </Command.Item>
                  <Command.Item
                    value="使用引导 帮助 下一步"
                    onSelect={() => runAndClose(onOpenGuide)}
                    className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <HelpCircle className="size-4 text-[var(--color-ink-secondary)]" />
                    <span>打开「下一步怎么用」提示</span>
                  </Command.Item>
                  <Command.Item
                    value="收起或展开侧栏"
                    onSelect={() => runAndClose(onToggleSidebar)}
                    className="flex cursor-pointer items-center justify-between gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                  >
                    <span className="flex items-center gap-2.5">
                      <PanelLeft className="size-4 text-[var(--color-ink-secondary)]" />
                      <span>收起 / 展开侧栏</span>
                    </span>
                    <kbd className="rounded-[5px] bg-[var(--color-inset)] px-1.5 py-0.5 font-sans text-[11px] text-[var(--color-ink-muted)]">
                      [
                    </kbd>
                  </Command.Item>
                  {!isAuthenticated ? (
                    <Command.Item
                      value="登录账号"
                      onSelect={() => runAndClose(() => openAuthPrompt("登录后可管理订阅与监测"))}
                      className="flex cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13px] text-[var(--color-ink)] outline-none data-[selected=true]:bg-[var(--color-inset)]"
                    >
                      <LogIn className="size-4 text-[var(--color-accent)]" />
                      <span>登录账号</span>
                    </Command.Item>
                  ) : null}
                </Command.Group>
              </Command.List>

              <div className="flex items-center justify-between border-t border-[var(--color-border-subtle)] bg-[var(--color-canvas)] px-4 py-2 text-[11px] text-[var(--color-ink-muted)]">
                <span className="inline-flex items-center gap-1.5">
                  <BookOpen className="size-3.5" />
                  阅读快捷键：J/K 切换 · B 稍后读 · O 打开原文
                </span>
                <span>Enter 确认</span>
              </div>
            </Command>
          </BaseDialog.Popup>
        </div>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}
