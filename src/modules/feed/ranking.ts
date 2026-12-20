import type { ContentPlatform } from "../../../packages/contracts/src/common";
import { linkKey } from "./story-groups";
import type { ContentTranslationDto } from "../../../packages/contracts/src/content";
import type { FeedCardDto, FeedModeValue } from "../../../packages/contracts/src/feed";
import type {
  FeedCandidateRow,
  PlatformEngagementBaseline,
  TopCommentPreview,
} from "./queries";

export type PoolChannel = "affinity" | "hot" | "explore" | "rising";

export interface AffinityRecord {
  dimType: "topic" | "source" | "platform" | "author" | "community";
  dimKey: string;
  weight: number;
  exposureCount: number;
}

export interface UserFeedProfile {
  authenticated: boolean;
  exploreRatio: number;
  followedTopics: string[];
  subscribedSourceIds?: string[];
  affinities: AffinityRecord[];
}

export interface ScoredCandidate {
  row: FeedCandidateRow;
  unifiedHeat: number;
  heatVelocity: "surging" | "rising" | "steady";
  qualityScore: number;
  affinityScore: number;
  ucbBonus: number;
  ageHours: number;
}

function hashSeed(seed: string): () => number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822519);
    h = Math.imul(h ^ (h >>> 13), 3266489917);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function hostFromUrl(raw: string): string | null {
  try {
    return new URL(raw).hostname.toLowerCase().replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

export function computeUnifiedHeat(
  row: Pick<
    FeedCandidateRow,
    "platform" | "engagementScore" | "discussionRatio" | "velocityScore" | "sourceTier" | "corroborationCount" | "publishedAt" | "firstFetchedAt"
  >,
  baselines: ReadonlyMap<ContentPlatform, PlatformEngagementBaseline>,
  nowMs = Date.now(),
): { unifiedHeat: number; heatVelocity: "surging" | "rising" | "steady"; qualityScore: number; ageHours: number } {
  const publishedMs = Date.parse(row.publishedAt ?? row.firstFetchedAt);
  const ageHours = Math.max(0.25, (nowMs - (Number.isFinite(publishedMs) ? publishedMs : nowMs)) / 3_600_000);
  const baseline = baselines.get(row.platform);
  const scale = baseline && baseline.p90 > 0.5 ? baseline.p90 * 1.15 : 8;
  const normEng = clamp(row.engagementScore / scale, 0, 1);
  const discussionBonus = clamp(row.discussionRatio * 14, 0, 18);
  const velocityBonus = clamp(Math.log1p(row.velocityScore) * 4.5, 0, 14);
  const tierBonus = row.sourceTier === "T1" ? 8 : row.sourceTier === "T1_5" ? 5 : 2;
  const corrobBonus = clamp((row.corroborationCount - 1) * 4, 0, 10);
  const rawScore = normEng * 58 + discussionBonus + velocityBonus + tierBonus + corrobBonus;
  const decay = 0.5 ** (ageHours / 36);
  const unifiedHeat = Number(clamp(rawScore * (0.45 + 0.55 * decay), 0, 100).toFixed(1));
  const heatVelocity: "surging" | "rising" | "steady" =
    row.velocityScore >= 2.0 ? "surging" : row.velocityScore >= 0.45 ? "rising" : "steady";
  return { unifiedHeat, heatVelocity, qualityScore: rawScore, ageHours };
}

function lookupAffinityAndUcb(row: FeedCandidateRow, profile: UserFeedProfile) {
  const map = new Map<string, AffinityRecord>();
  let totalExp = 0;
  for (const rec of profile.affinities) {
    map.set(`${rec.dimType}:${rec.dimKey}`, rec);
    if (rec.dimType === "topic" || rec.dimType === "community") totalExp += rec.exposureCount;
  }
  const dims: Array<[AffinityRecord["dimType"], string | null]> = [
    ["topic", row.sourceGroup],
    ["source", row.sourceId],
    ["platform", row.platform],
    ["author", row.author?.handle ?? null],
    ["community", row.communityName],
  ];
  let affinity = 0;
  let topicExp = 0;
  for (const [t, k] of dims) {
    if (!k) continue;
    const hit = map.get(`${t}:${k}`);
    if (hit) affinity += hit.weight;
    if ((t === "topic" || t === "community") && hit) topicExp += hit.exposureCount;
  }
  if (row.sourceGroup && profile.followedTopics.includes(row.sourceGroup)) affinity += 0.6;
  if (profile.subscribedSourceIds?.includes(row.sourceId)) affinity += 0.85;
  const affinityScore = clamp(affinity, -1.5, 2.0);
  const ucbBonus = Math.sqrt(Math.log(totalExp + 2) / (topicExp + 1));
  return { affinityScore, ucbBonus, topicExp };
}

function plackettLuceSample<T>(
  items: readonly T[],
  scoreFn: (item: T) => number,
  take: number,
  tau: number,
  rng: () => number,
): T[] {
  const pool = items.slice(0, Math.max(take * 2, take));
  const out: T[] = [];
  while (pool.length && out.length < take) {
    let maxLogit = -Infinity;
    for (const item of pool) maxLogit = Math.max(maxLogit, scoreFn(item) / tau);
    const weights = pool.map((item) => Math.exp(clamp(scoreFn(item) / tau - maxLogit, -20, 0)));
    const sum = weights.reduce((a, b) => a + b, 0) || 1;
    let draw = rng() * sum;
    let pick = pool.length - 1;
    for (let i = 0; i < weights.length; i++) {
      draw -= weights[i];
      if (draw <= 0) {
        pick = i;
        break;
      }
    }
    out.push(pool[pick]);
    pool.splice(pick, 1);
  }
  return out;
}

function canPlaceCard(
  selected: readonly { row: FeedCandidateRow }[],
  row: FeedCandidateRow,
  alternatePlatforms: boolean,
): boolean {
  const author = row.author?.handle ?? null;
  const topic = row.communityName ?? row.sourceGroup ?? row.platform;
  const win10 = selected.slice(-10);
  if (author && win10.some((c) => c.row.author?.handle === author)) return false;
  const win5 = selected.slice(-5);
  if (win5.some((c) => c.row.sourceId === row.sourceId)) return false;
  const win6 = selected.slice(-6);
  let topicCount = 0;
  for (const c of win6) {
    if ((c.row.communityName ?? c.row.sourceGroup ?? c.row.platform) === topic) topicCount++;
  }
  if (topicCount >= 2) return false;
  const win3 = selected.slice(-3);
  if (alternatePlatforms && win3.length === 3 && win3.every((c) => c.row.platform === row.platform)) return false;
  return true;
}

export function diversifyFeedCards<T extends { row: FeedCandidateRow }>(
  ordered: readonly T[],
  limit: number,
): T[] {
  const alternate = new Set(ordered.map(item=>item.row.platform)).size>1;
  const remaining = [...ordered];
  const selected: T[] = [];
  while (remaining.length && selected.length < limit) {
    const idx = remaining.findIndex((item) => canPlaceCard(selected, item.row, alternate));
    // A single-platform or single-topic feed may make the full set of
    // constraints impossible. Still avoid adjacent repeats when possible.
    const otherSource = idx < 0
      ? remaining.findIndex((item) => item.row.sourceId !== selected.at(-1)?.row.sourceId)
      : -1;
    const chosenIdx = idx >= 0 ? idx : Math.max(0, otherSource);
    selected.push(remaining[chosenIdx]);
    remaining.splice(chosenIdx, 1);
  }
  return selected;
}

// Prefix quotas apply only to the unfiltered information round. Preserve the
// score/exposure order among equally eligible candidates.
export function editorialPrefix<T extends {row:FeedCandidateRow}>(ordered:readonly T[]) {
  const rest=[...ordered], prefix:T[]=[], reasons=new Set<string>();
  const domains=new Map<string,number>(), publishers=new Map<string,number>();
  let media=0, games=0;
  const publisher=(r:FeedCandidateRow)=>r.publisher ?? (r.url && hostFromUrl(r.url)) ?? r.sourceId;
  while(rest.length && prefix.length<20){
    let index=-1;
    for(let level=0;level<=2 && index<0;level++){
      let best=-1;
      for(let i=0;i<rest.length;i++){
        const r=rest[i].row, d=domains.get(r.sourceGroup ?? '') ?? 0;
        if(level<2 && (publishers.get(publisher(r)) ?? 0)>=(prefix.length<10?1:2))continue;
        if(level<1 && (d>=4 || (r.gaming && games>=2) || (r.readerPolicy==='media' && media>=2)))continue;
        const priority=domains.size-Number(domains.has(''))<6 && !!r.sourceGroup && d===0 ? 1 : 0;
        if(priority>best){index=i;best=priority;if(priority===1)break;}
      }
      if(index>=0 && level>0)reasons.add(level===1?'domain_supply':'publisher_supply');
    }
    const item=rest.splice(index,1)[0], r=item.row;
    prefix.push(item);
    const domain = r.sourceGroup ?? '';
    domains.set(domain,(domains.get(domain) ?? 0)+1);
    publishers.set(publisher(r),(publishers.get(publisher(r)) ?? 0)+1);
    media+=Number(r.readerPolicy==='media');games+=Number(!!r.gaming);
  }
  return {picks:[...prefix,...rest], reasons:[...reasons]};
}

const typeWeight:Record<string,number>={deep_essay:30,indie_blog:28,curated_digest:27,visual_story:23,community_thread:22,news_brief:14};

function reasonLabel(channel: PoolChannel, row: FeedCandidateRow): string {
  const community = row.communityName ? `r/${row.communityName}` : row.sourceGroup ?? row.sourceLabel;
  if(row.platform==='web') return [row.sourceLabel,row.sourceGroup,row.completeness==='full'?'含全文':null,
    row.corroborationCount>1?`${row.corroborationCount} 个来源收录`:null].filter(Boolean).join(' · ');
  const comments = row.metricComments ?? 0;
  if (channel === "hot") return comments >= 10 ? `高热讨论 · ${community} (${comments} 条讨论)` : `${row.sourceLabel} · ${community}`;
  if (row.metricScore !== null) return `${community} · 得分 ${row.metricScore}`;
  if (channel === "explore") return `探索 · ${row.sourceLabel}`;
  return `${row.sourceLabel} · ${community}`;
}

function allocatePoolQuotas(mode: FeedModeValue, profile: UserFeedProfile, limit: number): Array<[PoolChannel, number]> {
  if (mode === "hot") return [["hot", limit]];
  if (mode === "explore") return [["explore", Math.ceil(limit * 0.75)], ["rising", Math.floor(limit * 0.25)]];
  if (mode === "following") return [["affinity", limit]];
  if (!profile.authenticated) {
    const hot = Math.round(limit * 0.55);
    const rising = Math.round(limit * 0.25);
    return [["hot", hot], ["rising", rising], ["explore", Math.max(0, limit - hot - rising)]];
  }
  const exploreShare = clamp(profile.exploreRatio, 0.05, 0.5);
  const affinityShare = clamp(0.65 - exploreShare, 0.15, 0.6);
  const aff = Math.round(limit * affinityShare);
  const exp = Math.round(limit * exploreShare);
  const rising = Math.max(1, Math.round(limit * 0.1));
  const hot = Math.max(0, limit - aff - exp - rising);
  return [["affinity", aff], ["hot", hot], ["explore", exp], ["rising", rising]];
}

export function rankCandidates(candidates:readonly FeedCandidateRow[],baselines:ReadonlyMap<ContentPlatform,PlatformEngagementBaseline>,nowMs:number) {
  const seen=new Set<string>();
  return candidates.map(row=>{
    const heat=computeUnifiedHeat(row,baselines,nowMs);
    if(row.platform==="web"){
      const weight=typeWeight[row.readerType ?? "news_brief"] ?? 8;
      const bonus=weight/Math.log2(2+Math.max(0,(row.dailyFrequency ?? 1)-1))+
        (row.completeness==="full"?6:row.completeness==="title_only"?-6:0)+
        (row.primaryMediaUrl?1:0)-
        (/sponsored|advertorial|nightly|release candidate|广告|推广/i.test(row.title ?? "")?18:0);
      heat.qualityScore+=bonus;
      heat.unifiedHeat=Number(clamp(heat.unifiedHeat+bonus,0,100).toFixed(1));
    }
    return {row,...heat};
  }).sort((a,b)=>b.unifiedHeat-a.unifiedHeat || a.row.id.localeCompare(b.row.id)).filter(({row})=>{
    if(row.platform!=="web")return true;
    const title=row.title?.normalize("NFKC").trim().replace(/\s+/g," ").toLowerCase();
    if(!title || /^(?:untitled|just a moment\.*|access denied|advertisement|广告|无标题)$/.test(title))return false;
    const url=row.url && linkKey(row.url);
    const key=title.length>=16?"title:"+title:null;
    if((url && seen.has(url)) || (key && seen.has(key)))return false;
    if(url)seen.add(url);
    if(key)seen.add(key);
    return true;
  });
}

export function mixFeedStream(
  candidates: readonly FeedCandidateRow[],
  baselines: ReadonlyMap<ContentPlatform, PlatformEngagementBaseline>,
  profile: UserFeedProfile,
  options: { mode: FeedModeValue; limit: number; seed?: string; nowMs?: number },
): {
  picks: Array<ScoredCandidate & { channel: PoolChannel }>;
  channelMix: Record<string, number>;
} {
  const rng = options.seed ? hashSeed(options.seed) : Math.random;
  const nowMs = options.nowMs ?? Date.now();
  const scored: ScoredCandidate[] = rankCandidates(candidates,baselines,nowMs).map(({row,...heat}) => {
    const aff = lookupAffinityAndUcb(row, profile);
    return { row, ...heat, affinityScore: aff.affinityScore, ucbBonus: aff.ucbBonus };
  });

  const sortedQuality = [...scored].sort((a, b) => b.qualityScore - a.qualityScore);
  const p75Threshold = sortedQuality[Math.floor(sortedQuality.length * 0.35)]?.qualityScore ?? 0;
  const exploreCandidates = scored
    .filter((c) => c.qualityScore >= p75Threshold)
    .sort((a, b) => (b.ucbBonus * 25 + b.unifiedHeat) - (a.ucbBonus * 25 + a.unifiedHeat));
  const hotCandidates = [...scored].sort((a, b) => b.unifiedHeat - a.unifiedHeat);
  const risingCandidates = [...scored]
    .filter((c) => c.ageHours <= 12)
    .sort((a, b) => (b.row.velocityScore * 15 + b.unifiedHeat) - (a.row.velocityScore * 15 + a.unifiedHeat));
  const affCandidates = [...scored].sort(
    (a, b) => (b.unifiedHeat * 0.65 + b.affinityScore * 18) - (a.unifiedHeat * 0.65 + a.affinityScore * 18),
  );

  const pools: Record<PoolChannel, { list: ScoredCandidate[]; score: (c: ScoredCandidate) => number }> = {
    affinity: { list: affCandidates, score: (c) => c.unifiedHeat * 0.65 + c.affinityScore * 18 },
    hot: { list: hotCandidates, score: (c) => c.unifiedHeat },
    explore: { list: exploreCandidates, score: (c) => c.ucbBonus * 25 + c.unifiedHeat },
    rising: { list: risingCandidates.length ? risingCandidates : hotCandidates, score: (c) => c.row.velocityScore * 15 + c.unifiedHeat },
  };

  const pickedIds = new Set<string>();
  const combined: Array<ScoredCandidate & { channel: PoolChannel }> = [];
  const quotas = allocatePoolQuotas(options.mode, profile, options.limit);
  for (const [channel, quota] of quotas) {
    if (quota <= 0) continue;
    const pool = pools[channel];
    const avail = pool.list.filter((c) => !pickedIds.has(c.row.id));
    const sampleCandidates = diversifyFeedCards(avail, Math.min(avail.length, quota * 2));
    const sampled = plackettLuceSample(sampleCandidates, pool.score, quota, 12, rng);
    for (const item of sampled) {
      pickedIds.add(item.row.id);
      combined.push({ ...item, channel });
    }
  }
  for (const fallback of hotCandidates) {
    if (combined.length >= options.limit) break;
    if (!pickedIds.has(fallback.row.id)) {
      pickedIds.add(fallback.row.id);
      combined.push({ ...fallback, channel: "hot" });
    }
  }
  const diversified = diversifyFeedCards(combined, options.limit);
  const channelMix: Record<string, number> = {};
  for (const item of diversified) channelMix[item.channel] = (channelMix[item.channel] ?? 0) + 1;
  return { picks: diversified, channelMix };
}

export function formatFeedCard(
  scored: Pick<ScoredCandidate, "row" | "unifiedHeat" | "heatVelocity"> & { channel: PoolChannel },
  comments: readonly TopCommentPreview[],
  viewerState: { bookmarked: boolean; useful: boolean },
  translation?: ContentTranslationDto | null,
): FeedCardDto {
  const { row } = scored;
  return {
    id: row.id,
    platform: row.platform,
    channelScope: row.platform === 'web' ? 'info' : 'social',
    readerPolicy: row.readerPolicy, readingMinutes:row.readingMinutes, publisher:row.publisher, sourceType:row.readerType,
    cardLayout: row.cardLayout,
    headline: row.title ?? row.cleanExcerpt?.slice(0, 110) ?? `${row.sourceLabel} Discussion`,
    tldr: row.platform==="web" ? row.cleanExcerpt?.replace(/\\([~*_#[\]])/g,"$1") ?? null : row.cleanExcerpt,
    url: row.url,
    media: row.media.map((m) => ({ ...m, domain: hostFromUrl(m.url) })),
    discussion: {
      score: row.metricScore,
      comments: row.metricComments,
      views: row.metricViews,
      likes: row.metricLikes,
      reposts: row.metricReposts,
      upvoteRatio: row.upvoteRatio,
      unifiedHeat: scored.unifiedHeat,
      heatVelocity: scored.heatVelocity,
    },
    author: row.author,
    source: {
      id: row.sourceId,
      label: row.sourceLabel,
      community: row.communityName,
      flair: row.flair,
      lane: row.sourceLane,
    },
    topCommentsPreview: [...comments],
    tags: row.hashtags,
    intentTag: row.intentTag,
    publishedAt: row.publishedAt,
    fetchedAt: row.firstFetchedAt,
    reason: { channel: scored.channel, label: reasonLabel(scored.channel, row) },
    viewerState,
    ...(translation !== undefined ? { translation } : {}),
  };
}
