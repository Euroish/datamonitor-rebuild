import { ArrowUpRight, Globe2, History, Search, SlidersHorizontal, Sparkles } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { dateLabel, type Job } from "./collectionModel";
import { kinds, platforms } from "./discoveryScope";
import { ReportHistory } from "./ReportComposer";
import { jobStatusText } from "./useLiveResearchJobs";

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
  recentGroups,
  activeJobId,
  isAuthenticated,
}: {
  recentGroups: readonly Job[][];
  activeJobId: string | null;
  isAuthenticated: boolean;
}) {
  return (
    <aside className="flex h-full flex-col divide-y divide-[var(--color-border-subtle)] overflow-y-auto bg-[var(--color-surface-muted)] text-[12.5px]">
      <div className="p-3">
        <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-[var(--color-ink-tertiary)] uppercase">
          <Sparkles className="h-3.5 w-3.5 text-[var(--color-accent)]" />
          研究范例模板
        </div>
        <div className="space-y-1.5">
          {STARTER_CASES.map((c) => (
            <Link
              key={c.title}
              to={`/explore?${new URLSearchParams(c.params).toString()}`}
              className="block rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] p-2.5 transition-colors hover:border-[var(--color-accent)]"
            >
              <span className="text-[10.5px] font-semibold text-[var(--color-accent)]">{c.tag}</span>
              <div className="mt-0.5 font-medium text-[var(--color-ink)]">{c.title}</div>
              <div className="mt-0.5 text-[11px] text-[var(--color-ink-tertiary)]">{c.desc}</div>
            </Link>
          ))}
        </div>
      </div>

      <div className="p-3">
        <div className="mb-2 flex items-center justify-between text-[11px] font-semibold tracking-wider text-[var(--color-ink-tertiary)] uppercase">
          <span className="inline-flex items-center gap-1">
            <History className="h-3.5 w-3.5" /> 近期联网研究
          </span>
          <Link to="/collect?tab=jobs" className="text-[var(--color-accent)] hover:underline">
            全部 ↗
          </Link>
        </div>
        {recentGroups.length > 0 ? (
          <div className="space-y-1">
            {recentGroups.slice(0, 8).map((g) => {
              const j = g[0]!;
              const active = g.some((row) => row.id === activeJobId);
              const dual = g.some((row) => row.platform !== j.platform);
              return (
                <Link
                  key={j.id}
                  to={`/explore?liveJob=${j.id}`}
                  aria-current={active ? "page" : undefined}
                  className={`flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-[12px] ${
                    active
                      ? "bg-[var(--color-accent-soft)] font-semibold text-[var(--color-accent-ink)]"
                      : "hover:bg-[var(--color-surface-hover)]"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium">
                      {j.researchKeyword || j.sourceLabel.replace(/^(Reddit · |Subreddit: |X: )/i, "")}
                    </div>
                    <div className="text-[10.5px] text-[var(--color-ink-tertiary)]">
                      {dual ? "Reddit+X" : j.platform} · {dateLabel(j.createdAt).slice(5, 10)} · {jobStatusText(j)}
                    </div>
                  </div>
                  <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--color-ink-secondary)]">
                    {g.length > 1 ? `${g.length}批` : j.recordsProcessed.toLocaleString()}
                  </span>
                </Link>
              );
            })}
          </div>
        ) : (
          <p className="text-[11.5px] text-[var(--color-ink-tertiary)]">
            {isAuthenticated ? "暂无近期联网采集批次。" : "登录后可同步个人历史采集与报告。"}
          </p>
        )}
      </div>

      {isAuthenticated && (
        <div className="p-3">
          <div className="mb-2 flex items-center justify-between text-[11px] font-semibold tracking-wider text-[var(--color-ink-tertiary)] uppercase">
            <span>已存分析报告</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </div>
          <ReportHistory />
        </div>
      )}
    </aside>
  );
}

export function DiscoveryTopBar({
  queryText,
  platform,
  kind,
  days,
  propagationMode,
  onSubmitQuery,
  onChangeFilter,
  onOpenLiveQuote,
  onOpenComposer,
}: {
  queryText: string;
  platform?: string;
  kind?: string;
  days: number;
  propagationMode: string;
  onSubmitQuery: (q: string) => void;
  onChangeFilter: (fields: Record<string, string>) => void;
  onOpenLiveQuote: () => void;
  onOpenComposer: () => void;
}) {
  const [draft, setDraft] = useState(queryText);

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[12px]">
      <form
        className="flex min-w-[260px] flex-1 items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          onSubmitQuery(draft.trim());
        }}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2.5 py-1.5">
          <Search className="h-3.5 w-3.5 shrink-0 text-[var(--color-ink-tertiary)]" />
          <input
            type="search"
            aria-label="研究关键词或社区"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="输入关键词、r/社区 或 A vs B 对照回车即刻出图…"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--color-ink)] outline-none"
          />
        </div>
        <button
          type="submit"
          className="rounded-lg bg-[var(--color-ink)] px-3 py-1.5 text-[12px] font-medium text-[var(--color-canvas)] hover:opacity-90"
        >
          检索库存
        </button>
      </form>

      <div className="flex flex-wrap items-center gap-1.5">
        <select
          aria-label="平台筛选"
          value={platform ?? ""}
          onChange={(e) => onChangeFilter({ platform: e.target.value, community: "" })}
          className="rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] px-2 py-1"
        >
          <option value="">全部平台</option>
          {Object.entries(platforms).map(([k, v]) => (
            <option key={k} value={k}>{v}</option>
          ))}
        </select>

        <select
          aria-label="类型筛选"
          value={kind ?? ""}
          onChange={(e) => onChangeFilter({ kind: e.target.value })}
          className="rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] px-2 py-1"
        >
          <option value="">全部类型</option>
          {Object.entries(kinds).map(([k, v]) => (
            <option key={k} value={k}>{v}</option>
          ))}
        </select>

        <div className="inline-flex rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] p-0.5">
          {[7, 30, 90].map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={days === d}
              onClick={() => onChangeFilter({ days: String(d) })}
              className={`rounded px-2 py-0.5 text-[11.5px] font-medium tabular-nums ${
                days === d ? "bg-[var(--color-surface-elevated)] text-[var(--color-ink)] shadow-xs" : "text-[var(--color-ink-tertiary)]"
              }`}
            >
              {d}D
            </button>
          ))}
        </div>

        <select
          aria-label="传播去重模式"
          value={propagationMode}
          onChange={(e) => onChangeFilter({ propagation: e.target.value === "all" ? "" : e.target.value })}
          className="rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] px-2 py-1 text-[11.5px]"
        >
          <option value="all">传播: 全部样本</option>
          <option value="original_and_quotes">传播: 原创+引用</option>
          <option value="independent_only">传播: 仅独立声量</option>
        </select>

        <button
          type="button"
          onClick={onOpenLiveQuote}
          className="inline-flex items-center gap-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2.5 py-1 font-medium text-[var(--color-ink)] hover:border-[var(--color-accent)]"
        >
          <Globe2 className="h-3.5 w-3.5 text-[var(--color-accent)]" /> 联网补采
        </button>

        <button
          type="button"
          onClick={onOpenComposer}
          className="inline-flex items-center gap-1 rounded-md border border-[var(--color-border-subtle)] px-2 py-1 text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
          title="自定义分析模块与参数"
        >
          <SlidersHorizontal className="h-3.5 w-3.5" /> 高级配置
        </button>
      </div>
    </div>
  );
}
