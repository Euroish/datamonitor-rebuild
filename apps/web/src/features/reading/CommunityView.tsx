import { useInfiniteQuery, useQueries, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { CommunityPage, CommunityClock } from "@contracts/community";
import type { ContentListResponse } from "@/api/contracts";
import { apiRequest, ApiError } from "@/api/client";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { EditorialBars } from "@/viz/EditorialCharts";
import { Button } from "@/ui/Button";
import {
  DAY,
  communityName,
  compareTags,
  supplyLabel,
  coverage,
  points,
  withinDay,
  type Stored,
  type Published,
  type Range,
  type Report,
} from "./community";
import { ReadingLink } from "./ReadingLink";
import { useCommunityUpdate } from "./CommunityUpdate";

const muted = "text-sm text-[var(--color-ink-muted)]";
const field = "min-w-0 rounded-lg bg-[var(--color-inset)] p-2 text-sm";
const path = (name: string) =>
  "/intelligence/communities/" + encodeURIComponent(name);
const format = (n: number | null) => (n === null ? "缺测" : n.toLocaleString());
type Kind = "post" | "comment";
const utc = (time: string) => time.slice(0,16).replace("T"," ") + " UTC";

export function CommunityView({ subreddit }: { subreddit: string }) {
  const [params, set] = useSearchParams();
  const { authGeneration, status } = useAuthSession();
  const [now] = useState(Date.now);
  const at = Number(params.get("at"));
  const end = at >= DAY * 91 && at <= now + DAY ? at : now;
  const days = [7, 90].includes(Number(params.get("days")))
    ? Number(params.get("days"))
    : 30;
  const to = new Date(end).toISOString();
  const start = Date.parse(params.get("from") ?? "");
  const custom = start < end && end - start <= 90 * DAY;
  const from = new Date(custom ? start : end - days * DAY).toISOString();
  useEffect(() => {
    if (!params.has("at"))
      set(
        (p) => {
          p.set("at", String(now));
          return p;
        },
        { replace: true },
      );
  }, [params, set, now]);
  if (status === "loading") return <p role="status">正在确认可见范围…</p>;
  return (
    <Workspace
      key={[subreddit, authGeneration, from, to].join(":")}
      name={subreddit.toLowerCase()}
      range={{ from, to }}
      live={!custom}
    />
  );
}

function Workspace({
  name,
  range,
  live,
}: {
  name: string;
  range: Range;
  live: boolean;
}) {
  const { authGeneration, isAuthenticated, openAuthPrompt } = useAuthSession();
  const [params, set] = useSearchParams();
  function change(fields: Record<string, string | null>) {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(fields))
      if (v) next.set(k, v);
      else next.delete(k);
    if (!("thread" in fields) && ["kind","day","tag","at"].some(k => k in fields)) next.delete("thread");
    set(next);
  }
  const peers = [
    ...new Set(
      (params.get("peers") ?? "")
        .split(",")
        .map(communityName)
        .filter((s): s is string => !!s && s !== name),
    ),
  ].slice(0, 4);
  const selected = params.get("day");
  const day = selected && /^\d{4}-\d{2}-\d{2}$/.test(selected) &&
    Date.parse(selected) < Date.parse(range.to) &&
    Date.parse(selected) + DAY > Date.parse(range.from) ? selected : undefined;
  const update = useCommunityUpdate(name, range, day, params.get("kind") === "comment");
  const timeBasis: CommunityClock = params.get("timeBasis") === "published_at_or_first_seen"
    ? "published_at_or_first_seen" : "published";
  const reports = useQueries({
    queries: [name, ...peers].map((sub) => ({
      queryKey: [
        "community",
        authGeneration,
        sub,
        range, timeBasis,
        sub === name ? update.version : null,
      ],
      retry: false,
      staleTime: 60000,
      queryFn: async ({ signal }: { signal: AbortSignal }) =>
        (
          await apiRequest<Report>(path(sub), {
            authGeneration,
            query: { ...range, timeBasis },
            signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
          })
        ).data,
    })),
  });
  const main = reports[0]!,
    report = main.data;
  const available = reports.flatMap((q) => (q.data ? [q.data] : []));
  const kind: Kind =
    isAuthenticated && params.get("kind") === "comment" ? "comment" : "post";
  const trend = report ? points(report) : [];
  const tag = isAuthenticated && kind === "post" && !day ? params.get("tag") : null;
  const selection = { day: null, tag: null };
  const scope = report ? coverage(report.window, trend) : null;
  const view = useRef<HTMLElement>(null);
  useEffect(() => {
    const root = view.current;
    const main = root?.closest("main");
    if (!root || !main || !report) return;
    const key = "community-layout:" + location.pathname + location.search;
    const saved = sessionStorage.getItem(key);
    if (saved) {
      sessionStorage.removeItem(key);
      const { top, panels } = JSON.parse(saved);
      root.querySelectorAll("details").forEach((panel, i) => { panel.open = panels.includes(i); });
      main.scrollTop = top;
      const observer = new ResizeObserver(() => {
        main.scrollTop = top;
        if (main.scrollTop >= top - 1) observer.disconnect();
      });
      observer.observe(root);
      const stop = () => observer.disconnect();
      main.addEventListener("wheel", stop, {once:true});
      main.addEventListener("touchstart", stop, {once:true});
      window.setTimeout(stop, 3000);
    }
    const save = () => sessionStorage.setItem(key, JSON.stringify({
      top: main.scrollTop,
      panels: Array.from(root.querySelectorAll("details")).flatMap((p,i) => p.open ? [i] : []),
    }));
    window.addEventListener("pagehide", save);
    return () => window.removeEventListener("pagehide", save);
  }, [report, params]);
  const stored = available.filter((r): r is Stored => !("public" in r));
  const matrix = stored.length > 1 ? compareTags(stored) : null;
  const activity = report && !("public" in report)
    ? day ? trend.find(p => p.day === day)?.activity : report.activity : undefined;
  const thread = kind === "comment" ? activity?.top.find(t => t.postId === params.get("thread")) : undefined;
  const refreshReport = () => void Promise.all(reports.map(q => q.refetch()));
  const refresh = (days: string) =>
    change({ ...selection, from: null, days, at: String(Date.now()) });
  return (
    <section ref={view} className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-sm">
          统计窗口{" "}
          <select
            className={field}
            value={live ? (params.get("days") ?? "30") : "custom"}
            onChange={(e) => refresh(e.target.value)}
          >
            {!live && <option value="custom">自定义</option>}
            {[7, 30, 90].map((d) => (
              <option key={d} value={d}>
                近 {d} 天
              </option>
            ))}
          </select>
        </label>
        <Button
          size="sm"
          disabled={update.busy}
          onClick={() => refresh(params.get("days") ?? "30")}
        >
          {live ? "刷新库存" : "回到最近"}
        </Button>
        <a className="text-sm underline" href="#originals">
          看原文
        </a>
        <details>
          <summary className="cursor-pointer text-sm">指定日期</summary>
          <form
            className="mt-2 flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              const start = String(data.get("start")),
                end = String(data.get("end"));
              const at = Date.parse(end) + DAY;
              const input = e.currentTarget.elements.namedItem(
                "end",
              ) as HTMLInputElement;
              if (
                at <= Date.parse(start) ||
                at - Date.parse(start) > 90 * DAY
              ) {
                input.setCustomValidity("请选择连续 1 至 90 天");
                input.reportValidity();
                return;
              }
              change({
                ...selection,
                from: new Date(start).toISOString(),
                at: String(at),
              });
            }}
          >
            <input
              className={field}
              required
              type="date"
              name="start"
              aria-label="开始日期 UTC"
              onChange={(e) => {
                (
                  e.target.form!.elements.namedItem("end") as HTMLInputElement
                ).setCustomValidity("");
              }}
            />
            <input
              className={field}
              required
              type="date"
              name="end"
              aria-label="结束日期 UTC"
              onChange={(e) => e.target.setCustomValidity("")}
            />
            <Button type="submit" size="sm">
              应用 UTC 日期
            </Button>
          </form>
        </details>
      </div>
      <p className={muted}>
        {range.from.slice(0, 16).replace("T", " ")} 至{" "}
        {range.to.slice(0, 16).replace("T", " ")}（右端不含）UTC ·
        <select aria-label="时间依据" className={field} value={timeBasis}
          onChange={e => change({ timeBasis: e.target.value, thread: null })}>
          <option value="published">按发布时间</option>
          <option value="published_at_or_first_seen">发布优先，缺失按首次发现</option>
        </select>
      </p>
      {!isAuthenticated && (
        <p className={muted}>
          公开可读帖子 · <button className="underline" onClick={() => openAuthPrompt("登录后查看授权评论和保存关注")}>登录查看完整概览与评论</button>
        </p>
      )}
      {main.isPending ? (
        <p role="status">正在读取样本…</p>
      ) : main.isError ? (
        <p role="alert">
          {main.error instanceof ApiError && main.error.status === 404
            ? "本窗暂无已发布样本，可调整日期"
            : "社区统计读取失败"}{" "}
          ·{" "}
          <button className="underline" onClick={() => void main.refetch()}>
            重读库存
          </button>
        </p>
      ) : null}
      {report && scope && (
        <>
          <p className={muted}>
            最近有样本：{scope.last ?? "本窗无记录"} · 完整 0 天 · 部分{" "}
            {scope.partial} 天 · 未观测 {scope.missing} 天（按涉及的 UTC 日期）
          </p>
          {"public" in report ? (
            <h2 className="text-xl">
              公开样本 · {trend.reduce((n, p) => n + p.postCount, 0)} 帖
            </h2>
          ) : (
            <>
              <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-sm">
                <Link className="font-semibold underline" to={"/monitors?community=" + encodeURIComponent(name)}>自动采集 · {supplyLabel[report.collectionState]}</Link>
                <span>最近发帖 {trend.filter(p => p.postCount).at(-1)?.day ?? "本窗未收录"}</span>
                <span>最近回复 {trend.filter(p => p.commentCount).at(-1)?.day ?? "本窗未收录"}</span>
              </div>
              <Summary report={report} />
            </>
          )}
          <p className={muted}>
            首次发现回退 {"public" in report ? report.fallbackCount : report.summary.fallbackCount} 条 ·
            可见库存版本 <code title={report.version}>{report.version.slice(0, 10)}</code>
            {" "}· 每日按 UTC 截取，空白为未观测，零为当日样本内零条
          </p>
          {trend.length > 0 && (
            <>
              <div className={activity ? "grid gap-6 xl:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)]" : ""}>
              <div className="min-w-0 space-y-3">
              <div className="flex flex-wrap gap-3">
                {(isAuthenticated ? ["post", "comment"] : ["post"]).map((k) => (
                  <Button
                    key={k}
                    size="sm"
                    variant={kind === k ? "primary" : "secondary"}
                    aria-pressed={kind === k}
                    onClick={() => change({ kind: k, tag: null })}
                  >
                    {k === "post" ? "帖子" : "评论"}
                  </Button>
                ))}
              </div>
              <EditorialBars
                height={300}
                title={
                  kind === "post"
                    ? "每日可见帖子 · UTC"
                    : "每日可读评论 · UTC"
                }
                items={trend.map((p) => ({
                  key: p.day,
                  label: p.day,
                  missing: p.coverage === "unobserved",
                  canSelect: p.coverage !== "unobserved",
                  value: kind === "post" ? p.postCount : p.commentCount,
                }))}
                selected={day ?? null}
                onSelect={(d) =>
                  change({ day: day === d ? null : d, tag: null })
                }
              />
              </div>
              {activity && (
                <section aria-label="活跃讨论" className="min-w-0 space-y-2 xl:border-l xl:border-[var(--color-border-subtle)] xl:pl-6">
                  <h3 className="font-semibold">{day ?? "本窗"} · {activity.threadCount} 个活跃讨论串</h3>
                  <p className={muted}>
                    按回复时间统计，含旧帖 · 前 {activity.top.length} 串 {activity.top.reduce((n,t) => n + t.replies,0)} 条
                    {" "}· 其余串 {activity.otherReplies} 条 · 根帖缺失或受限，未归组 {activity.ungrouped} 条
                  </p>
                  {activity.top.map(t => (
                    <article key={t.postId} className="border-t border-[var(--color-border-subtle)] py-2">
                      <button className="text-left font-medium hover:underline" aria-pressed={thread === t}
                        onClick={() => {
                          change({ kind: "comment", thread: t.postId, tag: null });
                          requestAnimationFrame(() => document.getElementById("originals")?.focus());
                        }}>
                        {t.title || "查看讨论"} · {t.replies} 条回复 ↓
                      </button>
                      <ReadingLink className="block break-words text-sm hover:underline" to={"/read?item=" + t.replyId}>
                        {t.excerpt} · 查看楼层与上下文 ↗
                      </ReadingLink>
                    </article>
                  ))}
                </section>
              )}
              </div>
              <a className="inline-block text-sm font-medium underline" href="#originals">
                查看{day ?? "本窗"}的{kind === "post" ? "帖子" : "评论"} ↓
              </a>
              <details>
                <summary className="cursor-pointer text-sm">
                  逐日明细 · UTC
                </summary>
                <table className="w-full text-left text-sm tabular-nums">
                  <thead>
                    <tr>
                      <th>日期</th>
                      <th>帖子</th>
                      {isAuthenticated && (
                        <>
                          <th>评论</th>
                          <th>平台报数</th>
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {trend.map((p) => p.coverage === "unobserved" ? (
                      <tr key={p.day}><td>{p.day}</td><td colSpan={3}>未观测</td></tr>
                    ) : (
                      <tr key={p.day}>
                        <td>{p.day}{p.lateCount > 0 && <span className="block">跨日补录 {p.lateCount} 条</span>}</td>
                        <td>
                          <button
                            className="py-2 underline"
                            onClick={() =>
                              change({ day: p.day, kind: "post", tag: null })
                            }
                          >
                            {p.postCount}
                          </button>
                        </td>
                        {isAuthenticated && (
                          <>
                            <td>
                              <button
                                className="underline"
                                onClick={() =>
                                  change({
                                    day: p.day,
                                    kind: "comment",
                                    tag: null,
                                  })
                                }
                              >
                                {p.commentCount}
                              </button>
                            </td>
                            <td>{format(p.sumComments)}</td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            </>
          )}
        </>
      )}
      {report && !("public" in report) && report.topPosts.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-lg font-semibold">本窗热门帖子</h2>
          <p className={muted}>按互动与增速排序 · 平台评论为观测时累计值，最新发布见下方原文</p>
          {report.topPosts.slice(0,5).map(p => (
            <ReadingLink key={p.id} to={"/read?item=" + p.id}
              className="grid items-baseline gap-1 border-t border-[var(--color-border-subtle)] py-3 hover:underline md:grid-cols-[1fr_auto] md:gap-6">
              <span>{p.title ?? "阅读原帖"}</span>
              <span className="text-sm tabular-nums">{format(p.metricScore)} 分 · 平台评论 {format(p.metricComments)}</span>
              <span className={muted}>归档 {utc(p.eventAt)}{p.metricsUpdatedAt && " · 互动观测 " + utc(p.metricsUpdatedAt)}</span>
            </ReadingLink>
          ))}
        </section>
      )}
      {isAuthenticated && update.controls}
      <details open={peers.length > 0 || undefined}>
        <summary className="cursor-pointer text-sm">与其他社区对比</summary>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const input = e.currentTarget.elements.namedItem(
            "peer",
          ) as HTMLInputElement;
          const peer = communityName(input.value);
          if (!peer || peer === name || peers.includes(peer)) {
            input.setCustomValidity("请输入另一个社区名称或链接");
            input.reportValidity();
            return;
          }
          change({ peers: [...peers, peer].join(","), tag: null });
          input.value = "";
        }}
      >
        {peers.map((s) => (
          <button
            key={s}
            type="button"
            className={field}
            onClick={() =>
              change({
                peers: peers.filter((p) => p !== s).join(","),
                tag: null,
              })
            }
          >
            r/{s} ×
          </button>
        ))}
        {peers.length < 4 && (
          <>
            <input
              className={field + " flex-1"}
              name="peer"
              aria-label="对标社区"
              placeholder="另一个社区名称或链接"
              onChange={(e) => e.target.setCustomValidity("")}
              required
            />
            <Button type="submit" variant="secondary">
              加入对比
            </Button>
          </>
        )}
      </form>
      {peers.length > 0 && (
        <>
          {peers.map((s, i) =>
            reports[i + 1]!.isError ? (
              <button
                key={s}
                className="text-sm underline"
                onClick={() => void reports[i + 1]!.refetch()}
              >
                r/{s} 暂无可用数据 · 重试
              </button>
            ) : reports[i + 1]!.isPending ? (
              <p key={s}>正在读取 r/{s}…</p>
            ) : null,
          )}
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap text-left text-sm tabular-nums [&_td]:p-2 [&_th]:p-2">
              <thead>
                <tr>
                  <th>同窗样本</th>
                  {available.map((r) => (
                    <th key={r.subreddit}>
                      <Link
                        className="underline"
                        to={
                          "/communities/" +
                          r.subreddit +
                          "?" +
                          new URLSearchParams({
                            ...Object.fromEntries(params),
                            peers: [name, ...peers]
                              .filter((n) => n !== r.subreddit)
                              .join(","),
                          })
                        }
                      >
                        r/{r.subreddit}
                      </Link>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {["有样本日", "帖子", "收录评论", "发帖者", "平台评论报数"]
                  .slice(0, isAuthenticated ? 5 : 2)
                  .map((label, i) => (
                    <tr key={label}>
                      <th>{label}</th>
                      {available.map((r) => (
                        <td key={r.subreddit}>
                          {"public" in r
                            ? [
                                r.buckets.length,
                                r.buckets.reduce((n, b) => n + b.count, 0),
                              ][i]
                            : format(
                                [
                                  r.trend.length,
                                  r.summary.postCount,
                                  r.summary.commentCount,
                                  r.summary.uniqueAuthors,
                                  r.summary.totalComments,
                                ][i]!,
                              )}
                        </td>
                      ))}
                    </tr>
                  ))}
                {matrix?.rows.map((row) => (
                  <tr key={row.label}>
                    <th>{row.label}</th>
                    {row.cells.map((c, i) => (
                      <td key={i}>
                        {c ? (
                          <button
                            className="underline"
                            onClick={() =>
                              change({
                                kind: "post",
                                day: null,
                                tag: row.label,
                              })
                            }
                          >
                            {c.count}/{c.total}
                            {matrix.common.length ? " · " + c.rate + "‰" : ""}
                          </button>
                        ) : (
                          "未入榜"
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {matrix && (
            <p className={muted}>
              {matrix.common.length
                ? "标签按共同有帖的 " +
                  matrix.common.length +
                  " 天计算 · 命中 / 帖数 · 每千帖"
                : "没有共同有帖日，仅并列各社区样本"}{" "}
              · 各取前 12 个标签，点击核对两侧原文
            </p>
          )}
        </>
      )}
      </details>
      <section id="originals" className="space-y-3 scroll-mt-4" tabIndex={-1}>
        <h2 className="text-lg font-semibold">
          {kind === "post" ? "原帖" : "收录评论"} {day ?? tag}{" "}
          {thread && <button className="text-sm underline" onClick={() => change({thread:null})}>
            {thread.title ?? "所选讨论"} · 查看全部讨论
          </button>}
          {(day || tag) && (
            <button
              className="text-sm underline"
              onClick={() => change(selection)}
            >
              清除筛选
            </button>
          )}
        </h2>
        {report && ("public" in report
          ? <PublicEvidence report={report} day={day} refresh={refreshReport} />
          : (tag ? stored : [report]).map(r => (
            <Originals key={r.subreddit} report={r} kind={kind} tag={tag} day={day}
              thread={thread?.postId} days={matrix?.common} refresh={refreshReport} />
          )))}
      </section>
      <a className="text-sm underline" href={"https://www.reddit.com/r/" + encodeURIComponent(name) + "/new/"} target="_blank" rel="noreferrer">在 Reddit 查看最新帖子 ↗</a>
      {report && !("public" in report) && (
        <Breakdown
          report={report}
          select={(tag) => change({ tag, day: null, kind: "post" })}
        />
      )}
    </section>
  );
}

function Summary({ report: r }: { report: Stored }) {
  const s = r.summary;
  const topics = r.discussion?.topics.slice(0, 3) ?? [];
  const tags = r.flairs.slice(0, 3).map((t) => t.flair);
  const delta = (n: number) => n === 0 ? "持平" : (n > 0 ? "增加 " : "减少 ") + format(Math.abs(n));
  return (
    <div className="space-y-3">
      <h2 className="text-xl font-semibold">
        {topics.length ? "近期围绕这些话题讨论：" + topics.map(t => t.term).join("、")
          : tags.length ? "主要标签：" + tags.join("、")
          : r.topPosts[0]?.title ?? (s.commentCount ? "本窗仅收录评论" : "本窗暂无样本")}
      </h2>
      {topics.length > 0 && <p className={muted}>
        最近 {r.discussion?.sampled} 个可读标题中，{topics[0]!.count} 个提到「{topics[0]!.term}」
        {tags.length > 0 && " · 主要标签：" + tags.join("、")}
      </p>}
      {r.topPosts[0]?.title && (topics.length > 0 || tags.length > 0) && (
        <ReadingLink className="block underline" to={"/read?item=" + r.topPosts[0].id}>
          代表帖 · {r.topPosts[0].title}
        </ReadingLink>
      )}
      <p className="text-sm">
        较前一等长窗口，收录帖数{delta(s.postCount - s.previousPosts)}，评论数{delta(s.commentCount - s.previousComments)}。
      </p>
      <dl className="grid grid-cols-2 gap-4 border-y border-[var(--color-border-subtle)] py-4 sm:grid-cols-4">
        {Object.entries({
          收录帖子: s.postCount,
          收录评论: s.commentCount,
          可识别发帖者: s.uniqueAuthors,
          可识别回复者: s.replyAuthors,
        }).map(([label, n]) => (
          <div key={label}>
            <dt className={muted}>{label}</dt>
            <dd className="text-3xl font-semibold tracking-tight tabular-nums sm:text-4xl">{format(n)}</dd>
          </div>
        ))}
      </dl>
      <details>
        <summary className="cursor-pointer py-1 text-sm underline">样本口径、话题与代表回复</summary>
        <div className="space-y-3 py-3">
          <p className={muted}>
            前一等长窗口收录 {s.previousPosts} 帖、{s.previousComments} 条评论 ·
            本窗首次发现回退 {s.fallbackCount} 条
          </p>
          <p className={muted}>
            样本成员峰值 {format(s.subscribers)} · 平台评论报数{" "}
            {format(s.totalComments)}（{s.reportedPosts} 帖有报数）
            {s.totalComments && !s.commentCount ? " · 暂无可读评论" : ""}
          </p>
          {!!r.discussion?.topics.length && (
            <section>
              <h3 className="font-semibold">反复出现的话题</h3>
              <p className={muted}>按最近 {r.discussion.sampled} 个可读标题统计，展开查看原帖</p>
              {r.discussion.topics.map(t => (
                <details key={t.term}>
                  <summary className="cursor-pointer py-1">{t.term} · {t.count} 帖</summary>
                  {t.examples.map(p => <ReadingLink key={p.id} className="block py-1 pl-4 hover:underline" to={"/read?item=" + p.id}>{p.title}</ReadingLink>)}
                </details>
              ))}
            </section>
          )}
          <p className={muted}>
            本窗 {format(s.postCount)} 个帖子中，{format(s.postsWithReplies)} 个有同期评论样本。
            评论按讨论串抽样，优先收录热门帖的高分回复。
          </p>
          {r.commentHighlights.length > 0 && (
            <details>
              <summary className="cursor-pointer font-medium">
                看看大家怎么说 · {r.commentHighlights.length} 个讨论串
              </summary>
              <p className={muted}>每帖选一条有正文的高分评论，按得分排序。</p>
              {r.commentHighlights.map((reply) => (
                <article key={reply.id} className="space-y-1 border-b border-[var(--color-border-subtle)] py-3">
                  <ReadingLink className="font-medium hover:underline" to={"/read?item=" + reply.postId}>
                    {reply.title ?? "阅读原帖"}
                  </ReadingLink>
                  <blockquote className="break-words leading-relaxed">{reply.excerpt}</blockquote>
                  <ReadingLink className="text-sm underline" to={"/read?item=" + reply.id}>
                    查看评论 · {format(reply.score)} 分
                  </ReadingLink>
                  <span className={muted}> · 本帖收录 {format(reply.sampleCount)} 条回复</span>
                </article>
              ))}
            </details>
          )}
        </div>
      </details>
    </div>
  );
}

function Breakdown({
  report: r,
  select,
}: {
  report: Stored;
  select: (s: string) => void;
}) {
  const max = Math.max(...r.postingHeatmap.map((h) => h.count));
  if (!r.summary.postCount) return null;
  return (
    <section className="space-y-4 border-t border-[var(--color-border-subtle)] pt-4">
      <h2 className="font-semibold">标签与发帖时段</h2>
      <div className="flex flex-wrap gap-3">
        {r.flairs.map((t) => (
          <button
            className="text-sm underline"
            key={t.flair}
            onClick={() => select(t.flair)}
          >
            {t.flair} · {t.count}
          </button>
        ))}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-center text-xs tabular-nums">
          <caption className="text-left">
            发帖量 · UTC 小时 · 空白为未观测
          </caption>
          <thead>
            <tr>
              <th>周</th>
              {Array.from({ length: 24 }, (_, h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[1, 2, 3, 4, 5, 6, 0].map((d) => (
              <tr key={d}>
                <th>{"日一二三四五六"[d]}</th>
                {Array.from({ length: 24 }, (_, hour) => {
                  const h = r.postingHeatmap.find(
                    (x) => x.dow === d && x.hour === hour,
                  );
                  return (
                    <td
                      className="h-7 min-w-6"
                      key={hour}
                      style={{
                        backgroundColor: h
                          ? "color-mix(in srgb, currentColor " +
                            (8 + (30 * h.count) / max) +
                            "%, transparent)"
                          : undefined,
                      }}
                      title={h ? "平均互动 " + h.avgEngagement : undefined}
                    >
                      {h?.count}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h2 className="font-semibold">高互动发帖者</h2>
      <div className="flex flex-wrap gap-3">
        {r.topAuthors.map((a) => (
          <Link
            key={a.handle}
            className="text-sm underline"
            to={"/authors/reddit/" + encodeURIComponent(a.handle)}
          >
            u/{a.handle} · {a.postCount} 帖
          </Link>
        ))}
      </div>
      <details>
        <summary className="cursor-pointer">热帖 · 本站排序</summary>
        {r.topPosts.map((p) => (
          <ReadingLink
            key={p.id}
            className="block py-2 hover:underline"
            to={"/read?item=" + p.id}
          >
            {p.title ?? "阅读原帖"}
          </ReadingLink>
        ))}
      </details>
    </section>
  );
}

function Originals({ report, kind, tag, days, day, thread, refresh }: {
  report: Stored; kind: Kind; tag: string | null; days?: string[];
  day?: string; thread?: string; refresh: () => void;
}) {
  const { authGeneration } = useAuthSession();
  const { subreddit: name, window: { from, to, timeBasis }, version } = report;
  const filter = { from, to, timeBasis, version, evidenceKind: kind, day, thread,
    ...(tag ? { flair: tag, utcDays: days?.join(",") || undefined } : {}) };
  const q = useInfiniteQuery({
    queryKey: ["community-originals", name, filter, authGeneration],
    initialPageParam: 0,
    retry: false,
    queryFn: async ({ signal, pageParam }) =>
      (await apiRequest<CommunityPage>(path(name), {
        query: { ...filter, offset: pageParam }, authGeneration, signal,
      })).data,
    getNextPageParam: p => p.nextOffset,
  });
  if (q.error instanceof ApiError && q.error.status === 409)
    return <Button onClick={refresh}>可见数据已变化 · 刷新图表与原文</Button>;
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div>
      {tag && <h3>r/{name}</h3>}
      {q.isPending ? (
        "正在读取原文…"
      ) : q.isError && !items.length ? (
        <Button size="sm" onClick={() => void q.refetch()}>
          读取失败 · 重试
        </Button>
      ) : !items.length ? (
        tag ? "所选范围暂无该标签的可读记录" : <EarlierContent name={name} kind={kind} timeBasis={timeBasis} before={day ? withinDay(report.window, day).from : from} />
      ) : (
        <ul className="divide-y divide-[var(--color-border-subtle)]">
          {items.map((i) => (
            <li className="py-3" key={i.id}>
              <ReadingLink
                className="line-clamp-3 break-words hover:underline"
                to={"/read?item=" + i.id}
              >
                {(kind === "comment" ? i.text : i.title) ?? "打开原文"}
              </ReadingLink>
              <p className={muted}>
                {i.handle} ·{" "}
                {i.publishedAt ? "发布 " + utc(i.publishedAt) : "按首次发现归档"}
                {" · 评分 "}{format(i.metricScore)}
                {kind === "post" && " · 平台评论 " + format(i.metricComments)}
                {i.metricsUpdatedAt && " · 互动观测 " + utc(i.metricsUpdatedAt)}
              </p>
            </li>
          ))}
        </ul>
      )}
      {q.isError && items.length > 0 && <p role="alert">更新失败，已保留加载的原文</p>}
      {q.hasNextPage && (
        <Button
          disabled={q.isFetchingNextPage}
          onClick={() => void q.fetchNextPage()}
        >
          更多原文
        </Button>
      )}
    </div>
  );
}

function EarlierContent({ name, kind, before, timeBasis }: { name: string; kind: Kind; before: string; timeBasis: CommunityClock }) {
  const { authGeneration } = useAuthSession();
  const q = useQuery({
    queryKey: ["earlier-community-content", authGeneration, name, kind, before, timeBasis],
    retry: false,
    queryFn: async ({ signal }) => (await apiRequest<ContentListResponse>("/content", {
      query: { platform: "reddit", community: name, kind, to: before, availableOnly: true,
        timeBasis, sort: "recent", limit: 1 },
      authGeneration, signal,
    })).data.items[0] ?? null,
  });
  const item = q.data;
  const day = item && new Date(item.publishedAt ?? item.firstFetchedAt).toISOString().slice(0, 10);
  return (
    <p className={muted}>
      所选范围暂无可读{kind === "comment" ? "评论" : "帖子"}。{" "}
      {q.isPending ? <span role="status">正在查找较早记录…</span>
        : q.isError ? <button className="underline" onClick={() => void q.refetch()}>历史读取失败 · 重试</button>
        : day ? (
          <Link className="underline" to={{
            pathname: "/communities/" + encodeURIComponent(name),
            search: new URLSearchParams({
              from: day, at: String(Date.parse(day) + DAY), kind, timeBasis,
            }).toString(),
          }}>
            回看最近有记录的一天 · {day} UTC{item.publishedAt ? "" : "（首次收录）"}
          </Link>
        ) : "此前也没有可读记录。"}
    </p>
  );
}

function PublicEvidence({ report, day, refresh }: {
  report: Published; day?: string; refresh: () => void;
}) {
  const { authGeneration } = useAuthSession();
  const q = useInfiniteQuery({
    queryKey: ["published", report.subreddit, report.version, day, authGeneration],
    initialData: day ? undefined : { pages: [report], pageParams: [0] },
    initialPageParam: 0,
    staleTime: 60000,
    retry: false,
    queryFn: async ({ signal, pageParam }) =>
      (await apiRequest<Published>(path(report.subreddit), {
        query: { ...report.window, day, evidenceKind: "post", version: report.version, offset: pageParam },
        authGeneration, signal,
      })).data,
    getNextPageParam: p => p.nextOffset,
  });
  if (q.error instanceof ApiError && q.error.status === 409)
    return <Button onClick={refresh}>公开样本已变化 · 刷新</Button>;
  if (q.isPending) return <p>正在读取公开样本…</p>;
  return (
    <>
      {q.data?.pages.flatMap(p => p.evidence).map((i) => (
        <article key={i.id} className="py-2">
          {i.url ? (
            <a
              className="underline"
              href={i.url}
              target="_blank"
              rel="noreferrer"
            >
              {i.title ?? "打开原帖"}
            </a>
          ) : (
            (i.title ?? "公开帖子")
          )}
          <p className={muted}>{i.excerpt}</p>
        </article>
      ))}
      {q.isError && <Button onClick={() => void q.refetch()}>读取失败 · 重试</Button>}
      {q.hasNextPage && <Button disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>更多公开帖子</Button>}
    </>
  );
}
