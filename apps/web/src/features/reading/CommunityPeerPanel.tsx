import { useState } from "react";
import { Link } from "react-router";
import { Button } from "@/ui/Button";
import { DumbbellChart } from "@/viz/charts/DumbbellChart";
import { HorizontalRankBar } from "@/viz/charts/HorizontalRankBar";
import { MatrixHeatmapChart } from "@/viz/charts/MatrixHeatmapChart";
import { buildPostingRhythmHeatmap } from "@/viz/models/chartModels";
import { communityName, compareTags, type Stored } from "./community";

export function CommunityPeerPanel({
  report,
  peers,
  storedReports,
  selectedFlair,
  onSelectFlair,
  onAddPeer,
  onRemovePeer,
}: {
  report: Stored;
  peers: readonly string[];
  storedReports: readonly Stored[];
  selectedFlair: string | null;
  onSelectFlair: (flair: string) => void;
  onAddPeer: (peer: string) => void;
  onRemovePeer: (peer: string) => void;
}) {
  const [tab, setTab] = useState<"rhythm" | "flairs" | "peers">(
    peers.length > 0 ? "peers" : "rhythm",
  );
  const [peerInput, setPeerInput] = useState("");

  const rhythm = buildPostingRhythmHeatmap(report);
  const matrix = storedReports.length > 1 ? compareTags([...storedReports]) : null;
  const firstPeer = storedReports[1];

  return (
    <section
      aria-label="结构分布与同行对标"
      className="space-y-3 rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-paper)] p-3.5 shadow-[var(--shadow-xs)] sm:p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] pb-2">
        <div
          role="tablist"
          aria-label="分布与对标切换"
          className="inline-flex rounded-[var(--radius-control)] bg-[var(--color-inset)] p-0.5 text-[11.5px]"
        >
          {(
            [
              ["rhythm", "7×24 活跃时段"],
              ["flairs", `标签构成 (${report.flairs.length})`],
              ["peers", `同行对标 (${peers.length})`],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
              className={`cursor-pointer rounded-[6px] px-2.5 py-1 font-medium ${
                tab === k
                  ? "bg-[var(--color-paper)] text-[var(--color-ink)] shadow-[var(--shadow-xs)]"
                  : "text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            const parsed = communityName(peerInput);
            if (parsed && parsed !== report.subreddit && !peers.includes(parsed)) {
              onAddPeer(parsed);
              setPeerInput("");
              setTab("peers");
            }
          }}
          className="flex items-center gap-1.5 text-[12px]"
        >
          {peers.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => onRemovePeer(p)}
              className="cursor-pointer rounded-full bg-[var(--color-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-primary)]"
            >
              r/{p} ×
            </button>
          ))}
          {peers.length < 4 ? (
            <>
              <input
                type="text"
                value={peerInput}
                onChange={(e) => setPeerInput(e.target.value)}
                placeholder="+ 对比 r/社区…"
                aria-label="输入对标社区"
                className="h-7 w-32 rounded-[var(--radius-control)] bg-[var(--color-canvas)] px-2 text-[11.5px] ring-1 ring-[var(--color-border)] focus:outline-none"
              />
              <Button size="xs" variant="secondary" type="submit">
                加入对比
              </Button>
            </>
          ) : null}
        </form>
      </div>

      {tab === "rhythm" ? (
        <div className="space-y-3">
          <MatrixHeatmapChart
            title="7×24 UTC 发帖密度与平均互动"
            subtitle="悬停查看各时段均互动；浅白格为未观测"
            unit="帖"
            rows={rhythm.rows}
            cols={rhythm.cols}
            cells={rhythm.cells}
            compactCells
          />
          {report.topAuthors.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 pt-1 text-[12px]">
              <span className="font-medium text-[var(--color-ink-muted)]">高活跃发帖者：</span>
              {report.topAuthors.slice(0, 8).map((a) => (
                <Link
                  key={a.handle}
                  to={`/authors/reddit/${encodeURIComponent(a.handle)}`}
                  className="rounded-full bg-[var(--color-inset)] px-2.5 py-0.5 text-[11.5px] text-[var(--color-ink-secondary)] hover:text-[var(--color-primary)] hover:underline"
                >
                  u/{a.handle} · {a.postCount}帖
                </Link>
              ))}
            </div>
          ) : null}
        </div>
      ) : tab === "flairs" ? (
        <HorizontalRankBar
          title="社区 Flair 标签分布"
          subtitle="点击任意标签右侧即时核对该标签下的全部主帖"
          unit="帖"
          items={report.flairs.map((f) => ({
            key: f.flair,
            label: f.flair,
            value: f.count,
          }))}
          denominator={report.summary.postCount}
          selectedKey={selectedFlair}
          onSelect={(k) => onSelectFlair(selectedFlair === k ? "" : k)}
        />
      ) : firstPeer && matrix ? (
        <div className="space-y-3">
          <DumbbellChart
            title={`r/${report.subreddit} vs r/${firstPeer.subreddit} 核心规模对照`}
            subtitle={
              matrix.common.length
                ? `共同有样本 ${matrix.common.length} 个 UTC 日`
                : "同窗口总量对照"
            }
            leftLabel={`r/${firstPeer.subreddit}`}
            rightLabel={`r/${report.subreddit}`}
            rows={[
              {
                key: "posts",
                label: "收录主帖",
                leftValue: firstPeer.summary.postCount,
                rightValue: report.summary.postCount,
              },
              {
                key: "comments",
                label: "可读评论",
                leftValue: firstPeer.summary.commentCount,
                rightValue: report.summary.commentCount,
              },
              {
                key: "authors",
                label: "独立发帖者",
                leftValue: firstPeer.summary.uniqueAuthors,
                rightValue: report.summary.uniqueAuthors,
              },
            ]}
          />

          {matrix.rows.length > 0 ? (
            <MatrixHeatmapChart
              title="同行社区 × 标签强度矩阵 (‰ 每千帖)"
              subtitle="点击任意单元格，右侧证据栏同步展示该标签原帖"
              unit="‰"
              rows={matrix.rows.slice(0, 10).map((r) => ({ key: r.label, label: r.label }))}
              cols={storedReports.map((r) => ({
                key: r.subreddit,
                label: `r/${r.subreddit}`,
              }))}
              cells={matrix.rows.slice(0, 10).flatMap((row) =>
                row.cells.map((c, idx) => ({
                  rowKey: row.label,
                  colKey: storedReports[idx]!.subreddit,
                  value: c ? c.rate : null,
                  secondaryText: c ? `${c.count}/${c.total} 帖` : null,
                  nodeId: row.label,
                })),
              )}
              onSelectCell={(cell) => {
                if (cell.nodeId) onSelectFlair(cell.nodeId);
              }}
            />
          ) : null}
        </div>
      ) : (
        <p className="py-8 text-center text-[12.5px] text-[var(--color-ink-muted)]">
          在右上角输入另一个社区（如 <code>r/writing</code> 或 <code>r/scifi</code>），即可生成同口径哑铃对照图与标签每千帖差距矩阵。
        </p>
      )}
    </section>
  );
}
