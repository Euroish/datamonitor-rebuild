import { describe, expect, it } from "vitest";
import { researchTasksBasePath } from "@/api/researchApi";
import { SAMPLE_DISCOVERY_SUMMARY } from "@/features/explore/exploreModel";
import { buildChartOption } from "../registry";

describe("R6.1 discovery charts & scope paths", () => {
  it("resolves adhoc and monitor research task base paths accurately", () => {
    expect(researchTasksBasePath({ kind: "adhoc" })).toBe("/research/tasks");
    expect(researchTasksBasePath({ kind: "monitor", monitorId: "mon-42" })).toBe(
      "/intelligence/monitors/mon-42/research/tasks",
    );
  });

  it("builds 5-bucket commercial need chart with reversed Y axis labels", () => {
    const option = buildChartOption("need-buckets-bar", {
      buckets: [
        { bucket: "pricing_friction", label: "定价摩擦", contentCount: 118, uniqueAuthorCount: 94, colorHex: "#C26D1C" },
        { bucket: "switching", label: "想换掉", contentCount: 96, uniqueAuthorCount: 81, colorHex: "#C85A32" },
      ],
      activeBucket: "pricing_friction",
    });

    const yAxis = option.yAxis as { data: string[] };
    expect(yAxis.data).toEqual(["想换掉", "定价摩擦"]);
  });

  it("keeps connectNulls=false on term trends to preserve missing bucket honesty", () => {
    const option = buildChartOption("term-trends-line", {
      termTrends: {
        buckets: ["2026-11-10", "2026-11-15", "2026-11-20"],
        missingBucketCount: 1,
        series: [
          {
            term: "token meter",
            totalDocCount: 12,
            growthPct: 120,
            points: [
              { bucket: "2026-11-10", count: 2 },
              { bucket: "2026-11-20", count: 10 },
            ],
          },
        ],
      },
    });

    const series = option.series as Array<{ connectNulls: boolean; data: Array<number | null> }>;
    expect(series[0]?.connectNulls).toBe(false);
    expect(series[0]?.data).toEqual([2, null, 10]);
  });

  it("provides a valid opt-in sample summary with all 5 commercial buckets", () => {
    expect(SAMPLE_DISCOVERY_SUMMARY.needs.buckets).toHaveLength(5);
    expect(SAMPLE_DISCOVERY_SUMMARY.sampling.isPopulationEstimate).toBe(false);
  });
});
