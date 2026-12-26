import { describe, it, expect } from "vitest";
import { completeTail, reportRows } from "./reportModel";
import { isReportRunning, reportQueryOptions } from "./reportQuery";

it("报告缓存按任务和账号代次隔离，仅在排队和运行时轮询", () => {
  expect(reportQueryOptions(null, 1).enabled).toBe(false);
  const { queryKey } = reportQueryOptions("one", 1);
  expect(reportQueryOptions("two", 1).queryKey).not.toEqual(queryKey);
  expect(reportQueryOptions("one", 2).queryKey).not.toEqual(queryKey);
  expect(["queued", "running", "failed", "cancelled", "partial", "succeeded"].filter(isReportRunning))
    .toEqual(["queued", "running"]);
});

describe("报告口径", () => {
  it("保留同句共现单位与稳定证据键", () => {
    const { rows } = reportRows({
      moduleId: "comparison",
      methodVersion: "test",
      coverage: { selectedCount: 10, eligibleTextCount: 10 },
      evidenceRefs: [],
      data: {
        groups: [{ id: "g0", label: "Reader", selectedCount: 3 }],
        cells: [
          { groupId: "g0", attributeId: "price", count: 0, unit: "sentence" },
        ],
      },
    });
    expect(rows[1]).toMatchObject({
      count: 0,
      unit: "句",
      node: "cell:g0:price",
    });
  });
  it("分面列表跳过同一响应附带的范围计数", () => {
    const payload = {
      platform: { items: [{ value: "reddit", count: 2 }], otherCount: 0 },
      totalScopedCount: 2,
      populationBeforeFilter: 2,
    };
    const { rows } = reportRows({
      moduleId: "facets",
      data: JSON.parse(JSON.stringify(payload)),
      coverage: { selectedCount: 2, eligibleTextCount: 2 },
      methodVersion: "test",
      evidenceRefs: [],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.node).toBe("facet:platform:reddit");
  });
  it("截断的导出不会标为完成", () => {
    expect(completeTail("json", '{"evidence":[],"complete":tru')).toBe(false);
    expect(completeTail("json", '"evidence":[],"complete":true}')).toBe(true);
    expect(
      completeTail("markdown", "<!-- siftline-evidence-export:complete -->\n"),
    ).toBe(true);
  });
});

it("趋势只将变化率换算一次，标明非完整时段和精确零", () => {
  const bucket = "2026-12-01T00:00:00.000Z";
  const { summary, rows } = reportRows(
    {
      moduleId: "trends",
      methodVersion: "test",
      coverage: { selectedCount: 1, eligibleTextCount: 1 },
      evidenceRefs: [],
      parameters: { bucket: "6h" },
      data: {
        current: 9,
        previous: 8,
        deltaRatio: 0.125,
        baselineState: "ready",
        points: [{ bucket, count: 0, isAnomaly: false }],
      },
    },
    { from: "2026-12-01T01:00:00.000Z", to: "2026-12-02T00:00:00.000Z" },
  );
  expect(summary).toContain("+12.5%");
  expect(rows[0]).toMatchObject({
    count: 0,
    partial: true,
    node: "bucket:" + bucket,
  });
});
