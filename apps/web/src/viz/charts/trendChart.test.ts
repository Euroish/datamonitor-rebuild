import { describe, expect, it } from "vitest";
import { buildChartOption } from "../registry";
import { VIZ_THEME } from "../theme";

describe("viz/charts pure builders", () => {
  it("preserves null missing-bucket breaks, marks partial bucket, and renders Evidence Focus band", () => {
    const option = buildChartOption("monitor-trend", {
      seriesName: "讨论量",
      points: [
        { bucketAt: "2026-11-28", label: "11-28", value: 42 },
        { bucketAt: "2026-11-29", label: "11-29", value: null },
        { bucketAt: "2026-11-30", label: "11-30", value: 95 },
        { bucketAt: "2026-12-01", label: "12-01", value: 64, isPartial: true },
      ],
      focusedBucketAt: "2026-11-30",
      reducedMotion: true,
    });

    const series = option.series as Array<{
      connectNulls?: boolean;
      data?: unknown[];
      markArea?: { data?: unknown[] };
    }>;

    expect(series[0]?.connectNulls).toBe(false);
    expect(series[0]?.data?.[1]).toBeNull();
    expect(series[0]?.data?.[3]).toMatchObject({ value: 64, symbol: "emptyCircle" });
    expect(series[0]?.markArea?.data?.length).toBe(1);
    expect(option.animation).toBe(false);
  });

  it("mutes non-focused bars cleanly in breakdown-bar", () => {
    const option = buildChartOption("breakdown-bar", {
      items: [
        { key: "reddit", label: "Reddit", value: 84 },
        { key: "x", label: "X", value: 46 },
      ],
      focusedKey: "reddit",
    });

    const series = option.series as Array<{ data: Array<{ name: string; itemStyle: { color: string } }> }>;
    const xBar = series[0]?.data.find((d) => d.name === "X");
    const redditBar = series[0]?.data.find((d) => d.name === "Reddit");
    expect(redditBar?.itemStyle.color).toBe(VIZ_THEME.series[0]);
    expect(xBar?.itemStyle.color).toContain("rgba");
  });

  it("builds R6 mention-matrix heatmap while keeping null distinct from 0", () => {
    const option = buildChartOption("mention-matrix", {
      objects: ["产品 A", "产品 B"],
      attributes: ["续航", "散热"],
      cells: [
        { objectIndex: 0, attributeIndex: 0, count: 14 },
        { objectIndex: 0, attributeIndex: 1, count: null },
        { objectIndex: 1, attributeIndex: 0, count: 0 },
      ],
    });

    const series = option.series as Array<{ type: string; data: unknown[][] }>;
    expect(series[0]?.type).toBe("heatmap");
    expect(series[0]?.data?.[0]).toEqual([0, 0, 14]);
    expect(series[0]?.data?.[1]).toEqual([1, 0, "-"]);
    expect(series[0]?.data?.[2]).toEqual([0, 1, 0]);
  });

  it("builds R Open topic-daily-bar chart with peak highlight and focused day dimming", () => {
    const option = buildChartOption("topic-daily-bar", {
      buckets: [
        { day: "2026-11-29", label: "11-29", count: 42 },
        { day: "2026-11-30", label: "11-30", count: 68 },
      ],
      focusedDay: "2026-11-29",
    });

    const series = option.series as Array<{
      type: string;
      data: Array<{ value: number; itemStyle: { color: string } }>;
    }>;
    expect(series[0]?.type).toBe("bar");
    expect(series[0]?.data?.[0]?.itemStyle.color).toBe(VIZ_THEME.series[3]);
    expect(series[0]?.data?.[1]?.itemStyle.color).toContain("rgba");
  });
});
