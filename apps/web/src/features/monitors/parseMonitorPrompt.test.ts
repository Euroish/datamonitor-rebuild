import { describe, expect, it } from "vitest";
import {
  buildMonitorCreateBody,
  parseBackfillTarget,
  parseMonitorPrompt,
} from "./parseMonitorPrompt";

describe("parseMonitorPrompt", () => {
  it("parses r/subreddit lists into a community_bundle monitor", () => {
    const parsed = parseMonitorPrompt("r/LocalLLaMA, r/MachineLearning");
    expect(parsed).not.toBeNull();
    expect(parsed?.kind).toBe("community_bundle");
    expect(parsed?.platforms).toEqual(["reddit"]);
    expect(parsed?.subreddits).toEqual(["LocalLLaMA", "MachineLearning"]);
  });

  it("parses @handles into an author_list monitor", () => {
    const parsed = parseMonitorPrompt("@karpathy @sama");
    expect(parsed?.kind).toBe("author_list");
    expect(parsed?.platforms).toEqual(["x"]);
    expect(parsed?.handles).toEqual([
      { platform: "x", handle: "karpathy" },
      { platform: "x", handle: "sama" },
    ]);
  });

  it("parses keyword vs competitor queries and builds valid MonitorCreateBody", () => {
    const parsed = parseMonitorPrompt("vLLM, SGLang vs TensorRT-LLM");
    expect(parsed?.kind).toBe("keyword");
    expect(parsed?.keywords).toEqual(["vLLM", "SGLang"]);
    expect(parsed?.competitorKeywords).toEqual(["TensorRT-LLM"]);

    const body = buildMonitorCreateBody(parsed!, {
      scheduleIntervalHours: 12,
      dailyItemBudget: 500,
      sort: "new",
    });
    expect(body.enabled).toBe(false);
    expect(body.dailyItemBudget).toBe(500);
    expect(buildMonitorCreateBody(parsed!, {automatic:true,scheduleIntervalHours:24,sort:"new"}).dailyItemBudget).toBeNull();
    expect(buildMonitorCreateBody(parsed!, {automatic:true,scheduleIntervalHours:24,dailyItemBudget:500,sort:"new"}).enabled).toBe(true);
    expect(body.config.scheduleMode).toBe("per_source");
    expect(body.config.sort).toBe("new");
    expect(body.config.keywords).toEqual(["vLLM", "SGLang"]);
    expect(body.config.competitorKeywords).toEqual(["TensorRT-LLM"]);
  });

  it("parses subreddit-scoped keyword queries with explicit redditKeywordScope", () => {
    const parsed = parseMonitorPrompt("r/LocalLLaMA: KV cache, speculative decoding");
    expect(parsed?.kind).toBe("keyword");
    expect(parsed?.redditKeywordScope).toBe("subreddits");
    expect(parsed?.subreddits).toEqual(["LocalLLaMA"]);
    expect(parsed?.keywords).toEqual(["KV cache", "speculative decoding"]);
  });

  it("parses projectless backfill targets cleanly", () => {
    expect(parseBackfillTarget("r/LocalLLaMA")).toEqual({
      platform: "reddit",
      targetType: "community",
      targetValue: "LocalLLaMA",
    });
    expect(parseBackfillTarget("@karpathy")).toEqual({
      platform: "x",
      targetType: "account",
      targetValue: "karpathy",
    });
    expect(parseBackfillTarget("KV cache latency", "reddit")).toEqual({
      platform: "reddit",
      targetType: "search",
      targetValue: "KV cache latency",
    });
  });
});
