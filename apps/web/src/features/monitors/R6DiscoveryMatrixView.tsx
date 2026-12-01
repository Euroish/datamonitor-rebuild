import {
  AlertTriangle,
  CheckCircle2,
  Grid2x2,
  HelpCircle,
  Loader2,
  MinusCircle,
  Plus,
  RefreshCw,
  Sparkles,
  Table2,
  X,
  XCircle,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ApiError } from "@/api/client";
import type {
  MentionMatrixRequest,
  MentionMatrixResponse,
  MonitorResearchDiscoveryResponse,
} from "@/api/contracts";
import { runMonitorDiscovery, runProjectMentionMatrix } from "@/api/queries";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { DataTable, type EditorialColumnDef } from "@/ui/DataTable";
import { Drawer } from "@/ui/Drawer";
import { StateNotice } from "@/ui/StateNotice";
import { CossTabs } from "@/ui/Tabs";
import { EChartView } from "@/viz/EChartView";
import { buildChartOption } from "@/viz/registry";
import { DEMO_R6_DISCOVERY, DEMO_R6_MATRIX } from "./r6DemoFixtures";
import {
  buildEvidenceVerdictKey,
  buildMentionMatrixChartData,
  sliceMentionExcerpt,
} from "./r6Utils";

type ReviewVerdict = "supports" | "contradicts" | "uncertain" | "irrelevant";
type MatrixCellRecord = MentionMatrixResponse["cells"][number];

interface R6DiscoveryMatrixViewProps {
  monitorId: string | null;
  projectId: string | null;
  windowRange: "7d" | "14d" | "30d";
}

const VERDICT_META: Array<{
  value: ReviewVerdict;
  label: string;
  activeClass: string;
}> = [
  {
    value: "supports",
    label: "支持",
    activeClass: "bg-[var(--color-positive)] text-white",
  },
  {
    value: "contradicts",
    label: "反例",
    activeClass: "bg-[var(--color-danger)] text-white",
  },
  {
    value: "uncertain",
    label: "待核验",
    activeClass: "bg-[var(--color-caution)] text-white",
  },
  {
    value: "irrelevant",
    label: "无关",
    activeClass: "bg-[var(--color-ink-secondary)] text-white",
  },
];

const COMPARISON_STATUS_LABEL: Record<
  MentionMatrixResponse["comparisons"][number]["status"],
  string
> = {
  compared: "可对比",
  insufficient_objects: "对象提及不足",
  no_co_mentions: "暂无共现",
  ambiguous_aliases: "别名存在歧义",
};

function makeDefinition(raw: string): { label: string; aliases: string[] } {
  const parts = raw
    .split(/[,，/|]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const label = (parts[0] ?? raw.trim()).slice(0, 80);
  const aliases = Array.from(new Set(parts.length > 0 ? parts : [label])).slice(0, 5);
  return { label, aliases };
}

/**
 * R6 Evidence-Backed Discovery & Object-Attribute Co-Occurrence Matrix View.
 * - Mounted under MonitorsPage "比较对象" (zero extra top-level navigation).
 * - Uses `f46c1b3` real `MonitorResearchDiscoveryResponse` and `MentionMatrixResponse` DTOs.
 * - Combines existing `viz/charts/matrixChart.ts` heatmap + sortable `DataTable` + Vaul Evidence Drawer
 *   with UTF-16 offset highlighting, human review verdicts, and `expectedFingerprint` 409 conflict handling.
 */
export function R6DiscoveryMatrixView({
  monitorId,
  projectId,
  windowRange,
}: R6DiscoveryMatrixViewProps) {
  const { isAuthenticated, authGeneration, openAuthPrompt } = useAuthSession();

  const [discoveryTab, setDiscoveryTab] = useState<"keywords" | "phrases">("keywords");
  const [matrixView, setMatrixView] = useState<"heatmap" | "table">("heatmap");

  const [discovery, setDiscovery] = useState<MonitorResearchDiscoveryResponse>(DEMO_R6_DISCOVERY);
  const [matrix, setMatrix] = useState<MentionMatrixResponse>(DEMO_R6_MATRIX);
  const [isLiveData, setIsLiveData] = useState(false);

  const [objects, setObjects] = useState<Array<{ label: string; aliases: string[] }>>(
    DEMO_R6_MATRIX.objects,
  );
  const [attributes, setAttributes] = useState<Array<{ label: string; aliases: string[] }>>(
    DEMO_R6_MATRIX.attributes,
  );
  const [newObjectDraft, setNewObjectDraft] = useState("");
  const [newAttributeDraft, setNewAttributeDraft] = useState("");

  const [computing, setComputing] = useState(false);
  const [computeError, setComputeError] = useState<string | null>(null);
  const [fingerprintConflict, setFingerprintConflict] = useState<string | null>(null);

  // Drawer focus: either a matrix cell or a discovery keyword/phrase
  const [drawerFocus, setDrawerFocus] = useState<
    | { kind: "matrix"; objectLabel: string; attributeLabel: string }
    | { kind: "discovery"; itemKind: "keyword" | "phrase"; key: string }
    | null
  >(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Human review verdicts (preserved across 409 fingerprint conflicts!)
  const [verdicts, setVerdicts] = useState<Record<string, ReviewVerdict>>({});
  const [reviewClaim, setReviewClaim] = useState(
    "vLLM 与 SGLang 在延迟及显存讨论中均有高共现，需区分场景核对原文证据。",
  );
  const [submittingReview, setSubmittingReview] = useState(false);
  const [loadingMoreEvidence, setLoadingMoreEvidence] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  const { chartInput, orderedCells } = useMemo(
    () => buildMentionMatrixChartData(matrix),
    [matrix],
  );

  const matrixOption = useMemo(
    () => buildChartOption("mention-matrix", chartInput),
    [chartInput],
  );

  const focusedCell = useMemo<MatrixCellRecord | null>(() => {
    if (!drawerFocus || drawerFocus.kind !== "matrix") return null;
    return (
      matrix.cells.find(
        (c) =>
          c.objectLabel === drawerFocus.objectLabel &&
          c.attributeLabel === drawerFocus.attributeLabel,
      ) ?? null
    );
  }, [drawerFocus, matrix.cells]);

  const focusedDiscovery = useMemo(() => {
    if (!drawerFocus || drawerFocus.kind !== "discovery") return null;
    if (drawerFocus.itemKind === "keyword") {
      const found = discovery.keywords.find((k) => k.term === drawerFocus.key);
      return found ? { title: found.term, ...found } : null;
    }
    const found = discovery.phrases.find((p) => p.phrase === drawerFocus.key);
    return found ? { title: found.phrase, ...found } : null;
  }, [drawerFocus, discovery.keywords, discovery.phrases]);

  const openMatrixCell = (cell: MatrixCellRecord) => {
    setDrawerFocus({
      kind: "matrix",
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
      toast.error("单次矩阵最多对比 6 个对象");
      return;
    }
    const def = makeDefinition(trimmed);
    if (objects.some((o) => o.label.toLowerCase() === def.label.toLowerCase())) {
      toast.info(`对象「${def.label}」已在矩阵中`);
      return;
    }
    setObjects((prev) => [...prev, def]);
    setNewObjectDraft("");
  };

  const addAttributeDefinition = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (attributes.length >= 8) {
      toast.error("单次矩阵最多配置 8 个观察属性");
      return;
    }
    const def = makeDefinition(trimmed);
    if (attributes.some((a) => a.label.toLowerCase() === def.label.toLowerCase())) {
      toast.info(`属性「${def.label}」已在矩阵中`);
      return;
    }
    setAttributes((prev) => [...prev, def]);
    setNewAttributeDraft("");
  };

  const buildScope = (): MentionMatrixRequest["scope"] => {
    const days = windowRange === "7d" ? 7 : windowRange === "30d" ? 30 : 14;
    const now = new Date();
    const from = new Date(now.getTime() - days * 86_400_000).toISOString();
    return {
      from,
      to: now.toISOString(),
      timeBasis: "published",
      bucket: "day",
      threadAware: true,
    };
  };

  const handleRecomputeMatrix = async () => {
    if (objects.length === 0 || attributes.length === 0) {
      toast.error("请至少保留 1 个比较对象和 1 个观察属性");
      return;
    }

    setFingerprintConflict(null);
    setComputeError(null);

    if (!isAuthenticated || !projectId) {
      // Demo recompute: refresh matrix cells & mint a fresh demo fingerprint so 409 recovery flow is testable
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
              objectMentionCount: 42,
              objectUnknownAuthorCount: 1,
              objectUnknownThreadCount: 2,
              objectAmbiguousAliasCount: 0,
              objectMultiMentionCount: 4,
              contentCount: 11,
              ambiguousEvidenceCount: 0,
              sampleSharePct: 1.9,
              shareOfObjectMentionsPct: 26.2,
              sensitivity: { withoutLargestKnownAuthor: null, withoutLargestExplicitThread: null },
              review: null,
              distinctPlatformHandles: 10,
              unknownAuthorCount: 0,
              largestAuthorContentCount: 2,
              distinctExplicitThreads: 8,
              unknownThreadCount: 1,
              largestThreadContentCount: 2,
              evidence: [],
              evidenceTruncated: false,
            });
          }
        }
      }
      const nextHex = Date.now().toString(16).padStart(64, "a").slice(0, 64);
      setMatrix((prev) => ({
        ...prev,
        objects,
        attributes,
        cells: nextCells,
        analysisFingerprint: nextHex,
        generatedAt: new Date().toISOString(),
      }));
      setIsLiveData(false);
      toast.success("已更新共现候选矩阵与指纹（演示预览）");
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setComputing(true);

    try {
      const scope = buildScope();
      const [matrixRes, discoveryRes] = await Promise.all([
        runProjectMentionMatrix(
          projectId,
          { scope, objects, attributes },
          authGeneration,
          controller.signal,
        ),
        monitorId
          ? runMonitorDiscovery(
              monitorId,
              { scope: { from: scope.from, to: scope.to } },
              authGeneration,
              controller.signal,
            )
          : Promise.resolve(null),
      ]);
      setMatrix(matrixRes);
      if (discoveryRes) setDiscovery(discoveryRes);
      setIsLiveData(true);
      toast.success("已按最新样本重算 R6 发现与共现候选矩阵");
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof ApiError) {
        if (err.isAuthError) {
          openAuthPrompt("计算 R6 发现与共现矩阵需要先登录账号。");
        } else if (err.status === 403) {
          setComputeError("当前账号权限不足或缺少浏览器会话，无法执行实时 R6 矩阵计算。");
        } else {
          setComputeError(err.message);
        }
      } else {
        setComputeError("重算共现矩阵失败，请稍后重试。");
      }
    } finally {
      setComputing(false);
    }
  };

  const handleLoadMoreCellEvidence = async () => {
    if (!focusedCell) return;
    if (!isAuthenticated || !projectId) {
      toast.info("演示预览模式：实时环境下将携带 expectedFingerprint 分页加载后续证据");
      return;
    }

    setLoadingMoreEvidence(true);
    try {
      const nextOffset = focusedCell.evidence.length;
      const res = await runProjectMentionMatrix(
        projectId,
        {
          scope: buildScope(),
          objects,
          attributes,
          evidence: {
            objectLabel: focusedCell.objectLabel,
            attributeLabel: focusedCell.attributeLabel,
            offset: nextOffset,
            limit: 20,
            expectedFingerprint: matrix.analysisFingerprint,
          },
        },
        authGeneration,
      );
      setMatrix(res);
      setFingerprintConflict(null);
    } catch (err) {
      if (err instanceof ApiError && err.isConflict) {
        setFingerprintConflict(
          "翻页时检测到分析样本指纹已变化（409）。请先重算最新矩阵，再继续翻阅同指纹证据。",
        );
      } else {
        toast.error(err instanceof Error ? err.message : "加载更多证据失败");
      }
    } finally {
      setLoadingMoreEvidence(false);
    }
  };

  const pendingReviewEntries = useMemo(() => {
    const entries: NonNullable<MentionMatrixRequest["review"]>["entries"] = [];
    for (const cell of matrix.cells) {
      for (const ev of cell.evidence) {
        const key = buildEvidenceVerdictKey(cell.objectLabel, cell.attributeLabel, ev);
        const verdict = verdicts[key];
        if (!verdict) continue;
        entries.push({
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
    return entries;
  }, [matrix.cells, verdicts]);

  const handleSubmitReview = async () => {
    if (pendingReviewEntries.length === 0) {
      toast.error("请先在证据列表中至少标注 1 条支持/反例/待核验/无关");
      return;
    }

    if (!isAuthenticated || !projectId) {
      // Apply verdicts locally to demo cell tallies
      setMatrix((prev) => ({
        ...prev,
        review: {
          claim: reviewClaim.trim() || "人工抽检复核结论",
          method: "user_provided_assessments",
          reviewFingerprint: prev.analysisFingerprint,
          reviewedCount: pendingReviewEntries.length,
          unreviewedCandidateCount: Math.max(0, 60 - pendingReviewEntries.length),
        },
        cells: prev.cells.map((cell) => {
          const matching = pendingReviewEntries.filter(
            (e) => e.objectLabel === cell.objectLabel && e.attributeLabel === cell.attributeLabel,
          );
          if (matching.length === 0) return cell;
          const counts = { supports: 0, contradicts: 0, uncertain: 0, irrelevant: 0 };
          for (const e of matching) counts[e.verdict] += 1;
          return {
            ...cell,
            review: {
              ...counts,
              unreviewed: Math.max(0, cell.contentCount - matching.length),
              evidence: [],
            },
          };
        }),
      }));
      toast.success(`已记录 ${pendingReviewEntries.length} 条人工复核标注（演示预览）`);
      return;
    }

    setSubmittingReview(true);
    try {
      const updated = await runProjectMentionMatrix(
        projectId,
        {
          scope: buildScope(),
          objects,
          attributes,
          review: {
            claim: (reviewClaim.trim() || "人工抽检复核结论").slice(0, 500),
            expectedFingerprint: matrix.analysisFingerprint,
            entries: pendingReviewEntries.slice(0, 100),
          },
        },
        authGeneration,
      );
      setMatrix(updated);
      setFingerprintConflict(null);
      toast.success(`已提交 ${pendingReviewEntries.length} 条复核标注并绑定当前指纹`);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.isAuthError) {
          openAuthPrompt("提交复核标注需要先登录账号。");
        } else if (err.isConflict) {
          // Preserve local verdicts cleanly!
          setFingerprintConflict(
            "提交标注失败（409）：样本指纹已过期，你的本地标注已完整保留。请先点击「重新计算矩阵」更新指纹后再提交。",
          );
        } else {
          toast.error(err.message);
        }
      } else {
        toast.error("提交复核标注失败");
      }
    } finally {
      setSubmittingReview(false);
    }
  };

  const matrixTableColumns = useMemo<EditorialColumnDef<MatrixCellRecord>[]>(
    () => [
      {
        accessorKey: "objectLabel",
        header: "对象",
        cell: ({ row }) => (
          <span className="font-medium text-[var(--color-ink)]">{row.original.objectLabel}</span>
        ),
      },
      {
        accessorKey: "attributeLabel",
        header: "观察属性",
      },
      {
        accessorKey: "contentCount",
        header: "共现候选数",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className="font-semibold text-[var(--color-ink)] tabular-nums">
            {row.original.objectMentionCount === 0 ? "未提及" : row.original.contentCount}
          </span>
        ),
      },
      {
        accessorKey: "shareOfObjectMentionsPct",
        header: "占对象提及比",
        meta: { align: "right" },
        cell: ({ row }) => {
          const pct = row.original.shareOfObjectMentionsPct;
          return pct === null ? "—" : `${pct.toFixed(1)}%`;
        },
      },
      {
        accessorKey: "distinctPlatformHandles",
        header: "独立作者",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className="text-[var(--color-ink-secondary)] tabular-nums">
            {row.original.distinctPlatformHandles} 人
            {row.original.largestAuthorContentCount >= 4 ? (
              <span className="ml-1 text-[11px] text-[var(--color-caution)]">
                (最大 {row.original.largestAuthorContentCount})
              </span>
            ) : null}
          </span>
        ),
      },
      {
        id: "review",
        header: "人工复核",
        enableSorting: false,
        meta: { align: "right" },
        cell: ({ row }) => {
          const rev = row.original.review;
          const totalReviewed = rev
            ? rev.supports + rev.contradicts + rev.uncertain + rev.irrelevant
            : 0;
          if (!rev || totalReviewed === 0) {
            return <Badge variant="outline">待抽检</Badge>;
          }
          return (
            <span className="inline-flex items-center gap-1 text-[11.5px] tabular-nums">
              <Badge variant="positive">支持 {rev.supports}</Badge>
              {rev.contradicts > 0 ? <Badge variant="caution">反例 {rev.contradicts}</Badge> : null}
            </span>
          );
        },
      },
    ],
    [],
  );

  return (
    <div data-slot="r6-discovery-matrix" className="space-y-6">
      {/* Mode Banner & Back Link */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-panel)] bg-[var(--color-surface)] px-5 py-3.5 shadow-[var(--shadow-xs)] ring-1 ring-[var(--color-border)]">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="text-[15.5px] font-semibold tracking-[-0.018em] text-[var(--color-ink)]">
            对象对比 · R6 发现与共现候选矩阵
          </h2>
          <Badge variant="caution">共现候选 · 非因果/情绪结论</Badge>
          {!isLiveData ? <Badge variant="accent">演示预览</Badge> : <Badge variant="positive">实时样本</Badge>}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[var(--color-ink-muted)] tabular-nums">
          <span>
            抽样 {matrix.sampling.sampledCount} / {matrix.sampling.totalInScope} 条
            {matrix.sampling.includesAllScopeRecords ? "（全量）" : "（分层抽样）"}
          </span>
          <span>·</span>
          <span className="font-mono">指纹 {matrix.analysisFingerprint.slice(0, 8)}</span>
          <Button
            size="xs"
            variant="secondary"
            disabled={computing}
            onClick={() => void handleRecomputeMatrix()}
            icon={
              computing ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <RefreshCw className="size-3" />
              )
            }
          >
            重新计算
          </Button>
        </div>
      </div>

      {fingerprintConflict ? (
        <StateNotice
          kind="conflict"
          title="分析样本指纹已变化（409）"
          description={fingerprintConflict}
          action={
            <Button
              size="xs"
              variant="primary"
              onClick={() => void handleRecomputeMatrix()}
              icon={<RefreshCw className="size-3" />}
            >
              重新计算最新矩阵
            </Button>
          }
        />
      ) : null}

      {computeError ? (
        <StateNotice kind="error" title="R6 分析请求未完成" description={computeError} />
      ) : null}

      {/* Section A: R6 Discovery (Keywords & Phrases Candidates) */}
      <section className="rounded-[var(--radius-sheet)] bg-[var(--color-surface)] p-5 shadow-[var(--shadow-sheet)] ring-1 ring-[var(--color-border)] sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--color-ink)]">
              样本高频发现（候选对象与属性线索）
            </h3>
            <p className="mt-0.5 text-[12.5px] text-[var(--color-ink-muted)]">
              点击任意词条查看原文片段，或一键加入下方共现矩阵作为「比较对象 / 观察属性」。
            </p>
          </div>

          <CossTabs
            ariaLabel="发现候选类型"
            value={discoveryTab}
            onChange={setDiscoveryTab}
            options={[
              {
                value: "keywords",
                label: `高频词 (${discovery.keywords.length})`,
                icon: <Sparkles className="size-3.5" />,
              },
              {
                value: "phrases",
                label: `高频短语 (${discovery.phrases.length})`,
              },
            ]}
          />
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          {discoveryTab === "keywords"
            ? discovery.keywords.map((kw) => (
                <div
                  key={kw.term}
                  className="inline-flex items-center gap-1 rounded-[10px] bg-[var(--color-canvas)] py-1.5 pr-1.5 pl-3 text-[12.5px] ring-1 ring-[var(--color-border)] transition-colors hover:bg-[var(--color-inset)]"
                >
                  <button
                    type="button"
                    onClick={() => openDiscoveryItem("keyword", kw.term)}
                    className="flex cursor-pointer items-baseline gap-1.5 text-left"
                  >
                    <span className="font-medium text-[var(--color-ink)]">{kw.term}</span>
                    <span className="text-[11.5px] text-[var(--color-ink-muted)] tabular-nums">
                      {kw.contentCount} 篇 · {kw.sampleSharePct?.toFixed(1) ?? "—"}%
                    </span>
                  </button>
                  <button
                    type="button"
                    title={`将 ${kw.term} 添加为比较对象`}
                    onClick={() => addObjectDefinition(kw.term)}
                    className="ml-1 cursor-pointer rounded-[6px] px-1.5 py-0.5 text-[11px] font-medium text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)]"
                  >
                    +对象
                  </button>
                  <button
                    type="button"
                    title={`将 ${kw.term} 添加为观察属性`}
                    onClick={() => addAttributeDefinition(kw.term)}
                    className="cursor-pointer rounded-[6px] px-1.5 py-0.5 text-[11px] font-medium text-[var(--color-series-blue)] hover:bg-[#2557D6]/10"
                  >
                    +属性
                  </button>
                </div>
              ))
            : discovery.phrases.map((ph) => (
                <div
                  key={ph.phrase}
                  className="inline-flex items-center gap-1 rounded-[10px] bg-[var(--color-canvas)] py-1.5 pr-1.5 pl-3 text-[12.5px] ring-1 ring-[var(--color-border)] transition-colors hover:bg-[var(--color-inset)]"
                >
                  <button
                    type="button"
                    onClick={() => openDiscoveryItem("phrase", ph.phrase)}
                    className="flex cursor-pointer items-baseline gap-1.5 text-left"
                  >
                    <span className="font-medium text-[var(--color-ink)]">{ph.phrase}</span>
                    <span className="text-[11.5px] text-[var(--color-ink-muted)] tabular-nums">
                      {ph.contentCount} 篇 · {ph.sampleSharePct?.toFixed(1) ?? "—"}%
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => addAttributeDefinition(ph.phrase)}
                    className="ml-1 cursor-pointer rounded-[6px] px-1.5 py-0.5 text-[11px] font-medium text-[var(--color-series-blue)] hover:bg-[#2557D6]/10"
                  >
                    +属性
                  </button>
                </div>
              ))}
        </div>
      </section>

      {/* Section B: Object × Attribute Co-Occurrence Matrix */}
      <section className="overflow-hidden rounded-[var(--radius-sheet)] bg-[var(--color-surface)] shadow-[var(--shadow-sheet)] ring-1 ring-[var(--color-border)]">
        {/* Editable Objects & Attributes Definitions */}
        <div className="grid grid-cols-1 gap-4 border-b border-[var(--color-border)] bg-[var(--color-canvas)]/60 p-5 md:grid-cols-2 sm:p-6">
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[12px] font-medium text-[var(--color-ink-secondary)]">
              <span>比较对象（{objects.length} / 6）</span>
              <span className="text-[11px] text-[var(--color-ink-muted)]">逗号分隔可填别名</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {objects.map((obj) => (
                <span
                  key={obj.label}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--color-accent-soft)] py-0.5 pr-1.5 pl-2.5 text-[12px] font-medium text-[var(--color-accent)]"
                >
                  <span>{obj.label}</span>
                  {objects.length > 1 ? (
                    <button
                      type="button"
                      aria-label={`移除对象 ${obj.label}`}
                      onClick={() =>
                        setObjects((prev) => prev.filter((item) => item.label !== obj.label))
                      }
                      className="cursor-pointer rounded-full p-0.5 hover:bg-black/10"
                    >
                      <X className="size-3" />
                    </button>
                  ) : null}
                </span>
              ))}
            </div>
            <div className="flex gap-1.5">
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
                placeholder="新增对象，例如 llama.cpp, llamacpp"
                className="h-8 flex-1 rounded-[8px] bg-[var(--color-surface)] px-2.5 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none"
              />
              <Button
                size="xs"
                variant="secondary"
                onClick={() => addObjectDefinition(newObjectDraft)}
                icon={<Plus className="size-3" />}
              >
                添加
              </Button>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-[12px] font-medium text-[var(--color-ink-secondary)]">
              <span>观察属性（{attributes.length} / 8）</span>
              <span className="text-[11px] text-[var(--color-ink-muted)]">同句字面共现匹配</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {attributes.map((attr) => (
                <span
                  key={attr.label}
                  className="inline-flex items-center gap-1 rounded-full bg-[#2557D6]/10 py-0.5 pr-1.5 pl-2.5 text-[12px] font-medium text-[var(--color-series-blue)]"
                >
                  <span>{attr.label}</span>
                  {attributes.length > 1 ? (
                    <button
                      type="button"
                      aria-label={`移除属性 ${attr.label}`}
                      onClick={() =>
                        setAttributes((prev) => prev.filter((item) => item.label !== attr.label))
                      }
                      className="cursor-pointer rounded-full p-0.5 hover:bg-black/10"
                    >
                      <X className="size-3" />
                    </button>
                  ) : null}
                </span>
              ))}
            </div>
            <div className="flex gap-1.5">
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
                placeholder="新增属性，例如 成本, cost, pricing"
                className="h-8 flex-1 rounded-[8px] bg-[var(--color-surface)] px-2.5 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none"
              />
              <Button
                size="xs"
                variant="secondary"
                onClick={() => addAttributeDefinition(newAttributeDraft)}
                icon={<Plus className="size-3" />}
              >
                添加
              </Button>
            </div>
          </div>
        </div>

        {/* Chart vs Table Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 pt-5 pb-2">
          <div className="space-y-0.5">
            <p className="text-[13.5px] font-medium text-[var(--color-ink)]">
              对象 × 属性字面同句共现候选矩阵
            </p>
            <p className="text-[12px] text-[var(--color-ink-muted)]">
              点击任意热力图单元格或数据表行，在右侧证据抽屉中阅读高亮原文并进行人工标注（支持 / 反例 / 待核验 / 无关）。
            </p>
          </div>
          <CossTabs
            ariaLabel="矩阵可视化切换"
            value={matrixView}
            onChange={setMatrixView}
            options={[
              { value: "heatmap", label: "热力矩阵", icon: <Grid2x2 className="size-3.5" /> },
              { value: "table", label: "可排序明细", icon: <Table2 className="size-3.5" /> },
            ]}
          />
        </div>

        <div className="px-4 pt-1 pb-6 sm:px-6">
          {matrixView === "heatmap" ? (
            <EChartView
              option={matrixOption}
              height={Math.max(240, objects.length * 64 + 80)}
              ariaLabel="对象与属性共现候选热力矩阵"
              onPointClick={(ev) => {
                const cell = orderedCells[ev.dataIndex];
                if (cell) openMatrixCell(cell);
              }}
            />
          ) : (
            <DataTable
              data={matrix.cells}
              columns={matrixTableColumns}
              ariaLabel="对象与属性共现候选明细表"
              getRowId={(cell) => `${cell.objectLabel}::${cell.attributeLabel}`}
              activeRowId={
                focusedCell ? `${focusedCell.objectLabel}::${focusedCell.attributeLabel}` : null
              }
              onRowActivate={(cell) => openMatrixCell(cell)}
            />
          )}
        </div>

        {/* Comparison Summary Strip */}
        {matrix.comparisons.length > 0 ? (
          <div className="grid grid-cols-1 gap-3 border-t border-[var(--color-border)] bg-[var(--color-canvas)]/50 px-6 py-4 sm:grid-cols-2 lg:grid-cols-4">
            {matrix.comparisons.map((cmp) => (
              <div
                key={cmp.attributeLabel}
                className="rounded-[var(--radius-tile)] bg-[var(--color-surface)] px-3.5 py-3 ring-1 ring-[var(--color-border-subtle)]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12.5px] font-semibold text-[var(--color-ink)]">
                    {cmp.attributeLabel}
                  </span>
                  <Badge variant={cmp.status === "compared" ? "neutral" : "caution"}>
                    {COMPARISON_STATUS_LABEL[cmp.status]}
                  </Badge>
                </div>
                <div className="mt-2 text-[12px] text-[var(--color-ink-secondary)] tabular-nums">
                  {cmp.leadingObjectLabels.length > 0 ? (
                    <span>
                      较高共现：{cmp.leadingObjectLabels.join("、")}
                      {cmp.highestSharePct !== null ? ` (${cmp.highestSharePct.toFixed(1)}%)` : ""}
                    </span>
                  ) : (
                    <span>当前样本无明确领先对象</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </section>

      {/* Right-Hand Vaul Evidence & Human Annotation Drawer */}
      <Drawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        title={
          focusedCell
            ? `共现候选证据 · ${focusedCell.objectLabel} × ${focusedCell.attributeLabel}`
            : focusedDiscovery
              ? `发现词证据 · ${focusedDiscovery.title}`
              : "R6 原文证据与人工复核"
        }
        description={
          focusedCell
            ? `共现候选 ${focusedCell.contentCount} 篇（占 ${focusedCell.objectLabel} 提及 ${
                focusedCell.shareOfObjectMentionsPct?.toFixed(1) ?? "—"
              }%）· 绑定指纹 ${matrix.analysisFingerprint.slice(0, 8)}`
            : focusedDiscovery
              ? `命中 ${focusedDiscovery.contentCount} 篇 · ${focusedDiscovery.distinctPlatformHandles} 位独立作者 · 绑定指纹 ${discovery.analysisFingerprint.slice(0, 8)}`
              : undefined
        }
        headerMeta={
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="caution">共现候选 · 需人工核对原文</Badge>
            {focusedCell ? (
              <Badge variant="neutral">
                独立作者 {focusedCell.distinctPlatformHandles} 人 · 显式讨论串{" "}
                {focusedCell.distinctExplicitThreads} 个
              </Badge>
            ) : null}
          </div>
        }
      >
        <div data-slot="r6-evidence-drawer-body" className="space-y-4">
          {fingerprintConflict ? (
            <StateNotice
              kind="conflict"
              title="样本指纹已过期（409）"
              description={fingerprintConflict}
              action={
                <Button
                  size="xs"
                  variant="primary"
                  onClick={() => void handleRecomputeMatrix()}
                >
                  重算最新矩阵
                </Button>
              }
            />
          ) : null}

          {focusedCell ? (
            <>
              {/* Sensitivity Notice */}
              {focusedCell.sensitivity.withoutLargestKnownAuthor ? (
                <div className="rounded-[var(--radius-tile)] bg-[var(--color-inset)] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--color-ink-secondary)] tabular-nums">
                  单作者敏感度检验：若剔除发文最多的 1 位已知作者（{focusedCell.sensitivity.withoutLargestKnownAuthor.excludedObjectCount} 篇），共现占比区间为{" "}
                  <strong className="text-[var(--color-ink)]">
                    {focusedCell.sensitivity.withoutLargestKnownAuthor.remainingSharePctMin?.toFixed(1) ?? "—"}% ~{" "}
                    {focusedCell.sensitivity.withoutLargestKnownAuthor.remainingSharePctMax?.toFixed(1) ?? "—"}%
                  </strong>
                  。
                </div>
              ) : null}

              {/* Evidence List with UTF-16 Offset Highlight & 4-Verdict Annotation */}
              {focusedCell.evidence.length > 0 ? (
                <div className="space-y-3">
                  {focusedCell.evidence.map((ev) => {
                    const verdictKey = buildEvidenceVerdictKey(
                      focusedCell.objectLabel,
                      focusedCell.attributeLabel,
                      ev,
                    );
                    const currentVerdict = verdicts[verdictKey];
                    const segments = sliceMentionExcerpt({
                      excerpt: ev.excerpt,
                      excerptStart: ev.excerptStart,
                      objectMatch: ev.objectMatch,
                      attributeMatch: ev.attributeMatch,
                    });

                    return (
                      <article
                        key={verdictKey}
                        data-slot="r6-evidence-card"
                        className="space-y-3 rounded-[var(--radius-tile)] bg-[var(--color-canvas)] p-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--color-ink-muted)]">
                          <div className="flex items-center gap-1.5">
                            <Badge variant="outline">{ev.platform}</Badge>
                            <span>{ev.field === "title" ? "标题" : "正文"}</span>
                            {ev.fieldTruncated || ev.excerptTruncated ? (
                              <Badge variant="caution">已截断投影</Badge>
                            ) : null}
                            {ev.objectMatch.ambiguous || ev.attributeMatch.ambiguous ? (
                              <Badge variant="caution">
                                <AlertTriangle className="size-3" />
                                别名歧义
                              </Badge>
                            ) : null}
                          </div>
                          <span className="font-mono text-[10.5px]">
                            #{ev.contentId.slice(-8)}
                          </span>
                        </div>

                        <p className="text-[13.5px] leading-relaxed text-[var(--color-ink-body)]">
                          {segments.map((seg, idx) => {
                            if (seg.kind === "object") {
                              return (
                                <mark
                                  key={idx}
                                  className="rounded-[4px] bg-[var(--color-accent-soft)] px-1 py-0.5 font-semibold text-[var(--color-accent)]"
                                >
                                  {seg.text}
                                </mark>
                              );
                            }
                            if (seg.kind === "attribute") {
                              return (
                                <mark
                                  key={idx}
                                  className="rounded-[4px] bg-[#2557D6]/12 px-1 py-0.5 font-semibold text-[var(--color-series-blue)]"
                                >
                                  {seg.text}
                                </mark>
                              );
                            }
                            if (seg.kind === "overlap") {
                              return (
                                <mark
                                  key={idx}
                                  className="rounded-[4px] bg-[#6D4AFF]/15 px-1 py-0.5 font-semibold text-[var(--color-series-violet)]"
                                >
                                  {seg.text}
                                </mark>
                              );
                            }
                            return <span key={idx}>{seg.text}</span>;
                          })}
                        </p>

                        {/* 4 Human Review Verdicts */}
                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          <span className="mr-1 text-[11.5px] text-[var(--color-ink-muted)]">
                            人工标注：
                          </span>
                          {VERDICT_META.map((opt) => {
                            const active = currentVerdict === opt.value;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                aria-pressed={active}
                                onClick={() =>
                                  setVerdicts((prev) => ({
                                    ...prev,
                                    [verdictKey]: opt.value,
                                  }))
                                }
                                className={`tactile-press inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                                  active
                                    ? opt.activeClass
                                    : "bg-[var(--color-surface)] text-[var(--color-ink-secondary)] ring-1 ring-[var(--color-border)] hover:text-[var(--color-ink)]"
                                }`}
                              >
                                {opt.value === "supports" ? (
                                  <CheckCircle2 className="size-3" />
                                ) : opt.value === "contradicts" ? (
                                  <XCircle className="size-3" />
                                ) : opt.value === "uncertain" ? (
                                  <HelpCircle className="size-3" />
                                ) : (
                                  <MinusCircle className="size-3" />
                                )}
                                <span>{opt.label}</span>
                              </button>
                            );
                          })}
                        </div>
                      </article>
                    );
                  })}

                  {focusedCell.evidenceTruncated || matrix.evidencePage?.hasMore ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      className="w-full"
                      disabled={loadingMoreEvidence}
                      onClick={() => void handleLoadMoreCellEvidence()}
                    >
                      {loadingMoreEvidence
                        ? "正在按同指纹加载更多证据…"
                        : "加载更多同指纹证据（expectedFingerprint）"}
                    </Button>
                  ) : null}
                </div>
              ) : (
                <StateNotice
                  kind="empty"
                  title="当前单元格暂无展开的原文片段"
                  description="该对象-属性对在当前演示快照下未展开片段，真实联调时点击下方按钮可按当前指纹拉取。"
                />
              )}

              {/* Review Submission Bar */}
              <div className="space-y-2.5 rounded-[var(--radius-panel)] bg-[var(--color-inset)] p-4">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="font-semibold text-[var(--color-ink)]">
                    提交复核标注（已标 {pendingReviewEntries.length} 条）
                  </span>
                  <span className="font-mono text-[11px] text-[var(--color-ink-muted)]">
                    fp: {matrix.analysisFingerprint.slice(0, 8)}
                  </span>
                </div>
                <textarea
                  rows={2}
                  value={reviewClaim}
                  onChange={(e) => setReviewClaim(e.target.value)}
                  placeholder="写下基于上述人工核对证据的审慎结论（claim）…"
                  className="w-full rounded-[8px] bg-[var(--color-surface)] p-2.5 text-[12.5px] text-[var(--color-ink)] ring-1 ring-[var(--color-border)] outline-none"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {!isLiveData ? (
                    <button
                      type="button"
                      onClick={() =>
                        setFingerprintConflict(
                          "演示模拟 409：分析样本指纹已变化，你刚勾选的标注均已保留，请先重算矩阵再提交。",
                        )
                      }
                      className="cursor-pointer text-[11.5px] text-[var(--color-ink-muted)] underline decoration-dotted underline-offset-4 hover:text-[var(--color-ink)]"
                    >
                      模拟 409 指纹过期提示
                    </button>
                  ) : (
                    <span className="text-[11.5px] text-[var(--color-ink-muted)]">
                      标注绑定当前指纹，过期时保留内容并提示重算
                    </span>
                  )}
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={submittingReview || pendingReviewEntries.length === 0}
                    onClick={() => void handleSubmitReview()}
                    icon={
                      submittingReview ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="size-3.5" />
                      )
                    }
                  >
                    提交人工复核
                  </Button>
                </div>
              </div>
            </>
          ) : focusedDiscovery ? (
            <div className="space-y-3">
              {focusedDiscovery.evidence.length > 0 ? (
                focusedDiscovery.evidence.map((ev) => (
                  <article
                    key={`${ev.contentId}-${ev.excerptStart}`}
                    className="rounded-[var(--radius-tile)] bg-[var(--color-canvas)] p-4"
                  >
                    <div className="mb-1.5 flex items-center justify-between text-[11.5px] text-[var(--color-ink-muted)]">
                      <Badge variant="outline">{ev.platform}</Badge>
                      <span className="font-mono">#{ev.contentId.slice(-8)}</span>
                    </div>
                    <p className="text-[13.5px] leading-relaxed text-[var(--color-ink-body)]">
                      {ev.excerpt}
                    </p>
                  </article>
                ))
              ) : (
                <StateNotice
                  kind="empty"
                  title="当前发现词尚未展开证据片段"
                  description="可将此词条加入共现矩阵的对象或属性列表，结合上下文进一步核对。"
                />
              )}
            </div>
          ) : null}
        </div>
      </Drawer>
    </div>
  );
}
