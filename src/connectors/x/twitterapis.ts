import { createHash } from "node:crypto";
import type { ContentAuthor, ContentMedia, ContentReference } from "../../../packages/contracts/src/content";
import type { JsonValue, PublicContentKind } from "../../../packages/contracts/src/common";
import type { SourceCapability, SourceTarget } from "../../../packages/contracts/src/collection";
import { X_REPLY_BATCH_CONVERSATIONS, xReplyHydrationBudget } from "../../../packages/contracts/src/collection-budget";
import { stableUuidFromString } from "../../shared/ids/stable-id";
import { fail } from "../../shared/errors";
import { readBoundedJson } from "../shared/bounded-json";
import {
  ContentProviderError,
  type CollectedContent,
  type CollectedPage,
  type CollectContentPageRequest,
  type ContentProvider,
  type ProviderExecutionMeta,
} from "../shared/content-provider.interface";

export const X_MAX_QUERY_BYTES = 511;
export const X_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
export const X_NORMALIZER_VERSION = "x-twitterapis-v2";

export const metricFields = {
  "x.likes": "favorite_count",
  "x.reposts": "retweet_count",
  "x.replies": "reply_count",
  "x.quotes": "quote_count",
  "x.views": "view_count",
  "x.bookmarks": "bookmark_count",
};
const string = (value: unknown) => typeof value === "string" && value.length ? value : null;
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const tweetId = (value: unknown) => typeof value === "string" && /^\d{1,25}$/.test(value) ? value : null;
const flag = (value: unknown) => typeof value === "boolean" ? value : null;
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const nonNegInt = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

function https(value: unknown) {
  if (typeof value !== "string" || !value.startsWith("https://")) return null;
  try {
    const url = new URL(value);
    return url.username || url.password ? null : url.href;
  } catch {
    return null;
  }
}

function externalHost(rawUrl: string): string | null {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "");
    if (!host || host === "x.com" || host === "twitter.com" || host === "t.co" || host.endsWith(".twitter.com")) {
      return null;
    }
    return host;
  } catch {
    return null;
  }
}

function tweetMedia(row: Record<string, unknown>): ContentMedia[] {
  const entities = object(row.entities);
  const attached = row.media ?? object(row.extended_entities).media ?? entities.media;
  const result = new Map<string, ContentMedia>();
  for (const value of array(attached).slice(0, 20)) {
    const media = object(value), info = object(media.video_info);
    const preview = https(media.media_url_https ?? media.media_url);
    const isVideo = media.type === "video" || media.type === "animated_gif";
    const best = array(info.variants).map(object)
      .filter((variant) => variant.content_type === "video/mp4" && https(variant.url))
      .sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0))[0];
    const video = isVideo && https(best?.url);
    const url = video || preview;
    if (!url) continue;
    const duration = info.duration_millis;
    result.set(url, {
      type: video ? "video" : "image", url, previewUrl: video ? preview : null,
      altText: string(media.ext_alt_text),
      durationSeconds: video && typeof duration === "number" && Number.isFinite(duration) && duration >= 0 ? duration / 1000 : null,
    });
  }
  for (const value of array(entities.urls).slice(0, 30)) {
    const link = object(value);
    const url = https(link.expanded_url ?? link.url);
    if (url && !result.has(url))
      result.set(url, { type: "link", url, previewUrl: null, altText: null, durationSeconds: null });
  }
  return [...result.values()];
}

function buildXAuthor(authorObj: Record<string, unknown>, handle: string): ContentAuthor {
  const result: ContentAuthor = {
    externalId: tweetId(authorObj.id),
    handle,
    displayName: string(authorObj.name),
    url: `https://x.com/${encodeURIComponent(handle)}`,
  };
  const avatarUrl = https(authorObj.profilePicture ?? authorObj.profile_image_url_https ?? authorObj.avatar);
  if (avatarUrl) result.avatarUrl = avatarUrl;
  const bio = string(authorObj.description ?? authorObj.bio);
  if (bio) result.bio = bio.slice(0, 500);
  const location = string(authorObj.location);
  if (location) result.location = location.slice(0, 120);
  const verified = flag(authorObj.isBlueVerified ?? authorObj.verified);
  if (verified !== null) result.verified = verified;
  const followers = nonNegInt(authorObj.followers ?? authorObj.followers_count);
  if (followers !== null) result.followersCount = followers;
  const following = nonNegInt(authorObj.following ?? authorObj.friends_count ?? authorObj.following_count);
  if (following !== null) result.followingCount = following;
  const statuses = nonNegInt(authorObj.statusesCount ?? authorObj.statuses_count);
  if (statuses !== null) result.statusesCount = statuses;
  const createdMs = Date.parse(string(authorObj.createdAt ?? authorObj.created_at) ?? "");
  if (Number.isFinite(createdMs)) result.accountCreatedAt = new Date(createdMs).toISOString();
  return result;
}

function extractTagList(items: unknown[], key: string, max: number, lower = true): string[] {
  const seen = new Set<string>();
  for (const entry of items) {
    const raw = string(object(entry)[key])?.trim();
    if (raw) seen.add(lower ? raw.toLowerCase() : raw.toUpperCase());
    if (seen.size >= max) break;
  }
  return [...seen];
}

function buildXEntities(row: Record<string, unknown>, media: ContentMedia[]) {
  const entities = object(row.entities);
  const hashtags = extractTagList(array(entities.hashtags), "text", 30, true);
  const mentions = extractTagList(array(entities.user_mentions), "screen_name", 30, true);
  const cashtags = extractTagList(array(entities.symbols), "text", 20, false);
  const firstExternal = media.find((m) => m.type === "link")?.url ?? null;
  const domain = firstExternal ? externalHost(firstExternal) : null;
  return {
    ...(hashtags.length ? { hashtags } : {}),
    ...(mentions.length ? { mentions } : {}),
    ...(cashtags.length ? { cashtags } : {}),
    ...(domain ? { externalDomain: domain } : {}),
  };
}

function buildNestedTweetContext(value: unknown): Record<string, JsonValue> | undefined {
  const nested = object(value);
  const id = tweetId(nested.id);
  const text = string(nested.full_text) ?? string(nested.text);
  const handle = string(object(nested.author).username);
  if (!id && !text) return undefined;
  return {
    ...(id ? { id } : {}),
    ...(handle ? { authorHandle: handle } : {}),
    ...(text ? { text: text.slice(0, 500) } : {}),
  };
}

export function normalizeTweet(value: unknown, sourceId: string, fetchedAt: string, provider = "twitterapis"): CollectedContent {
  const row = object(value);
  const externalId = tweetId(row.id);
  const time = Date.parse(string(row.created_at) ?? "");
  const text = string(row.full_text) ?? string(row.text);
  if (!externalId || !Number.isFinite(time) || text === null)
    throw new ContentProviderError("TwitterAPIs tweet lacks a valid ID, date or text", false);
  const authorObj = object(row.author);
  const handle = string(authorObj.username);
  const conversationId = tweetId(row.conversation_id);
  const references: ContentReference[] = [];
  for (const [relation, id] of [
    ["thread_root", conversationId],
    ["reply_to", tweetId(row.in_reply_to_status_id)],
    ["quote", tweetId(row.quoted_status_id) ?? tweetId(object(row.quoted_tweet).id)],
    ["repost", tweetId(object(row.retweeted_tweet).id)],
  ] as const) {
    if (id && id !== externalId) references.push({ relation, kind: "post", externalId: id });
  }
  const metrics = Object.fromEntries(Object.entries(metricFields).map(([key, field]) => [key, nonNegInt(row[field])]));
  const media = tweetMedia(row);
  const quotedContext = buildNestedTweetContext(row.quoted_tweet);
  const repostedContext = buildNestedTweetContext(row.retweeted_tweet);
  const extensions = quotedContext || repostedContext
    ? {
        ...(quotedContext ? { quotedContext } : {}),
        ...(repostedContext ? { repostedContext } : {}),
      }
    : undefined;
  const content = {
    id: stableUuidFromString(`x:content:${externalId}`),
    platform: "x",
    kind: "post",
    externalId,
    title: null,
    text,
    url: `https://x.com/i/status/${externalId}`,
    language: string(row.lang),
    publishedAt: new Date(time).toISOString(),
    availability: "available",
    author: handle ? buildXAuthor(authorObj, handle) : null,
    references,
    media,
    platformDetails: {
      platform: "x",
      conversationId,
      isReply: flag(row.is_reply),
      isRepost: flag(row.is_retweet),
      isQuote: flag(row.is_quote),
      sensitive: flag(row.possibly_sensitive),
      ...buildXEntities(row, media),
      ...(extensions ? { extensions } : {}),
    },
  } satisfies Omit<CollectedContent, "fetchedAt" | "observation">;
  return {
    ...content, fetchedAt,
    observation: {
      provider, sourceId, sourceObservedAt: null, fetchedAt,
      timeBasis: "provider_snapshot", maturity: "unknown", metrics,
      evidenceKey: createHash("sha256").update(JSON.stringify([content, metrics])).digest("hex"),
    },
  };
}

export type NormalizedXTarget = Extract<SourceTarget, { type: "search" | "account" }>;

export function normalizeXTarget(target: SourceTarget, kind: PublicContentKind): NormalizedXTarget {
  if (kind === "post" && target.type === "search" && target.query.trim()) {
    return {
      type: "search",
      query: target.query.trim(),
      ...(target.sort ? { sort: target.sort } : {}),
      ...(target.minLikes !== undefined ? { minLikes: target.minLikes } : {}),
      ...(target.minComments !== undefined ? { minComments: target.minComments } : {}),
      ...(target.excludeReposts ? { excludeReposts: true } : {}),
      ...(target.language ? { language: target.language.toLowerCase() } : {}),
    };
  }
  if (kind === "post" && target.type === "account" && !target.query) {
    const clean = (raw: string) => raw.trim().replace(/^@/, "").toLowerCase();
    const account = clean(target.account);
    const valid = (h: string) => /^[a-z0-9_]{1,15}$/.test(h);
    const list = (target.accounts ?? []).map(clean).filter(valid);
    if (valid(account)) {
      const unique = [...new Set([account, ...list])].slice(0, 20);
      return {
        type: "account",
        account,
        ...(unique.length > 1 ? { accounts: unique } : {}),
        ...(target.sort ? { sort: target.sort } : {}),
        ...(target.excludeReposts ? { excludeReposts: true } : {}),
      };
    }
  }
  return fail(422, "X collection requires a search expression or X account");
}

export function buildXSearchQuery(target: NormalizedXTarget, fromMs: number, toMs: number): string {
  const parts: string[] = [];
  if (target.type === "account") {
    const handles = target.accounts?.length ? target.accounts : [target.account];
    parts.push(handles.length > 1 ? `(${handles.map((h) => `from:${h}`).join(" OR ")})` : `from:${handles[0]}`);
  } else {
    parts.push(`(${target.query})`);
    if (target.minLikes && target.minLikes > 0) parts.push(`min_faves:${target.minLikes}`);
    if (target.minComments && target.minComments > 0) parts.push(`min_replies:${target.minComments}`);
    if (target.language) parts.push(`lang:${target.language}`);
  }
  if (target.excludeReposts) parts.push("-is:retweet");
  parts.push(`since_time:${Math.floor(fromMs / 1000)}`, `until_time:${Math.ceil(toMs / 1000)}`);
  return parts.join(" ");
}

export function validateXCompiledQuery(
  target: NormalizedXTarget,
  fromMs: number,
  toMs: number,
): { query: string; byteLength: number; error?: string } {
  const query = buildXSearchQuery(target, fromMs, toMs);
  const byteLength = Buffer.byteLength(query, "utf8");
  if (byteLength > X_MAX_QUERY_BYTES) {
    return {
      query,
      byteLength,
      error: `Compiled X search query is ${byteLength} UTF-8 bytes, exceeding the ${X_MAX_QUERY_BYTES}-byte upstream limit; shorten the expression or split into separate jobs`,
    };
  }
  return { query, byteLength };
}

function isTweetInScope(
  tweet: CollectedContent,
  from: number,
  to: number,
  allowedHandles: Set<string> | null,
) {
  const time = Date.parse(tweet.publishedAt ?? "");
  if (!Number.isFinite(time) || time < from || time >= to) return false;
  if (!allowedHandles) return true;
  const handle = tweet.author?.handle?.toLowerCase();
  return Boolean(handle && allowedHandles.has(handle));
}

const DAY_MS = 86_400_000;

export function buildXTimeSlices(fromMs: number, toMs: number, maxPages = 1): Array<{ from: number; to: number }> {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs >= toMs) return [];
  const sliceMs = maxPages >= 50 && toMs - fromMs <= 14 * DAY_MS ? DAY_MS : 7 * DAY_MS;
  const slices: Array<{ from: number; to: number }> = [];
  for (let end = toMs; end > fromMs; end -= sliceMs) {
    slices.push({ from: Math.max(fromMs, end - sliceMs), to: end });
  }
  return slices;
}

export type XSliceProgress = {
  from?: number;
  to?: number;
  cursor: string | null;
  exhausted: boolean;
  stopped: boolean;
  pages: number;
  oldestSeenMs?: number | null;
};

export type XReplyCandidate = { id: string; replies: number; likes: number };

export function selectXReplyThreads(pool: XReplyCandidate[], limit: number): XReplyCandidate[] {
  if (limit <= 0 || pool.length === 0) return [];
  const byId = new Map<string, XReplyCandidate>();
  for (const c of pool) {
    if (!tweetId(c.id) || c.replies <= 0) continue;
    const prev = byId.get(c.id);
    if (!prev || c.replies > prev.replies || (c.replies === prev.replies && c.likes > prev.likes)) {
      byId.set(c.id, c);
    }
  }
  return [...byId.values()]
    .sort((a, b) => b.replies - a.replies || b.likes - a.likes || a.id.localeCompare(b.id))
    .slice(0, limit);
}

export function packXConversationBatches(ids: string[]): string[][] {
  const valid = [...new Set(ids.filter((id) => Boolean(tweetId(id))))];
  const batches: string[][] = [];
  let current: string[] = [];
  for (const id of valid) {
    const next = [...current, id];
    const query = `(${next.map((v) => `conversation_id:${v}`).join(" OR ")}) -is:retweet`;
    if (current.length > 0 && (next.length > X_REPLY_BATCH_CONVERSATIONS || Buffer.byteLength(query, "utf8") > X_MAX_QUERY_BYTES)) {
      batches.push(current);
      current = [id];
    } else {
      current = next;
    }
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

export function parseRetryAfterSeconds(header: string | null, status: number, now = Date.now()): number {
  if (header) {
    const delay = /^\d+$/.test(header.trim()) ? Number(header) : Math.ceil((Date.parse(header) - now) / 1000);
    if (delay > 0) return delay;
  }
  return status === 429 ? 15 : 5;
}

function parseReplyCandidates(raw: unknown, maxThreads: number): XReplyCandidate[] {
  if (!Array.isArray(raw) || maxThreads <= 0) return [];
  const out: XReplyCandidate[] = [];
  for (const entry of raw) {
    const c = object(entry);
    const id = tweetId(c.id);
    const replies = nonNegInt(c.replies);
    const likes = nonNegInt(c.likes) ?? 0;
    if (id && replies && replies > 0) out.push({ id, replies, likes });
  }
  return selectXReplyThreads(out, maxThreads);
}

function parseXSliceCheckpoint(
  cp: Record<string, unknown>,
  baseSlices: Array<{ from: number; to: number }>,
): { sliceIndex: number; slices: XSliceProgress[]; incomplete: boolean } {
  const sliceCount = baseSlices.length;
  if (cp.mode === "round_robin" && Array.isArray(cp.slices) && cp.slices.length === sliceCount) {
    const slices: XSliceProgress[] = cp.slices.map((entry, idx) => {
      const s = object(entry);
      const base = baseSlices[idx]!;
      const customFrom = typeof s.from === "number" && Number.isFinite(s.from) ? s.from : undefined;
      const customTo = typeof s.to === "number" && Number.isFinite(s.to) ? s.to : undefined;
      const validBounds = customFrom !== undefined && customTo !== undefined &&
        customFrom >= base.from && customTo <= base.to && customFrom < customTo;
      const oldest = typeof s.oldestSeenMs === "number" && Number.isFinite(s.oldestSeenMs) ? s.oldestSeenMs : null;
      return {
        ...(validBounds ? { from: customFrom, to: customTo } : {}),
        cursor: string(s.cursor),
        exhausted: s.exhausted === true,
        stopped: s.stopped === true,
        pages: typeof s.pages === "number" && Number.isInteger(s.pages) && s.pages >= 0 ? s.pages : 0,
        ...(oldest !== null ? { oldestSeenMs: oldest } : {}),
      };
    });
    const rawIdx = typeof cp.sliceIndex === "number" && Number.isInteger(cp.sliceIndex) ? cp.sliceIndex : 0;
    const sliceIndex = Math.max(0, Math.min(rawIdx, sliceCount - 1));
    // Older checkpoints marked budget-capped slices as exhausted, so their completion is unknown.
    const incomplete = cp.version === 2 || cp.version === 3 || cp.version === 4
      ? cp.incomplete === true
      : slices.some((s) => s.exhausted);
    return { sliceIndex, slices, incomplete };
  }
  // Backward compatibility with legacy sequential checkpoints { sliceIndex, slicePage, cursor }.
  const rawIdx = typeof cp.sliceIndex === "number" && Number.isInteger(cp.sliceIndex) ? cp.sliceIndex : 0;
  const sliceIndex = Math.max(0, Math.min(rawIdx, Math.max(0, sliceCount - 1)));
  const slicePage = typeof cp.slicePage === "number" && Number.isInteger(cp.slicePage) && cp.slicePage >= 0 ? cp.slicePage : 0;
  const slices: XSliceProgress[] = Array.from({ length: sliceCount }, (_, idx) => ({
    cursor: idx === sliceIndex ? string(cp.cursor) : null,
    exhausted: idx < sliceIndex,
    stopped: false,
    pages: idx === sliceIndex ? slicePage : 0,
  }));
  return { sliceIndex, slices, incomplete: sliceIndex > 0 };
}

function xSliceOrder(sliceCount: number, maxPages?: number): number[] {
  const firstPass = Math.min(sliceCount, Math.max(1, maxPages ?? sliceCount));
  if (firstPass === 1) return Array.from({ length: sliceCount }, (_, index) => index);
  const spread = Array.from({ length: firstPass }, (_, index) =>
    Math.round(index * (sliceCount - 1) / (firstPass - 1)));
  const chosen = new Set(spread);
  return [...spread, ...Array.from({ length: sliceCount }, (_, index) => index).filter((index) => !chosen.has(index))];
}

function xPageWarning(body: Record<string, unknown>, rawCount: number, matchedCount: number, limit: number, cursor: string | null) {
  const next = string(body.next_cursor);
  const truncated = rawCount > 20 || matchedCount > limit;
  const stalled = body.has_more !== false &&
    ((next !== null && next === cursor) || (body.has_more === true && next === null));
  const uncertain = (body.has_more !== true && body.has_more !== false && next === null) ||
    (body.has_more === false && next !== null);
  return body.partial === true ? "TwitterAPIs returned a partial page"
    : truncated ? "TwitterAPIs page exceeded the accepted limit; raw response retained"
      : stalled ? "TwitterAPIs pagination cursor is missing or did not advance"
        : uncertain ? "TwitterAPIs pagination completion is unknown or inconsistent" : null;
}

function formatXPage(
  matched: CollectedContent[],
  limit: number,
  body: Record<string, unknown>,
  warning: string | null,
  sliceState?: {
    sliceIndex: number;
    slices: XSliceProgress[];
    baseSlices: Array<{ from: number; to: number }>;
    incomplete: boolean;
    maxPages?: number;
  },
  singleBounds?: { from: number; to: number; pages: number; prevOldestMs: number | null; maxPages?: number },
): CollectedPage {
  const next = string(body.next_cursor);
  const hasNextInSlice = next !== null && body.has_more !== false;
  const stalled = body.has_more !== false &&
    ((next !== null && next === "SAME_CURSOR") || (body.has_more === true && next === null));
  void stalled;
  let pageOldestMs: number | null = null;
  for (const item of matched) {
    const ms = Date.parse(item.publishedAt ?? "");
    if (Number.isFinite(ms) && (pageOldestMs === null || ms < pageOldestMs)) pageOldestMs = ms;
  }

  if (sliceState && sliceState.slices.length > 1) {
    const sliceCount = sliceState.slices.length;
    const totalPagesAfter = sliceState.slices.reduce((sum, s) => sum + s.pages, 0) + 1;
    const budgetRemains = !sliceState.maxPages || totalPagesAfter < sliceState.maxPages;
    let subSliced = false;

    const updatedSlices: XSliceProgress[] = sliceState.slices.map((s, idx) => {
      if (idx !== sliceState.sliceIndex) return { ...s };
      const base = sliceState.baseSlices[idx]!;
      const curFrom = s.from ?? base.from;
      const curTo = s.to ?? base.to;
      const nextPages = s.pages + 1;
      const prevOldest = s.oldestSeenMs ?? null;
      const oldestSeenMs = pageOldestMs !== null
        ? (prevOldest !== null ? Math.min(prevOldest, pageOldestMs) : pageOldestMs)
        : prevOldest;
      const stalledWarning = warning === "TwitterAPIs pagination cursor is missing or did not advance";
      const advancingDense = !warning && hasNextInSlice && nextPages >= 25 &&
        pageOldestMs !== null && (prevOldest === null || pageOldestMs < prevOldest);
      const canSubSlice = budgetRemains && oldestSeenMs !== null &&
        oldestSeenMs > curFrom + 3_600_000 && oldestSeenMs < curTo - 1_000 &&
        (advancingDense || (stalledWarning && nextPages >= 2));

      if (canSubSlice) {
        subSliced = true;
        return {
          from: curFrom,
          to: oldestSeenMs,
          cursor: null,
          exhausted: false,
          stopped: false,
          pages: nextPages,
          oldestSeenMs: null,
        };
      }
      return {
        ...(s.from !== undefined && s.to !== undefined ? { from: s.from, to: s.to } : {}),
        cursor: !warning && hasNextInSlice ? next : null,
        exhausted: !warning && !hasNextInSlice,
        stopped: Boolean(warning),
        pages: nextPages,
        ...(oldestSeenMs !== null ? { oldestSeenMs } : {}),
      };
    });

    const effectiveWarning = subSliced ? null : warning;
    // Visit the full window before returning to a dense slice; the worker enforces the total budget.
    const order = xSliceOrder(sliceCount, sliceState.maxPages);
    const position = order.indexOf(sliceState.sliceIndex);
    let nextSliceIndex = -1;
    for (let step = 1; step <= sliceCount; step++) {
      const candidate = order[(position + step) % sliceCount];
      if (!updatedSlices[candidate]!.exhausted && !updatedSlices[candidate]!.stopped) {
        nextSliceIndex = candidate;
        break;
      }
    }

    if (nextSliceIndex >= 0) {
      return {
        items: matched.slice(0, limit),
        nextCheckpoint: {
          mode: "round_robin",
          version: 4,
          incomplete: sliceState.incomplete || Boolean(effectiveWarning),
          sliceIndex: nextSliceIndex,
          slices: updatedSlices,
        },
        exhausted: false,
        coverage: "partial" as const,
        warning: effectiveWarning,
      };
    }

    const incomplete = sliceState.incomplete || Boolean(effectiveWarning);
    return {
      items: matched.slice(0, limit),
      nextCheckpoint: null,
      exhausted: !incomplete && updatedSlices.every((s) => s.exhausted),
      coverage: "partial" as const,
      warning: effectiveWarning ?? (incomplete ? "Earlier slice completion is unknown or incomplete" : null),
    };
  }

  if (singleBounds) {
    const nextPages = singleBounds.pages + 1;
    const budgetRemains = !singleBounds.maxPages || nextPages < singleBounds.maxPages;
    const oldestSeenMs = pageOldestMs !== null
      ? (singleBounds.prevOldestMs !== null ? Math.min(singleBounds.prevOldestMs, pageOldestMs) : pageOldestMs)
      : singleBounds.prevOldestMs;
    const stalledWarning = warning === "TwitterAPIs pagination cursor is missing or did not advance";
    const advancingDense = !warning && hasNextInSlice && nextPages >= 25 &&
      pageOldestMs !== null && (singleBounds.prevOldestMs === null || pageOldestMs < singleBounds.prevOldestMs);
    if (
      budgetRemains && oldestSeenMs !== null &&
      oldestSeenMs > singleBounds.from + 3_600_000 && oldestSeenMs < singleBounds.to - 1_000 &&
      (advancingDense || (stalledWarning && nextPages >= 2))
    ) {
      return {
        items: matched.slice(0, limit),
        nextCheckpoint: { to: oldestSeenMs, cursor: null, pages: nextPages, oldestSeenMs: null },
        exhausted: false,
        coverage: "partial" as const,
        warning: null,
      };
    }
    if (!warning && hasNextInSlice) {
      const hasSubState = singleBounds.pages > 0 || singleBounds.prevOldestMs !== null;
      return {
        items: matched.slice(0, limit),
        nextCheckpoint: hasSubState
          ? { ...(singleBounds.to ? { to: singleBounds.to } : {}), cursor: next, pages: nextPages, ...(oldestSeenMs !== null ? { oldestSeenMs } : {}) }
          : (nextPages >= 2 && oldestSeenMs !== null ? { cursor: next, pages: nextPages, oldestSeenMs } : { cursor: next }),
        exhausted: false,
        coverage: "partial" as const,
        warning: null,
      };
    }
  }

  return {
    items: matched.slice(0, limit),
    nextCheckpoint: !warning && hasNextInSlice ? { cursor: next } : null,
    exhausted: !warning && !hasNextInSlice,
    coverage: "partial" as const,
    warning,
  };
}

const TWITTERAPIS_EXECUTION_META: ProviderExecutionMeta = {
  executionFamily: "http_paged",
  credentialVendor: "twitterapis",
  capacityGroup: null,
  supportsRunReconcile: false,
  deferDatasetRead: false,
  budgetedSocial: true,
  timeWindowFilterMode: "native",
  primaryTargetCapped: true,
};

export function twitterApis(
  env: NodeJS.ProcessEnv = process.env,
  fetchPage = fetch,
  getSecret?: () => string | undefined,
): ContentProvider {
  const resolveKey = () => (getSecret?.() ?? env.TWITTERAPIS_API_KEY)?.trim() || undefined;
  const timeout = Number(env.TWITTERAPIS_TIMEOUT_MS ?? 20000);
  if (!Number.isInteger(timeout) || timeout < 100 || timeout > 120000)
    throw new Error("TWITTERAPIS_TIMEOUT_MS must be an integer between 100 and 120000");
  const capability: SourceCapability = {
    platform: "x", provider: "twitterapis",
    get enabled() {
      return Boolean(resolveKey()) && env.SOURCE_NETWORK_ENABLED === "true";
    },
    contentKinds: ["post"], targetTypes: ["account", "search"], keywordSearch: "global",
    observationModel: "snapshot", automaticRequestReplay: false, refreshByIds: false,
    requestResourceUpperBound: 20, limitations: ["Up to 20 posts per page; auto-slices windows > 7d into 7-day buckets"],
    metrics: Object.keys(metricFields).map((metric) => ({
      key: metric, label: metric.slice(2), unit: "count", cumulative: true,
      signed: false, contentKinds: ["post"], direction: "higher",
    })),
  };
  return {
    capability,
    executionMeta: TWITTERAPIS_EXECUTION_META,
    normalizeTarget: normalizeXTarget,
    remapRawPayload({ sourceId, fetchedAt, payload }) {
      if (!Array.isArray(payload)) {
        throw new ContentProviderError("Archived X raw payload must be a tweet array", false);
      }
      return payload.map((row) => normalizeTweet(row, sourceId, fetchedAt));
    },
    async collectPage(request: CollectContentPageRequest) {
      if (!capability.enabled)
        throw new ContentProviderError("TwitterAPIs requires networking and credentials", false);
      request.signal?.throwIfAborted();
      const target = normalizeXTarget(request.source.target, request.source.contentKind);
      const url = new URL("https://api.twitterapis.com/twitter/tweet/advanced_search");
      const from = Date.parse(request.from), to = Date.parse(request.to);
      const cp = object(request.checkpoint);
      const replyBudget = xReplyHydrationBudget(request.limit, request);

      const fetchJsonPage = async (query: string, product: "Top" | "Latest", pageCursor: string | null) => {
        url.searchParams.set("query", query);
        url.searchParams.set("product", product);
        if (pageCursor) url.searchParams.set("cursor", pageCursor);
        else url.searchParams.delete("cursor");
        const timeoutSignal = AbortSignal.timeout(timeout);
        const signal = request.signal ? AbortSignal.any([request.signal, timeoutSignal]) : timeoutSignal;
        const response = await fetchPage(url, { headers: { Authorization: `Bearer ${resolveKey()}` }, signal, redirect: "error" });
        if (!response.ok) {
          const retryAfter = parseRetryAfterSeconds(response.headers.get("retry-after"), response.status);
          await response.body?.cancel();
          if (response.status === 429 || response.status === 502 || response.status === 503) {
            // An unrepresentable server deadline must not wrap, overflow the queue, or trigger an early retry.
            const schedulable = Number.isFinite(new Date(Date.now() + retryAfter * 1000).getTime());
            throw new ContentProviderError(`TwitterAPIs returned HTTP ${response.status}`, schedulable, retryAfter, response.status,
              { confirmedPreStartRejection: true, outcomeUnknown: false });
          }
          if (response.status >= 400 && response.status < 500 && response.status !== 408) {
            throw new ContentProviderError(`TwitterAPIs returned HTTP ${response.status}`, false, retryAfter, response.status, { outcomeUnknown: false });
          }
          throw new ContentProviderError(`TwitterAPIs returned HTTP ${response.status}`, false, 30, response.status);
        }
        const parsed = object(await readBoundedJson(response, X_MAX_RESPONSE_BYTES, "TwitterAPIs"));
        if (!Array.isArray(parsed.tweets) || parsed.error || (parsed.next_cursor != null && typeof parsed.next_cursor !== "string"))
          throw new ContentProviderError("Invalid TwitterAPIs response envelope", false);
        return parsed as Record<string, unknown> & { tweets: unknown[] };
      };

      if (cp.phase === "hydrate_replies") {
        const rawBatches = Array.isArray(cp.batches) ? cp.batches : [];
        const batches = rawBatches.filter((b): b is string[] =>
          Array.isArray(b) && b.length > 0 && b.length <= X_REPLY_BATCH_CONVERSATIONS && b.every((id) => Boolean(tweetId(id))));
        const batchIndex = typeof cp.batchIndex === "number" && Number.isInteger(cp.batchIndex) ? cp.batchIndex : -1;
        const batchPages = typeof cp.batchPages === "number" && Number.isInteger(cp.batchPages) && cp.batchPages >= 0 ? cp.batchPages : 0;
        const maxPagesPerBatch = typeof cp.maxPagesPerBatch === "number" && Number.isInteger(cp.maxPagesPerBatch) && cp.maxPagesPerBatch >= 1
          ? Math.min(4, cp.maxPagesPerBatch) : 1;
        const replyCursor = string(cp.cursor);
        if (!batches.length || batchIndex < 0 || batchIndex >= batches.length) {
          throw new ContentProviderError("Invalid TwitterAPIs reply hydration checkpoint", false);
        }
        const activeBatch = batches[batchIndex]!;
        const rootSet = new Set(activeBatch);
        const replyQuery = `(${activeBatch.map((id) => `conversation_id:${id}`).join(" OR ")}) -is:retweet`;
        if (Buffer.byteLength(replyQuery, "utf8") > X_MAX_QUERY_BYTES) {
          throw new ContentProviderError("TwitterAPIs reply hydration query exceeds byte limit", false);
        }
        const body = await fetchJsonPage(replyQuery, "Top", replyCursor);
        const fetchedAt = new Date().toISOString();
        const normalized = body.tweets.slice(0, 20).map((row) => normalizeTweet(row, request.source.id, fetchedAt));
        const replies: CollectedContent[] = [];
        for (const item of normalized) {
          if (rootSet.has(item.externalId)) continue;
          const convId = item.platformDetails.platform === "x" && typeof item.platformDetails.conversationId === "string"
            ? item.platformDetails.conversationId
            : item.references.find((r) => r.relation === "thread_root" || r.relation === "reply_to")?.externalId ?? null;
          if (!convId || !rootSet.has(convId)) continue;
          if (!item.references.some((r) => r.relation === "thread_root" && r.externalId === convId)) {
            item.references.push({ relation: "thread_root", kind: "post", externalId: convId });
          }
          replies.push(item);
        }
        const next = string(body.next_cursor);
        const warning = xPageWarning(body, body.tweets.length, replies.length, 20, replyCursor);
        const hasNextInBatch = !warning && next !== null && body.has_more !== false && batchPages + 1 < maxPagesPerBatch;
        const nextCheckpoint: JsonValue | null = hasNextInBatch
          ? { phase: "hydrate_replies", batches, batchIndex, cursor: next, batchPages: batchPages + 1, maxPagesPerBatch }
          : batchIndex + 1 < batches.length
            ? { phase: "hydrate_replies", batches, batchIndex: batchIndex + 1, cursor: null, batchPages: 0, maxPagesPerBatch }
            : null;
        const queryHash = createHash("sha256").update(replyQuery).digest("hex").slice(0, 16);
        return {
          items: replies, nextCheckpoint, continueAfterLimit: nextCheckpoint !== null,
          exhausted: false, coverage: "partial" as const, warning,
          rawCapture: {
            kind: "x_page", requestKey: `x:${request.source.id}:${queryHash}:replies:b${batchIndex}:p${batchPages}:${replyCursor ?? "start"}`,
            runId: null, actorBuild: null, executionSpecHash: queryHash, rowOffset: 0, rowCount: body.tweets.length,
            normalizerVersion: X_NORMALIZER_VERSION, fetchedAt, payload: body.tweets as JsonValue,
          },
          diagnostics: {
            rawScanned: body.tweets.length, parsedValid: normalized.length, inWindowMatched: replies.length,
            filteredOutOfWindow: normalized.length - replies.length, timeWindowMode: "native",
          },
        };
      }
      let slices = buildXTimeSlices(from, to, request.maxPages);
      // Cursors are scoped to the original query. Resume pre-daily jobs on their original weekly grid.
      if (request.checkpoint && (!Array.isArray(cp.slices) || cp.slices.length !== slices.length)) {
        slices = buildXTimeSlices(from, to);
      }
      const sliceCount = slices.length;
      const multiSlice = sliceCount > 1;
      const parsedSlices = multiSlice ? parseXSliceCheckpoint(cp, slices) : null;
      const sliceIndex = parsedSlices?.sliceIndex ?? 0;
      const baseSlice = slices[sliceIndex] ?? { from, to };
      const singleCustomTo = !multiSlice && typeof cp.to === "number" && Number.isFinite(cp.to) && cp.to > from && cp.to <= to
        ? cp.to : undefined;
      const activeSlice = parsedSlices
        ? { from: parsedSlices.slices[sliceIndex]!.from ?? baseSlice.from, to: parsedSlices.slices[sliceIndex]!.to ?? baseSlice.to }
        : { from, to: singleCustomTo ?? to };
      const cursor = parsedSlices ? parsedSlices.slices[sliceIndex]!.cursor : string(cp.cursor);
      const compiled = validateXCompiledQuery(target, activeSlice.from, activeSlice.to);
      if (compiled.error) {
        throw new ContentProviderError(compiled.error, false);
      }
      const limit = Math.min(request.limit, 20);
      const product = target.sort === "top" || target.sort === "hot" ? "Top" : "Latest";
      const body = await fetchJsonPage(compiled.query, product, cursor);
      const fetchedAt = new Date().toISOString();
      const rawTweets = body.tweets.slice(0, 20);
      const tweets = rawTweets.map((row) => normalizeTweet(row, request.source.id, fetchedAt));
      const allowedHandles = target.type === "account"
        ? new Set((target.accounts?.length ? target.accounts : [target.account]).map((h) => h.toLowerCase()))
        : null;
      // Enforce exact per-slice half-open bounds locally after second-level query expansion.
      const matched = tweets.filter((tweet) => isTweetInScope(tweet, activeSlice.from, activeSlice.to, allowedHandles));
      const sliceWarning = xPageWarning(body, body.tweets.length, matched.length, limit, cursor);
      const singlePages = !multiSlice
        ? (typeof cp.pages === "number" && Number.isInteger(cp.pages) && cp.pages >= 0 ? cp.pages : (cursor ? 1 : 0))
        : 0;
      const singlePrevOldest = !multiSlice && typeof cp.oldestSeenMs === "number" && Number.isFinite(cp.oldestSeenMs) ? cp.oldestSeenMs : null;
      const formatted = formatXPage(
        matched,
        limit,
        body,
        sliceWarning,
        parsedSlices ? { ...parsedSlices, baseSlices: slices, maxPages: request.maxPages } : undefined,
        !multiSlice ? { from: activeSlice.from, to: activeSlice.to, pages: singlePages, prevOldestMs: singlePrevOldest, maxPages: request.maxPages } : undefined,
      );

      let nextCheckpoint = formatted.nextCheckpoint;
      let continueAfterLimit = false;
      if (replyBudget.threads > 0) {
        const candidates = parseReplyCandidates(cp.replyCandidates, replyBudget.threads);
        for (const item of matched.slice(0, limit)) {
          const replies = item.observation.metrics["x.replies"] ?? 0;
          if (replies > 0) {
            const convId = item.platformDetails.platform === "x" && typeof item.platformDetails.conversationId === "string"
              ? item.platformDetails.conversationId : item.externalId;
            candidates.push({ id: convId, replies, likes: item.observation.metrics["x.likes"] ?? 0 });
          }
        }
        const selected = selectXReplyThreads(candidates, replyBudget.threads);
        if (nextCheckpoint && typeof nextCheckpoint === "object" && !Array.isArray(nextCheckpoint) && selected.length > 0) {
          nextCheckpoint = { ...(nextCheckpoint as Record<string, JsonValue>), replyCandidates: selected };
        } else if (nextCheckpoint === null && selected.length > 0) {
          const batches = packXConversationBatches(selected.map((c) => c.id));
          if (batches.length > 0) {
            nextCheckpoint = {
              phase: "hydrate_replies", batches, batchIndex: 0, cursor: null,
              batchPages: 0, maxPagesPerBatch: replyBudget.pagesPerBatch,
            };
            continueAfterLimit = true;
          }
        }
      }

      const slicePageNumber = parsedSlices ? parsedSlices.slices[sliceIndex]!.pages : singlePages;
      const queryHash = createHash("sha256").update(compiled.query).digest("hex").slice(0, 16);
      return {
        ...formatted,
        nextCheckpoint,
        ...(continueAfterLimit ? { continueAfterLimit: true } : {}),
        rawCapture: {
          kind: "x_page",
          requestKey: `x:${request.source.id}:${queryHash}:s${sliceIndex}:p${slicePageNumber}:${cursor ?? "start"}`,
          runId: null,
          actorBuild: null,
          executionSpecHash: queryHash,
          rowOffset: 0,
          rowCount: body.tweets.length,
          normalizerVersion: X_NORMALIZER_VERSION,
          fetchedAt,
          payload: body.tweets as JsonValue,
        },
        diagnostics: {
          rawScanned: body.tweets.length,
          parsedValid: tweets.length,
          inWindowMatched: matched.length,
          filteredOutOfWindow: tweets.length - matched.length,
          timeWindowMode: "native",
          activeSliceIndex: sliceIndex,
          sliceCount,
          sliceFrom: new Date(activeSlice.from).toISOString(),
          sliceTo: new Date(activeSlice.to).toISOString(),
          ...(formatted.warning ? { sliceWarning: formatted.warning } : {}),
        },
      };
    },
  };
}
