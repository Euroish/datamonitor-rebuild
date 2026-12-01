import { describe, expect, it } from "vitest";
import { sliceMentionExcerpt } from "./r6Utils";

describe("r6Utils", () => {
  it("highlights non-overlapping UTF-16 half-open object and attribute spans accurately", () => {
    const excerpt = "vLLM cuts P99 latency by 38% on multi-turn sessions.";
    const segments = sliceMentionExcerpt({
      excerpt,
      excerptStart: 100,
      objectMatch: { start: 100, end: 104 }, // "vLLM"
      attributeMatch: { start: 110, end: 121 }, // "P99 latency"
    });

    expect(segments).toEqual([
      { text: "vLLM", kind: "object" },
      { text: " cuts ", kind: "text" },
      { text: "P99 latency", kind: "attribute" },
      { text: " by 38% on multi-turn sessions.", kind: "text" },
    ]);
  });

  it("handles overlapping spans and out-of-window offsets safely", () => {
    const excerpt = "SGLang KV cache reuse";
    const segments = sliceMentionExcerpt({
      excerpt,
      excerptStart: 10,
      objectMatch: { start: 10, end: 19 }, // "SGLang KV"
      attributeMatch: { start: 17, end: 25 }, // "KV cache"
    });

    expect(segments).toEqual([
      { text: "SGLang ", kind: "object" },
      { text: "KV", kind: "overlap" },
      { text: " cache", kind: "attribute" },
      { text: " reuse", kind: "text" },
    ]);
  });
});
