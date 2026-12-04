import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Grid2x2,
  HelpCircle,
  Languages,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Table2,
  X,
  XCircle,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ApiError } from "@/api/client";
import type {
  MonitorMentionMatrixRequest,
  MonitorMentionMatrixResponse,
  MonitorResearchDiscoveryResponse,
} from "@/api/contracts";
import { runMonitorDiscovery, runMonitorMentionMatrix } from "@/api/queries";
import { useAuthSession } from "@/app/AuthSessionProvider";
import {
  useTranslationPreference,
} from "@/features/translation/useContentTranslations";
import { Badge } from "@/ui/Badge";
import { useResearchTranslations } from "@/features/translation/useResearchTranslations";
import { Button } from "@/ui/Button";
import { DataTable, type EditorialColumnDef } from "@/ui/DataTable";
import { Drawer } from "@/ui/Drawer";
import { StateNotice } from "@/ui/StateNotice";
import { CossTabs } from "@/ui/Tabs";
import { EChartView } from "@/viz/EChartView";
import { buildChartOption } from "@/viz/registry";
import { DEMO_R6_DISCOVERY, DEMO_R6_MATRIX } from "./r6DemoFixtures";
import { buildEvidenceVerdictKey, buildMentionMatrixChartData, sliceMentionExcerpt } from "./r6Utils";

type VerdictValue = "supports" | "contradicts" | "uncertain" | "irrelevant";
type MatrixCellRecord = MonitorMentionMatrixResponse["cells"][number];
type MatrixEvidenceRecord = MatrixCellRecord["evidence"][number];
type MatrixDefinition = MonitorMentionMatrixRequest["objects"][number];

const VERDICT_META: Array<{
  value: VerdictValue;
  label: string;
  activeClass: string;
}> = [
  {
    value: "supports",
    label: "符合判断",
    activeClass: "bg-[var(--color-positive)] text-white border-transparent",
  },
  {
    value: "contradicts",
    label: "相反案例",
    activeClass: "bg-[var(--color-danger)] text-white border-transparent",
  },
  {
    value: "uncertain",
    label: "不好判断",
    activeClass: "bg-[var(--color-caution)] text-white border-transparent",
  },
  {
    value: "irrelevant",
    label: "不相关",
    activeClass: "bg-[var(--color-primary)] text-[var(--color-primary-foreground)] border-transparent",
  },
];

interface R6DiscoveryMatrixViewProps {
  monitorId: string | null;
  windowRange: "7d" | "14d" | "30d";
}

type DrawerFocus =
  | { kind: "cell"; objectLabel: string; attributeLabel: string }
  | { kind: "discovery"; itemKind: "keyword" | "phrase"; key: string };

function HighlightedExcerpt({ evidence }: { evidence: MatrixEvidenceRecord }) {
  const segments = sliceMentionExcerpt({
    excerpt: evidence.excerpt,
    excerptStart: evidence.excerptStart,
    objectMatch: evidence.objectMatch,
    attributeMatch: evidence.attributeMatch,
  });

  return (
    <p className="text-[13.5px] leading-[1.7] text-[var(--color-ink-body)]">
      {segments.map((seg, idx) => {
        if (seg.kind === "object") {
          return (
            <mark
              key={idx}
              className="rounded-[4px] bg-[#C85A32]/16 px-1 py-0.5 font-semibold text-[#9A3412]"
            >
              {seg.text}
            </mark>
          );
        }
        if (seg.kind === "attribute") {
          return (
            <mark
              key={idx}
              className="rounded-[4px] bg-[#2557D6]/14 px-1 py-0.5 font-semibold text-[#1E40AF]"
            >
              {seg.text}
            </mark>
          );
        }
        if (seg.kind === "overlap") {
          return (
            <mark
              key={idx}
              className="rounded-[4px] bg-[#6D4AFF]/16 px-1 py-0.5 font-semibold text-[#5B21B6]"
            >
              {seg.text}
            </mark>
          );
        }
        return <span key={idx}>{seg.text}</span>;
      })}
    </p>
  );
}

function makeDefinition(raw: string): MatrixDefinition {
  const parts = raw
    .split(/[,，/]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const label = parts[0] ?? raw.trim();
  const aliases = Array.from(new Set([label, ...parts]));
  return { label, aliases };
}

function platformText(platform: string): string {
  if (platform === "reddit") return "Reddit";
  if (platform === "x") return "X";
  if (platform === "rss") return "博客";
  return platform;
}

/**
 * Unified R6 Discovery & Mention Matrix Comparison View.
 * - Wired directly to `POST /v1/intelligence/monitors/:id/research/mention-matrix` (98d0fbf) — zero project setup.
 * - Single cohesive editorial sheet with 3 clear steps: ① 热议词 → ② 对比设置 → ③ 对比热力图/明细表.
 */
export function R6DiscoveryMatrixView({ monitorId, windowRange }: R6DiscoveryMatrixViewProps) {
  const { isAuthenticated, authGeneration } = useAuthSession();
  const { preferChinese, toggleMode } = useTranslationPreference();
  const [analysisMode, setAnalysisMode] = useState<"sampled" | "all">("sampled");

  const [discovery, setDiscovery] = useState<MonitorResearchDiscoveryResponse>(DEMO_R6_DISCOVERY);
  const [matrix, setMatrix] = useState<MonitorMentionMatrixResponse>(DEMO_R6_MATRIX);
  const [isDemoMode, setIsDemoMode] = useState<boolean>(() => !isAuthenticated || !monitorId);

  const [discoveryTab, setDiscoveryTab] = useState<"keywords" | "phrases">("keywords");
  const [matrixViewMode, setMatrixViewMode] = useState<"heatmap" | "table">("heatmap");

  const [objects, setObjects] = useState<MatrixDefinition[]>(() => DEMO_R6_MATRIX.objects);
  const [attributes, setAttributes] = useState<MatrixDefinition[]>(() => DEMO_R6_MATRIX.attributes);
  const [newObjectDraft, setNewObjectDraft] = useState("");
  const [newAttributeDraft, setNewAttributeDraft] = useState("");

  const [loadingMatrix, setLoadingMatrix] = useState(false);
  const [loadingMoreEvidence, setLoadingMoreEvidence] = useState(false);
  const [computeError, setComputeError] = useState<string | null>(null);
  const [fingerprintConflict, setFingerprintConflict] = useState<string | null>(null);

  const [drawerFocus, setDrawerFocus] = useState<DrawerFocus | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const [claimText, setClaimText] = useState("");
  const [pendingVerdicts, setPendingVerdicts] = useState<Record<string, VerdictValue>>({});
  const [submittingReview, setSubmittingReview] = useState(false);

  const { chartInput, orderedCells } = useMemo(
    () => buildMentionMatrixChartData(matrix),
    [matrix],
  );

  const heatmapOption = useMemo(
    () => buildChartOption("mention-matrix", chartInput),
    [chartInput],
  );

  const activeCell = useMemo(() => {
    if (drawerFocus?.kind !== "cell") return null;
    return (
      matrix.cells.find(
        (c) =>
          c.objectLabel === drawerFocus.objectLabel &&
          c.attributeLabel === drawerFocus.attributeLabel,
      ) ?? null
    );
  }, [drawerFocus, matrix.cells]);

  const activeDiscoveryKeyword = useMemo(() => {
    if (drawerFocus?.kind !== "discovery" || drawerFocus.itemKind !== "keyword") return null;
    return discovery.keywords.find((k) => k.term === drawerFocus.key) ?? null;
  }, [drawerFocus, discovery.keywords]);

  const activeDiscoveryPhrase = useMemo(() => {
    if (drawerFocus?.kind !== "discovery" || drawerFocus.itemKind !== "phrase") return null;
    return discovery.phrases.find((p) => p.phrase === drawerFocus.key) ?? null;
  }, [drawerFocus, discovery.phrases]);

  const resultBase = monitorId ? `/intelligence/monitors/${monitorId}/research/results` : null;
  const termTranslations = useResearchTranslations({
    target: resultBase ? `${resultBase}/${discovery.resultId}` : null,
    fingerprint: discovery.analysisFingerprint, kind: "discovery", section: "terms",
    enabled: !isDemoMode && preferChinese,
  });
  const selectedEvidence = activeCell?.evidence ?? activeDiscoveryKeyword?.evidence ?? activeDiscoveryPhrase?.evidence ?? [];
  const evidenceBucket = activeCell ? matrix.cells.indexOf(activeCell) : activeDiscoveryKeyword
    ? discovery.keywords.indexOf(activeDiscoveryKeyword)
    : activeDiscoveryPhrase ? discovery.keywords.length + discovery.phrases.indexOf(activeDiscoveryPhrase) : undefined;
  const evidenceTranslations = useResearchTranslations({
    target: resultBase ? `${resultBase}/${activeCell ? matrix.resultId : discovery.resultId}` : null,
    fingerprint: activeCell ? matrix.analysisFingerprint : discovery.analysisFingerprint,
    kind: activeCell ? "mention_matrix" : "discovery", section: "evidence", bucket: evidenceBucket,
    evidenceLimit: Math.max(1, Math.min(40, selectedEvidence.length)),
    enabled: !isDemoMode && drawerOpen && preferChinese && selectedEvidence.length > 0,
  });

  const openCell = (cell: MatrixCellRecord) => {
    setDrawerFocus({
      kind: "cell",
      objectLabel: cell.objectLabel,
      attributeLabel: cell.attributeLabel,
    });
    setDrawerOpen(true);
  };

  const openDiscoveryItem = (itemKind: "keyword" | "phrase", key: string) => {
    setDrawerFocus({ kind: "discovery", itemKind, key });
    setDrawerOpen(true);
  };

  const addObjectDefinition = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (objects.length >= 6) {
      toast.error("最多同时对比 6 个对象");
      return;
    }
    const def = makeDefinition(trimmed);
    if (objects.some((o) => o.label.toLowerCase() === def.label.toLowerCase())) {
      toast.info(`「${def.label}」已经在对比列表里了`);
      return;
    }
    setObjects((prev) => [...prev, def]);
    setNewObjectDraft("");
  };

  const addAttributeDefinition = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (attributes.length >= 8) {
      toast.error("最多同时看 8 个关注方面");
      return;
    }
    const def = makeDefinition(trimmed);
    if (attributes.some((a) => a.label.toLowerCase() === def.label.toLowerCase())) {
      toast.info(`「${def.label}」已经在列表里了`);
      return;
    }
    setAttributes((prev) => [...prev, def]);
    setNewAttributeDraft("");
  };

  const buildMonitorScope = (): MonitorMentionMatrixRequest["scope"] => {
    const days = windowRange === "7d" ? 7 : windowRange === "30d" ? 30 : 14;
    const now = new Date();
    const from = new Date(now.getTime() - days * 86_400_000).toISOString();
    return {
      from,
      to: now.toISOString(),
      timeBasis: "published_at_or_first_seen",
    };
  };

  const handleRecomputeMatrix = async () => {
    if (objects.length === 0 || attributes.length === 0) {
      toast.error("请至少保留 1 个对比对象和 1 个关注方面");
      return;
    }

    setFingerprintConflict(null);
    setComputeError(null);

    if (!isAuthenticated || !monitorId) {
      const nextCells: MatrixCellRecord[] = [];
      for (const obj of objects) {
        for (const attr of attributes) {
          const existing = matrix.cells.find(
            (c) => c.objectLabel === obj.label && c.attributeLabel === attr.label,
          );
          if (existing) {
            nextCells.push(existing);
          } else {
            nextCells.push({
              objectLabel: obj.label,
              attributeLabel: attr.label,
              objectMentionCount: 0,
              objectUnknownAuthorCount: 0,
              objectUnknownThreadCount: 0,
              objectAmbiguousAliasCount: 0,
              objectMultiMentionCount: 0,
              contentCount: 0,
              ambiguousEvidenceCount: 0,
              sampleSharePct: 0,
              shareOfObjectMentionsPct: null,
              sensitivity: { withoutLargestKnownAuthor: null, withoutLargestExplicitThread: null },
              review: null,
              distinctPlatformHandles: 0,
              unknownAuthorCount: 0,
              largestAuthorContentCount: 0,
              distinctExplicitThreads: 0,
              unknownThreadCount: 0,
              largestThreadContentCount: 0,
              evidence: [],
              evidenceTruncated: false,
            });
          }
        }
      }
      setMatrix((prev) => ({
        ...prev,
        objects,
        attributes,
        cells: nextCells,
        generatedAt: new Date().toISOString(),
      }));
      setIsDemoMode(true);
      toast.success("已更新演示对比矩阵");
      return;
    }

    setLoadingMatrix(true);
    try {
      const scope = buildMonitorScope();
      const [discRes, matrixRes] = await Promise.all([
        runMonitorDiscovery(monitorId, { scope, analysisMode }, authGeneration),
        runMonitorMentionMatrix(
          monitorId,
          { scope, analysisMode, objects, attributes },
          authGeneration,
        ),
      ]);
      setDiscovery(discRes);
      setMatrix(matrixRes);
      setIsDemoMode(false);
      toast.success("已按最新帖子重新统计");
    } catch (err) {
      if (err instanceof ApiError && err.status === 422) {
        setComputeError("当前时间范围帖子超过 10 万条上限，请缩短天数后重试。");
      } else if (err instanceof ApiError && err.status === 503) {
        setComputeError("分析队列繁忙，请稍候几秒再试。");
      } else {
        setComputeError(err instanceof Error ? err.message : "重新统计失败，请稍后重试。");
      }
    } finally {
      setLoadingMatrix(false);
    }
  };

  const handleLoadMoreCellEvidence = async () => {
    if (!activeCell) return;
    if (isDemoMode || !isAuthenticated || !monitorId) {
      toast.info("当前为演示数据，登录后可按页查看更多原帖。");
      return;
    }

    setLoadingMoreEvidence(true);
    setFingerprintConflict(null);
    try {
      const nextRes = await runMonitorMentionMatrix(
        monitorId,
        {
          scope: buildMonitorScope(),
          analysisMode,
          objects,
          attributes,
          evidence: {
            objectLabel: activeCell.objectLabel,
            attributeLabel: activeCell.attributeLabel,
            resultId: matrix.resultId,
            offset: activeCell.evidence.length,
            limit: 10,
            expectedFingerprint: matrix.analysisFingerprint,
          },
        },
        authGeneration,
      );
      setMatrix((prev) => ({
        ...nextRes,
        cells: nextRes.cells.map((cell) => {
          if (
            cell.objectLabel === activeCell.objectLabel &&
            cell.attributeLabel === activeCell.attributeLabel
          ) {
            const seen = new Set(activeCell.evidence.map((e) => `${e.contentId}:${e.objectMatch.start}`));
            const merged = [
              ...activeCell.evidence,
              ...cell.evidence.filter((e) => !seen.has(`${e.contentId}:${e.objectMatch.start}`)),
            ];
            return { ...cell, evidence: merged };
          }
          return prev.cells.find(
            (p) => p.objectLabel === cell.objectLabel && p.attributeLabel === cell.attributeLabel,
          ) ?? cell;
        }),
      }));
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setFingerprintConflict("监测里刚有新帖子入库，需要点「重新统计」后再翻页，你已选的标记会保留。");
      } else {
        toast.error(err instanceof Error ? err.message : "加载更多帖子失败");
      }
    } finally {
      setLoadingMoreEvidence(false);
    }
  };

  const setEvidenceVerdict = (cell: MatrixCellRecord, ev: MatrixEvidenceRecord, verdict: VerdictValue) => {
    const key = buildEvidenceVerdictKey(cell.objectLabel, cell.attributeLabel, ev);
    setPendingVerdicts((prev) => ({ ...prev, [key]: verdict }));
  };

  const handleSubmitReview = async () => {
    const entries = Object.entries(pendingVerdicts);
    if (entries.length === 0) {
      toast.error("请先至少给 1 篇帖子选择判断标签");
      return;
    }
    const finalClaim = claimText.trim() || "人工核对同句提及帖子";

    const reviewEntries: NonNullable<MonitorMentionMatrixRequest["review"]>["entries"] = [];
    for (const cell of matrix.cells) {
      for (const ev of cell.evidence) {
        const key = buildEvidenceVerdictKey(cell.objectLabel, cell.attributeLabel, ev);
        const verdict = pendingVerdicts[key];
        if (!verdict) continue;
        reviewEntries.push({
          objectLabel: cell.objectLabel,
          attributeLabel: cell.attributeLabel,
          verdict,
          reference: {
            contentId: ev.contentId,
            field: ev.field,
            projectionSha256: ev.projectionSha256,
            objectStart: ev.objectMatch.start,
            objectEnd: ev.objectMatch.end,
            attributeStart: ev.attributeMatch.start,
            attributeEnd: ev.attributeMatch.end,
          },
        });
      }
    }

    if (reviewEntries.length === 0) return;

    if (isDemoMode || !isAuthenticated || !monitorId) {
      const totalCandidates = matrix.cells.reduce((acc, c) => acc + c.contentCount, 0);
      setMatrix((prev) => ({
        ...prev,
        review: {
          claim: finalClaim,
          method: "user_provided_assessments",
          population: "co_mentions",
          candidateCount: totalCandidates,
          reviewFingerprint: "demo-review-ok",
          reviewedCount: reviewEntries.length,
          unreviewedCandidateCount: Math.max(0, totalCandidates - reviewEntries.length),
        },
        cells: prev.cells.map((cell) => {
          const cellEntries = reviewEntries.filter(
            (a) => a.objectLabel === cell.objectLabel && a.attributeLabel === cell.attributeLabel,
          );
          if (cellEntries.length === 0) return cell;
          return {
            ...cell,
            review: {
              candidateCount: cell.contentCount,
              supports: cellEntries.filter((a) => a.verdict === "supports").length,
              contradicts: cellEntries.filter((a) => a.verdict === "contradicts").length,
              uncertain: cellEntries.filter((a) => a.verdict === "uncertain").length,
              irrelevant: cellEntries.filter((a) => a.verdict === "irrelevant").length,
              unreviewed: Math.max(0, cell.contentCount - cellEntries.length),
              evidence: cellEntries
                .map((a) => {
                  const matched = cell.evidence.find((e) => e.contentId === a.reference.contentId);
                  return matched ? { verdict: a.verdict, evidence: matched } : null;
                })
                .filter((x): x is { verdict: VerdictValue; evidence: MatrixEvidenceRecord } => x !== null),
            },
          };
        }),
      }));
      toast.success(`已汇总 ${reviewEntries.length} 条人工核对结果`);
      return;
    }

    setSubmittingReview(true);
    setFingerprintConflict(null);
    try {
      const nextRes = await runMonitorMentionMatrix(
        monitorId,
        {
          scope: buildMonitorScope(),
          analysisMode,
          objects,
          attributes,
          review: {
            claim: finalClaim,
            resultId: matrix.resultId,
            expectedFingerprint: matrix.analysisFingerprint,
            entries: reviewEntries.slice(0, 100),
          },
        },
        authGeneration,
      );
      setMatrix(nextRes);
      toast.success(`已核对并汇总 ${reviewEntries.length} 条帖子标记`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setFingerprintConflict(
          "数据刚有更新，请先点顶部「重新统计」，你的标记草稿已保留在当前页面。",
        );
      } else {
        toast.error(err instanceof Error ? err.message : "提交标记失败");
      }
    } finally {
      setSubmittingReview(false);
    }
  };

  const matrixTableColumns = useMemo<EditorialColumnDef<MatrixCellRecord>[]>(
    () => [
      {
        accessorKey: "objectLabel",
        header: "对比对象",
        cell: ({ row }) => (
          <span className="font-semibold text-[var(--color-ink)]">{row.original.objectLabel}</span>
        ),
      },
      {
        accessorKey: "attributeLabel",
        header: "关注方面",
        cell: ({ row }) => (
          <span className="text-[var(--color-ink-secondary)]">{row.original.attributeLabel}</span>
        ),
      },
      {
        accessorKey: "contentCount",
        header: "同句帖子数",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className="font-semibold text-[var(--color-ink)] tabular-nums">
            {row.original.objectMentionCount === 0 ? "—" : `${row.original.contentCount} 篇`}
          </span>
        ),
      },
      {
        accessorKey: "shareOfObjectMentionsPct",
        header: "占该对象讨论比例",
        meta: { align: "right" },
        cell: ({ row }) =>
          row.original.shareOfObjectMentionsPct !== null ? (
            <span className="text-[var(--color-ink-secondary)] tabular-nums">
              {row.original.shareOfObjectMentionsPct.toFixed(1)}%
            </span>
          ) : (
            <span className="text-[var(--color-ink-muted)]">—</span>
          ),
      },
      {
        id: "reviewState",
        header: "核对进度",
        meta: { align: "right" },
        enableSorting: false,
        cell: ({ row }) => {
          const rev = row.original.review;
          const reviewed = rev
            ? rev.supports + rev.contradicts + rev.uncertain + rev.irrelevant
            : 0;
          return reviewed > 0 ? (
            <Badge variant="positive">已核对 {reviewed} 篇</Badge>
          ) : (
            <span className="text-[12px] text-[var(--color-ink-muted)]">点一下看原帖</span>
          );
        },
      },
    ],
    [],
  );

  const pendingCount = Object.keys(pendingVerdicts).length;

  return (
    <div data-slot="r6-discovery-matrix" className="space-y-4">
      {computeError ? (
        <StateNotice
          kind="error"
          title="重新统计失败"
          description={computeError}
          action={
            <Button size="sm" variant="primary" onClick={() => void handleRecomputeMatrix()}>
              重试
            </Button>
          }
        />
      ) : null}

      {fingerprintConflict ? (
        <StateNotice
          kind="conflict"
          title="数据有新帖子入库"
          description={fingerprintConflict}
          action={
            <Button size="sm" variant="primary" onClick={() => void handleRecomputeMatrix()}>
              重新统计（保留已选标记）
            </Button>
          }
        />
      ) : null}

      {/* Unified Single Editorial Analysis Sheet */}
      <section className="overflow-hidden rounded-[var(--radius-sheet)] bg-[var(--color-paper)] shadow-[var(--shadow-sheet)] ring-1 ring-[var(--color-border)]">
        {/* Top Honest Summary Strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-border-subtle)] bg-[var(--color-inset)]/45 px-6 py-3.5">
          <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-[var(--color-ink-secondary)]">
            <span className="font-medium text-[var(--color-ink)] tabular-nums">
              已分析 {matrix.sampling.sampledCount} / {matrix.sampling.totalInScope.toLocaleString("zh-CN")} 篇帖子
            </span>
            <span className="text-[var(--color-ink-subtle)]">·</span>
            <span>按同一句话同时提及统计（非好坏或情绪判断）</span>
            {isDemoMode ? <Badge variant="accent">演示数据</Badge> : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <CossTabs
              ariaLabel="分析范围模式"
              value={analysisMode}
              onChange={setAnalysisMode}
              options={[
                { value: "sampled", label: "抽样快看" },
                { value: "all", label: "全量分析" },
              ]}
            />
            <Button
              size="sm"
              variant="secondary"
              disabled={loadingMatrix}
              onClick={() => void handleRecomputeMatrix()}
              icon={
                loadingMatrix ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="size-3.5" />
                )
              }
            >
            {loadingMatrix ? "统计中…" : "重新统计"}
          </Button>
          </div>
        </div>

        {/* Step 1: Hot Discovery Terms */}
        <div className="border-b border-[var(--color-border-subtle)] px-6 py-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex size-5.5 items-center justify-center rounded-full bg-[var(--color-inset)] text-[11.5px] font-semibold text-[var(--color-ink)]">
                1
              </span>
              <div>
                <h2 className="text-[14.5px] font-semibold text-[var(--color-ink)]">
                  最近都在聊什么（热议词）
                </h2>
                <p className="text-[12px] text-[var(--color-ink-muted)]">
                  点词看原帖，或直接加入下方对比
                </p>
              </div>
            </div>

            <CossTabs
              ariaLabel="热议词切换"
              value={discoveryTab}
              onChange={setDiscoveryTab}
              options={[
                {
                  value: "keywords",
                  label: `热词 (${discovery.keywords.length})`,
                  icon: <Sparkles className="size-3.5" />,
                },
                { value: "phrases", label: `常见搭配 (${discovery.phrases.length})` },
              ]}
            />
          </div>

          <div className="flex flex-wrap gap-2">
            {discoveryTab === "keywords"
              ? discovery.keywords.map((kw) => (
                  <div
                    key={kw.term}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[var(--color-inset)]/80 py-1 pr-1.5 pl-3 text-[12.5px] transition-colors hover:bg-[var(--color-inset)]"
                  >
                    <button
                      type="button"
                      onClick={() => openDiscoveryItem("keyword", kw.term)}
                      className="inline-flex cursor-pointer items-center gap-1.5 text-left"
                    >
                      <span className="font-semibold text-[var(--color-ink)]">{kw.term}</span>
                       {preferChinese && termTranslations.glosses.get(kw.term) ? <span>{termTranslations.glosses.get(kw.term)}</span> : null}
                      <span className="text-[11.5px] text-[var(--color-ink-muted)] tabular-nums">
                        {kw.contentCount} 篇
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => addObjectDefinition(kw.term)}
                      title={`把 ${kw.term} 加入对比对象`}
                      className="cursor-pointer rounded-full bg-[var(--color-paper)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-accent)] shadow-[var(--shadow-xs)] hover:bg-[var(--color-accent)] hover:text-white"
                    >
                      +对比
                    </button>
                    <button
                      type="button"
                      onClick={() => addAttributeDefinition(kw.term)}
                      title={`把 ${kw.term} 加入关注方面`}
                      className="cursor-pointer rounded-full bg-[var(--color-paper)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-series-blue)] shadow-[var(--shadow-xs)] hover:bg-[var(--color-series-blue)] hover:text-white"
                    >
                      +方面
                    </button>
                  </div>
                ))
              : discovery.phrases.map((ph) => (
                  <div
                    key={ph.phrase}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[var(--color-inset)]/80 py-1 pr-1.5 pl-3 text-[12.5px] transition-colors hover:bg-[var(--color-inset)]"
                  >
                    <button
                      type="button"
                      onClick={() => openDiscoveryItem("phrase", ph.phrase)}
                      className="inline-flex cursor-pointer items-center gap-1.5 text-left"
                    >
                      <span className="font-semibold text-[var(--color-ink)]">{ph.phrase}</span>
                       {preferChinese && termTranslations.glosses.get(ph.phrase) ? <span>{termTranslations.glosses.get(ph.phrase)}</span> : null}
                      <span className="text-[11.5px] text-[var(--color-ink-muted)] tabular-nums">
                        {ph.contentCount} 篇
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => addAttributeDefinition(ph.phrase)}
                      className="cursor-pointer rounded-full bg-[var(--color-paper)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-series-blue)] shadow-[var(--shadow-xs)] hover:bg-[var(--color-series-blue)] hover:text-white"
                    >
                      +方面
                    </button>
                  </div>
                ))}
          </div>
        </div>

        {/* Step 2: Objects & Attributes Picker */}
        <div className="grid grid-cols-1 divide-y divide-[var(--color-border-subtle)] border-b border-[var(--color-border-subtle)] lg:grid-cols-2 lg:divide-x lg:divide-y-0">
          <div className="space-y-3 px-6 py-4.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="inline-flex size-5.5 items-center justify-center rounded-full bg-[var(--color-accent-soft)] text-[11.5px] font-semibold text-[var(--color-accent)]">
                  2
                </span>
                <span className="text-[13.5px] font-semibold text-[var(--color-ink)]">
                  想对比的对象（{objects.length}/6）
                </span>
              </div>
              <span className="text-[11.5px] text-[var(--color-ink-muted)]">逗号可填别名</span>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {objects.map((obj) => (
                <span
                  key={obj.label}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--color-accent-soft)] py-1 pr-2 pl-3 text-[12.5px] font-medium text-[var(--color-accent)]"
                >
                  <span>{obj.label}</span>
                  <button
                    type="button"
                    aria-label={`移除 ${obj.label}`}
                    onClick={() =>
                      setObjects((prev) => prev.filter((item) => item.label !== obj.label))
                    }
                    className="cursor-pointer rounded-full p-0.5 hover:bg-black/10"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={newObjectDraft}
                onChange={(e) => setNewObjectDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addObjectDefinition(newObjectDraft);
                  }
                }}
                placeholder="输入对象名，如 llama.cpp, llamacpp"
                className="h-9 flex-1 rounded-[var(--radius-control)] bg-[var(--color-inset)] px-3 text-[13px] text-[var(--color-ink)] placeholder:text-[var(--color-ink-muted)] focus:bg-[var(--color-paper)] focus:ring-1 focus:ring-[var(--color-border-strong)] focus:outline-none"
              />
              <Button
                size="sm"
                variant="secondary"
                onClick={() => addObjectDefinition(newObjectDraft)}
                icon={<Plus className="size-3.5" />}
              >
                添加
              </Button>
            </div>
          </div>

          <div className="space-y-3 px-6 py-4.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13.5px] font-semibold text-[var(--color-ink)]">
                想看的方面（{attributes.length}/8）
              </span>
              <span className="text-[11.5px] text-[var(--color-ink-muted)]">逗号可填同义词</span>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {attributes.map((attr) => (
                <span
                  key={attr.label}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#2557D6]/10 py-1 pr-2 pl-3 text-[12.5px] font-medium text-[#2557D6]"
                >
                  <span>{attr.label}</span>
                  <button
                    type="button"
                    aria-label={`移除 ${attr.label}`}
                    onClick={() =>
                      setAttributes((prev) => prev.filter((item) => item.label !== attr.label))
                    }
                    className="cursor-pointer rounded-full p-0.5 hover:bg-black/10"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={newAttributeDraft}
                onChange={(e) => setNewAttributeDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addAttributeDefinition(newAttributeDraft);
                  }
                }}
                placeholder="输入关注方面，如 价格, cost, pricing"
                className="h-9 flex-1 rounded-[var(--radius-control)] bg-[var(--color-inset)] px-3 text-[13px] text-[var(--color-ink)] placeholder:text-[var(--color-ink-muted)] focus:bg-[var(--color-paper)] focus:ring-1 focus:ring-[var(--color-border-strong)] focus:outline-none"
              />
              <Button
                size="sm"
                variant="secondary"
                onClick={() => addAttributeDefinition(newAttributeDraft)}
                icon={<Plus className="size-3.5" />}
              >
                添加
              </Button>
            </div>
          </div>
        </div>

        {/* Step 3: Heatmap / Table Matrix */}
        <div className="px-6 py-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex size-5.5 items-center justify-center rounded-full bg-[var(--color-primary)] text-[11.5px] font-semibold text-[var(--color-primary-foreground)]">
                3
              </span>
              <div>
                <h2 className="text-[14.5px] font-semibold text-[var(--color-ink)]">
                  话题对比矩阵
                </h2>
                <p className="text-[12px] text-[var(--color-ink-muted)]">
                  上行是帖子数，下行是占该对象讨论的比例 · 点任意格子看原帖并做标记
                </p>
              </div>
            </div>

            <CossTabs
              ariaLabel="切换热力图与明细表"
              value={matrixViewMode}
              onChange={setMatrixViewMode}
              options={[
                { value: "heatmap", label: "热力图", icon: <Grid2x2 className="size-3.5" /> },
                { value: "table", label: "明细表", icon: <Table2 className="size-3.5" /> },
              ]}
            />
          </div>

          {matrixViewMode === "heatmap" ? (
            <EChartView
              option={heatmapOption}
              height={Math.max(256, objects.length * 74 + 78)}
              ariaLabel="话题对比热力图"
              onPointClick={(ev) => {
                const cell = orderedCells[ev.dataIndex];
                if (cell) openCell(cell);
              }}
            />
          ) : (
            <DataTable
              data={matrix.cells}
              columns={matrixTableColumns}
              ariaLabel="话题对比明细表"
              getRowId={(row) => `${row.objectLabel}:${row.attributeLabel}`}
              activeRowId={
                activeCell ? `${activeCell.objectLabel}:${activeCell.attributeLabel}` : null
              }
              onRowActivate={openCell}
            />
          )}

          {matrix.review ? (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-tile)] bg-[var(--color-positive-soft)] px-4 py-2.5 text-[12.5px] text-[var(--color-positive)]">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <CheckCircle2 className="size-4" />
                已完成人工核对：{matrix.review.reviewedCount} 篇（论点：{matrix.review.claim}）
              </span>
              <span className="tabular-nums opacity-85">
                待核对 {matrix.review.unreviewedCandidateCount} 篇
              </span>
            </div>
          ) : null}
        </div>
      </section>

      {/* Elevated Evidence & Manual Review Drawer */}
      <Drawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        size="wide"
        title={
          activeCell
            ? `${activeCell.objectLabel} × ${activeCell.attributeLabel}`
            : activeDiscoveryKeyword
              ? `热词「${activeDiscoveryKeyword.term}」相关原帖`
              : activeDiscoveryPhrase
                ? `常见搭配「${activeDiscoveryPhrase.phrase}」相关原帖`
                : "原帖核对"
        }
        description={
          activeCell
            ? "下面高亮了帖子中同时提到两者的原句，看完后可以顺手打上你的判断标记。"
            : "以下是系统在当前样本里找到的原句片段。"
        }
        headerMeta={
          activeCell ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="accent">{activeCell.contentCount} 篇帖子</Badge>
              {activeCell.shareOfObjectMentionsPct !== null ? (
                <Badge variant="neutral">
                  占「{activeCell.objectLabel}」讨论 {activeCell.shareOfObjectMentionsPct.toFixed(1)}%
                </Badge>
              ) : null}
              <Badge variant="neutral">{activeCell.distinctPlatformHandles} 位作者</Badge>
              {activeCell.largestAuthorContentCount >= 4 ? (
                <Badge variant="caution">
                  单人最多发了 {activeCell.largestAuthorContentCount} 篇
                </Badge>
              ) : null}
              <button
                type="button"
                onClick={toggleMode}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--color-inset)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
              >
                <Languages className="size-3" />
                {preferChinese ? "中文对照" : "仅看原文"}
              </button>
            </div>
          ) : null
        }
        footer={
          activeCell ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-[12px] text-[var(--color-ink-muted)] tabular-nums">
                已标记 <strong className="text-[var(--color-ink)]">{pendingCount}</strong> 篇帖子（结果仅当前会话汇总，不自动改写数据）
              </span>
              <Button
                size="sm"
                variant="primary"
                disabled={submittingReview || pendingCount === 0}
                onClick={() => void handleSubmitReview()}
                icon={
                  submittingReview ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Check className="size-3.5" />
                  )
                }
              >
                {submittingReview ? "汇总中…" : "汇总我的标记"}
              </Button>
            </div>
          ) : undefined
        }
      >
        {preferChinese && (evidenceTranslations.pending || evidenceTranslations.error) ? <p role="status" className="mb-3 text-[12px] text-[var(--color-ink-muted)]">
          {evidenceTranslations.error ? "译文暂不可用，分析结果与原文不受影响。" : "正在翻译本页引文，分析已完成。"}
        </p> : null}
        {activeCell ? (
          <div className="space-y-5">
            {/* Sensitivity warning if a single author dominates */}
            {activeCell.sensitivity.withoutLargestKnownAuthor ? (
              <div className="flex items-start gap-2.5 rounded-[var(--radius-tile)] bg-[var(--color-inset)] px-3.5 py-3 text-[12.5px] text-[var(--color-ink-secondary)]">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-[var(--color-caution)]" />
                <span>
                  去掉发帖最多的那位作者后，比例为{" "}
                  <strong className="text-[var(--color-ink)] tabular-nums">
                    {activeCell.sensitivity.withoutLargestKnownAuthor.remainingSharePctMin !== null
                      ? `${activeCell.sensitivity.withoutLargestKnownAuthor.remainingSharePctMin.toFixed(1)}%`
                      : "—"}
                  </strong>
                  ，可以用来检查结论是否被单人刷屏影响。
                </span>
              </div>
            ) : null}

            {/* Optional Note / Claim for review */}
            <div className="space-y-1.5">
              <label
                htmlFor="r6-claim-input"
                className="block text-[12.5px] font-medium text-[var(--color-ink)]"
              >
                你想核对的观点（可选）
              </label>
              <input
                id="r6-claim-input"
                type="text"
                value={claimText}
                onChange={(e) => setClaimText(e.target.value)}
                placeholder={`例如：大家提到 ${activeCell.objectLabel} 的 ${activeCell.attributeLabel} 时，主要在吐槽什么？`}
                className="h-9.5 w-full rounded-[var(--radius-control)] bg-[var(--color-inset)] px-3 text-[13px] text-[var(--color-ink)] placeholder:text-[var(--color-ink-muted)] focus:bg-[var(--color-paper)] focus:ring-1 focus:ring-[var(--color-border-strong)] focus:outline-none"
              />
            </div>

            {/* Evidence Post List */}
            {activeCell.evidence.length === 0 ? (
              <StateNotice
                kind="empty"
                title="暂时没有匹配的帖子"
                description="可以点顶部「重新统计」或放宽别名后重试。"
              />
            ) : (
              <div className="divide-y divide-[var(--color-border-subtle)]">
                {activeCell.evidence.map((ev) => {
                  const key = buildEvidenceVerdictKey(
                    activeCell.objectLabel,
                    activeCell.attributeLabel,
                    ev,
                  );
                  const selected = pendingVerdicts[key];
                  const translatedQuote = evidenceTranslations.quotes.get(`${ev.contentId}:${ev.projectionSha256}:${ev.excerpt}`);

                  return (
                    <article key={key} className="space-y-3 py-4 first:pt-0">
                      <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--color-ink-muted)]">
                        <span className="font-medium text-[var(--color-ink-secondary)]">
                          {platformText(ev.platform)} · {ev.field === "title" ? "标题" : "正文"}
                        </span>
                        <span className="font-mono text-[11px] opacity-75">
                          #{ev.contentId.slice(-6)}
                        </span>
                      </div>

                      <div className="rounded-[var(--radius-tile)] bg-[var(--color-inset)]/65 px-3.5 py-3">
                        <HighlightedExcerpt evidence={ev} />
                        {preferChinese && translatedQuote ? (
                          <p className="mt-2 border-t border-[var(--color-border-subtle)] pt-2 text-[12.5px] leading-[1.6] text-[var(--color-ink-secondary)]">
                            <span className="mr-1.5 rounded-[4px] bg-[var(--color-accent-soft)] px-1 py-0.5 text-[10.5px] font-medium text-[var(--color-accent)]">
                              引文中文对照
                            </span>
                            {translatedQuote}
                          </p>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {VERDICT_META.map((item) => {
                          const isSelected = selected === item.value;
                          return (
                            <button
                              key={item.value}
                              type="button"
                              onClick={() => setEvidenceVerdict(activeCell, ev, item.value)}
                              aria-pressed={isSelected}
                              className={`tactile-press inline-flex h-7.5 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-[12px] font-medium transition-all ${
                                isSelected
                                  ? item.activeClass
                                  : "border-[var(--color-border)] bg-[var(--color-paper)] text-[var(--color-ink-secondary)] hover:bg-[var(--color-inset)] hover:text-[var(--color-ink)]"
                              }`}
                            >
                              {item.value === "supports" ? (
                                <Check className="size-3" />
                              ) : item.value === "contradicts" ? (
                                <XCircle className="size-3" />
                              ) : item.value === "uncertain" ? (
                                <HelpCircle className="size-3" />
                              ) : null}
                              <span>{item.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {activeCell.evidenceTruncated ? (
              <div className="pt-1 text-center">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={loadingMoreEvidence}
                  onClick={() => void handleLoadMoreCellEvidence()}
                >
                  {loadingMoreEvidence ? "加载中…" : "加载更多原帖"}
                </Button>
              </div>
            ) : null}
          </div>
        ) : activeDiscoveryKeyword || activeDiscoveryPhrase ? (
          <div className="divide-y divide-[var(--color-border-subtle)]">
            {(activeDiscoveryKeyword?.evidence ?? activeDiscoveryPhrase?.evidence ?? []).map(
              (ev, i) => (
                <article key={`${ev.contentId}-${i}`} className="space-y-2 py-4 first:pt-0">
                  <div className="flex items-center justify-between text-[12px] text-[var(--color-ink-muted)]">
                    <span className="font-medium text-[var(--color-ink-secondary)]">
                      {platformText(ev.platform)} · {ev.field === "title" ? "标题" : "正文"}
                    </span>
                    <span className="font-mono text-[11px] opacity-75">
                      #{ev.contentId.slice(-6)}
                    </span>
                  </div>
                  <p className="rounded-[var(--radius-tile)] bg-[var(--color-inset)]/65 px-3.5 py-3 text-[13.5px] leading-[1.7] text-[var(--color-ink-body)]">
                    {ev.excerpt}
                  </p>
                  {preferChinese && evidenceTranslations.quotes.get(`${ev.contentId}:${ev.projectionSha256}:${ev.excerpt}`) ? <p lang="zh-CN" className="px-3.5 text-[13.5px] leading-[1.7] text-[var(--color-ink-secondary)]">
                    {evidenceTranslations.quotes.get(`${ev.contentId}:${ev.projectionSha256}:${ev.excerpt}`)}
                  </p> : null}
                </article>
              ),
            )}
          </div>
        ) : null}
      </Drawer>
    </div>
  );
}
