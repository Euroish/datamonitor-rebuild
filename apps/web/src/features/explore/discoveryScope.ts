import type { ResearchPlanPreviewRequest } from "@/api/contracts";
import { communityName, DAY, withinDay } from "../reading/community";

export const platforms = { reddit: "Reddit", web: "网页", x: "X", bluesky: "Bluesky" };
export const kinds = { post: "帖子", comment: "评论", article: "文章" };

export function discoveryScope(params: URLSearchParams, now: number) {
  const days = [30, 90].includes(Number(params.get("days"))) ? Number(params.get("days")) : 7;
  const at = Number(params.get("at"));
  const end = at > DAY * 180 && at <= now ? at : now;
  const start = end - days * DAY;
  const window = { from: new Date(start).toISOString(), to: new Date(end).toISOString() };
  const previous = { from: new Date(start - days * DAY).toISOString(), to: window.from };
  const input = params.get("q")?.trim() || undefined;
  const named = input?.includes("/") && communityName(input);
  const community = communityName(params.get("community") ?? "") || named || undefined;
  const platform = community ? "reddit" : Object.keys(platforms).find(k => k === params.get("platform"));
  const kind = Object.keys(kinds).find(k => k === params.get("kind"));
  const query = named ? undefined : input;
  const day = params.get("day") ?? "";
  const date = Date.parse(day);
  const selected = /^\d{4}-\d{2}-\d{2}$/.test(day) && date < end && date + DAY > start &&
    new Date(date).toISOString().startsWith(day) ? day : undefined;
  const evidence = selected ? withinDay(window, selected) : window;
  return {
    days, window, previous, selected, evidence,
    filters: { platform, kind, community, query, timeBasis: "published" as const, availableOnly: true },
    report: {
      universe: "authorized", timeBasis: "published", window: evidence,
      communities: community ? [community] : undefined,
      platforms: platform ? [platform] : undefined,
      query: query ? { op: "term", value: query } : undefined,
      filters: { kinds: kind ? [kind] : undefined },
    },
  };
}

export function livePlan(text: string, site: "reddit" | "x", days: number, limit: number, comments: boolean, now: number): ResearchPlanPreviewRequest {
  const raw = text.trim();
  const sub = site === "reddit" && raw.includes("/") ? communityName(raw) : undefined;
  return {
    platform:site, targetType:sub ? "community" : "search", targetValue:sub || raw,
    from:new Date(now - days*DAY).toISOString(), to:new Date(now).toISOString(), limit,
    ...(site === "reddit" ? {
      queryHints: {sort:"new",timeRange:"all"},
      ...(comments ? {includeComments:true,maxCommentPosts:25,maxCommentsPerPost:30} : {}),
    } : {}),
  };
}

// Upstream search can match variants absent from local text. Batch membership is the evidence boundary.
export function liveScope(batchId: string | string[], from: string, to: string, kind: string, day: string, community?: string) {
  const params = new URLSearchParams({kind,at:String(Date.parse(to))});
  const scope = discoveryScope(params,Date.parse(to));
  const date = Date.parse(day);
  scope.selected = /^\d{4}-\d{2}-\d{2}$/.test(day) && date < Date.parse(to) &&
    date + DAY > Date.parse(from) && new Date(date).toISOString().startsWith(day) ? day : undefined;
  scope.window = {from,to};
  scope.evidence = scope.selected ? withinDay(scope.window,scope.selected) : scope.window;
  if (community) return {...scope, community,
    filters:{...scope.filters,community,platform:"reddit",kind:"post",batchIds:undefined},
    report:{...scope.report,window:scope.evidence,communities:[community],platforms:["reddit"],filters:{kinds:["post"]},batchIds:undefined}};
  return {...scope, community:undefined, filters:{...scope.filters,batchIds:batchId},
    report:{...scope.report,window:scope.evidence,batchIds:Array.isArray(batchId) ? batchId : [batchId]}};
}

// Adjacent half-open slices can share one UTC date. Each post belongs to exactly one slice.
export function sumRows<K extends string>(rows: {key:K;count:number}[]) {
  const totals = new Map<K,number>();
  for (const {key,count} of rows) totals.set(key,(totals.get(key) ?? 0)+count);
  return Array.from(totals,([key,count]) => ({key,count}));
}

// Render every UTC date, including gaps and the two clipped boundary days.
export function dailyCounts(window: { from: string; to: string }, timeline: { bucket: string; count: number }[]) {
  const counts = new Map(timeline.map(p => [p.bucket.slice(0, 10), p.count]));
  const rows = [];
  for (let t = Date.parse(window.from.slice(0, 10)); t < Date.parse(window.to); t += DAY) {
    const day = new Date(t).toISOString().slice(0, 10);
    rows.push({ key: day, label: day, value: counts.get(day) ?? 0 });
  }
  return rows;
}

export function parseComparisonGroups(query?: string): { id: string; label: string; aliases: string[] }[] | undefined {
  if (!query) return undefined;
  const parts = query
    .split(/\s+(?:vs\.?|VS\.?|对比|对照)\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  if (parts.length < 2) return undefined;
  return parts.slice(0, 6).map((label, idx) => ({
    id: `g${idx}`,
    label,
    aliases: [label.toLowerCase()],
  }));
}

export function groupResearch<T extends {id:string; researchId?:string|null; researchKeyword?:string|null}>(jobs:T[]) {
  const groups = new Map<string,T[]>();
  for (const job of jobs) {
    const keyword = job.researchId ?? job.researchKeyword?.trim().toLowerCase();
    const key = keyword ? "search:"+keyword : "job:"+job.id;
    const group = groups.get(key);
    if (group) group.push(job);
    else groups.set(key,[job]);
  }
  return [...groups.values()];
}
