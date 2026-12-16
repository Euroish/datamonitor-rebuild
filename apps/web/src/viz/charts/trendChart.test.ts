import { describe, expect, it } from "vitest";
import { buildMonitorTrendOption } from "./trendChart";
import { buildTopicDailyBarOption } from "./topicDailyChart";
import { VIZ_THEME } from "../theme";

describe("viz/charts pure builders", () => {
  it("preserves null missing-bucket breaks, marks partial bucket, and renders Evidence Focus band", () => {
    const option = buildMonitorTrendOption({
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
    expect(series[0]?.data?.[3]).toMatchObject({
      value: 64,
      symbol: "emptyCircle",
    });
    expect(series[0]?.markArea?.data?.length).toBe(1);
    expect(option.animation).toBe(false);
  });

  it("builds R Open topic-daily-bar chart with peak highlight and focused day dimming", () => {
    const option = buildTopicDailyBarOption({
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
    expect(series[0]?.data[0]).toMatchObject({
      nodeId: "2026-11-29",
      value: 42,
    });
    expect(series[0]?.data?.[0]?.itemStyle.color).toBe(VIZ_THEME.series[3]);
    expect(series[0]?.data?.[1]?.itemStyle.color).toContain("rgba");
  });
});
