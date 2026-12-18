import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState, useRef, useEffect } from "react";
import { Link } from "react-router";
import { apiRequest } from "@/api/client";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { ReportPlot } from "./ReportPlot";
import { Button } from "@/ui/Button";
import { Drawer } from "@/ui/Drawer";
import {
  moduleInfo,
  reportRows,
  stamp,
  type Result,
  type ModuleId,
  type Ref,
} from "./reportModel";

type ContextItem = {
  content_id: string;
  body: string | null;
  title: string | null;
};
type Passage = {
  contentId: string;
  platform: string;
  community: string | null;
  publishedAt: string | null;
  title: string | null;
  body: string | null;
  parents: ContextItem[];
  storedComments: ContextItem[];
  storedCommentCount: number;
  reference: {
    field: string;
    projectionSha256: string;
    start: number;
    end: number;
    text: string;
  };
};
function PassageText({ p }: { p: Passage }) {
  const { start, end, field, text } = p.reference,
    source = (field === "title" ? p.title : p.body) ?? "";
  const [hash, setHash] = useState("");
  useEffect(() => {
    let active = true;
    void crypto.subtle
      .digest("SHA-256", new TextEncoder().encode(source))
      .then((buf) => {
        if (active)
          setHash(
            Array.from(new Uint8Array(buf), (b) =>
              b.toString(16).padStart(2, "0"),
            ).join(""),
          );
      });
    return () => {
      active = false;
    };
  }, [source]);
  return hash === p.reference.projectionSha256 &&
    source.slice(start, end) === text ? (
    <p>
      {start > 80 ? "…" : ""}
      {source.slice(Math.max(0, start - 80), start)}
      <mark>{source.slice(start, end)}</mark>
      {source.slice(end, end + 100)}
      {end + 100 < source.length ? "…" : ""}
    </p>
  ) : (
    <p>{source.slice(0, 400)}</p>
  );
}
function Evidence({
  reference,
  title,
  close,
  inline,
}: {
  reference: Ref;
  title: string;
  close: () => void;
  inline: boolean;
}) {
  const { authGeneration } = useAuthSession();
  const [sort, setSort] = useState("relevance");
  const q = useInfiniteQuery({
    queryKey: ["report-evidence", authGeneration, reference, sort],
    initialPageParam: null as string | null,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal, pageParam }) =>
      (
        await apiRequest<{
          total: number;
          items: Passage[];
          next: string | null;
        }>("/analytics/evidence", {
          query: {
            ref: JSON.stringify(reference),
            after: pageParam,
            sort,
            limit: 8,
          },
          signal,
          heavy: true,
          authGeneration,
        })
      ).data,
    getNextPageParam: (p) => p.next ?? undefined,
  });
  const closeBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (inline) closeBtn.current?.focus();
  }, [inline, reference]);
  const content = (
    <>
      <label className="rf-meta">
        入样原文 · 排序{" "}
        <select
          className="rounded-md bg-[var(--color-inset)] p-1.5"
          value={sort}
          onChange={(e) => setSort(e.target.value)}
        >
          <option value="relevance">原始顺序</option>
          <option value="time">最新优先</option>
          <option value="score">互动优先</option>
        </select>
      </label>
      {q.isError ? (
        <p role="alert">原文暂不可读。{q.error.message}</p>
      ) : q.isPending ? (
        <p role="status">正在读取原文…</p>
      ) : (
        <>
          <p role="status" className="rf-meta">
            共 {q.data.pages[0]!.total} 处引用 · 同一内容可多次命中
          </p>
          {q.data.pages
            .flatMap((p) => p.items)
            .map((p, i) => (
              <article className="rf-passage" key={p.contentId + i}>
                <small>
                  {[p.platform, p.community, p.publishedAt?.slice(0, 10)]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
                <h3>
                  <Link to={"/read?item=" + p.contentId}>
                    {p.title || "打开这条内容"} ↗
                  </Link>
                </h3>
                <PassageText p={p} />
                {p.parents.length > 0 && (
                  <details>
                    <summary>上文 · 可能来自窗口外</summary>
                    {p.parents.map((a) => (
                      <p key={a.content_id}>
                        <Link to={"/read?item=" + a.content_id}>
                          {a.body || a.title} ↗
                        </Link>
                      </p>
                    ))}
                  </details>
                )}
                {p.storedComments?.length > 0 && (
                  <details>
                    <summary>
                      已收录回复 {p.storedCommentCount} 条 · 展示{" "}
                      {p.storedComments.length} 条
                    </summary>
                    {p.storedComments.map((a) => (
                      <p key={a.content_id}>
                        <Link to={"/read?item=" + a.content_id}>
                          {a.body || a.title} ↗
                        </Link>
                      </p>
                    ))}
                  </details>
                )}
              </article>
            ))}
          {q.hasNextPage && (
            <Button
              disabled={q.isFetchingNextPage}
              onClick={() => q.fetchNextPage()}
            >
              继续阅读原文
            </Button>
          )}
        </>
      )}
    </>
  );
  return inline ? (
    <aside
      className="rf-evidence"
      aria-label="原文栏"
      onKeyDown={(e) => {
        if (e.key === "Escape") close();
      }}
    >
      <header>
        <h3>{title}</h3>
        <button ref={closeBtn} onClick={close}>
          收起原文
        </button>
      </header>
      {content}
    </aside>
  ) : (
    <Drawer
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
      title={title}
      footer={
        <Button onClick={close} size="sm">
          返回所选数据点
        </Button>
      }
      description="以下原文来自本次报告的冻结样本。"
    >
      {content}
    </Drawer>
  );
}
export function ReportResults({
  id,
  moduleId,
  resultId,
  focus,
}: {
  id: string;
  moduleId: ModuleId;
  resultId: string;
  focus: boolean;
}) {
  const { authGeneration } = useAuthSession();
  const q = useQuery({
    queryKey: ["report-result", id, moduleId, resultId, authGeneration],
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<Result>(`/analytics/runs/${id}/results`, {
          query: { module: moduleId },
          signal,
          authGeneration,
          heavy: true,
        })
      ).data,
  });
  const [wide, setWide] = useState(
    () => window.matchMedia("(min-width:1180px)").matches,
  );
  useEffect(() => {
    const mq = window.matchMedia("(min-width:1180px)");
    const sync = () => setWide(mq.matches);
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  const [ref, setRef] = useState<{ value: Ref; label: string } | null>(null),
    origin = useRef<HTMLElement | null>(null);
  const [table, setTable] = useState(false);
  if (q.isError)
    return (
      <section className="rf-sheet">
        <h2>{moduleInfo[moduleId][0]}</h2>
        <p role="alert">报告内容暂不可读：{q.error.message}</p>
        <Button onClick={() => q.refetch()}>重新读取</Button>
      </section>
    );
  if (q.isPending)
    return (
      <section className="rf-sheet" aria-busy="true">
        正在读取{moduleInfo[moduleId][0]}…
      </section>
    );
  const r = q.data,
    m = r.modules[0],
    c = r.scopeCoverage,
    { summary, rows } = reportRows(m, r.window);
  const basis = {
    published: "按发布时间",
    collected: "按收录时间",
    published_at_or_first_seen: "按发布时间，缺失时取首次收录时间",
  }[r.resolvedScope.timeBasis];
  const scope =
    r.resolvedScope.communities?.join("、") ||
    r.resolvedScope.platforms?.join("、") ||
    (r.resolvedScope.universe === "baseline30"
      ? "基线 30 社区"
      : "当前授权范围");
  const refs = new Map(m.evidenceRefs.map((x) => [x.nodeId, x]));
  const open = (node: string, label: string) => {
    const value = refs.get(node);
    if (value) {
      origin.current = document.activeElement as HTMLElement;
      setRef({ value, label });
    }
  };
  return (
    <div className={ref && wide && focus ? "rf-with-evidence" : ""}>
      <section className="rf-sheet">
        <header>
          <div className="rf-kicker">
            <span>{moduleInfo[moduleId][0]}</span>
            {r.freshness.state === "stale" && (
              <span>上次统计 · {stamp(r.snapshotAt)} UTC</span>
            )}
          </div>
          <h2 className="rf-finding">{summary}</h2>
          <p className="rf-meta">
            {scope} · {basis}
          </p>
          <p className="rf-meta">
            {stamp(r.window.from)} — {stamp(r.window.to)} UTC
          </p>
          <dl className="rf-coverage">
            <div>
              <dt>范围内收录</dt>
              <dd>
                {c.totalScopedCount.toLocaleString()} <small>条</small>
              </dd>
            </div>
            <div>
              <dt>有效文本</dt>
              <dd>
                {m.coverage.eligibleTextCount.toLocaleString()}{" "}
                <small>条</small>
              </dd>
            </div>
            <div>
              <dt>{r.execution.coverage==="all" ? "全量输入" : "抽样输入"}</dt>
              <dd>
                {m.coverage.selectedCount.toLocaleString()} <small>条</small>
              </dd>
            </div>
          </dl>
          <p className="rf-meta">
            {c.storedPosts} 帖 · {c.storedComments} 条评论 · {c.storedArticles} 篇文章。
            {r.execution.coverage==="all" && m.coverage.complete && m.coverage.fullText && m.coverage.selectedCount===c.totalScopedCount
              ? "已纳入全部匹配记录的完整文本。" : "实际输入 "+m.coverage.selectedCount+" 条。"}
            {m.moduleId==="evidence" && "当前页只展示部分原文，可继续翻页查证。"}
          </p>
          {c.supplement && (
            <p className="rf-meta">
              补采命中 {c.supplement.matchedCount} 条 · 其余存量{" "}
              {c.otherStoredCount} 条 · 样本含补采 {c.supplement.selectedCount}{" "}
              条
            </p>
          )}
          {m.coverage.truncatedByByteBudget && (
            <p className="rf-meta">样本已达文本容量上限</p>
          )}
        </header>
        {m.moduleId === "evidence" ? (
          <div>
            {m.data.items.map((p) => (
              <Link
                className="rf-document"
                to={"/read?item=" + p.id}
                key={p.id}
              >
                <small>
                  {[p.platform, p.community, p.ts?.slice(0, 10)]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
                {p.title || p.body?.slice(0, 140) || "查看原文"} ↗
              </Link>
            ))}
            {!m.data.items.length && <p>这个窗口内没有匹配原文。</p>}
          </div>
        ) : rows.length ? (
          <>
            <div className="rf-chart-actions">
              <span className="rf-meta">
                {m.moduleId === "trends" || m.moduleId === "facets"
                  ? "范围计数"
                  : r.execution.coverage==="all" ? "全部匹配记录" : "抽样分析"}
                {refs.size > 1 ? " · 选择有引用的分组核对原文" : ""}
              </span>
              <Button
                size="xs"
                variant="secondary"
                aria-pressed={!table}
                onClick={() => setTable(false)}
              >
                图形
              </Button>
              <Button
                size="xs"
                variant="secondary"
                aria-pressed={table}
                onClick={() => setTable(true)}
              >
                同值表
              </Button>
            </div>
            <ReportPlot
              module={m}
              rows={rows}
              open={open}
              selected={ref?.value.nodeId}
              table={table}
              window={r.window}
            />
          </>
        ) : (
          <p className="rf-empty">当前范围没有可展示的分组。</p>
        )}
        <div className="rf-foot">
          <details>
            <summary>数据与出处</summary>
            <dl>
              {Object.entries({
                范围内收录: `${c.totalScopedCount} 条（帖子 ${c.storedPosts} · 评论 ${c.storedComments} · 文章 ${c.storedArticles}）`,
                "有效文本 / 入样": `${m.coverage.eligibleTextCount} / ${m.coverage.selectedCount} 条`,
                ...(c.supplement
                  ? {
                      补采归因: `范围命中 ${c.supplement.matchedCount} 条 · 其余存量 ${c.otherStoredCount} 条 · 入样命中 ${c.supplement.selectedCount} 条`,
                    }
                  : {}),
                全网覆盖率: "未知",
                统计范围: scope,
                ...(m.moduleId === "topics" && m.data.solver
                  ? {
                      主题建模: `迭代 ${m.data.solver.nIter} 次 · ${m.data.solver.converged ? "已收敛" : "未收敛"}`,
                    }
                  : {}),
                输入快照: r.inputSnapshotId,
                快照时间: stamp(r.snapshotAt) + " UTC",
                方法版本: m.methodVersion,
              }).map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </details>
          {refs.has("scope") && m.coverage.selectedCount > 0 && (
            <Button size="xs" onClick={() => open("scope", "入样原文")}>
              查看入样原文
            </Button>
          )}
        </div>
      </section>
      {ref && (
        <Evidence
          key={ref.value.nodeId}
          inline={wide && focus}
          reference={ref.value}
          title={ref.label}
          close={() => {
            setRef(null);
            requestAnimationFrame(() => origin.current?.focus());
          }}
        />
      )}
    </div>
  );
}
