import type { ContentPlatform } from "./common";

export type NeedBucket = "switching" | "solution_seeking" | "workflow_friction" | "pricing_friction" | "comparison";
export type ProductSelectionRole = "purchase_intent" | "usage_feedback" | "failure_defect" | "hard_constraint" | "incidental_mention";
export type OpportunityDisposition = "unverified_need" | "has_viable_alternative" | "isolated_defect" | "conflicting_experiences";

export interface SwitchingGraph {
  nodes: Array<{ entity: string; outCount: number; inCount: number; netFlow: number; uniqueAuthors: number }>;
  edges: Array<{ from: string; to: string; count: number; uniqueAuthors: number; reasons: string[]; evidenceRefs: TextReference[] }>;
}

export interface CandidateMatrixCell {
  groupId: string;
  attributeId: string;
  count: number;
  satisfiedCount: number;
  conflictCount: number;
  negatedExclusionCount: number;
  unknownCount: number;
  uniqueAuthors: number;
  status: "satisfied" | "conflict" | "mixed" | "eliminated_hard_constraint" | "unverified";
  supportingRefsPrefix?: string;
  conflictRefsPrefix?: string;
}

export interface XPropagationSummary {
  originalThreads: number;
  stitchedSelfReplies: number;
  quoteCommentaries: number;
  independentReplications: number;
  repostAmplifications: number;
  timelineTracks: Array<{
    id: string;
    track: "originator" | "quote_commentary" | "independent_replication";
    ts: string;
    author: string | null;
    conversationId: string | null;
    quoteTargetId: string | null;
    repostCount: number;
  }>;
}
export interface TextReference {
  contentId: string;
  field: "title" | "body_text";
  projectionSha256: string;
  start: number;
  end: number;
  text: string;
}
export interface ContextProjection {
  contentId: string;
  platform: ContentPlatform;
  authorHandle: string | null;
  community: string | null;
  title: string | null;
  body: string | null;
}
export interface NeedFinding {
  bucket: NeedBucket;
  contentId: string;
  platform: ContentPlatform;
  authorHandle: string | null;
  community: string | null;
  match: TextReference;
  excerpt: TextReference;
  context: { post: ContextProjection | null; parent: ContextProjection | null; contextMissing: boolean };
  duplicateOf: string | null;
}
export interface MonroeTerm {
  term: string;
  foregroundCount: number;
  backgroundCount: number;
  priorCount: number;
  logOdds: number;
  zScore: number;
}
export interface DeepResearchDocument {
  id: string;
  platform: ContentPlatform;
  title: string | null;
  body_text: string | null;
  author_handle: string | null;
  community: string | null;
  kind: string;
  publishedAt: string | null;
  firstSeenAt: string;
  timestamp: string | null;
  url: string | null;
  metrics: { score: number | null; comments: number | null; likes: number | null; bookmarks: number | null; upvoteRatio: number | null };
  accountCreatedAt: string | null;
  context: NeedFinding["context"];
  observations: Array<{ provider: string; metric: string; at: string; value: number }>;
}
export interface DeepWindowStatistics {
  from: string | null;
  to: string | null;
  splitAt: string | null;
  platforms: Array<{ platform: string; window: "before" | "after"; count: number; avgEngagement: number | null }>;
}
export interface DeepDiscoverySummary {
  taskType: "discovery";
  methodVersion: string;
  totalScopedCount: number;
  selectedCount: number;
  uniqueAuthorCount: number;
  freshness: { snapshotAt: string; dataVersion: string };
  sampling: { methodVersion: string; limit: number; truncatedByByteBudget: boolean; isPopulationEstimate: false };
  needs: {
    rawMatchedCount: number;
    deduplicatedMatchedCount: number;
    duplicateCount: number;
    buckets: Array<{ bucket: NeedBucket; contentCount: number; rawContentCount: number; uniqueAuthorCount: number;
      unknownAuthorCount: number; communityCount: number; distinctiveTerms: MonroeTerm[]; examples: NeedFinding[] }>;
  };
  exploration: {
    what: { earliestVisibleAt: string | null; latestVisibleAt: string | null; windows: Array<{ platform: string;
      comparable: boolean; beforeCount: number; afterCount: number; deltaPct: number | null;
      beforeAvgEngagement: number | null; afterAvgEngagement: number | null }> };
    voices: Array<{ platform: ContentPlatform; highResonance: TextReference[]; controversyOrNegative: TextReference[] }>;
    adjacent: { terms: MonroeTerm[]; communities: Array<{ name: string; contentCount: number }>; domains: Array<{
      domain: string; contentCount: number; uniqueAuthorCount: number; unknownAuthorCount: number; communityCount: number;
      evidence: Array<TextReference & { url: string }> }> };
    confidence: { unknownAuthorCount: number; largestAuthorSharePct: number | null; unknownAccountAgeCount: number;
      newAccountContentCount: number; contextMissingCount: number; platforms: Array<{ platform: string; count: number }> };
  };
  radar: Array<{ contentId: string; platform: ContentPlatform; controversy: number | null; bookmarkRatio: number | null;
    growth: Array<{ provider: string; metric: string; from: string; to: string; delta: number; perHour: number; growthPct: number | null }> }>;
  drift: { splitAt: string | null; beforeSampleCount: number; afterSampleCount: number; rising: Array<{
    term: string; beforeCount: number; afterCount: number; deltaPctPoints: number; beforeEvidenceIds: string[]; afterEvidenceIds: string[] }>;
    falling: Array<{ term: string; beforeCount: number; afterCount: number; deltaPctPoints: number; beforeEvidenceIds: string[]; afterEvidenceIds: string[] }> };
  termTrends: { buckets: string[]; missingBucketCount: number; series: Array<{ term: string; totalDocCount: number;
    growthPct: number | null; points: Array<{ bucket: string; count: number }> }> };
  overlap: Array<{ rowKey: string; colKey: string; intersectionCount: number; unionCount: number; jaccardPct: number }>;
  keywords: Array<{ term: string; contentCount: number; sampleSharePct: number | null }>;
  caveats: string[];
}
