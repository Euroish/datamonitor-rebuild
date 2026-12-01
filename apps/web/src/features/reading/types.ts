import type { FeedCardDto } from "@/api/contracts";

export type LaneFilter = "all" | "info" | "social";

export interface ReadingComment {
  author: string;
  time: string;
  score: string;
  text: string;
}

export interface ReadingItem {
  id: string;
  lane: "info" | "social";
  sourceLabel: string;
  sourceMono: string;
  sourceTone: string;
  community: string | null;
  authorHandle: string;
  publishedLabel: string;
  isFetchedTimeOnly: boolean;
  completeness: "原文全文" | "RSS 摘要" | "仅标题";
  headline: string;
  originalHeadline?: string | null;
  tldr: string;
  originalTldr?: string | null;
  body: string[];
  coverUrl: string | null;
  corroborationCount: number;
  sparkline: Array<number | null>;
  primaryMetric: string;
  commentsLabel: string;
  collectedComments: number;
  reportedComments: number;
  comments: ReadingComment[];
  url: string;
}

function toneForPlatform(platform: string): string {
  if (platform === "reddit") return "bg-[#C85A32]/[0.11] text-[#B84A24]";
  if (platform === "x") return "bg-[#1C1917]/[0.08] text-[#2E2A27]";
  if (platform === "youtube") return "bg-[#C2410C]/[0.1] text-[#B91C1C]";
  return "bg-[#2557D6]/[0.1] text-[#2557D6]";
}

export function mapLiveCardToReadingItem(card: FeedCardDto): ReadingItem {
  const cover = card.media.find((item) => item.type === "image");
  const hasTranslation =
    card.translation?.status === "ready" &&
    Boolean(card.translation.title || card.translation.summary);

  return {
    id: card.id,
    lane: card.source.lane === "news" ? "info" : "social",
    sourceLabel: card.source.label,
    sourceMono: card.source.label.slice(0, 2).toUpperCase(),
    sourceTone: toneForPlatform(card.platform),
    community: card.source.community,
    authorHandle: card.author?.displayName ?? card.author?.handle ?? card.source.label,
    publishedLabel: card.publishedAt
      ? new Date(card.publishedAt).toLocaleString("zh-CN", {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        })
      : `收录于 ${new Date(card.fetchedAt).toLocaleString("zh-CN", {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        })}`,
    isFetchedTimeOnly: card.publishedAt === null,
    completeness: "RSS 摘要",
    headline: hasTranslation && card.translation?.title ? card.translation.title : card.headline,
    originalHeadline: hasTranslation && card.translation?.title ? card.headline : null,
    tldr:
      hasTranslation && card.translation?.summary
        ? card.translation.summary
        : (card.tldr ?? "该条目暂无摘要，点击原文查看完整内容。"),
    originalTldr: hasTranslation && card.translation?.summary ? card.tldr : null,
    body: [card.tldr ?? "完整清洗正文将在点击详情接口 `/v1/content/:id` 后载入。"],
    coverUrl: cover ? (cover.previewUrl ?? cover.url) : null,
    corroborationCount: 1,
    sparkline: [15, 22, 28, 35, 42, Math.round(card.discussion.unifiedHeat)],
    primaryMetric:
      card.discussion.score !== null
        ? `Score ${card.discussion.score}`
        : `热度 ${Math.round(card.discussion.unifiedHeat)}`,
    commentsLabel:
      card.discussion.comments !== null ? `${card.discussion.comments} 讨论` : "暂无评论",
    collectedComments: card.topCommentsPreview.length,
    reportedComments: card.discussion.comments ?? card.topCommentsPreview.length,
    comments: card.topCommentsPreview.map((c) => ({
      author: c.author,
      time: "精选热评",
      score: c.score !== null ? String(c.score) : "—",
      text: c.text,
    })),
    url: card.url ?? "#",
  };
}
