import { ChevronDown, Globe2, History, LogIn, Search, SlidersHorizontal, Sparkles } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { Button } from "@/ui/Button";
import { SlidingPillTabs } from "@/ui/MotionPrimitives";
import { dateLabel, type Job } from "./collectionModel";
import { cleanResearchLabel, kinds, platforms } from "./discoveryScope";
import { ReportHistory } from "./ReportComposer";
import { jobStatusText, type useLiveResearchJobs } from "./useLiveResearchJobs";

export const STARTER_CASES = [
  {
    tag: "选品痛点",
    title: "水瓶防漏与清洗摩擦挖掘",
    desc: "五分桶痛点 · 品牌迁移流向 · 硬性排除条件",
    params: { q: "water bottle", platform: "reddit", days: "30" },
  },
  {
    tag: "竞品对照",
    title: "Astra vs Opus 场景优劣对比",
    desc: "候选极性矩阵 · 分属性哑铃图 · 区分词",
    params: { q: "Astra vs Opus", days: "30" },
  },
  {
    tag: "社区异动",
    title: "r/books 近期热议话题与高分串",
    desc: "千帖强度走势 · 主题动量 · 头部帖贡献度",
    params: { community: "books", days: "30" },
  },
] as const;

export function DiscoveryLeftRail({
  researchGroups,
  history,
  activeJobId,
  activeResearchId,
  isAuthenticated,
  onSignIn,
}: {
  researchGroups: readonly Job[][];
  history: ReturnType<typeof useLiveResearchJobs>["history"];
  activeJobId: string | null;
  activeResearchId: string | null;
  isAuthenticated: boolean;
  onSignIn: () => void;
}) {
  const [tab, setTab] = useState<"recent" | "templates" | "reports">("recent");

  return (
    <aside className="flex h-full flex-col bg-[var(--color-sidebar)]/55 text-[12.5px]">
      <div className="border-b border-[var(--color-border-subtle)] p-2.5">
        <SlidingPillTabs
          groupId="discovery-rail-tab"
          size="xs"
          ariaLabel="研究导航切换"
          value={tab}
          onChange={setTab}
          className="grid w-full grid-cols-3"
          options={[
            { value: "recent", label: "所有研究" },
            { value: "templates", label: "快捷范例" },
            { value: "reports", label: "历史报告" },
          ]}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
        {tab === "templates" ? (
          <div className="space-y-2">
            {STARTER_CASES.map((c) => (
              <Link key={c.title} to={`/explore?${new URLSearchParams(c.params).toString()}`} className="block rounded-[var(--radius-tile)] border border-[var(--color-border)] bg-[var(--color-paper)] p-2.5 hover:border-[var(--color-primary)]">
                <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-[var(--color-primary)]"><Sparkles className="size-3" />{c.tag}</span>
                <div className="mt-1 font-medium text-[var(--color-ink)]">{c.title}</div>
                <div className="mt-0.5 text-[11px] text-[var(--color-ink-muted)]">{c.desc}</div>
              </Link>
            ))}
          </div>
        ) : tab === "recent" ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between px-1 text-[11px] text-[var(--color-ink-muted)]">
              <span className="inline-flex items-center gap-1"><History className="size-3" />所有研究{isAuthenticated && !history.isPending && !history.isError ? ` · ${researchGroups.length}${history.hasNextPage ? "+" : ""}` : ""}</span>
              <Link to="/collect?tab=jobs" className="text-[var(--color-primary)] hover:underline">采集任务 ↗</Link>
            </div>
            {isAuthenticated && history.isError && !history.isFetchNextPageError && (
              <button type="button" disabled={history.isFetching} className="p-2 text-[var(--color-primary)] hover:underline" onClick={() => void history.refetch()}>
                {history.accessDenied ? "研究访问权限已变更，点击重新验证" : researchGroups.length ? "研究历史刷新失败，点击重试" : "研究历史加载失败，点击重试"}
              </button>
            )}
            {researchGroups.length > 0 ? (
              <div className="space-y-1">
                {researchGroups.map((g) => {
                  const j = g[0];
                  if (!j) return null;
                  const active =
                    Boolean(activeResearchId && j.researchId === activeResearchId) ||
                    Boolean(
                      activeJobId &&
                        (g.some((row) => row.id === activeJobId) ||
                          j.researchRuns?.some((r) => r.id === activeJobId)),
                    );
                  const groupPlatforms = j.researchPlatforms?.length
                    ? j.researchPlatforms
                    : [...new Set(g.map((x) => x.platform))];
                  const platformLabel =
                    groupPlatforms.includes("reddit") && groupPlatforms.includes("x")
                      ? "Reddit+X"
                      : groupPlatforms.includes("x")
                        ? "X"
                        : "Reddit";
                  const runCount = Math.max(j.researchJobCount ?? 1, g.length);
                  const totalItems =
                    j.researchTotalItems ??
                    g.reduce((s, x) => s + (x.uniqueItems ?? x.recordsProcessed), 0);
                  const statusLabel =
                    (j.researchActiveCount ?? 0) > 0 ? "采集中" : jobStatusText(j);
                  const href = j.researchId
                    ? `/explore?researchId=${j.researchId}`
                    : `/explore?liveJob=${j.id}`;
                  return (
                    <Link
                      key={j.researchId ?? j.id}
                      to={href}
                      aria-current={active ? "page" : undefined}
                      className={`flex items-center justify-between gap-2 rounded-[var(--radius-control)] px-2.5 py-2 ${active ? "bg-[var(--color-accent-soft)] font-semibold text-[var(--color-primary)]" : "hover:bg-[var(--color-paper)]"}`}
                    >
                      <div className="min-w-0">
                        <div className="truncate font-medium text-[var(--color-ink)]">
                          {cleanResearchLabel(j.researchKeyword || j.sourceLabel) || j.sourceLabel}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-[var(--color-ink-muted)]">
                          <span className="rounded bg-[var(--color-inset)] px-1.5 text-[10px] font-medium text-[var(--color-ink-secondary)]">
                            {platformLabel}
                          </span>
                          <time dateTime={j.createdAt} className="shrink-0 whitespace-nowrap tabular-nums">{dateLabel(j.createdAt)}</time>
                          <span className="whitespace-nowrap">{statusLabel}</span>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-0.5 font-mono text-[11px] tabular-nums text-[var(--color-ink-secondary)]">
                        <span>{totalItems.toLocaleString("zh-CN")}</span>
                        {runCount > 1 ? (
                          <span className="rounded bg-[var(--color-inset)] px-1 font-sans text-[9.5px] font-medium text-[var(--color-ink-muted)]">
                            · {runCount}次
                          </span>
                        ) : null}
                      </div>
                    </Link>
                  );
                })}
                {history.hasNextPage && (
                  <button type="button" disabled={history.isFetching} className="w-full p-2 text-[var(--color-primary)] hover:underline" onClick={() => void history.fetchNextPage()}>
                    {history.isFetchingNextPage ? "正在加载…" : history.isFetchNextPageError ? "更多研究加载失败，点击重试" : "加载更多研究"}
                  </button>
                )}
              </div>
            ) : !isAuthenticated ? (
              <div className="surface-card space-y-2.5 p-3.5">
                <p className="text-[12px] font-semibold text-[var(--color-ink)]">登录同步所有研究</p>
                <p className="text-[11.5px] leading-relaxed text-[var(--color-ink-muted)]">登录后自动展示个人历史研究与抓取结果。</p>
                <Button size="sm" variant="primary" icon={<LogIn className="size-3.5" />} className="w-full" onClick={onSignIn}>立即登录</Button>
              </div>
            ) : history.isError ? null : <p role="status" className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-paper)] p-3 text-[11.5px] text-[var(--color-ink-muted)]">{history.isPending ? "正在加载所有研究…" : "暂无研究记录，可在上方输入关键词或点击“联网补采”。"}</p>}
          </div>
        ) : isAuthenticated ? <ReportHistory /> : (
          <div className="surface-card space-y-2.5 p-3.5">
            <p className="text-[12px] font-semibold text-[var(--color-ink)]">登录查看历史报告</p>
            <p className="text-[11.5px] leading-relaxed text-[var(--color-ink-muted)]">已生成的趋势、痛点与 A vs B 对照报告集中保存在此。</p>
            <Button size="sm" variant="primary" icon={<LogIn className="size-3.5" />} className="w-full" onClick={onSignIn}>立即登录</Button>
          </div>
        )}
      </div>
    </aside>
  );
}

export function DiscoveryTopBar({
  queryText,
  platform,
  kind,
  days,
  isHistory,
  propagationMode,
  livePanelOpen,
  onSubmitQuery,
  onChangeFilter,
  onToggleLivePanel,
}: {
  queryText: string;
  platform?: string;
  kind?: string;
  days?: number;
  isHistory: boolean;
  propagationMode: string;
  livePanelOpen: boolean;
  onSubmitQuery: (q: string) => void;
  onChangeFilter: (fields: Record<string, string>) => void;
  onToggleLivePanel: () => void;
}) {
  const [draft, setDraft] = useState(queryText);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterCount = (platform ? 1 : 0) + (kind ? 1 : 0) + (propagationMode !== "all" ? 1 : 0);

  return (
    <div className="flex flex-1 flex-wrap items-center justify-between gap-2 text-[12px]">
      <form
        className="flex min-w-[220px] flex-1 items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          const trimmed = draft.trim();
          if (trimmed.toLowerCase().startsWith("r/")) {
            onChangeFilter({ community: trimmed.slice(2), q: "", liveJob: "", researchId: "", channel: "", batchIds: "", day: "" });
          } else {
            onSubmitQuery(trimmed);
          }
        }}
      >
        <div className="flex min-w-0 max-w-[460px] flex-1 items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--color-border-strong)] bg-[var(--color-paper)] px-2.5 py-1.5 focus-within:border-[var(--color-primary)]">
          <Search className="size-3.5 shrink-0 text-[var(--color-ink-muted)]" />
          <input
            type="search"
            aria-label="研究关键词或社区"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="输入关键词、r/社区 或 A vs B，回车即出图…"
            className="min-w-0 flex-1 bg-transparent text-[12.5px] text-[var(--color-ink)] outline-none"
          />
        </div>
        <button type="submit" className="cursor-pointer rounded-[var(--radius-control)] bg-[var(--color-primary)] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--color-primary-hover)]">
          研究
        </button>
      </form>

      <div className="flex flex-wrap items-center gap-1.5">
        <SlidingPillTabs
          groupId="discovery-days-pill"
          size="xs"
          ariaLabel="时间窗"
          value={days ? String(days) : ""}
          onChange={(d) => onChangeFilter({ days: d })}
          options={[...(isHistory ? [{ value: "", label: "全部" }] : []), { value: "7", label: "7D" }, { value: "30", label: "30D" }, { value: "90", label: "90D" }]}
        />

        <div className="relative">
          <button type="button" aria-expanded={filtersOpen} onClick={() => setFiltersOpen((v) => !v)} className={`inline-flex cursor-pointer items-center gap-1 rounded-[var(--radius-control)] border px-2.5 py-1 text-[12px] font-medium ${filterCount > 0 || filtersOpen ? "border-[var(--color-primary)] bg-[var(--color-accent-soft)] text-[var(--color-primary)]" : "border-[var(--color-border)] bg-[var(--color-paper)] text-[var(--color-ink-secondary)]"}`}>
            <SlidersHorizontal className="size-3.5" />
            <span>筛选{filterCount > 0 ? ` (${filterCount})` : ""}</span>
            <ChevronDown className="size-3" />
          </button>
          {filtersOpen ? (
            <div className="absolute right-0 z-30 mt-1.5 w-[260px] space-y-2.5 rounded-[var(--radius-panel)] border border-[var(--color-border-strong)] bg-[var(--color-paper)] p-3 text-[12px] shadow-[var(--shadow-float)]">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-[var(--color-ink-muted)]">平台来源</span>
                <select aria-label="平台筛选" value={platform ?? ""} onChange={(e) => onChangeFilter({ platform: e.target.value, community: "" })} className="w-full rounded-[var(--radius-control)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-2 py-1.5">
                  <option value="">全部平台</option>
                  {Object.entries(platforms).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-[var(--color-ink-muted)]">内容类型</span>
                <select aria-label="类型筛选" value={kind ?? ""} onChange={(e) => onChangeFilter({ kind: e.target.value })} className="w-full rounded-[var(--radius-control)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-2 py-1.5">
                  <option value="">全部类型</option>
                  {Object.entries(kinds).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-[var(--color-ink-muted)]">传播去重</span>
                <select aria-label="传播去重模式" value={propagationMode} onChange={(e) => onChangeFilter({ propagation: e.target.value === "all" ? "" : e.target.value })} className="w-full rounded-[var(--radius-control)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-2 py-1.5">
                  <option value="all">全部样本</option>
                  <option value="original_and_quotes">原创 + 引用</option>
                  <option value="independent_only">仅独立声量</option>
                </select>
              </label>
              <div className="flex items-center justify-between pt-1">
                <button type="button" onClick={() => { onChangeFilter({ platform: "", kind: "", propagation: "" }); setFiltersOpen(false); }} className="cursor-pointer text-[11.5px] text-[var(--color-ink-muted)]">重置</button>
                <button type="button" onClick={() => setFiltersOpen(false)} className="cursor-pointer rounded-md bg-[var(--color-primary)] px-2.5 py-1 text-[11.5px] font-medium text-white">完成</button>
              </div>
            </div>
          ) : null}
        </div>

        <button type="button" aria-pressed={livePanelOpen} onClick={onToggleLivePanel} className={`inline-flex cursor-pointer items-center gap-1 rounded-[var(--radius-control)] border px-2.5 py-1 text-[12px] font-medium ${livePanelOpen ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-white" : "border-[var(--color-border)] bg-[var(--color-paper)] text-[var(--color-ink)] hover:border-[var(--color-primary)]"}`}>
          <Globe2 className="size-3.5" />
          <span>{livePanelOpen ? "收起补采" : "联网补采"}</span>
        </button>
      </div>
    </div>
  );
}
