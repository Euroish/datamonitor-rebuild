import { describe, expect, it } from "vitest";
import { buildChartOption } from "../registry";
import { VIZ_THEME } from "../theme";

describe("viz/charts pure builders", () => {
  it("preserves null missing-bucket breaks, marks partial bucket, and renders Evidence Focus band", () => {
    const option = buildChartOption("monitor-trend", {
      seriesName: "讨论声量",
      unitLabel: "条",
      focusedBucketAt: "2026-11-28T00:00:00Z",
      points: [
        { bucketAt: "2026-11-26T00:00:00Z", label: "11-26", value: 42, previousValue: 30 },
        { bucketAt: "2026-11-27T00:00:00Z", label: "11-27", value: null, previousValue: 35 },
        { bucketAt: "2026-11-28T00:00:00Z", label: "11-28", value: 89, previousValue: 40 },
        { bucketAt: "2026-11-29T00:00:00Z", label: "11-29", value: 51, previousValue: 38, isPartial: true },
      ],
    });

    const series = option.series as Array<Record<string, unknown>>;
    expect(series).toHaveLength(2);
    expect(series[0]?.connectNulls).toBe(false);

    const mainData = series[0]?.data as unknown[];
    expect(mainData[1]).toBeNull();
    expect((mainData[3] as { symbol?: string })?.symbol).toBe("emptyCircle");
    expect(series[0]?.markArea).toBeDefined();

    const xAxis = option.xAxis as { axisLine?: { show?: boolean }; axisTick?: { show?: boolean } };
    expect(xAxis.axisLine?.show).toBe(false);
    expect(xAxis.axisTick?.show).toBe(false);
  });

  it("mutes non-focused bars cleanly in breakdown-bar", () => {
    const option = buildChartOption("breakdown-bar", {
      focusedKey: "reddit",
      items: [
        { key: "reddit", label: "Reddit", value: 120 },
        { key: "x", label: "X", value: 78 },
      ],
    });
    const series = option.series as Array<{ data: Array<{ name: string; itemStyle: { color: string } }> }>;
    const xBar = series[0]?.data.find((d) => d.name === "X");
    const redditBar = series[0]?.data.find((d) => d.name === "Reddit");
    expect(redditBar?.itemStyle.color).toBe(VIZ_THEME.series[0]);
    expect(xBar?.itemStyle.color).toContain("rgba");
  });
});
