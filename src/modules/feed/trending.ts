import { Type, type Static } from "@sinclair/typebox";
import { load } from "cheerio";
import { canonicalizeUrl, httpsUrl, read, type ReadPage } from "../../connectors/web/http";
import { stripHtmlToPlainText } from "../../shared/text/html";
import { stableUuidFromString } from "../../shared/ids/stable-id";
import { SwrCache } from "../../shared/swr-cache";

const optional = Type.Optional(Type.String());
const Item = Type.Object({
  id: Type.String(), rank: Type.Integer(), title: Type.String(), url: Type.String(),
  heat: Type.Number(), heatLabel: Type.String(), summary: optional, tag: optional,
  author: optional, commentCount: Type.Optional(Type.Integer()), thumbnailUrl: optional, publishedAt: optional,
});
const Board = Type.Object({
  id: Type.String(), platform: Type.String(), title: Type.String(), subtitle: Type.String(),
  updatedAt: Type.Union([Type.String(),Type.Null()]),
  status: Type.Union([Type.Literal("ok"),Type.Literal("stale"),Type.Literal("unavailable")]),
  items: Type.Array(Item),
});
export const TrendingResponse = Type.Object({updatedAt:Type.String(), boards:Type.Array(Board)});
type Board = Static<typeof Board>;
type Story = Omit<Static<typeof Item>,"rank"|"id"|"heatLabel">;
const boards = [
  ["hn","Hacker News","首页热议","技术与创业","积分","https://hn.algolia.com/api/v1/search?tags=front_page"],
  ["github","GitHub","Trending","今日开源项目","今日新增 Star","https://github.com/trending"],
  ["bilibili","哔哩哔哩","热门视频","全站热门","播放","https://api.bilibili.com/x/web-interface/popular"],
  ["lobsters","Lobsters","热门讨论","工程与计算机科学","积分","https://lobste.rs/hottest.json"],
  ["dev","DEV","热门文章","过去一天的开发者社区","回应","https://dev.to/api/articles?top=1"],
  ["google-us","Google Trends","实时热搜","美国搜索趋势","搜索量下限","https://trends.google.com/trending/rss?geo=US"],
] as const;

function parse(id:string, body:string):Story[] {
  if(id==="github"){
    const $=load(body);
    return $("article.Box-row").toArray().map(el=>{
      const row=$(el), link=row.find("h2 a");
      return {title:link.text().replace(/\s/g,""), url:link.attr("href")??"", summary:row.find("p").text(),
        tag:row.find('[itemprop="programmingLanguage"]').text(),
        heat:Number(row.find(".float-sm-right").text().replace(/\D/g,"")||NaN)};
    });
  }
  if(id==="google-us"){
    const $=load(body,{xml:true});
    return $("item").toArray().map(el=>{
      const row=$(el), title=row.find("title").first().text();
      return {title,url:"https://trends.google.com/trends/explore?geo=US&q="+encodeURIComponent(title),
        heat:Number(row.find("ht\\:approx_traffic").text().replace(/\D/g,"")||NaN),
        thumbnailUrl:row.find("ht\\:picture").text(), summary:row.find("ht\\:news_item_title").first().text(),
        publishedAt:row.find("pubDate").text()};
    });
  }
  const data=JSON.parse(body);
  const rows=id==="hn"?data?.hits:id==="bilibili"?data?.data?.list:data;
  if(!Array.isArray(rows)) return [];
  return rows.slice(0,60).filter(Boolean).map(r=>{
    switch(id){
      case "hn": return {title:r.title,url:r.url||"https://news.ycombinator.com/item?id="+r.objectID,
        heat:r.points,author:r.author,commentCount:r.num_comments,publishedAt:r.created_at};
      case "bilibili": return {title:r.title,url:/^BV\w+$/.test(r.bvid)?"https://www.bilibili.com/video/"+r.bvid:"",
        heat:r.stat?.view,author:r.owner?.name,commentCount:r.stat?.reply,tag:r.tname,
        thumbnailUrl:typeof r.pic==="string"?r.pic.replace(/^http:/,"https:"):undefined,
        publishedAt:new Date(r.pubdate*1000).toUTCString()};
      case "lobsters": return {title:r.title,url:r.url||r.comments_url,heat:r.score,author:r.submitter_user,
        commentCount:r.comment_count,summary:r.description_plain,tag:r.tags?.[0],publishedAt:r.created_at};
      default: return {title:r.title,url:r.url,heat:r.public_reactions_count,author:r.user?.name,
        commentCount:r.comments_count,summary:r.description,thumbnailUrl:r.cover_image,tag:r.tag_list?.[0],publishedAt:r.published_timestamp};
    }
  });
}

const clean=(value:unknown,max:number)=>typeof value==="string" ?
  stripHtmlToPlainText(value).slice(0,max).replace(/[\uD800-\uDBFF]$/,"") || undefined : undefined;

function itemsFor([id,,,,unit,base]:typeof boards[number],body:string){
  const items:Board["items"]=[], seen=new Set<string>();
  for(const row of parse(id,body)){
    const title=clean(row.title,240);
    const url=typeof row.url==="string" && row.url && canonicalizeUrl(row.url,id==="github"?base:undefined)?.href;
    if(!title || !url || url.length>1500 || !Number.isFinite(row.heat) || seen.has(url) || seen.has(title))continue;
    seen.add(url); seen.add(title);
    const date=Date.parse(row.publishedAt??"");
    items.push({id:stableUuidFromString("web:content:trending:"+id+":"+url),rank:items.length+1,title,url,heat:row.heat,
      heatLabel:row.heat.toLocaleString("zh-CN")+" "+unit,summary:clean(row.summary,360),author:clean(row.author,100),
      tag:clean(row.tag,60),commentCount:Number.isSafeInteger(row.commentCount)?row.commentCount:undefined,
      thumbnailUrl:typeof row.thumbnailUrl==="string" && row.thumbnailUrl.length<=1500?httpsUrl(row.thumbnailUrl)?.href:undefined,
      publishedAt:Number.isFinite(date)?new Date(date).toISOString():undefined});
    if(items.length===20)break;
  }
  return items;
}

type Snapshot = Static<typeof TrendingResponse>;
const freshMs = 180_000;
const maxAgeMs = 3_600_000;

function unavailable([id, platform, title, subtitle]: typeof boards[number]): Board {
  return { id, platform, title, subtitle, updatedAt: null, status: "unavailable", items: [] };
}

export function trendingReader(shutdown: AbortSignal, request: ReadPage = read, now = Date.now) {
  // These six fixed public boards contain no actor- or database-derived data.
  const cache = new SwrCache<Snapshot>({ maxEntries: 1, freshMs, staleMs: maxAgeMs - freshMs, now });
  const empty = (): Snapshot => ({ updatedAt: new Date(now()).toISOString(), boards: boards.map(unavailable) });

  async function refresh(previous?: Snapshot): Promise<Snapshot> {
    if (shutdown.aborted) return empty();
    const results = await Promise.all(boards.map(async (source, index): Promise<Board> => {
      const endpoint = new URL(source[5]);
      try {
        const { body } = await request(endpoint, shutdown, undefined, 5000, {
          maxBytes: 1024 * 1024, allowRedirect: url => url.origin === endpoint.origin,
        });
        const items = itemsFor(source, body);
        if (items.length) return { ...unavailable(source), updatedAt: new Date(now()).toISOString(), status: "ok", items };
      } catch { /* A failed source never invalidates the other boards. */ }
      const old = previous?.boards[index];
      return old?.updatedAt && now() - Date.parse(old.updatedAt) < maxAgeMs
        ? { ...old, status: "stale" } : unavailable(source);
    }));
    return { updatedAt: new Date(now()).toISOString(), boards: results };
  }

  async function snapshot(): Promise<Snapshot> {
    const result = await cache.get("boards", refresh, empty);
    // A failed source can age out before the next refresh of the board set.
    const cutoff = now() - maxAgeMs;
    const expired = (board: Board) => board.updatedAt !== null && Date.parse(board.updatedAt) <= cutoff;
    if (!result.boards.some(expired)) return result;
    return { ...result, boards: result.boards.map((board, i) => expired(board) ? unavailable(boards[i]) : board) };
  }

  function start(enabled: () => boolean) {
    if (shutdown.aborted || !enabled()) return;
    const warm = () => { if (enabled()) void snapshot(); };
    warm();
    const timer = setInterval(warm, 30_000);
    timer.unref();
    shutdown.addEventListener("abort", () => clearInterval(timer), { once: true });
  }
  return { snapshot, start };
}
