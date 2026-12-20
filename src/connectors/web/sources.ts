import { createHash } from "node:crypto";
import { load } from "cheerio";
import Parser from "rss-parser";
import { feedXml } from "./feed-xml";
import { feedTextCompleteness } from './feed-completeness';
import type { JsonValue } from "../../../packages/contracts/src/common";
import { SourceTarget } from "../../../packages/contracts/src/collection";
import type { webBoards } from "../../../packages/contracts/src/web-boards";
import { stableUuidFromString } from "../../shared/ids/stable-id";
import { stripHtmlToPlainText } from "../../shared/text/html";
import { detectLanguage, detectWebChannel } from "../../shared/text/language";
import { fail } from "../../shared/errors";
import { ContentProviderError, type CollectedContent, type CollectedPage, type ContentProvider } from "../shared/content-provider.interface";
import { canonicalizeUrl, httpsUrl, read, type ReadPage } from "./http";

const hn = "https://news.ycombinator.com";
type MediaAttrs = { $?: { url?: string; type?: string; medium?: string; width?: string; height?: string } };
type MediaGroup = {
  "media:description"?: ({ _?: string } | string)[];
  "media:thumbnail"?: MediaAttrs[];
  "media:content"?: MediaAttrs[];
};
type TrendNewsItem = {
  "ht:news_item_title"?: string[];
  "ht:news_item_url"?: string[];
  "ht:news_item_snippet"?: string[];
  "ht:news_item_source"?: string[];
  "ht:news_item_picture"?: string[];
};
const parser = new Parser<Record<string, never>, {
  author?: string;
  mediaGroup?: MediaGroup;
  mediaContent?: MediaAttrs[];
  mediaThumbnail?: MediaAttrs[];
  contentEncoded?: string;
  dcDate?: string;
  published?: string;
  updated?: string;
  approxTraffic?: string;
  trendPicture?: string;
  trendNews?: TrendNewsItem[];
}>({
  customFields: {
    item: [
      ["media:group", "mediaGroup"],
      ["media:content", "mediaContent", { keepArray: true }],
      ["media:thumbnail", "mediaThumbnail", { keepArray: true }],
      ["content:encoded", "contentEncoded"],
      ["dc:date", "dcDate"],
      ["published", "published"],
      ["updated", "updated"],
      ["ht:approx_traffic", "approxTraffic"],
      ["ht:picture", "trendPicture"],
      ["ht:news_item", "trendNews", { keepArray: true }],
    ],
  },
});
const clean = (value: string) => stripHtmlToPlainText(value);

const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|avif|svg)(?:\?.*)?$/i;
const TRACKING_IMAGE_RE = /(?:^|[/?._-])(?:pixel|spacer|1x1|tracking|beacon|blank|favicon|emoji|smiley|avatar-16)(?:[/?._-]|$)/i;
const MIN_MEDIA_DIMENSION_PX = 32;
const MAX_FUTURE_DRIFT_MS = 24 * 3600_000;
const MIN_PLAUSIBLE_EPOCH_MS = Date.UTC(1990, 0, 1);

function parsePositiveInt(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) return raw;
  if (typeof raw === "string" && /^\d{1,5}$/.test(raw.trim())) {
    const n = Number(raw.trim());
    return Number.isInteger(n) && n > 0 ? n : null;
  }
  return null;
}

function isTooSmallOrTrackingImage(url: string, width: number | null, height: number | null): boolean {
  if ((width !== null && width < MIN_MEDIA_DIMENSION_PX) || (height !== null && height < MIN_MEDIA_DIMENSION_PX)) {
    return true;
  }
  return TRACKING_IMAGE_RE.test(url);
}

export interface ExtractedWebImage {
  url: string;
  width?: number | null;
  height?: number | null;
  altText?: string | null;
}

function candidateImage(
  rawUrl: unknown,
  baseUrl: string,
  widthRaw?: unknown,
  heightRaw?: unknown,
  altRaw?: unknown,
): ExtractedWebImage | null {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  const validated = httpsUrl(rawUrl, baseUrl)?.href;
  if (!validated || validated.length>1500) return null;
  const width = parsePositiveInt(widthRaw);
  const height = parsePositiveInt(heightRaw);
  if (isTooSmallOrTrackingImage(validated, width, height)) return null;
  const altText = typeof altRaw === "string" && altRaw.trim() ? clean(altRaw).slice(0, 240) || null : null;
  return {
    url: validated,
    ...(width !== null ? { width } : {}),
    ...(height !== null ? { height } : {}),
    ...(altText ? { altText } : {}),
  };
}

function extractFirstHtmlImage(html: string | undefined, baseUrl: string): ExtractedWebImage | null {
  if (!html || !/<img\b/i.test(html)) return null;
  const $ = load(html);
  for (const el of $("img").toArray()) {
    const img = $(el);
    const responsive=(img.attr("data-srcset")??img.attr("srcset")??"").split(",").reverse()
      .map(part=>part.trim().split(/\s+/)[0]);
    for(const src of [img.attr("data-src"),img.attr("data-original"),...responsive,img.attr("src")]){
      const found = candidateImage(src, baseUrl, img.attr("width"), img.attr("height"), img.attr("alt"));
      if (found) return found;
    }
  }
  return null;
}

function extractFeedImage(
  entry: {
    mediaContent?: MediaAttrs[];
    mediaThumbnail?: MediaAttrs[];
    mediaGroup?: MediaGroup;
    enclosure?: { url?: string; type?: string };
    contentEncoded?: string;
    content?: string;
    summary?: string;
  },
  baseUrl: string,
): ExtractedWebImage | undefined {
  // Priority 1: media:content (explicit image type/medium or image URL)
  const mediaContents = [...(entry.mediaContent ?? []), ...(entry.mediaGroup?.["media:content"] ?? [])];
  for (const item of mediaContents) {
    const attrs = item?.$;
    if (!attrs?.url) continue;
    const isImage =
      attrs.medium === "image" ||
      (typeof attrs.type === "string" && attrs.type.toLowerCase().startsWith("image/")) ||
      IMAGE_EXT_RE.test(attrs.url);
    if (!isImage) continue;
    const found = candidateImage(attrs.url, baseUrl, attrs.width, attrs.height);
    if (found) return found;
  }
  // Priority 2: media:thumbnail (top-level or media:group)
  const thumbnails = [...(entry.mediaThumbnail ?? []), ...(entry.mediaGroup?.["media:thumbnail"] ?? [])];
  for (const item of thumbnails) {
    const attrs = item?.$;
    const found = candidateImage(attrs?.url, baseUrl, attrs?.width, attrs?.height);
    if (found) return found;
  }
  // Priority 3: enclosure (image/*)
  if (entry.enclosure?.url) {
    const encType = entry.enclosure.type?.toLowerCase() ?? "";
    if (encType.startsWith("image/") || (!encType && IMAGE_EXT_RE.test(entry.enclosure.url))) {
      const found = candidateImage(entry.enclosure.url, baseUrl);
      if (found) return found;
    }
  }
  // Priority 4: first valid HTTPS <img> in content:encoded / content / summary
  const htmlFound =
    extractFirstHtmlImage(entry.contentEncoded, baseUrl) ??
    extractFirstHtmlImage(entry.content, baseUrl) ??
    extractFirstHtmlImage(entry.summary, baseUrl);
  return htmlFound ?? undefined;
}

function parseFeedPublishedAt(
  entry: { isoDate?: string; pubDate?: string; dcDate?: string; published?: string; updated?: string },
  nowMs: number,
): string | undefined {
  for (const raw of [entry.isoDate, entry.pubDate, entry.dcDate, entry.published, entry.updated]) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const ts = Date.parse(raw.trim());
    if (!Number.isFinite(ts)) continue;
    if (ts < MIN_PLAUSIBLE_EPOCH_MS || ts > nowMs + MAX_FUTURE_DRIFT_MS) continue;
    return new Date(ts).toISOString();
  }
  return undefined;
}

function normalizeBilibiliPic(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const trimmed = raw.trim().replace(/^http:\/\/((?:[a-z0-9-]+\.)*(?:hdslb|bilibili)\.com\/)/i, "https://$1");
  return httpsUrl(trimmed)?.href;
}

function article(input: {
  provider: "feed" | "newsnow";
  sourceId: string;
  fetchedAt: string;
  url: URL;
  title: string;
  text: string | null;
  textCompleteness?: 'summary' | 'full';
  publishedAt: string | null;
  feedUrl: string | null;
  board?: string;
  rank?: number;
  metrics?: Record<string, number>;
  author?: string;
  thumbnail?: string;
  image?: ExtractedWebImage;
  externalId?: string;
  relatedUrl?: string;
}): CollectedContent {
  const externalId = input.externalId ?? input.url.href;
  const snapshot = Math.floor(Date.parse(input.fetchedAt) / 3600000);
  const language = detectLanguage(input.title, input.text);
  const textCompleteness = !input.text ? 'title_only' : input.textCompleteness ?? 'summary';
  const channel = detectWebChannel(input.url, input.board);
  const metrics: Record<string, number> = {
    ...(input.rank === undefined ? {} : { "web.rank": input.rank }),
    ...input.metrics,
  };
  const primaryImage: ExtractedWebImage | undefined = input.image ?? (input.thumbnail ? { url: input.thumbnail } : undefined);
  const imageDetails = primaryImage && (primaryImage.width != null || primaryImage.height != null || primaryImage.altText)
    ? [primaryImage.width ?? null, primaryImage.height ?? null, primaryImage.altText ?? null] : [];
  const evidence = input.rank !== undefined || Object.keys(metrics).length > 0
    ? JSON.stringify([externalId, snapshot, metrics, input.title, input.text, input.publishedAt, input.author, channel, textCompleteness, ...(primaryImage ? [primaryImage.url, ...imageDetails] : [])])
    : JSON.stringify([
        externalId, input.title, input.text, input.publishedAt, input.author, channel, textCompleteness,
        ...(primaryImage ? [primaryImage.url, ...imageDetails] : []),
        ...(input.relatedUrl ? [input.relatedUrl] : []),
      ]);
  return {
    id: stableUuidFromString(`web:content:article:${externalId}`),
    platform: "web",
    kind: "article",
    externalId,
    url: input.url.href,
    title: input.title,
    text: input.text,
    publishedAt: input.publishedAt,
    fetchedAt: input.fetchedAt,
    author: input.author ? { externalId: null, handle: null, displayName: input.author, url: null } : null,
    language,
    availability: "available",
    references: [],
    media: [
      ...(primaryImage
        ? [{
            type: "image" as const,
            url: primaryImage.url,
            previewUrl: null,
            altText: primaryImage.altText ?? null,
            durationSeconds: null,
            ...(primaryImage.width != null ? { width: primaryImage.width } : {}),
            ...(primaryImage.height != null ? { height: primaryImage.height } : {}),
          }]
        : []),
      ...(input.relatedUrl ? [{ type: "link" as const, url: input.relatedUrl, previewUrl: null, altText: null, durationSeconds: null }] : []),
    ],
    platformDetails: {
      platform: "web",
      publisher: input.url.hostname,
      canonicalUrl: input.url.href,
      feedUrl: input.feedUrl,
      channel,
      textCompleteness,
    },
    observation: {
      provider: input.provider,
      sourceId: input.sourceId,
      sourceObservedAt: null,
      fetchedAt: input.fetchedAt,
      timeBasis: "provider_snapshot",
      maturity: "unknown",
      metrics,
      evidenceKey: createHash("sha256").update(evidence).digest("hex"),
    },
  };
}

function feedText(raw:string){
  return clean(raw).replace(/\\([~*_#[\]])/g,"$1")
    .replace(/\s*(?:read more|continue reading|阅读全文|查看全文)\s*[»→.…]*$/i,"")
    .replace(/\s*The post .{1,300} appeared first on .{1,100}\.?$/i,"").trim();
}

type FeedArticle = Parameters<typeof article>[0];

// Optional enrichment runs only after window filtering and deduplication. Keep the
// original item on a paywall, an unrelated redirect, a timeout or a weak extraction.
async function enrichArticles(items:FeedArticle[],base:string,request:ReadPage,parent?:AbortSignal){
  const host=new URL(base).hostname.replace(/^www\./,"");
  const sites=new Set([host,host.replace(/^feeds?\./,"")]);
  if(host==="deepmind.google")sites.add("blog.google");
  const sameSite=(u:URL)=>u.protocol==="https:" && sites.has(u.hostname.replace(/^www\./,""));
  const queue=items.filter(item=>sameSite(item.url) && item.url.pathname!=="/" &&
    (item.textCompleteness!=="full" || (item.text?.length??0)<400 || !item.image)).slice(0,8);
  const deadline=AbortSignal.timeout(6500);
  const signal=parent?AbortSignal.any([parent,deadline]):deadline;
  async function worker(){
    while(queue.length && !signal.aborted){
      const item=queue.shift()!;
      try{
        const result=await request(item.url,signal,{Accept:"text/html"},3200,{maxBytes:1536*1024,allowRedirect:sameSite});
        if(signal.aborted || result.status!==200 || !/<(?:article|main|html|body)\b/i.test(result.body))continue;
        const pageUrl=result.url??item.url.href;
        if(!sameSite(new URL(pageUrl)) || new URL(pageUrl).pathname==="/")continue;
        const $=load(result.body);
        $("nav,aside,header,footer,form,script,style,noscript,iframe,button,[hidden],.share,.social-share,.newsletter,.related,.comments,.advertisement,.ad,.promo").remove();
        const articles=$("article");
        if(articles.length>1 && !articles.first().find("h1").length)continue;
        const scope=articles.length?articles.first():$("main").first();
        // Some publishers split the article into sibling blocks around figures or ads.
        const selector='[itemprop="articleBody"],.entry-content,.post-content,.post__content,.article-body,.article-content,.article-container__content';
        const root=scope.length?scope.find(selector):$(selector);
        const content=root.length?root:scope;
        const paragraphs=new Set(content.find("p,pre,li").toArray().filter(el=>!$(el).find("p,li,pre").length)
          .map(el=>feedText($(el).text())).filter(t=>t && t!==item.title && !/^(?:subscribe (?:now|to)|sign up for|advertisement$|点击关注|扫码关注)/i.test(t)));
        const text=[...paragraphs].join("\n\n");
        if(paragraphs.size>=2 && text.length>=Math.max(180,(item.text?.length??0)+80) &&
          !/subscribe to (?:continue|read)|sign in to (?:continue|read)|订阅后阅读|登录后查看/i.test(text)){
          item.text=text.slice(0,100000).replace(/[\uD800-\uDBFF]$/,"");
          item.textCompleteness=text.length>100000?"summary":"full";
        }
        item.image??=candidateImage($('meta[property="og:image"],meta[name="twitter:image"]').first().attr("content"),pageUrl)
          ??extractFirstHtmlImage(content.html()??undefined,pageUrl)??undefined;
      }catch{
        parent?.throwIfAborted();
      }
    }
  }
  await Promise.all([worker(),worker(),worker()]);
  parent?.throwIfAborted();
}

type ListConfig = NonNullable<Extract<SourceTarget, { type: "feed" }>["list"]>;
type Entry = { guid?: string; link?: string; title?: string; summary?: string; textCompleteness?: 'summary'|'full'; publishedAt?: string; author?: string; thumbnail?: string; image?: ExtractedWebImage };

function jsonDocument(body: string): unknown {
  try { return JSON.parse(body); }
  catch { throw new ContentProviderError("Expected a JSON document", false); }
}

function jsonField(value: unknown, path?: string): unknown {
  if (!path) return undefined;
  if (path === "$") return value;
  for (const key of path.split(".")) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

function jsonText(value: unknown, path?: string) {
  const field = jsonField(value, path);
  return typeof field === "string" ? field : undefined;
}

function listEntries(body: string, config: ListConfig, base: string, preview?: boolean) {
  if (config.format === "json_list") {
    const rows = jsonField(jsonDocument(body), config.items);
    if (!Array.isArray(rows)) throw new ContentProviderError("JSON items path must select an array", false);
    return { entries: rows.slice(0, 200).map((row): Entry => ({
      link: jsonText(row, config.link), title: jsonText(row, config.title), summary: jsonText(row, config.summary),
      publishedAt: jsonText(row, config.publishedAt), author: jsonText(row, config.author),
    })), discoveredFeeds: undefined };
  }

  const page = load(body);
  const rows = page(config.items).slice(0, 200);
  if (!rows.length) throw new ContentProviderError("Item selector matched no elements", false);
  const entries = rows.toArray().map((row): Entry => {
    const item = page(row);
    const field = (selector?: string) => !selector ? page([]) : item.is(selector) ? item : item.find(selector).first();
    const date = field(config.publishedAt);
    return {
      link: field(config.link).attr("href"), title: field(config.title).text(), summary: field(config.summary).text(),
      publishedAt: date.attr("datetime") ?? date.text(), author: field(config.author).text(),
    };
  });
  const discoveredFeeds = preview ? [...new Set(page('link[rel="alternate"][type="application/rss+xml"],link[rel="alternate"][type="application/atom+xml"]')
    .slice(0, 10).toArray().flatMap((node) => {
      const href = page(node).attr("href");
      const url = href && httpsUrl(href, base);
      return url ? [url.href] : [];
    }))] : undefined;
  return { entries, discoveredFeeds };
}

const boards = {
  hackernews: hn,
  "bilibili-hot-video": "https://api.bilibili.com/x/web-interface/popular",
  "google-trends-us": "https://trends.google.com/trending/rss?geo=US",
  "v2ex-share": "https://www.v2ex.com/feed/share.json",
  "github-trending": "https://github.com/trending",
  "huggingface-papers": "https://huggingface.co/api/daily_papers?limit=30",
} as const satisfies Record<keyof typeof webBoards, string>;
type Board = keyof typeof boards;

export function webSource(provider: "feed" | "newsnow", env = process.env, readPage: ReadPage = read): ContentProvider {
  const allowedRaw = (env.FEED_ALLOWED_URLS ?? "")
    .split(",")
    .map((raw) => httpsUrl(raw.trim())?.href)
    .filter((v): v is string => Boolean(v));
  const restrictAllowlist = allowedRaw.length > 0;
  const allowed = new Set(allowedRaw);
  const targetTypes: SourceTarget["type"][] = [provider === "feed" ? "feed" : "search"];
  const enabled = env.SOURCE_NETWORK_ENABLED === "true";
  const normalizeTarget: ContentProvider["normalizeTarget"] = (target, kind) => {
    if (kind === "article" && provider === "newsnow" && target.type === "search") {
      const query = target.query.trim().toLowerCase();
      if (Object.hasOwn(boards, query)) return { type: "search", query };
    }
    if (kind === "article" && provider === "feed" && target.type === "feed") {
      const url = httpsUrl(target.url);
      if (url && (!restrictAllowlist || allowed.has(url.href))) return { ...target, url: url.href };
    }
    const feedErr = restrictAllowlist ? "Select an approved HTTPS feed URL" : "Enter a valid public HTTPS feed URL";
    return fail(422, provider === "feed" ? feedErr : `Available boards: ${Object.keys(boards).join(", ")}`);
  };
  return {
    capability: {
      platform: "web",
      provider,
      enabled,
      contentKinds: ["article"],
      targetTypes,
      keywordSearch: "none",
      metrics: provider === "newsnow" ? [
        { key: "web.rank", label: "Board rank", unit: "rank", cumulative: false, signed: false, contentKinds: ["article"], direction: "lower" },
        { key: "web.views", label: "Views", unit: "count", cumulative: true, signed: false, contentKinds: ["article"], direction: "higher" },
        { key: "web.likes", label: "Likes", unit: "count", cumulative: true, signed: false, contentKinds: ["article"], direction: "higher" },
      ] : [],
      observationModel: "snapshot",
      limitations: ["Current snapshot, up to 100 articles"],
    },
    normalizeTarget,
    async collectPage(input): Promise<CollectedPage> {
      if (!enabled) fail(422, "Web collection is disabled");
      const target = normalizeTarget(input.source.target, input.source.contentKind);
      const fetchedAt = new Date().toISOString();
      const base = { exhausted: false, coverage: "partial" as const, warning: null };
      const policyMax = input.source.fetchPolicy?.maxItems;
      const effectiveMax = policyMax !== undefined ? Math.min(input.limit, policyMax) : input.limit;
      const limit = Math.min(100, Math.max(1, effectiveMax));
      const stripTracking = input.source.fetchPolicy?.stripTrackingParams !== false;
      const timeoutMs = input.source.fetchPolicy?.timeoutMs;
      const excludedPatterns = (input.source.fetchPolicy?.excludeTitlePatterns ?? [])
        .map((pattern) => pattern.trim().toLowerCase())
        .filter(Boolean);
      const isExcludedTitle = (title: string | null | undefined) => {
        if (!excludedPatterns.length || !title) return false;
        const lower = title.toLowerCase();
        return excludedPatterns.some((pattern) => lower.includes(pattern));
      };
      const boardPage = (items: CollectedContent[]) => ({
        ...base,
        items: excludedPatterns.length ? items.filter((item) => !isExcludedTitle(item.title)) : items,
        nextCheckpoint: null,
      });
      if (target.type === "feed") {
        const url = new URL(target.url);
        const checkpoint = input.checkpoint;
        const prior: Record<string, JsonValue> = checkpoint && typeof checkpoint === "object" && !Array.isArray(checkpoint) ? checkpoint : {};
        const from = Date.parse(input.from), to = Date.parse(input.to);
        const etag = input.httpEtag ?? (typeof prior.etag === "string" ? prior.etag : undefined);
        const modified = input.httpLastModified ?? (typeof prior.modified === "string" ? prior.modified : undefined);
        const headers: Record<string, string> = {};
        const coveredToOk = prior.coveredTo == null || (typeof prior.coveredTo === "number" && to <= prior.coveredTo);
        const coveredFromOk = (typeof prior.coveredFrom === "number" && from >= prior.coveredFrom) ||
          (prior.truncated === true &&
            (prior.limit === undefined || limit <= Number(prior.limit)) &&
            (prior.from === undefined || from >= Number(prior.from)));
        if (!input.preview && !(input.scheduledDiscovery && prior.truncated) && coveredToOk && coveredFromOk) {
          if (etag) headers["If-None-Match"] = etag;
          if (modified) headers["If-Modified-Since"] = modified;
        }
        const xml = target.list ? undefined : feedXml();
        const response = await readPage(url, input.signal, headers, timeoutMs, xml ? {onText:xml.write} : undefined);
        if (response.status === 304) {
          const nextEtag = response.etag ?? etag ?? null;
          const nextModified = response.modified ?? modified ?? null;
          return {
            ...base,
            items: [],
            notModified: true,
            exhausted: !prior.truncated,
            truncated: prior.truncated === true,
            httpEtag: nextEtag,
            httpLastModified: nextModified,
            nextCheckpoint: { ...prior, checkedAt:fetchedAt, etag: nextEtag, modified: nextModified },
          };
        }
        const baseUrl = response.url ?? url.href;
        let entries: Entry[];
        let discoveredFeeds: string[] | undefined;
        if (target.list) {
          ({ entries, discoveredFeeds } = listEntries(response.body, target.list, baseUrl, input.preview));
        } else {
          const feed = xml!;
          if (response.body) feed.write(response.body);
          feed.end();
          const nowMs = Date.parse(fetchedAt);
          entries = feed.items.map((entry) => {
            const link=entry.link || (/^https?:\/\//i.test(entry.guid??"")?entry.guid:undefined);
            const image = extractFeedImage(entry, (link && canonicalizeUrl(link,baseUrl,false)?.href)||baseUrl);
            const encoded=entry.contentEncoded || entry.content;
            const body=feedText(encoded??"");
            const summary=feedText(entry.summary??"");
            const useBody=body.length>=summary.length;
            return {
              link, guid: entry.guid,
              title: entry.title,
              publishedAt: parseFeedPublishedAt(entry, nowMs),
              author: entry.creator,
              summary: useBody?body:summary,
              textCompleteness: entry.shortened || !useBody ? "summary" : feedTextCompleteness(url.href, encoded),
              image,
              thumbnail: image?.url,
            };
          });
        }
        let coveredTo: number | null = null;
        const selected: FeedArticle[] = [];
        let truncated = xml?.truncated ?? false;
        let invalidLink=0, invalidTitle=0, excluded=0, outside=0, duplicates=0, overflow=0;
        const guids: Record<string,string> = {};
        const committedLinks = new Set<string>(input.scheduledDiscovery && Array.isArray(prior.links)
          ? prior.links.filter((key):key is string=>typeof key==='string') : []);
        const seen = new Set<string>();
        let valid = false;
        const ordered = entries.map((entry) => ({ entry, timestamp: Date.parse(entry.publishedAt ?? "") }));
        const dated=ordered.map(item=>item.timestamp).filter(Number.isFinite);
        const oldest=dated.length ? Math.min(...dated) : null;
        const newest=dated.length ? Math.max(...dated) : null;
        const sortTime = (time: number) => Number.isFinite(time) ? time : -Infinity;
        ordered.sort((a, b) => sortTime(b.timestamp) - sortTime(a.timestamp) ||
          (b.entry.summary?.length??0)-(a.entry.summary?.length??0));
        for (const { entry, timestamp } of ordered) {
          const link = entry.link?.trim() ? canonicalizeUrl(entry.link, baseUrl, stripTracking) : null;
          const title = clean(entry.title ?? "");
          if (!link || link.href.length > 1000) { invalidLink++; continue; }
          if (!title || /^(?:advertisement|sponsored|untitled|access denied|just a moment\.*|广告|无标题)$/i.test(title)) { invalidTitle++; continue; }
          if (seen.has(link.href)) { duplicates++; continue; }
          valid = true;
          if (isExcludedTitle(title)) { excluded++; continue; }
          if (timestamp < from) { outside++; continue; }
          if (timestamp >= to) {
            outside++;
            coveredTo = Math.min(coveredTo ?? timestamp, timestamp);
            continue;
          }
          seen.add(link.href);
          if(committedLinks.has(link.href)){duplicates++;continue;}
          if (selected.length === limit) { truncated = true; overflow++; continue; }
          if (entry.guid) guids[link.href]=entry.guid.slice(0,1000).replace(/[\uD800-\uDBFF]$/, '');
          selected.push({
            provider, sourceId: input.source.id, fetchedAt, url: link, title,
            publishedAt: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null,
            text: (target.list?feedText(entry.summary??""):entry.summary) || null, textCompleteness:entry.textCompleteness, feedUrl: url.href,
            author: clean(entry.author ?? "") || undefined, thumbnail: entry.thumbnail, image: entry.image,
          });
        }
        if(!input.preview && !restrictAllowlist && !target.list)
          await enrichArticles(selected,baseUrl,readPage,input.signal);
        const items=selected.map(article);
        if (target.list && entries.length && !valid)
          throw new ContentProviderError("No list entries have both a title and a valid article link", false);
        const nextEtag = response.etag ?? null;
        const nextModified = response.modified ?? null;
        return {
          ...base,
          items,
          exhausted: !truncated,
          truncated,
          httpEtag: nextEtag,
          httpLastModified: nextModified,
          discoveredFeeds,
          warning: truncated ? "Feed snapshot exceeds page or parser limit" :
            oldest!==null && oldest>from ? "Requested start precedes oldest dated entry in upstream snapshot" : null,
          diagnostics: { rawScanned:xml?.count ?? entries.length, parsedValid:entries.length-invalidLink-invalidTitle,
            inWindowMatched:items.length+overflow, filteredOutOfWindow:outside, duplicatesSkipped:duplicates,
            overflowCount:overflow, timeWindowMode:'post_filter' },
          nextCheckpoint: {
            guids, invalidLink, invalidTitle, excluded, outside, oldest, newest, checkedAt:fetchedAt,
            ...(input.scheduledDiscovery ? {links:[...committedLinks,...items.map(item=>item.externalId)].slice(-1000)} : {}),
            etag: nextEtag,
            modified: nextModified,
            coveredFrom: truncated ? null : from,
            coveredTo,
            truncated,
            limit,
            from,
          },
        };
      }
      const board = (target as Extract<SourceTarget, { type: "search" }>).query as Board;
      const response = await readPage(new URL(boards[board]), input.signal, undefined, timeoutMs);
      if (board === "google-trends-us") {
        const common = { provider, sourceId: input.source.id, fetchedAt, feedUrl: null, board };
        const feed = await parser.parseString(response.body).catch(() => {
          throw new ContentProviderError("Invalid Google Trends RSS", false);
        });
        const items = feed.items.slice(0, limit).flatMap((entry) => {
          const keyword = clean(entry.title ?? "");
          if (!keyword || !entry.isoDate) return [];
          const exploreUrl = new URL("https://trends.google.com/trends/explore");
          exploreUrl.search = new URLSearchParams({
            geo: "US", q: keyword, date: `${entry.isoDate.slice(0, 10)} ${entry.isoDate.slice(0, 10)}`,
          }).toString();
          const traffic = clean(entry.approxTraffic ?? "");
          const fallbackPic = entry.trendPicture ? httpsUrl(entry.trendPicture)?.href : undefined;
          let newsUrl: URL | null = null;
          let picked: TrendNewsItem | undefined;
          for (const candidate of entry.trendNews ?? []) {
            const rawUrl = candidate["ht:news_item_url"]?.[0]?.trim();
            const canonical = rawUrl ? canonicalizeUrl(rawUrl, undefined, stripTracking) : null;
            if (canonical && canonical.href.length <= 1000) {
              newsUrl = canonical;
              picked = candidate;
              break;
            }
          }
          if (newsUrl && picked) {
            const newsTitle = clean(picked["ht:news_item_title"]?.[0] ?? "") || keyword;
            const snippet = clean(picked["ht:news_item_snippet"]?.[0] ?? "");
            const author = clean(picked["ht:news_item_source"]?.[0] ?? "") || undefined;
            const rawPic = picked["ht:news_item_picture"]?.[0]?.trim();
            const parsedPic = rawPic ? httpsUrl(rawPic)?.href : undefined;
            const thumbnail = (parsedPic && parsedPic.length <= 1000 ? parsedPic : undefined) ??
              (fallbackPic && fallbackPic.length <= 1000 ? fallbackPic : undefined);
            const trendTag = `热搜词：${keyword}${traffic ? ` · ${traffic}` : ""}`;
            const text = [snippet, trendTag].filter(Boolean).join(" — ");
            const relatedUrl = exploreUrl.href.length <= 1000 ? exploreUrl.href : undefined;
            const externalId = `google-trends:US:${createHash("sha256").update(JSON.stringify([keyword, entry.isoDate, newsUrl.href])).digest("hex")}`;
            return [article({
              ...common, title: newsTitle, url: newsUrl, externalId, relatedUrl,
              author, thumbnail, text, publishedAt: entry.isoDate,
            })];
          }
          if (exploreUrl.href.length > 1000) return [];
          const externalId = `google-trends:US:${createHash("sha256").update(JSON.stringify([keyword, entry.isoDate])).digest("hex")}`;
          const text = traffic ? `热搜词：${keyword} · ${traffic}` : null;
          return [article({
            ...common, title: keyword, url: exploreUrl, externalId,
            thumbnail: fallbackPic && fallbackPic.length <= 1000 ? fallbackPic : undefined,
            text, publishedAt: entry.isoDate,
          })];
        });
        if (feed.items.length && !items.length) throw new ContentProviderError("No valid Google Trends entries", false);
        return boardPage(items);
      }
      if (board === "github-trending" || board === "huggingface-papers") {
        const baseUrl = response.url ?? boards[board];
        let entries: Entry[];
        if (board === "github-trending") {
          ({ entries } = listEntries(response.body, { format: "web_list", items: "article.Box-row", link: "h2 a", title: "h2 a", summary: "p" }, baseUrl));
          for (const entry of entries) entry.title = entry.title?.replace(/\s*\/\s*/u, "/");
        } else {
          const rows = jsonDocument(response.body);
          if (!Array.isArray(rows)) throw new ContentProviderError("Invalid Daily Papers response", false);
          entries = rows.slice(0, limit).map((row) => {
            const id = jsonText(row, "paper.id");
            return {
              title: jsonText(row, "title"), summary: jsonText(row, "summary"), publishedAt: jsonText(row, "paper.publishedAt"),
              link: id && /^\d{4}\.\d{4,5}(?:v\d+)?$/.test(id) ? `/papers/${id}` : undefined,
              author: jsonText(row, "paper.authors.0.name"),
            };
          });
        }
        const items = entries.slice(0, limit).flatMap((entry, index) => {
          const url = entry.link ? canonicalizeUrl(entry.link, baseUrl, stripTracking) : null;
          const title = clean(entry.title ?? "");
          const timestamp = Date.parse(entry.publishedAt ?? "");
          return url && title ? [article({ provider, sourceId: input.source.id, fetchedAt, url, title,
            text: clean(entry.summary ?? "") || null, publishedAt: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null,
            feedUrl: null, board, rank: index + 1, author: entry.author && clean(entry.author) })] : [];
        });
        if (entries.length && !items.length) throw new ContentProviderError("Board entries no longer match the expected format", false);
        return boardPage(items);
      }
      if (board !== "hackernews") {
        const envelope = JSON.parse(response.body);
        const bilibili = board === "bilibili-hot-video";
        const rows = bilibili ? envelope?.code === 0 && envelope.data?.list : envelope?.items;
        if (!Array.isArray(rows)) throw new ContentProviderError("Invalid board response", false);
        const items = rows.slice(0, limit).flatMap((row, index) => {
          const link = bilibili && typeof row?.bvid === "string" && /^BV\w+$/.test(row.bvid)
            ? `https://www.bilibili.com/video/${row.bvid}` : row?.url;
          const url = typeof link === "string" ? canonicalizeUrl(link, undefined, stripTracking) : null;
          if (!url || typeof row.title !== "string" || !row.title.trim()) return [];
          const time = bilibili && typeof row.pubdate === "number" ? row.pubdate * 1000 : Date.parse(row.date_published ?? "");
          const date = new Date(time);
          const name = bilibili ? row.owner?.name : row.authors?.[0]?.name;
          const metrics: Record<string, number> = {};
          if (bilibili) {
            if (typeof row.stat?.view === "number" && Number.isFinite(row.stat.view)) metrics["web.views"] = row.stat.view;
            if (typeof row.stat?.like === "number" && Number.isFinite(row.stat.like)) metrics["web.likes"] = row.stat.like;
          }
          return [article({
            provider, sourceId: input.source.id, fetchedAt, url, title: clean(row.title),
            text: null, publishedAt: Number.isFinite(date.getTime()) ? date.toISOString() : null,
            feedUrl: null, board, rank: bilibili ? index + 1 : undefined,
            metrics: bilibili ? metrics : undefined,
            author: typeof name === "string" ? clean(name) : undefined,
            thumbnail: bilibili ? normalizeBilibiliPic(row.pic) : undefined,
          })];
        });
        return boardPage(items);
      }
      const page = load(response.body);
      const rows = page("tr.athing").toArray();
      if (!rows.length) throw new ContentProviderError("Hacker News front page has no stories", false);
      const items = rows.slice(0, limit).flatMap((row, index) => {
        const id = page(row).attr("id");
        const title = page(row).find(".titleline a").first().text();
        return id && /^\d+$/.test(id) && title ? [article({
          provider, sourceId: input.source.id, fetchedAt, url: new URL(`/item?id=${id}`, hn),
          title, text: null, publishedAt: null, feedUrl: null, board, rank: index + 1,
        })] : [];
      });
      return boardPage(items);
    },
  };
}
