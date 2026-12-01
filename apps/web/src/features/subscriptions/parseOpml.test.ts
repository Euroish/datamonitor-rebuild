import { describe, expect, it } from "vitest";
import { normalizeCandidateFeedUrl, parseOpmlXml } from "./parseOpml";

describe("parseOpml", () => {
  it("normalizes bare domains and rejects non-http schemes", () => {
    expect(normalizeCandidateFeedUrl("simonwillison.net/atom/everything/")).toBe(
      "https://simonwillison.net/atom/everything/",
    );
    expect(normalizeCandidateFeedUrl("http://example.org/rss.xml")).toBe(
      "http://example.org/rss.xml",
    );
    expect(normalizeCandidateFeedUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeCandidateFeedUrl("not-a-host")).toBeNull();
  });

  it("parses nested OPML folders, decodes XML entities, and deduplicates xmlUrl", () => {
    const sample = `<?xml version="1.0" encoding="UTF-8"?>
      <opml version="2.0">
        <body>
          <outline text="AI &amp; ML" title="ai-ml">
            <outline text="Simon Willison&apos;s Weblog" xmlUrl="https://simonwillison.net/atom/everything/" />
            <outline title="Duplicate Feed" xmlUrl="https://simonwillison.net/atom/everything/" />
          </outline>
          <outline text="Dev Tools">
            <outline text="Rust Blog" xmlUrl="https://blog.rust-lang.org/feed.xml" />
            <outline text="Bad URL" xmlUrl="ftp://example.com/feed.xml" />
          </outline>
        </body>
      </opml>`;

    const result = parseOpmlXml(sample);
    expect(result.entries).toEqual([
      {
        url: "https://simonwillison.net/atom/everything/",
        label: "Simon Willison's Weblog",
        sourceGroup: "ai-ml",
      },
      {
        url: "https://blog.rust-lang.org/feed.xml",
        label: "Rust Blog",
        sourceGroup: "dev_tools",
      },
    ]);
    expect(result.skippedCount).toBe(2);
  });
});
