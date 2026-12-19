import { AnalysisStream } from "@/features/explore/AnalysisStream";
import { ContributionWaterfallChart } from "@/viz/charts/ContributionWaterfallChart";
import { HorizontalRankBar } from "@/viz/charts/HorizontalRankBar";
import { QuantileBandChart } from "@/viz/charts/QuantileBandChart";
import {
  buildCommunityContributionSlices,
  buildCommunityQuantileBuckets,
} from "@/viz/models/chartModels";
import type { Range, Stored } from "./community";
import { CommunityPeerPanel } from "./CommunityPeerPanel";

export function CommunityAnalyticsGrid({
  report,
  selectedDay,
  selectedFlair,
  selectedTerm,
  excludedHead,
  peers,
  storedReports,
  analysisRange,
  timeBasis,
  kind,
  onToggleExcludeHead,
  onSelectDay,
  onSelectFlair,
  onSelectTerm,
  onSelectThread,
  onAddPeer,
  onRemovePeer,
}: {
  report: Stored;
  selectedDay?: string;
  selectedFlair: string | null;
  selectedTerm: string | null;
  excludedHead: boolean;
  peers: readonly string[];
  storedReports: readonly Stored[];
  analysisRange: Range;
  timeBasis: string;
  kind: "post" | "comment";
  onToggleExcludeHead: (headId?: string | null) => void;
  onSelectDay: (day: string) => void;
  onSelectFlair: (flair: string) => void;
  onSelectTerm: (term: string) => void;
  onSelectThread: (postId: string) => void;
  onAddPeer: (peer: string) => void;
  onRemovePeer: (peer: string) => void;
}) {
  const contribution = buildCommunityContributionSlices(report, selectedDay ?? null);
  const quantiles = buildCommunityQuantileBuckets(report);

  const topicRankItems =
    report.discussion?.topics && report.discussion.topics.length > 0
      ? report.discussion.topics.slice(0, 10).map((t) => ({
          key: `term:${t.term}`,
          label: t.term,
          value: t.count,
        }))
      : report.activity.top.map((t) => ({
          key: `thread:${t.postId}`,
          label: t.title || "活跃讨论串",
          value: t.replies,
        }));

  return (
    <div className="space-y-3.5">
      {/* Row 1 of 2x2 Structural Grid: Contribution Waterfall + Score Quantile Band */}
      <div className="grid gap-3.5 xl:grid-cols-2">
        <ContributionWaterfallChart
          title={selectedDay ? `${selectedDay} · 谁推动了评分异动？` : "谁推动了本窗讨论热度？"}
          subtitle={
            selectedDay
              ? "单帖极值 vs 其余帖子分布"
              : `共 ${report.activity.threadCount} 个活跃讨论串`
          }
          unit={contribution.unit}
          totalValue={contribution.total}
          previousValue={contribution.previous}
          slices={contribution.slices}
          excludedHead={excludedHead}
          onToggleExcludeHead={() =>
            onToggleExcludeHead(contribution.slices[0]?.contentId)
          }
          onSelectSlice={(slice) => {
            if (slice.contentId && !selectedDay) {
              onSelectThread(slice.contentId);
            }
          }}
        />

        <QuantileBandChart
          title="普遍活跃还是单帖极端值？"
          subtitle="逐日评分典型水平 (中位/均值) · P90 分位带 · 单帖峰值离群点"
          unit="分"
          buckets={quantiles}
          selectedDay={selectedDay}
          onSelectDay={(day) => onSelectDay(day)}
        />
      </div>

      {/* Row 2 of 2x2 Structural Grid: Topic / Active Thread Ranking + Peer / Flair / 7x24 Matrix */}
      <div className="grid gap-3.5 xl:grid-cols-2">
        <HorizontalRankBar
          title={
            report.discussion?.topics.length
              ? `高频讨论词（抽样 ${report.discussion.sampled} 个标题）`
              : "回复最集中的根帖讨论串"
          }
          subtitle="点击任意横条，右侧证据栏即时定位对应讨论"
          unit={report.discussion?.topics.length ? "帖" : "条回复"}
          items={topicRankItems}
          selectedKey={selectedTerm ? `term:${selectedTerm}` : null}
          onSelect={(key) => {
            if (key.startsWith("term:")) {
              const term = key.slice(5);
              onSelectTerm(selectedTerm === term ? "" : term);
            } else if (key.startsWith("thread:")) {
              onSelectThread(key.slice(7));
            }
          }}
        />

        <CommunityPeerPanel
          report={report}
          peers={peers}
          storedReports={storedReports}
          selectedFlair={selectedFlair}
          onSelectFlair={onSelectFlair}
          onAddPeer={onAddPeer}
          onRemovePeer={onRemovePeer}
        />
      </div>

      {/* Deep Full-Text Analytics Stream (Topics + Diverging Stance + Pain Points) */}
      <AnalysisStream
        label={`r/${report.subreddit}${selectedTerm ? ` · ${selectedTerm}` : ""} 全量语义与需求深挖`}
        scope={{
          communities: [report.subreddit],
          timeBasis,
          window: analysisRange,
          filters: { kinds: [kind] },
          query: selectedTerm ? { op: "term", value: selectedTerm.slice(0, 120) } : undefined,
        }}
      />
    </div>
  );
}
