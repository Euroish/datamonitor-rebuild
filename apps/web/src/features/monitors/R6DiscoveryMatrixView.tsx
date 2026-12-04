import {
  CheckCircle2,
  Flame,
  Grid2x2,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Table2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ApiError } from "@/api/client";
import type {
  MonitorMentionMatrixRequest,
  MonitorMentionMatrixResponse,
  MonitorResearchDiscoveryResponse,
} from "@/api/contracts";
import { runMonitorDiscovery, runMonitorMentionMatrix } from "@/api/queries";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { useTranslationPreference } from "@/features/translation/useContentTranslations";
import { useResearchTranslations } from "@/features/translation/useResearchTranslations";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { DataTable, type EditorialColumnDef } from "@/ui/DataTable";
import { StateNotice } from "@/ui/StateNotice";
import { CossTabs } from "@/ui/Tabs";
import { EChartView } from "@/viz/EChartView";
import { buildChartOption } from "@/viz/registry";
import { DEMO_R6_DISCOVERY, DEMO_R6_MATRIX } from "./r6DemoFixtures";
import {
  R6EvidenceDrawer,
  type EvidencePopulation,
  type MatrixCellRecord,
  type MatrixEvidenceRecord,
  type VerdictValue,
} from "./R6EvidenceDrawer";
import { buildEvidenceVerdictKey, buildMentionMatrixChartData } from "./r6Utils";

type MatrixDefinition = MonitorMentionMatrixRequest["objects"][number];

interface R6DiscoveryMatrixViewProps {
  monitorId: string | null;
  windowRange: "7d" | "14d" | "30d";
}

type DrawerFocus =
  | { kind: "cell"; objectLabel: string; attributeLabel: string }
  | { kind: "discovery"; itemKind: "keyword" | "phrase"; key: string };

function makeDefinition(raw: string): MatrixDefinition {
  const parts = raw
    .split(/[,，/]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const label = parts[0] ?? raw.trim();
  const aliases = Array.from(new Set([label, ...parts]));
  return { label, aliases };
}

/**
 * Unified R6 Discovery & Mention Matrix Comparison View.
 * - Wired directly to `POST /v1/intelligence/monitors/:id/research/{discovery,mention-matrix}`.
 * - Supports `identifyNeedExpressions` + `population` (`co_mentions` | `need_expressions`) review.
 * - Zero silent demo fallback: requires live monitor or explicit opt-in sample toggle.
 */
export function R6DiscoveryMatrixView({ monitorId, windowRange }: R6DiscoveryMatrixViewProps) {
  const { isAuthenticated, authGeneration, openAuthPrompt } = useAuthSession();
  const { preferChinese, toggleMode } = useTranslationPreference();
  const [analysisMode, setAnalysisMode] = useState<"sampled" | "all">("sampled");
  const [identifyNeedExpressions, setIdentifyNeedExpressions] = useState(true);

  const [sampleMode, setSampleMode] = useState(false);
  const [liveDiscovery, setLiveDiscovery] = useState<MonitorResearchDiscoveryResponse | null>(null);
  const [liveMatrix, setLiveMatrix] = useState<MonitorMentionMatrixResponse | null>(null);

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
  const [evidencePopulation, setEvidencePopulation] = useState<EvidencePopulation>("co_mentions");

  const [claimText, setClaimText] = useState("");
  const [pendingVerdicts, setPendingVerdicts] = useState<Record<string, VerdictValue>>({});
  const [submittingReview, setSubmittingReview] = useState(false);

  const isDemoMode = sampleMode && (!isAuthenticated || !monitorId);
  const discovery = isDemoMode ? DEMO_R6_DISCOVERY : liveDiscovery;
  const matrix = isDemoMode ? DEMO_R6_MATRIX : liveMatrix;

  useEffect(() => {
    setLiveDiscovery(null);
    setLiveMatrix(null);
    setPendingVerdicts({});
    setFingerprintConflict(null);
    setComputeError(null);
    if (isAuthenticated && monitorId) {
      setSampleMode(false);
    }
  }, [monitorId, isAuthenticated]);

  const { chartInput, orderedCells } = useMemo(
    () =>
      matrix
        ? buildMentionMatrixChartData(matrix)
        : { chartInput: { objects: [], attributes: [], cells: [] }, orderedCells: [] },
    [matrix],
  );

  const heatmapOption = useMemo(
    () => buildChartOption("mention-matrix", chartInput),
    [chartInput],
  );

  const activeCell = useMemo(() => {
    if (!matrix || drawerFocus?.kind !== "cell") return null;
    return (
      matrix.cells.find(
        (c) =>
          c.objectLabel === drawerFocus.objectLabel &&
          c.attributeLabel === drawerFocus.attributeLabel,
      ) ?? null
    );
  }, [drawerFocus, matrix]);

  const activeDiscoveryKeyword = useMemo(() => {
    if (!discovery || drawerFocus?.kind !== "discovery" || drawerFocus.itemKind !== "keyword") {
      return null;
    }
    return discovery.keywords.find((k) => k.term === drawerFocus.key) ?? null;
  }, [drawerFocus, discovery]);

  const activeDiscoveryPhrase = useMemo(() => {
    if (!discovery || drawerFocus?.kind !== "discovery" || drawerFocus.itemKind !== "phrase") {
      return null;
    }
    return discovery.phrases.find((p) => p.phrase === drawerFocus.key) ?? null;
  }, [drawerFocus, discovery]);

  const resultBase = monitorId ? `/intelligence/monitors/${monitorId}/research/results` : null;
  const termTranslations = useResearchTranslations({
    target: resultBase && discovery ? `${resultBase}/${discovery.resultId}` : null,
    fingerprint: discovery?.analysisFingerprint ?? "",
    kind: "discovery",
    section: "terms",
    enabled: !isDemoMode && preferChinese && Boolean(discovery),
  });

  const selectedEvidence =
    activeCell && evidencePopulation === "need_expressions" && activeCell.needExpressionCandidates
      ? activeCell.needExpressionCandidates.evidence
      : activeCell?.evidence ??
        activeDiscoveryKeyword?.evidence ??
        activeDiscoveryPhrase?.evidence ??
        [];
  const evidenceBucket =
    activeCell && matrix
      ? matrix.cells.indexOf(activeCell)
      : activeDiscoveryKeyword && discovery
        ? discovery.keywords.indexOf(activeDiscoveryKeyword)
        : activeDiscoveryPhrase && discovery
          ? discovery.keywords.length + discovery.phrases.indexOf(activeDiscoveryPhrase)
          : undefined;
  const evidenceTranslations = useResearchTranslations({
    target:
      resultBase && (activeCell ? matrix : discovery)
        ? `${resultBase}/${activeCell ? matrix!.resultId : discovery!.resultId}`
        : null,
    fingerprint: activeCell
      ? (matrix?.analysisFingerprint ?? "")
      : (discovery?.analysisFingerprint ?? ""),
    kind: activeCell ? "mention_matrix" : "discovery",
    section: "evidence",
    bucket: evidenceBucket,
    evidenceLimit: Math.max(1, Math.min(40, selectedEvidence.length)),
    enabled: !isDemoMode && drawerOpen && preferChinese && selectedEvidence.length > 0,
  });

  const openCell = (cell: MatrixCellRecord) => {
    setDrawerFocus({
      kind: "cell",
      objectLabel: cell.objectLabel,
      attributeLabel: cell.attributeLabel,
    });
    if (cell.needExpressionCandidates && cell.needExpressionCandidates.contentCount > 0) {
      setEvidencePopulation("need_expressions");
    } else {
      setEvidencePopulation("co_mentions");
    }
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

    if (!isAuthenticated) {
      openAuthPrompt("登录后即可对当前监测执行热词与同句共现矩阵统计");
      return;
    }
    if (!monitorId) {
      toast.info("请先选择一个监测后再执行实时对比统计");
      return;
    }

    setLoadingMatrix(true);
    try {
      const scope = buildMonitorScope();
      const [discRes, matrixRes] = await Promise.all([
        runMonitorDiscovery(monitorId, { scope, analysisMode }, authGeneration),
        runMonitorMentionMatrix(
          monitorId,
          { scope, analysisMode, identifyNeedExpressions, objects, attributes },
          authGeneration,
        ),
      ]);
      setLiveDiscovery(discRes);
      setLiveMatrix(matrixRes);
      setSampleMode(false);
      toast.success(
        identifyNeedExpressions
          ? "已按最新帖子重新统计（含需求痛点候选识别）"
          : "已按最新帖子重新统计",
      );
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
    if (!activeCell || !matrix || !monitorId || !isAuthenticated || isDemoMode) return;
    const needOnly = evidencePopulation === "need_expressions" && Boolean(activeCell.needExpressionCandidates);
    const currentList = needOnly
      ? (activeCell.needExpressionCandidates?.evidence ?? [])
      : activeCell.evidence;

    setLoadingMoreEvidence(true);
    setFingerprintConflict(null);
    try {
      const nextRes = await runMonitorMentionMatrix(
        monitorId,
        {
          scope: buildMonitorScope(),
          analysisMode,
          identifyNeedExpressions,
          objects,
          attributes,
          evidence: {
            objectLabel: activeCell.objectLabel,
            attributeLabel: activeCell.attributeLabel,
            resultId: matrix.resultId,
            offset: currentList.length,
            limit: 12,
            needExpressionsOnly: needOnly || undefined,
            expectedFingerprint: matrix.analysisFingerprint,
          },
        },
        authGeneration,
      );
      setLiveMatrix((prev) => {
        if (!prev) return nextRes;
        return {
          ...nextRes,
          cells: nextRes.cells.map((cell) => {
            if (
              cell.objectLabel !== activeCell.objectLabel ||
              cell.attributeLabel !== activeCell.attributeLabel
            ) {
              return (
                prev.cells.find(
                  (p) => p.objectLabel === cell.objectLabel && p.attributeLabel === cell.attributeLabel,
                ) ?? cell
              );
            }
            if (needOnly && activeCell.needExpressionCandidates && cell.needExpressionCandidates) {
              const seen = new Set(
                activeCell.needExpressionCandidates.evidence.map(
                  (e) => `${e.contentId}:${e.objectMatch.start}`,
                ),
              );
              const merged = [
                ...activeCell.needExpressionCandidates.evidence,
                ...cell.needExpressionCandidates.evidence.filter(
                  (e) => !seen.has(`${e.contentId}:${e.objectMatch.start}`),
                ),
              ];
              return {
                ...cell,
                needExpressionCandidates: {
                  ...cell.needExpressionCandidates,
                  evidence: merged,
                },
              };
            }
            const seen = new Set(activeCell.evidence.map((e) => `${e.contentId}:${e.objectMatch.start}`));
            const merged = [
              ...activeCell.evidence,
              ...cell.evidence.filter((e) => !seen.has(`${e.contentId}:${e.objectMatch.start}`)),
            ];
            return { ...cell, evidence: merged };
          }),
        };
      });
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
    if (!matrix) return;
    if (isDemoMode || !isAuthenticated || !monitorId) {
      toast.info("当前为示例模式，登录后即可对真实监测帖子提交人工核对汇总");
      return;
    }

    const reviewEntries: NonNullable<MonitorMentionMatrixRequest["review"]>["entries"] = [];
    for (const cell of matrix.cells) {
      const pool =
        evidencePopulation === "need_expressions" && cell.needExpressionCandidates
          ? cell.needExpressionCandidates.evidence
          : cell.evidence;
      for (const ev of pool) {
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

    if (reviewEntries.length === 0) {
      toast.error("请先在当前证据池里至少给 1 篇帖子选择判断标签");
      return;
    }

    const finalClaim = claimText.trim() || "人工核对同句提及帖子";
    setSubmittingReview(true);
    setFingerprintConflict(null);
    try {
      const nextRes = await runMonitorMentionMatrix(
        monitorId,
        {
          scope: buildMonitorScope(),
          analysisMode,
          identifyNeedExpressions,
          objects,
          attributes,
          review: {
            claim: finalClaim,
            resultId: matrix.resultId,
            expectedFingerprint: matrix.analysisFingerprint,
            population: evidencePopulation,
            entries: reviewEntries.slice(0, 100),
          },
        },
        authGeneration,
      );
      setLiveMatrix(nextRes);
      toast.success(`已核对并汇总 ${reviewEntries.length} 条帖子标记`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setFingerprintConflict("数据刚有更新，请先点顶部「重新统计」，你的标记草稿已保留在当前页面。");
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
        id: "needCandidates",
        header: "需求/痛点候选",
        meta: { align: "right" },
        enableSorting: false,
        cell: ({ row }) => {
          const nc = row.original.needExpressionCandidates;
          if (!nc) return <span className="text-[12px] text-[var(--color-ink-muted)]">—</span>;
          return nc.contentCount > 0 ? (
            <Badge variant="caution">{nc.contentCount} 篇</Badge>
          ) : (
            <span className="text-[12px] text-[var(--color-ink-muted)] tabular-nums">0 篇</span>
          );
        },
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

  if (!isAuthenticated || !monitorId) {
    if (!sampleMode) {
      return (
        <StateNotice
          kind="empty"
          title={isAuthenticated ? "请先选择一个监测对象" : "登录后开启话题对比与痛点矩阵"}
          description="选择一个真实监测后，系统会统计近 7/14/30 天的热议词，并按同句共现 + 需求痛点表达生成可核对的原帖对比矩阵。"
          action={
            <div className="flex flex-wrap items-center gap-2">
              {!isAuthenticated ? (
                <Button size="sm" variant="primary" onClick={() => openAuthPrompt("登录后即可运行监测对比分析")}>
                  立即登录
                </Button>
              ) : null}
              <Button size="sm" variant="secondary" onClick={() => setSampleMode(true)}>
                体验示例对比矩阵
              </Button>
            </div>
          }
        />
      );
    }
  }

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

      <section className="overflow-hidden rounded-[var(--radius-sheet)] bg-[var(--color-paper)] shadow-[var(--shadow-sheet)] ring-1 ring-[var(--color-border)]">
        {/* Top Controls & Summary Strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-border-subtle)] bg-[var(--color-inset)]/45 px-6 py-3.5">
          <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-[var(--color-ink-secondary)]">
            {matrix ? (
              <>
                <span className="font-medium text-[var(--color-ink)] tabular-nums">
                  已分析 {matrix.sampling.sampledCount} / {matrix.sampling.totalInScope.toLocaleString("zh-CN")} 篇帖子
                </span>
                <span className="text-[var(--color-ink-subtle)]">·</span>
                <span>按同句共现与需求表达统计</span>
              </>
            ) : (
              <span>配置对比对象与关注方面后，点击右侧「立即统计」读取真实监测数据</span>
            )}
            {isDemoMode ? (
              <>
                <Badge variant="accent">示例对比矩阵</Badge>
                <button
                  type="button"
                  onClick={() => setSampleMode(false)}
                  className="cursor-pointer text-[12px] text-[var(--color-ink-muted)] underline hover:text-[var(--color-ink)]"
                >
                  退出示例
                </button>
              </>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setIdentifyNeedExpressions((v) => !v)}
              aria-pressed={identifyNeedExpressions}
              className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 text-[12px] font-medium transition-colors ${
                identifyNeedExpressions
                  ? "border-[var(--color-accent)]/40 bg-[var(--color-accent-soft)] text-[var(--color-accent)]"
                  : "border-[var(--color-border)] bg-[var(--color-paper)] text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
              }`}
            >
              <Flame className="size-3.5" />
              <span>需求痛点识别</span>
            </button>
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
              variant="primary"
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
              {loadingMatrix ? "统计中…" : matrix ? "重新统计" : "立即统计"}
            </Button>
          </div>
        </div>

        {/* Step 1: Hot Discovery Terms */}
        {discovery ? (
          <div className="border-b border-[var(--color-border-subtle)] px-6 py-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-[14.5px] font-semibold text-[var(--color-ink)]">
                  最近都在聊什么（热议词）
                </h2>
                <p className="text-[12px] text-[var(--color-ink-muted)]">
                  点词看原帖，或一键加入下方对比对象 / 关注方面
                </p>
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
                        className="cursor-pointer font-medium text-[var(--color-ink)] hover:text-[var(--color-accent)]"
                      >
                        {kw.term}
                        {preferChinese && termTranslations.glosses.get(kw.term) ? (
                          <span className="ml-1 text-[11.5px] font-normal text-[var(--color-ink-secondary)]">
                            · {termTranslations.glosses.get(kw.term)}
                          </span>
                        ) : null}
                      </button>
                      <span className="text-[11px] text-[var(--color-ink-muted)] tabular-nums">
                        {kw.contentCount}
                      </span>
                      <button
                        type="button"
                        onClick={() => addObjectDefinition(kw.term)}
                        className="cursor-pointer rounded-full bg-[var(--color-paper)] px-1.5 py-0.5 text-[10.5px] text-[var(--color-ink-secondary)] ring-1 ring-[var(--color-border)] hover:text-[var(--color-accent)]"
                        title="加为对比对象"
                      >
                        +对象
                      </button>
                      <button
                        type="button"
                        onClick={() => addAttributeDefinition(kw.term)}
                        className="cursor-pointer rounded-full bg-[var(--color-paper)] px-1.5 py-0.5 text-[10.5px] text-[var(--color-ink-secondary)] ring-1 ring-[var(--color-border)] hover:text-[var(--color-ink)]"
                        title="加为关注方面"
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
                        className="cursor-pointer font-medium text-[var(--color-ink)] hover:text-[var(--color-accent)]"
                      >
                        {ph.phrase}
                        {preferChinese && termTranslations.glosses.get(ph.phrase) ? (
                          <span className="ml-1 text-[11.5px] font-normal text-[var(--color-ink-secondary)]">
                            · {termTranslations.glosses.get(ph.phrase)}
                          </span>
                        ) : null}
                      </button>
                      <span className="text-[11px] text-[var(--color-ink-muted)] tabular-nums">
                        {ph.contentCount}
                      </span>
                      <button
                        type="button"
                        onClick={() => addAttributeDefinition(ph.phrase)}
                        className="cursor-pointer rounded-full bg-[var(--color-paper)] px-1.5 py-0.5 text-[10.5px] text-[var(--color-ink-secondary)] ring-1 ring-[var(--color-border)] hover:text-[var(--color-ink)]"
                      >
                        +方面
                      </button>
                    </div>
                  ))}
            </div>
          </div>
        ) : null}

        {/* Step 2: Objects & Attributes Composer */}
        <div className="grid grid-cols-1 gap-5 border-b border-[var(--color-border-subtle)] px-6 py-5 lg:grid-cols-2">
          <div className="space-y-2.5">
            <h2 className="text-[14px] font-semibold text-[var(--color-ink)]">
              对比对象（最多 6 个，可用逗号写别名）
            </h2>
            <div className="flex flex-wrap gap-1.5">
              {objects.map((obj) => (
                <span
                  key={obj.label}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--color-accent-soft)] px-2.5 py-1 text-[12px] font-medium text-[var(--color-accent)]"
                >
                  <span>{obj.label}</span>
                  {obj.aliases.length > 1 ? (
                    <span className="text-[11px] opacity-75">+{obj.aliases.length - 1}</span>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => setObjects((prev) => prev.filter((o) => o.label !== obj.label))}
                    className="ml-0.5 cursor-pointer rounded-full p-0.5 hover:bg-black/10"
                    aria-label={`移除 ${obj.label}`}
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>
            <div className="flex gap-2">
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
                placeholder="输入对比对象，如 Cursor, cursor ide"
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

          <div className="space-y-2.5">
            <h2 className="text-[14px] font-semibold text-[var(--color-ink)]">
              关注方面（最多 8 个）
            </h2>
            <div className="flex flex-wrap gap-1.5">
              {attributes.map((attr) => (
                <span
                  key={attr.label}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--color-inset)] px-2.5 py-1 text-[12px] font-medium text-[var(--color-ink-secondary)]"
                >
                  <span>{attr.label}</span>
                  {attr.aliases.length > 1 ? (
                    <span className="text-[11px] opacity-70">+{attr.aliases.length - 1}</span>
                  ) : null}
                  <button
                    type="button"
                    onClick={() =>
                      setAttributes((prev) => prev.filter((a) => a.label !== attr.label))
                    }
                    className="ml-0.5 cursor-pointer rounded-full p-0.5 hover:bg-black/10"
                    aria-label={`移除 ${attr.label}`}
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>
            <div className="flex gap-2">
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
                placeholder="输入关注方面，如 价格, pricing, cost"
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
            <div>
              <h2 className="text-[14.5px] font-semibold text-[var(--color-ink)]">话题对比矩阵</h2>
              <p className="text-[12px] text-[var(--color-ink-muted)]">
                点任意格子查看同句原帖与需求痛点候选，并可直接打标签核对
              </p>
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

          {!matrix ? (
            <div className="rounded-[var(--radius-tile)] bg-[var(--color-inset)]/45 px-5 py-10 text-center">
              <p className="text-[13.5px] font-medium text-[var(--color-ink)]">
                准备好按上述对象与维度对比当前监测帖子
              </p>
              <p className="mt-1 text-[12.5px] text-[var(--color-ink-muted)]">
                点击右上角「立即统计」即可生成同句共现热力图与需求痛点候选列表。
              </p>
              <div className="mt-4">
                <Button size="sm" variant="primary" disabled={loadingMatrix} onClick={() => void handleRecomputeMatrix()}>
                  {loadingMatrix ? "统计中…" : "立即统计"}
                </Button>
              </div>
            </div>
          ) : matrixViewMode === "heatmap" ? (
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

          {matrix?.review ? (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-tile)] bg-[var(--color-positive-soft)] px-4 py-2.5 text-[12.5px] text-[var(--color-positive)]">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <CheckCircle2 className="size-4" />
                已完成人工核对（{matrix.review.population === "need_expressions" ? "需求痛点池" : "全部共现池"}）：
                {matrix.review.reviewedCount} 篇 · {matrix.review.claim}
              </span>
              <span className="tabular-nums opacity-85">
                待核对 {matrix.review.unreviewedCandidateCount} 篇
              </span>
            </div>
          ) : null}
        </div>
      </section>

      <R6EvidenceDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        isDemoMode={isDemoMode}
        activeCell={activeCell}
        activeDiscoveryKeyword={activeDiscoveryKeyword}
        activeDiscoveryPhrase={activeDiscoveryPhrase}
        population={evidencePopulation}
        onPopulationChange={setEvidencePopulation}
        preferChinese={preferChinese}
        onToggleChinese={toggleMode}
        evidenceTranslations={evidenceTranslations}
        claimText={claimText}
        onClaimTextChange={setClaimText}
        pendingVerdicts={pendingVerdicts}
        onSelectVerdict={setEvidenceVerdict}
        pendingCount={pendingCount}
        submittingReview={submittingReview}
        onSubmitReview={() => void handleSubmitReview()}
        loadingMoreEvidence={loadingMoreEvidence}
        onLoadMoreEvidence={() => void handleLoadMoreCellEvidence()}
      />
    </div>
  );
}
