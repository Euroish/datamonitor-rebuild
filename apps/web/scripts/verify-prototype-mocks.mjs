export async function installMocks(page) {
  await page.route("**/api/v1/**", async (route) => {
    const u = new URL(route.request().url());
    const p = u.pathname;
    const json = (body) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

    if (p === "/api/v1/auth/session") {
      return json({
        user: { userId: "u-1", email: "pro@openfield.dev", role: "owner" },
        publicRead: true,
        publicRegistration: true,
      });
    }
    if (p === "/api/v1/feed/stream") {
      return json({ mode: "foryou", items: [], hasMore: false, nextCursor: null });
    }
    if (p === "/api/v1/intelligence/communities") {
      return json({
        window: { from: "2026-12-01T00:00:00Z", to: "2026-12-20T00:00:00Z", timeBasis: "published" },
        items: [
          {
            subreddit: "books",
            collectionState: "collecting",
            summary: {
              postCount: 184,
              commentCount: 942,
              previousPostCount: 120,
              deltaPct: 53.3,
              uniqueAuthors: 112,
              topDriver: { postId: "p-1", title: "Best sci-fi novels of 2026 megathread", scoreSharePct: 48 },
              topTerms: ["sci-fi", "translation", "audiobook"],
              latestPostPublishedAt: "2026-12-19T12:00:00Z",
              latestCommentPublishedAt: "2026-12-19T14:00:00Z",
              representativePost: { id: "p-1", title: "Best sci-fi novels of 2026 megathread" },
              trend: [
                { day: "2026-12-17", postCount: 18 },
                { day: "2026-12-18", postCount: 27 },
                { day: "2026-12-19", postCount: 34 },
              ],
            },
          },
        ],
        nextCursor: null,
      });
    }
    if (p.startsWith("/api/v1/intelligence/communities/")) {
      if (u.searchParams.has("evidenceKind")) {
        return json({
          version: "v1",
          total: 1,
          nextOffset: null,
          items: [
            {
              id: "p-1",
              title: "Best sci-fi novels",
              text: "Discussion body",
              handle: "reader1",
              publishedAt: "2026-12-19T10:00:00Z",
              metricScore: 420,
              metricComments: 88,
              metricsUpdatedAt: "2026-12-19T12:00:00Z",
            },
          ],
        });
      }
      return json({
        subreddit: "books",
        version: "v1",
        collectionState: "collecting",
        window: {
          from: "2026-12-17T00:00:00Z",
          to: "2026-12-20T00:00:00Z",
          previousFrom: "2026-12-14T00:00:00Z",
          timeBasis: "published",
        },
        activity: {
          threadCount: 12,
          otherReplies: 40,
          ungrouped: 5,
          top: [{ postId: "p-1", title: "Best sci-fi novels", replies: 55, replyId: "r-1", excerpt: "Top reply" }],
        },
        supply: {
          posts: { observedDays: 3, latestPublishedAt: "2026-12-19T12:00:00Z", latestFirstSeenAt: "2026-12-19T12:00:00Z", lateCount: 0 },
          comments: { observedDays: 3, latestPublishedAt: "2026-12-19T13:00:00Z", latestFirstSeenAt: "2026-12-19T13:00:00Z", lateCount: 0 },
        },
        summary: {
          postCount: 79, commentCount: 100, uniqueAuthors: 54, replyAuthors: 61, postsWithReplies: 12,
          totalComments: 210, reportedPosts: 79, subscribers: 2400000, latestAt: "2026-12-19T13:00:00Z",
          fallbackCount: 0, previousPosts: 60, previousComments: 80, medianScore: 46, p90Score: 220,
        },
        trend: [
          { day: "2026-12-17", postCount: 18, commentCount: 30, sumComments: 60 },
          { day: "2026-12-18", postCount: 27, commentCount: 35, sumComments: 70 },
        ],
        buckets: [
          {
            day: "2026-12-18", postCount: 27, commentCount: 35, coverage: "partial", lateCount: 0,
            postLateCount: 0, commentLateCount: 0, sumComments: 70, sumScore: 1600, scoredPosts: 27,
            reportedPosts: 27, topScore: { id: "p-1", title: "Best sci-fi novels", score: 1200 },
            medianScore: 48, p90Score: 240, excludedTop1Score: 400,
          },
        ],
        flairs: [{ flair: "Recommendation", count: 14, days: { "2026-12-18": 14 } }],
        postingHeatmap: [{ dow: 4, hour: 15, count: 12, avgEngagement: 85 }],
        topAuthors: [{ handle: "reader1", postCount: 4 }],
        commentHighlights: [],
        topPosts: [],
      });
    }
    if (p === "/api/v1/content/facets") {
      return json({
        count: 64,
        timeline: [{ bucket: "2026-12-18T00:00:00Z", count: 28 }, { bucket: "2026-12-19T00:00:00Z", count: 36 }],
        distributions: {
          platforms: [{ platform: "reddit", count: 44 }, { platform: "x", count: 20 }],
          kinds: [{ kind: "post", count: 40 }, { kind: "comment", count: 24 }],
        },
      });
    }
    if (p === "/api/v1/analytics/runs" && route.request().method() === "POST") {
      return json({
        runId: "run-1", status: "succeeded", createdAt: "2026-12-19T12:00:00Z", expiresAt: "2026-12-26T12:00:00Z",
        errorMessage: null, modules: [{ moduleId: "topics", status: "succeeded", resultId: "res-topics", methodVersion: "1" }],
      });
    }
    if (p === "/api/v1/analytics/runs" && route.request().method() === "GET") return json({ items: [] });
    if (p === "/api/v1/analytics/runs/run-1") {
      return json({
        runId: "run-1", status: "succeeded", createdAt: "2026-12-19T12:00:00Z", expiresAt: "2026-12-26T12:00:00Z",
        errorMessage: null, modules: [{ moduleId: "topics", status: "succeeded", resultId: "res-topics", methodVersion: "1" }],
      });
    }
    if (p.includes("/results/")) {
      return json({
        execution: { coverage: "all" }, window: { from: "2026-12-01T00:00:00Z", to: "2026-12-20T00:00:00Z" },
        snapshotAt: "2026-12-19T12:00:00Z", inputSnapshotId: "snap-1", freshness: { state: "fresh" },
        scopeCoverage: { totalScopedCount: 64, storedPosts: 40, storedComments: 24, storedArticles: 0, otherStoredCount: 0, supplement: null },
        resolvedScope: { universe: "authorized", timeBasis: "published" },
        modules: [{
          moduleId: "topics", methodVersion: "1", coverage: { selectedCount: 64, eligibleTextCount: 64 },
          evidenceRefs: [{ runId: "run-1", resultId: "res-topics", moduleId: "topics", nodeId: "topic:0" }],
          data: {
            fitPopulation: 64, assignedPopulation: 58, unassignedCount: 6, timeSeries: [],
            topics: [{ topicIndex: 0, label: "lid leak", cleanTitle: "壶盖防漏密封圈老化", docCount: 32, sharePct: 50, topTerms: [{ term: "leak" }], momentum: { status: "rising", sparkline: [4, 9, 19] } }],
          },
        }],
      });
    }
    if (p === "/api/v1/intelligence/monitors") {
      return json({
        monitors: [{
          id: "mon-1", kind: "community_bundle", name: "r/books 核心跟踪",
          config: { platforms: ["reddit"], subreddits: ["books"] }, scheduleIntervalHours: 8, dailyItemBudget: null,
          enabled: true, revision: 1, sourceCount: 1, targetCount: 1, lastSuccessAt: "2026-12-19T10:00:00Z",
          lastReadAt: "2026-12-18T00:00:00Z", unreadDelta: { insertedPosts: 14, revisedItems: 6, deltaPct: 28.5, sparkline: [8, 12, 19, 24] },
          createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-19T10:00:00Z",
        }],
      });
    }
    if (p.endsWith("/sync")) {
      return json({
        monitorId: "mon-1", cursor: "c1", dataVersion: "v1", enabled: true, activeJobs: { queued: 0, running: 0, retrying: 0 },
        lastScheduledSuccessAt: "2026-12-19T10:00:00Z", lastNewContentAt: "2026-12-19T10:00:00Z", lastRevisionAt: null,
        nextDueAt: "2026-12-19T18:00:00Z", latestScheduled: { jobId: "j1", status: "succeeded", finishedAt: "2026-12-19T10:00:00Z", inserted: 14, revised: 6, error: null },
        blockers: [], analysis: { state: "ready", updatedAt: "2026-12-19T10:05:00Z", revision: "r1" },
      });
    }
    if (p.endsWith("/estimate")) return json({ sources: [] });
    if (p.endsWith("/overview")) {
      return json({
        window: { from: "2026-12-13T00:00:00Z", to: "2026-12-20T00:00:00Z" },
        timeline: [{ bucketAt: "2026-12-19T00:00:00Z", platform: "reddit", postCount: 24, previousPostCount: 14, commentCount: 55, sumScore: 710, sumLikes: 0, sumComments: 120, scoreSampleSize: 24, likesSampleSize: 0, commentsSampleSize: 24 }],
        shareOfVoice: [{ role: "target", label: "Sci-Fi", mentions: 28, engagement: 840, volumeShare: 0.62, weightedShare: 0.71 }],
        shareOfVoiceMethod: "stored_text_match", shareOfVoiceNote: "按存储文本匹配",
        intentDistribution: [{ intent: "recommendation", count: 22 }],
        geoCitedDomains: [{ domain: "goodreads.com", count: 11, totalEngagement: 320 }],
        geoCitedDomainsMethod: "per_bucket_top_10_then_merge", cooccurringTerms: [],
        cooccurringTermsMethod: { selection: "content_id", sampleSize: 42, sampleLimit: 200, truncated: false },
        topAuthors: [], communities: [{ subreddit: "books", subscribers: 2400000, postCount: 42, uniqueAuthors: 35, avgScore: 29, avgComments: 5, avgDiscussionRatio: 0.8, p90Engagement: 95, totalScore: 1230, totalComments: 210, latestPostAt: "2026-12-19T10:00:00Z" }],
        coverage: { model: "stored_sample", sampleSize: 42, previousSampleSize: 26, previousWindowCoverage: "complete", metricSamples: { score: 42, comments: 42, views: 0, likes: 0, engagement: 42 }, activeSources: 1, totalSources: 1, failedSources: 0, lastSuccessAt: "2026-12-19T10:00:00Z" },
      });
    }
    if (p === "/api/v1/quotas/summary") {
      return json({ bypassPlanLimits: true, effectivePolicy: { maxLookbackDays: 365, maxBatchLimit: 25000, maxCommentsPerPost: 500, dailyResources: null, dailyRequests: null }, resetsAtUtc: "2026-12-20T00:00:00Z", myUsage: { resourcesReserved: 420, requestsReserved: 12 } });
    }
    if (p === "/api/v1/sources") {
      return json({ sources: [{ id: "11111111-1111-4111-8111-111111111111", label: "r/books", platform: "reddit", primaryProvider: "kaix", deliveryMode: "pull", state: "active", sourceGroup: "community", tags: [], target: { type: "community", community: "books" }, fetchPolicy: { maxItems: 500 }, schedule: { enabled: true, intervalHours: 8 }, lastSuccessAt: "2026-12-19T10:00:00Z", automaticCollectionBlocked: false }] });
    }
    if (p === "/api/v1/sources/coverage") {
      return json({ from: "2026-12-15T00:00:00Z", to: "2026-12-20T00:00:00Z", daily: [{ sourceId: "11111111-1111-4111-8111-111111111111", day: "2026-12-19", posts: 34, comments: 35, articles: 0 }], progress: [], scheduled: [] });
    }
    if (p === "/api/v1/source-jobs/recent") return json({ jobs: [] });
    if (p === "/api/v1/me/rss-subscriptions") return json({ items: [], quota: { used: 0, limit: 50 } });
    return json({ items: [], nextCursor: null });
  });
}
