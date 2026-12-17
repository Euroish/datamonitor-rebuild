import type {
  ContentRecordDto,
  ContentThreadNode,
  ContentTranslationDto,
  FeedCardDto,
} from "@/api/contracts";

export type LaneFilter = "all" | "info" | "social" | "media";

export interface ReadingImage {
  url: string;
  altText?: string | null;
  width?: number | null;
  height?: number | null;
}

export interface ReadingComment {
  id?: string;
  author: string;
  time: string;
  score: string;
  text: string;
  depth?: number;
  isOp?: boolean;
}

export interface ReadingItem {
  id: string;
  platform: string;
  isLiveRecord: boolean;
  cardLayout: FeedCardDto["cardLayout"];
  lane: "info" | "social";
  sourceLabel: string;
  sourceMono: string;
  sourceTone: string;
  community: string | null;
  authorHandle: string;
  publishedLabel: string;
  isFetchedTimeOnly: boolean;
  completeness: "原文全文" | "RSS 摘要" | "内容摘录" | "仅标题";
  headline: string;
  originalHeadline?: string | null;
  tldr: string;
  originalTldr?: string | null;
  keyPoints: string[];
  translationStatus: ContentTranslationDto["status"] | null;
  body: string[];
  coverUrl: string | null;
  images: ReadingImage[];
  corroborationCount: number;
  primaryMetric: string;
  commentsLabel: string;
  collectedComments: number;
  reportedComments: number | null;
  comments: ReadingComment[];
  url: string;
}

function toneForPlatform(platform: string): string {
  if (platform === "reddit") return "bg-[#C85A32]/[0.11] text-[#B84A24]";
  if (platform === "x") return "bg-[#1C1917]/[0.08] text-[#2E2A27]";
  if (platform === "youtube") return "bg-[#C2410C]/[0.1] text-[#B91C1C]";
  return "bg-[#2557D6]/[0.1] text-[#2557D6]";
}

function formatShortTime(iso: string | null | undefined, fallbackIso?: string): { label: string; isFetchedOnly: boolean } {
  const target = iso ?? fallbackIso;
  if (!target) return { label: "时间未知", isFetchedOnly: true };
  const date = new Date(target);
  if (Number.isNaN(date.getTime())) return { label: "时间未知", isFetchedOnly: true };
  const formatted = date.toLocaleString("zh-CN", {
    timeZone: "UTC",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  return {
    label: iso ? `${formatted} UTC` : `收录于 ${formatted} UTC`,
    isFetchedOnly: !iso,
  };
}

function extractImages(
  media: ReadonlyArray<{
    type: string;
    url: string;
    previewUrl?: string | null;
    width?: number | null;
    height?: number | null;
    altText?: string | null;
  }>,
): ReadingImage[] {
  const seen = new Set<string>();
  const images: ReadingImage[] = [];
  for (const item of media) {
    if (item.type !== "image") continue;
    const url = item.previewUrl || item.url;
    if (!url || seen.has(url)) continue;
    seen.add(url);
    images.push({
      url,
      altText: item.altText ?? null,
      width: item.width ?? null,
      height: item.height ?? null,
    });
  }
  return images;
}

function splitParagraphs(text: string | null | undefined): string[] {
  if (!text) return [];
  const cleaned = text.replace(/\r\n?/g, "\n").trim();
  if (!cleaned) return [];
  const blocks = cleaned
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (blocks.length > 0) return blocks;
  return [cleaned];
}

export function applyTranslationToReadingItem(
  item: ReadingItem,
  translation: ContentTranslationDto | null | undefined,
): ReadingItem {
  if (!translation) return item;
  const isReady =
    translation.status === "ready" &&
    Boolean(translation.title || translation.summary || translation.keyPoints.length > 0);
  if (!isReady) {
    return {
      ...item,
      translationStatus: translation.status,
    };
  }
  const origHeadline = item.originalHeadline ?? item.headline;
  const origTldr = item.originalTldr ?? item.tldr;
  return {
    ...item,
    headline: translation.title ?? item.headline,
    originalHeadline: translation.title ? origHeadline : item.originalHeadline,
    tldr: translation.summary ?? item.tldr,
    originalTldr: translation.summary ? origTldr : item.originalTldr,
    keyPoints: translation.keyPoints.length > 0 ? translation.keyPoints : item.keyPoints,
    translationStatus: "ready",
  };
}

export function mapLiveCardToReadingItem(
  card: FeedCardDto,
  overrideTranslation?: ContentTranslationDto | null,
): ReadingItem {
  const images = extractImages(card.media);
  const effectiveTranslation = overrideTranslation ?? card.translation ?? null;
  const timeInfo = formatShortTime(card.publishedAt, card.fetchedAt);
  const isInfoLane =
    card.platform === "web";

  const base: ReadingItem = {
    id: card.id,
    platform: card.platform,
    isLiveRecord: true,
    cardLayout: card.cardLayout,
    lane: isInfoLane ? "info" : "social",
    sourceLabel: card.source.label,
    sourceMono: card.source.label.replace(/^https?:\/\//, "").slice(0, 2).toUpperCase(),
    sourceTone: toneForPlatform(card.platform),
    community: card.source.community,
    authorHandle: card.author?.displayName ?? card.author?.handle ?? card.source.label,
    publishedLabel: timeInfo.label,
    isFetchedTimeOnly: timeInfo.isFetchedOnly,
    completeness: card.tldr ? (card.platform === "web" ? "RSS 摘要" : "内容摘录") : "仅标题",
    headline: card.headline,
    originalHeadline: null,
    tldr: card.tldr ?? "",
    originalTldr: null,
    keyPoints: [],
    translationStatus: effectiveTranslation?.status ?? null,
    body: splitParagraphs(card.tldr),
    coverUrl: images[0]?.url ?? null,
    images,
    corroborationCount: 1,
    primaryMetric:
      card.discussion.score !== null
        ? `${card.platform === "reddit" ? "评分" : "赞"} ${card.discussion.score}`
        : `热度 ${Math.round(card.discussion.unifiedHeat)}`,
    commentsLabel:
      card.discussion.comments !== null ? `${card.discussion.comments} 评论` : "暂无评论",
    collectedComments: card.topCommentsPreview.length,
    reportedComments: card.discussion.comments ?? null,
    comments: card.topCommentsPreview.map((c) => ({
      author: c.author,
      time: "热门评论",
      score: c.score !== null ? String(c.score) : "—",
      text: c.text,
    })),
    url: card.url ?? "#",
  };

  return applyTranslationToReadingItem(base, effectiveTranslation);
}

// Each source provides one snapshot. The API groups by source ID, not by observation time.
export function latestSnapshot<T extends { sourceObservedAt: string | null; fetchedAt: string }>(rows: readonly T[]) {
  let best: T | undefined;
  for (const row of rows) {
    const time = Date.parse(row.sourceObservedAt ?? row.fetchedAt);
    const previous = best && Date.parse(best.sourceObservedAt ?? best.fetchedAt);
    if (previous === undefined || time > previous ||
        (time === previous && Date.parse(row.fetchedAt) > Date.parse(best!.fetchedAt))) best = row;
  }
  return best;
}

export function mapContentDetailToReadingItem(
  content: ContentRecordDto,
  translation: ContentTranslationDto | null | undefined,
  threadNodes?: readonly ContentThreadNode[],
  fallback?: ReadingItem | null,
): ReadingItem {
  const images = extractImages(content.media);
  const mergedImages = images.length > 0 ? images : (fallback?.images ?? []);
  const timeInfo = formatShortTime(content.publishedAt, content.firstFetchedAt);
  const community =
    content.platformDetails.platform === "reddit"
      ? `r/${content.platformDetails.community.replace(/^r\//i, "")}`
      : content.platformDetails.platform === "web"
        ? (content.platformDetails.publisher ?? null)
        : null;
  const sourceLabel =
    fallback?.sourceLabel ??
    (content.platformDetails.platform === "web"
      ? (content.platformDetails.publisher ?? "RSS 订阅")
      : content.platform === "reddit"
        ? "Reddit"
        : content.platform === "x"
          ? "X"
          : content.platform);

  const completeness: ReadingItem["completeness"] =
    content.textState === "full"
      ? "原文全文"
      : content.textState === "missing"
        ? "仅标题"
        : content.platform === "web" ? "RSS 摘要" : "内容摘录";

  const paragraphs = splitParagraphs(content.text);
  const latestObs = latestSnapshot(content.observations)?.metrics ?? {};
  const score =
    (typeof latestObs["reddit.score"] === "number" ? latestObs["reddit.score"] : null) ??
    (typeof latestObs["x.likes"] === "number" ? latestObs["x.likes"] : null) ??
    (typeof latestObs["bluesky.likes"] === "number" ? latestObs["bluesky.likes"] : null);
  const commentsCount =
    (typeof latestObs["reddit.num_comments"] === "number" ? latestObs["reddit.num_comments"] : null) ??
    (typeof latestObs["x.replies"] === "number" ? latestObs["x.replies"] : null) ??
    (typeof latestObs["bluesky.replies"] === "number" ? latestObs["bluesky.replies"] : null) ?? fallback?.reportedComments ?? null;

  const mappedComments: ReadingComment[] =
    threadNodes
      ? threadNodes.map((node) => {
          const obs = latestSnapshot(node.item.observations)?.metrics ?? {};
          const nodeScore = obs["reddit.score"] ?? obs["x.likes"] ?? null;
          return {
            id: node.item.id,
            author: node.item.author?.displayName ?? node.item.author?.handle ?? "匿名用户",
            time: formatShortTime(node.item.publishedAt, node.item.firstFetchedAt).label,
            score: typeof nodeScore === "number" ? String(nodeScore) : "—",
            text: node.item.text ?? node.item.title ?? "",
            depth: node.depth,
            isOp: node.isOp,
          };
        })
      : (fallback?.comments ?? []);

  const base: ReadingItem = {
    id: content.id,
    platform: content.platform,
    isLiveRecord: true,
    cardLayout: mergedImages.length > 0 ? "hero_media" : (fallback?.cardLayout ?? "link_preview"),
    lane: content.platform === "web" ? "info" : "social",
    sourceLabel,
    sourceMono: fallback?.sourceMono ?? sourceLabel.slice(0, 2).toUpperCase(),
    sourceTone: toneForPlatform(content.platform),
    community: community ?? fallback?.community ?? null,
    authorHandle:
      content.author?.displayName ?? content.author?.handle ?? fallback?.authorHandle ?? sourceLabel,
    publishedLabel: timeInfo.label,
    isFetchedTimeOnly: timeInfo.isFetchedOnly,
    completeness,
    headline: content.title ?? fallback?.originalHeadline ?? fallback?.headline ?? (content.kind === "comment" ? `${community ?? sourceLabel} 的评论` : "无标题内容"),
    originalHeadline: null,
    tldr: paragraphs[0]?.slice(0, 220) ?? fallback?.originalTldr ?? fallback?.tldr ?? "",
    originalTldr: null,
    keyPoints: fallback?.keyPoints ?? [],
    translationStatus: translation?.status ?? fallback?.translationStatus ?? null,
    body: paragraphs.length > 0 ? paragraphs : (fallback?.body ?? []),
    coverUrl: mergedImages[0]?.url ?? null,
    images: mergedImages,
    corroborationCount: fallback?.corroborationCount ?? 1,
    primaryMetric:
      score !== null ? `${content.platform === "reddit" ? "评分" : "赞"} ${score}` : (fallback?.primaryMetric ?? content.platform.toUpperCase()),
    commentsLabel:
      commentsCount !== null
        ? `${commentsCount} 评论`
        : mappedComments.length > 0
          ? `${mappedComments.length} 评论`
          : (fallback?.commentsLabel ?? "暂无评论"),
    collectedComments: mappedComments.length,
    reportedComments: commentsCount,
    comments: mappedComments,
    url: content.url ?? fallback?.url ?? "#",
  };

  return applyTranslationToReadingItem(base, translation);
}
