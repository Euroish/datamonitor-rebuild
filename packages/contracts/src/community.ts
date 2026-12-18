export type Range = { from: string; to: string };
export type CommunityClock = "published" | "published_at_or_first_seen";
export type Activity = {
  threadCount: number;
  otherReplies: number;
  ungrouped: number;
  top: { postId: string; title: string | null; replies: number; replyId: string; excerpt: string | null }[];
};
export type CommunityPage = {
  version: string;
  total: number;
  nextOffset: number | null;
  items: { id: string; title: string | null; text: string | null; handle: string | null; publishedAt: string | null;
    metricScore: number | null; metricComments: number | null; metricsUpdatedAt: string | null }[];
};
export type CommunitySupply = {
  observedDays: number;
  latestPublishedAt: string | null;
  latestFirstSeenAt: string | null;
  lateCount: number;
};
export type Point = {
  day: string;
  postCount: number;
  commentCount: number;
  coverage: "partial" | "unobserved";
  lateCount: number;
  postLateCount?: number;
  commentLateCount?: number;
  activity?: Activity | null;
  sumComments: number | null;
};
export type Stored = {
  subreddit: string;
  window: Range & { previousFrom: string; timeBasis: CommunityClock };
  version: string;
  activity: Activity;
  supply: { posts: CommunitySupply; comments: CommunitySupply };
  collectionState: "historical" | "collecting" | "paused" | "blocked" | "manual_only" | "offline" | "excluded" | "provider_disabled";
  summary: {
    postCount: number;
    commentCount: number;
    uniqueAuthors: number;
    replyAuthors: number;
    postsWithReplies: number;
    totalComments: number | null;
    reportedPosts: number;
    subscribers: number | null;
    latestAt: string | null;
    fallbackCount: number;
    previousPosts: number;
    previousComments: number;
  };
  trend: Pick<Point, "day" | "postCount" | "commentCount" | "sumComments">[];
  buckets: (Point & Required<Pick<Point, "postLateCount" | "commentLateCount">> & {
    sumScore: number | null;
    scoredPosts: number;
    reportedPosts: number;
    topScore: { id: string; title: string | null; score: number } | null;
  })[];
  flairs: { flair: string; count: number; days: Record<string, number> }[];
  postingHeatmap: {
    dow: number;
    hour: number;
    count: number;
    avgEngagement: number;
  }[];
  topAuthors: { handle: string; postCount: number }[];
  commentHighlights: {
    id: string;
    postId: string;
    title: string | null;
    score: number;
    sampleCount: number;
    excerpt: string;
  }[];
  discussion?: {
    sampled: number;
    topics: { term: string; count: number; examples: { id: string; title: string }[] }[];
  };
  topPosts: {
    id: string;
    title: string | null;
    metricScore: number | null;
    metricComments: number | null;
    eventAt: string;
    metricsUpdatedAt: string | null;
  }[];
};
export type Published = {
  subreddit: string;
  public: true;
  window: Range & { timeBasis: CommunityClock };
  fallbackCount: number;
  nextOffset: number | null;
  version: string;
  buckets: { day: string; count: number }[];
  evidence: {
    id: string;
    title: string | null;
    url: string | null;
    excerpt: string | null;
    eventAt: string;
  }[];
};
export type Report = Stored | Published;

export type CommunityDirectorySummary = {
  postCount: number;
  commentCount: number;
  latestPostPublishedAt: string | null;
  latestCommentPublishedAt: string | null;
  representativePost: { id: string; title: string | null } | null;
  // Sparse UTC publication buckets: omitted days are unobserved.
  trend: { day: string; postCount: number }[];
};
export type CommunityDirectory = {
  window: Range & { timeBasis: CommunityClock };
  items: {
    subreddit: string;
    collectionState: Stored['collectionState'];
    summary: CommunityDirectorySummary;
  }[];
  nextCursor: string | null;
};
