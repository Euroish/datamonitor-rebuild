import type { MonitorMentionMatrixResponse } from "@/api/contracts";
import type { MatrixCellDatum, MentionMatrixChartInput } from "@/viz/charts/matrixChart";

type HighlightSegmentKind = "text" | "object" | "attribute" | "overlap";

interface HighlightSegment {
  text: string;
  kind: HighlightSegmentKind;
}

/**
 * Slices a MentionEvidence excerpt using backend's `utf16_code_units_half_open` offsets.
 * Converts absolute [start, end) offsets relative to `excerptStart` and handles overlapping
 * or partially clipped spans without throwing or dropping characters.
 */
export function sliceMentionExcerpt(params: {
  excerpt: string;
  excerptStart: number;
  objectMatch: { start: number; end: number };
  attributeMatch: { start: number; end: number };
}): HighlightSegment[] {
  const { excerpt, excerptStart, objectMatch, attributeMatch } = params;
  const len = excerpt.length;
  if (len === 0) return [];

  const clamp = (n: number) => Math.max(0, Math.min(len, n));
  const objStart = clamp(objectMatch.start - excerptStart);
  const objEnd = clamp(objectMatch.end - excerptStart);
  const attrStart = clamp(attributeMatch.start - excerptStart);
  const attrEnd = clamp(attributeMatch.end - excerptStart);

  const boundaries = Array.from(new Set([0, len, objStart, objEnd, attrStart, attrEnd])).sort(
    (a, b) => a - b,
  );

  const segments: HighlightSegment[] = [];
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    const start = boundaries[i]!;
    const end = boundaries[i + 1]!;
    if (end <= start) continue;

    const inObj = start >= objStart && end <= objEnd && objEnd > objStart;
    const inAttr = start >= attrStart && end <= attrEnd && attrEnd > attrStart;
    const kind: HighlightSegmentKind =
      inObj && inAttr ? "overlap" : inObj ? "object" : inAttr ? "attribute" : "text";

    const chunk = excerpt.slice(start, end);
    const prev = segments[segments.length - 1];
    if (prev && prev.kind === kind) {
      prev.text += chunk;
    } else {
      segments.push({ text: chunk, kind });
    }
  }

  return segments;
}

/**
 * Maps a `MonitorMentionMatrixResponse` into `MentionMatrixChartInput` for `viz/charts/matrixChart.ts`.
 * Passes `sharePct` so the heatmap displays dual-line post counts + share percentages.
 */
export function buildMentionMatrixChartData(matrix: MonitorMentionMatrixResponse): {
  chartInput: MentionMatrixChartInput;
  orderedCells: MonitorMentionMatrixResponse["cells"];
} {
  const objectLabels = matrix.objects.map((o) => o.label);
  const attributeLabels = matrix.attributes.map((a) => a.label);
  const objIndexMap = new Map(objectLabels.map((label, idx) => [label, idx]));
  const attrIndexMap = new Map(attributeLabels.map((label, idx) => [label, idx]));

  const cells: MatrixCellDatum[] = [];
  const orderedCells: MonitorMentionMatrixResponse["cells"] = [];

  for (const cell of matrix.cells) {
    const objectIndex = objIndexMap.get(cell.objectLabel);
    const attributeIndex = attrIndexMap.get(cell.attributeLabel);
    if (objectIndex === undefined || attributeIndex === undefined) continue;

    orderedCells.push(cell);
    cells.push({
      objectIndex,
      attributeIndex,
      // When object has 0 mentions in scope, preserve honest `null` (unmeasured) vs `0` co-mentions
      count: cell.objectMentionCount === 0 ? null : cell.contentCount,
      sharePct: cell.shareOfObjectMentionsPct,
    });
  }

  return {
    chartInput: {
      objects: objectLabels,
      attributes: attributeLabels,
      cells,
      accentHex: "#C85A32",
    },
    orderedCells,
  };
}

export function buildEvidenceVerdictKey(
  objectLabel: string,
  attributeLabel: string,
  evidence: MonitorMentionMatrixResponse["cells"][number]["evidence"][number],
): string {
  return [
    objectLabel,
    attributeLabel,
    evidence.contentId,
    evidence.field,
    evidence.objectMatch.start,
    evidence.objectMatch.end,
    evidence.attributeMatch.start,
    evidence.attributeMatch.end,
  ].join("|");
}
