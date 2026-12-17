import { describe, expect, it } from "vitest";
import type { ContentTranslationDto, FeedCardDto } from "@/api/contracts";
import { isRealContentUuid } from "@/features/translation/useContentTranslations";
import { applyTranslationToReadingItem, latestSnapshot, mapLiveCardToReadingItem } from "./types";

it("selects observed metrics by time rather than source ordering or a late backfill", () => {
  const current = { sourceObservedAt: null, fetchedAt: "2026-12-17T03:00:00Z", score: 0 };
  const older = { sourceObservedAt: "2026-12-09T00:00:00Z", fetchedAt: "2026-12-17T04:00:00Z", score: 53 };
  expect(latestSnapshot([current, older])).toEqual(current);
  expect(latestSnapshot([])).toBeUndefined();
});

it("keeps Reddit excerpts and missing upstream reply counts distinct from RSS and zero", () => {
  const card = makeFeedCard({ platform: "reddit" });
  card.discussion.comments = null;
  expect(mapLiveCardToReadingItem(card)).toMatchObject({ completeness: "内容摘录", reportedComments: null });
  card.discussion.comments = 0;
  expect(mapLiveCardToReadingItem(card).reportedComments).toBe(0);
});

function makeFeedCard(overrides: Partial<FeedCardDto> = {}): FeedCardDto {
  return {
    id: "77511f64-ceea-04c2-be44-4f167fc861eb",
    platform: "web",
    cardLayout: "hero_media",
    headline: "Varlock is joining Cloudflare",
    tldr: "Cloudflare acquires Varlock to strengthen developer security workflows.",
    url: "https://blog.cloudflare.com/varlock",
    media: [
      {
        type: "image",
        url: "https://blog.cloudflare.com/img-1.jpg",
        previewUrl: null,
        domain: "blog.cloudflare.com",
        width: 1200,
        height: 630,
        altText: "Cloudflare cover",
      },
      {
        type: "image",
        url: "https://blog.cloudflare.com/img-2.jpg",
        previewUrl: "https://blog.cloudflare.com/img-2-thumb.jpg",
        domain: "blog.cloudflare.com",
      },
      {
        type: "link",
        url: "https://cloudflare.com",
        previewUrl: null,
        domain: "cloudflare.com",
      },
    ],
    discussion: {
      score: 42,
      comments: 7,
      views: null,
      likes: null,
      reposts: null,
      upvoteRatio: null,
      unifiedHeat: 76,
      heatVelocity: "rising",
    },
    author: {
      handle: "cloudflare",
      displayName: "Cloudflare",
      avatarUrl: null,
      verified: true,
      followersCount: null,
    },
    source: {
      id: "00000000-0000-4000-8000-000000000101",
      label: "blog.cloudflare.com",
      community: null,
      flair: null,
      lane: "discussion",
    },
    topCommentsPreview: [],
    tags: [],
    intentTag: "news",
    publishedAt: "2026-12-02T10:00:00.000Z",
    fetchedAt: "2026-12-02T10:05:00.000Z",
    reason: { channel: "hot", label: "热门" },
    viewerState: { bookmarked: false, useful: false },
    translation: null,
    ...overrides,
  };
}

describe("Reading media & translation contract mapping", () => {
  it("extracts all crawled RSS images while ignoring non-image link media", () => {
    const item = mapLiveCardToReadingItem(makeFeedCard());
    expect(item.coverUrl).toBe("https://blog.cloudflare.com/img-1.jpg");
    expect(item.images).toHaveLength(2);
    expect(item.images[1]?.url).toBe("https://blog.cloudflare.com/img-2-thumb.jpg");
    expect(item.cardLayout).toBe("hero_media");
    expect(item.lane).toBe("info");
  });

  it("applies ready Chinese translation while preserving original headline/summary for toggle", () => {
    const base = mapLiveCardToReadingItem(makeFeedCard());
    const tr: ContentTranslationDto = {
      contentId: base.id,
      targetLang: "zh-CN",
      variant: "detail",
      sourceVersion: "fixture", fragments: [], nextCursor: null,
      status: "ready",
      sourceLang: "en",
      provider: "mtranserver",
      title: "Varlock 正式加入 Cloudflare",
      summary: "Cloudflare 收购 Varlock，进一步增强开发者安全工作流。",
      keyPoints: ["强化密钥安全扫描", "原生集成边缘工作流"],
      translatedAt: "2026-12-02T10:06:00.000Z",
    };

    const translated = applyTranslationToReadingItem(base, tr);
    expect(translated.headline).toBe("Varlock 正式加入 Cloudflare");
    expect(translated.originalHeadline).toBe("Varlock is joining Cloudflare");
    expect(translated.tldr).toContain("收购 Varlock");
    expect(translated.originalTldr).toContain("Cloudflare acquires Varlock");
    expect(translated.keyPoints).toHaveLength(2);
    expect(translated.translationStatus).toBe("ready");
  });

  it("validates UUIDs strictly so demo fixture IDs never hit /v1/content/translations", () => {
    expect(isRealContentUuid("77511f64-ceea-04c2-be44-4f167fc861eb")).toBe(true);
    expect(isRealContentUuid("p-1")).toBe(false);
    expect(isRealContentUuid("demo-ev-1")).toBe(false);
    expect(isRealContentUuid(null)).toBe(false);
  });
});
