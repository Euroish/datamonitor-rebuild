import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import type { ContentPlatform } from "../../packages/contracts/src/common";
import type { FeedCandidateRow, PlatformEngagementBaseline } from "../../src/modules/feed/queries";
import { computeUnifiedHeat, mixFeedStream } from "../../src/modules/feed/index";

import { editorialPrefix, rankCandidates } from "../../src/modules/feed/ranking";
import { analysisExcerpt } from "../../src/shared/text/analysis";

test("precomputed topic excerpt preserves the emoji boundary from the failed snapshot", () => {
  const body="You've got it right. It's all about the overall diet, not about a single food. Not sure why so many people are obsessed with fighting about a particular food. 😂";
  assert.match(JSON.stringify(body.slice(0,160)), /\\ud83d/i);
  assert.equal(analysisExcerpt(body,160),body.slice(0,-2));
});

test("editorial prefix caps publishers, domains, gaming and media before fixed pagination",()=>{
  const rows=Array.from({length:64},(_,i)=>({row:candidate(i,{sourceGroup:"d"+(i%8),publisher:"p"+(i%16),gaming:i%5===0,readerPolicy:i%7===0?"media":"primary"})}));
  const {picks,reasons}=editorialPrefix(rows);
  const first=picks.slice(0,20).map(p=>p.row);
  assert.deepEqual(reasons,[]);
  assert.equal(new Set(first.slice(0,10).map(r=>r.publisher)).size,10);
  assert.ok(new Set(first.map(r=>r.sourceGroup)).size>=6);
  assert.ok(first.every(r=>first.filter(s=>s.sourceGroup===r.sourceGroup).length<=4 && first.filter(s=>s.publisher===r.publisher).length<=2));
  assert.ok(first.filter(r=>r.gaming).length<=2 && first.filter(r=>r.readerPolicy==='media').length<=2);
  assert.equal(new Set(picks.map(p=>p.row.id)).size,64);
  assert.ok(editorialPrefix(rows.map(({row})=>({row:{...row,sourceGroup:"one"}}))).reasons.includes("domain_supply"));
});

const nowMs = Date.parse("2026-11-22T12:00:00.000Z");

function candidate(i: number, overrides: Partial<FeedCandidateRow> = {}): FeedCandidateRow {
  return {
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    platformId: randomUUID(),
    platform: "reddit",
    kind: "post",
    externalId: `t3_${i}`,
    title: `High signal discussion ${i}`,
    cleanExcerpt: `Concise summary ${i}`,
    url: `https://reddit.com/r/test/comments/${i}`,
    language: "en",
    publishedAt: new Date(nowMs - (i % 8) * 3_600_000).toISOString(),
    firstFetchedAt: new Date(nowMs - 3_600_000).toISOString(),
    sourceId: `10000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    sourceLabel: `Source ${i}`,
    sourceTier: "T1",
    sourceGroup: "dev-infra",
    sourceLane: "discussion",
    communityName: `sub_${i}`,
    flair: null,
    cardLayout: "discussion_thread",
    intentTag: "discussion",
    hashtags: [],
    hasMedia: false,
    primaryMediaUrl: null,
    externalDomain: null,
    media: [],
    author: { handle: `user_${i}`, displayName: null, avatarUrl: null, verified: false, followersCount: 1000 },
    metricScore: 100 + i,
    metricComments: 30,
    metricViews: null,
    metricLikes: null,
    metricReposts: null,
    upvoteRatio: 0.92,
    engagementScore: 10,
    discussionRatio: 0.3,
    velocityScore: 1.2,
    corroborationCount: 1,
    ...overrides,
  };
}

const baselines = new Map<ContentPlatform, PlatformEngagementBaseline>([
  ["reddit", { platform: "reddit", p50: 4, p75: 7, p90: 10, max: 14 }],
  ["x", { platform: "x", p50: 5, p75: 8, p90: 12, max: 16 }],
  ["web", { platform: "web", p50: 1, p75: 2, p90: 4, max: 6 }],
]);

test("mixFeedStream prevents filter-bubble lock-in and enforces window diversity across 4 pools", () => {
  const aiItems = Array.from({ length: 12 }, (_, i) =>
    candidate(i + 1, { sourceGroup: "ai-firsthand", sourceId: "22222222-2222-4222-8222-222222222222", communityName: "localllama", author: { handle: "same_ai_kol", displayName: null, avatarUrl: null, verified: true, followersCount: 50000 } }),
  );
  const diverseHot = Array.from({ length: 10 }, (_, i) =>
    candidate(100 + i, {
      platform: i % 2 === 0 ? "x" : "reddit",
      sourceGroup: i % 2 === 0 ? "dev-infra" : "social-trends",
      engagementScore: 12.5,
      velocityScore: 3.5,
    }),
  );
  const all = [...aiItems, ...diverseHot];

  const { picks, channelMix } = mixFeedStream(
    all,
    baselines,
    {
      authenticated: true,
      exploreRatio: 0.2,
      followedTopics: ["ai-firsthand"],
      affinities: [
        { dimType: "topic", dimKey: "ai-firsthand", weight: 2.0, exposureCount: 50 },
        { dimType: "author", dimKey: "same_ai_kol", weight: 2.0, exposureCount: 50 },
      ],
    },
    { mode: "foryou", limit: 15, seed: "swipe-1", nowMs },
  );

  assert.equal(picks.length, 15);
  assert.ok((channelMix.explore ?? 0) >= 1, "Explore pool must remain represented despite high AI affinity");
  assert.ok((channelMix.hot ?? 0) >= 1, "Global hot pool must break echo chamber");

  // Author same_ai_kol should never appear consecutively or dominate a 10-card window when other candidates exist.
  const firstTenAuthors = picks.slice(0, 10).filter((p) => p.row.author?.handle === "same_ai_kol");
  assert.ok(firstTenAuthors.length <= 2, `Expected anti-author repetition cap, got ${firstTenAuthors.length}`);

  const anon = mixFeedStream(
    all,
    baselines,
    { authenticated: false, exploreRatio: 0.2, followedTopics: [], affinities: [] },
    { mode: "foryou", limit: 12, seed: "anon-1", nowMs },
  );
  assert.equal(anon.picks.length, 12);
  assert.equal(anon.channelMix.affinity ?? 0, 0);
  assert.ok((anon.channelMix.hot ?? 0) >= 5);
});

test("Web duplicates retain the stronger article before hot pagination",()=>{
  const row=candidate(1,{platform:"web",title:"Independent reporting from Europe",url:"https://news.example/article"});
  const full={...row,id:randomUUID(),completeness:"full",url:row.url+"?utm_campaign=test"};
  const ranked=rankCandidates([{...row,completeness:"summary"},full,{...row,title:"Access denied"}],baselines,nowMs);
  assert.deepEqual(ranked.map(x=>x.row.id),[full.id]);
});

test("a single-platform feed can diversify sources beyond a dominant candidate prefix", () => {
  const items = Array.from({ length: 60 }, (_, i) => candidate(i + 1, {
    platform: "web", kind: "article", sourceLane: "news", communityName: null,
    sourceId: `source-${i < 30 ? 0 : 1 + Math.floor((i - 30) / 10)}`,
    publishedAt: new Date(nowMs - 3_600_000).toISOString(),
    engagementScore: 0, discussionRatio: 0, velocityScore: 0,
  }));
  const profile = { authenticated: false, exploreRatio: 0.2, followedTopics: [], affinities: [] };
  const first = mixFeedStream(items, baselines, profile, { mode: "hot", limit: 12, seed: "single-platform", nowMs }).picks;
  const firstIds = new Set(first.map(({ row }) => row.id));
  const second = mixFeedStream(items.filter(({ id }) => !firstIds.has(id)), baselines, profile,
    { mode: "hot", limit: 12, seed: "single-platform", nowMs }).picks;
  assert.equal(first.length + second.length, 24);
  assert.equal(second.filter(({ row }) => firstIds.has(row.id)).length, 0);
  assert.ok(new Set(first.map(({ row }) => row.sourceId)).size > 1, "available sources should reach the sample");
  const firstSource = first[0].row.sourceId;
  assert.ok(first.filter(({ row }) => row.sourceId === firstSource).length <= 6, "one source should not dominate the first page");
});

test("computeUnifiedHeat normalizes across platforms and rewards velocity & discussion ratio", () => {
  const highDiscReddit = computeUnifiedHeat(candidate(1, { platform: "reddit", engagementScore: 10, discussionRatio: 0.9, velocityScore: 4 }), baselines, nowMs);
  const passiveWeb = computeUnifiedHeat(candidate(2, { platform: "web", engagementScore: 1, discussionRatio: 0, velocityScore: 0, sourceTier: "T2" }), baselines, nowMs);
  assert.ok(highDiscReddit.unifiedHeat > passiveWeb.unifiedHeat + 20);
  assert.equal(highDiscReddit.heatVelocity, "surging");
});
