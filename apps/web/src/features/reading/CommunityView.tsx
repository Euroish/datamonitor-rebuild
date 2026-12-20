import type { CommunityClock } from "@contracts/community";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Tracking } from "@/features/monitors/Tracking";
import { Button } from "@/ui/Button";
import { Drawer } from "@/ui/Drawer";
import { WorkspaceTerminalFrame } from "@/ui/WorkspaceTerminalFrame";
import { buildCommunityTvSeries, parseBucketTimeSec } from "@/viz/models/chartModels";
import { TvMultiPaneChart } from "@/viz/tv/TvMultiPaneChart";
import { CommunityAnalyticsGrid } from "./CommunityAnalyticsGrid";
import { CommunityEvidencePane, EarlierCommunityJump } from "./CommunityEvidencePane";
import { CommunityKpiStrip } from "./CommunityKpiStrip";
import { CommunityRail } from "./CommunityRail";
import { CommunityTerminalHeader } from "./CommunityTerminalHeader";
import { useCommunityUpdate } from "./CommunityUpdate";
import { communityName, DAY, points, withinDay, type Range } from "./community";
import { useCommunityReports } from "./useCommunityReports";

export function CommunityView({ subreddit }: { subreddit: string }) {
  const [params, set] = useSearchParams();
  const { authGeneration, status } = useAuthSession();
  const [now] = useState(Date.now);
  const at = Number(params.get("at"));
  const end = at >= DAY * 91 && at <= Date.now() + DAY ? at : now;
  const days = [7, 90].includes(Number(params.get("days"))) ? Number(params.get("days")) : 30;
  const to = new Date(end).toISOString();
  const start = Date.parse(params.get("from") ?? "");
  const custom = start < end && end - start <= 90 * DAY;
  const from = new Date(custom ? start : end - days * DAY).toISOString();

  useEffect(() => {
    if (!params.has("at")) {
      set((p) => {
        p.set("at", String(now));
        p.set("follow", "1");
        return p;
      }, { replace: true });
    }
  }, [params, set, now]);

  if (status === "loading") {
    return <p role="status" className="p-6 text-sm text-[var(--color-ink-secondary)]">正在确认可见范围…</p>;
  }
  const normalized = subreddit.toLowerCase();
  return (
    <CommunityTerminalWorkspace
      key={[normalized, authGeneration, from, to].join(":")}
      name={normalized}
      range={{ from, to }}
      days={days}
      live={!custom}
    />
  );
}

function CommunityTerminalWorkspace({ name, range, days, live }: { name: string; range: Range; days: number; live: boolean }) {
  const { authGeneration, isAuthenticated, openAuthPrompt } = useAuthSession();
  const [params, set] = useSearchParams();
  const [updateOpen, setUpdateOpen] = useState(false);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [selectedTerm, setSelectedTerm] = useState<string | null>(null);
  const [excludedSet, setExcludedSet] = useState<Set<string>>(() => new Set());

  const change = (fields: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(fields)) v ? next.set(k, v) : next.delete(k);
    set(next);
  };

  const peers = [...new Set((params.get("peers") ?? "").split(",").map(communityName).filter((s): s is string => Boolean(s) && s !== name))].slice(0, 4);
  const rawDay = params.get("day");
  const day = rawDay && /^\d{4}-\d{2}-\d{2}$/.test(rawDay) && Date.parse(rawDay) < Date.parse(range.to) && Date.parse(rawDay) + DAY > Date.parse(range.from) ? rawDay : undefined;
  const kind: "post" | "comment" = isAuthenticated && params.get("kind") === "comment" ? "comment" : "post";
  const tag = isAuthenticated && kind === "post" && !day ? params.get("tag") : null;
  const thread = params.get("thread") || undefined;
  const timeBasis: CommunityClock = params.get("timeBasis") === "published_at_or_first_seen" ? "published_at_or_first_seen" : "published";

  const update = useCommunityUpdate(name, range, day, kind === "comment");
  const excludeCsv = useMemo(() => Array.from(excludedSet).join(","), [excludedSet]);
  const rolling = live && params.get("follow") === "1" && !day && !tag && !thread && !peers.length && !update.hasJob;

  const { reports, incoming, notify } = useCommunityReports({
    authGeneration, name, peers, range, timeBasis, excludeCsv, jobVersion: update.version, rolling, params, setParams: set,
  });

  const main = reports[0]!;
  const report = main.data;
  const stored = report && !("public" in report) ? report : null;
  const storedPeers = reports.flatMap((q) => (q.data && !("public" in q.data) ? [q.data] : []));
  const selectDays = (d: string) => change({ day: null, tag: null, thread: null, from: null, days: d, follow: "1", at: String(Date.now()) });
  const refreshAll = () => (live ? selectDays(String(days)) : void Promise.all(reports.map((q) => q.refetch())));

  const tvSeries = useMemo(() => {
    if (stored) {
      const b = buildCommunityTvSeries(stored, day);
      return [
        { id: "posts", label: "每日发帖", unit: "帖", volumeLabel: "可读评论", points: b.posts },
        { id: "comments", label: "可读评论", unit: "条", volumeLabel: "新发帖", points: b.comments },
        { id: "scores", label: "均分走势", unit: "分", volumeLabel: "观测帖数", points: b.scores },
      ];
    }
    if (report && "public" in report) {
      return [{ id: "pub", label: "公开样本帖数", unit: "帖", points: report.buckets.map((b) => ({ bucket: b.day, timeSec: parseBucketTimeSec(b.day), value: b.count })) }];
    }
    return [];
  }, [stored, report, day]);

  const toggleExclude = (id: string, rootId?: string | null) => {
    const t = rootId || id;
    if (!t) return;
    setExcludedSet((prev) => {
      const next = new Set(prev);
      next.has(t) ? next.delete(t) : next.add(t);
      return next;
    });
  };

  return (
    <>
      <WorkspaceTerminalFrame
        storageId="tv-community-terminal"
        leftRail={<CommunityRail name={name} />}
        leftRailTitle="切换社区"
        leftDefaultSize={220}
        header={
          <CommunityTerminalHeader
            name={name} report={stored} live={live} days={days} timeBasis={timeBasis} incoming={incoming}
            isFetching={main.isFetching} isAuthenticated={isAuthenticated} hasJob={update.hasJob} followingNode={update.following}
            onSelectDays={selectDays} onToggleTimeBasis={(tb) => change({ timeBasis: tb === "published" ? null : tb })}
            onRefresh={refreshAll} onOpenUpdate={() => setUpdateOpen(true)}
          />
        }
        evidenceOpen={evidenceOpen}
        onEvidenceOpenChange={setEvidenceOpen}
        evidenceTitle={`r/${name} 原文核对`}
        evidenceCount={stored ? stored.summary.postCount + stored.summary.commentCount : null}
        evidenceRail={report && (
          <CommunityEvidencePane
            report={report} kind={kind} day={day} tag={tag} thread={thread} term={selectedTerm}
            excludedIds={excludedSet} onToggleExclude={toggleExclude} onClearExclusions={() => setExcludedSet(new Set())}
            onRefresh={refreshAll} onClose={() => setEvidenceOpen(false)}
          />
        )}
      >
        <div className="space-y-3.5 p-3.5">
          {main.isPending && <p role="status" className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] p-6 text-sm text-[var(--color-ink-secondary)]">正在加载 r/{name} 讨论趋势与分布…</p>}
          {main.isError && <div className="flex items-center justify-between rounded-xl border border-[var(--color-danger)]/30 bg-[var(--color-surface-elevated)] p-4 text-sm"><span>读取 r/{name} 失败。</span><Button size="sm" onClick={() => void main.refetch()}>重试</Button></div>}
          {isAuthenticated && report && !points(report).length && (
            <div className="space-y-3 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] p-4">
              <Tracking target={{ community: name }} onData={() => notify(true)} />
              <EarlierCommunityJump name={name} kind={kind} before={range.from} timeBasis={timeBasis} />
            </div>
          )}
          {report && "public" in report && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] px-4 py-3 text-[13px]">
              <span>当前为公开预览曲线；登录后可解锁分位数带、极值瀑布、标签矩阵与讨论串核对。</span>
              <div className="flex items-center gap-2">
                <Button size="sm" onClick={() => openAuthPrompt()}>登录查看完整数据</Button>
                <Button size="sm" variant="secondary" onClick={() => setEvidenceOpen(true)}>核对公开样本 ({report.evidence.length})</Button>
              </div>
            </div>
          )}
          {stored && (
            <CommunityKpiStrip
              report={stored} kind={kind} selectedDay={day} selectedTag={tag} selectedThread={thread} selectedTerm={selectedTerm}
              excludedCount={excludedSet.size} onSelectKind={(k) => change({ kind: k === "post" ? null : k, tag: null, thread: null })}
              onClearFilters={() => { setSelectedTerm(null); setExcludedSet(new Set()); change({ day: null, tag: null, thread: null }); }}
              onOpenEvidence={() => setEvidenceOpen(true)}
            />
          )}
          {tvSeries.length > 0 && (
            <TvMultiPaneChart
              title={`r/${name} · 时序量价与活跃度`}
              subtitle={day ? `已锁定 ${day} UTC（再次点击取消）` : "点击日期柱定位当日证据，拖拽区间缩略时间窗"}
              seriesList={tvSeries}
              selectedBucket={day ?? null}
              onSelectBucket={(b) => { change({ day: day === b ? null : b, tag: null, thread: null }); setEvidenceOpen(true); }}
              onBrushRangeChange={(r) => r && change({ from: r.from, at: String(Date.parse(r.to)), follow: null, day: null })}
              height={280}
            />
          )}
          {stored && (
            <CommunityAnalyticsGrid
              report={stored} selectedDay={day} selectedFlair={tag} selectedTerm={selectedTerm} excludedHead={excludedSet.size > 0}
              peers={peers} storedReports={storedPeers} analysisRange={day ? withinDay(range, day) : range} timeBasis={timeBasis} kind={kind}
              onToggleExcludeHead={(id) => (id ? toggleExclude(id, id) : setExcludedSet(new Set()))}
              onSelectDay={(d) => { change({ day: day === d ? null : d, tag: null }); setEvidenceOpen(true); }}
              onSelectFlair={(f) => { change({ kind: null, day: null, tag: tag === f ? null : f }); setEvidenceOpen(true); }}
              onSelectTerm={(t) => { setSelectedTerm((p) => (p === t ? null : t)); setEvidenceOpen(true); }}
              onSelectThread={(id) => { change({ kind: "comment", thread: thread === id ? null : id }); setEvidenceOpen(true); }}
              onAddPeer={(p) => change({ peers: [...peers, p].join(","), tag: null })}
              onRemovePeer={(p) => change({ peers: peers.filter((x) => x !== p).join(",") || null, tag: null })}
            />
          )}
        </div>
      </WorkspaceTerminalFrame>
      <Drawer open={updateOpen} onOpenChange={setUpdateOpen} title={`r/${name} · 联网补采与回执`}>
        <div className="p-4">{update.controls}</div>
      </Drawer>
    </>
  );
}
