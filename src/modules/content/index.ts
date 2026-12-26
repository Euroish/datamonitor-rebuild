/**
 * Public cross-module facade for the content domain.
 * Other modules MUST import shared content primitives through this file only
 * (enforced by `.dependency-cruiser.cjs` `modules-public-api-only`).
 */
export { ensureTextFeatures } from "./text-features";
export { compileAnalyticsScope, type AnalyticsScopeAccess } from "./analytics-scope";
export { canonical } from "./batch";
export {
  heuristicV1Enricher,
  scoreObservation,
  upgradeContentEnrichment,
} from "./enrich";
export { summarizeScopedContent } from "./facets";
export { contentRevisionSql, readContentRevision } from "./read-revision";
export {
  countDiscoveriesBySourceSince,
  sourceDiscoveryDays,
  findHydratableRedditPosts,
  findCommunityHydrationCandidates,
  findRefreshablePostsForSource,
  hasSourceDiscoveries,
  isContentVisibleToActor,
  loadAnnotatedContentByIds,
} from "./queries";
export { contentRoutes as registerContentModule } from "./routes";
export {
  compileContentFilter,
  contentCandidateTables,
  contentSourceTables,
  contentTables,
  legacyPublicContentBoundary,
  normalizePublicSearchText,
} from "./search";
export { commitContentBatch, prepareContentBatch } from "./sql";

export { countSourceSamples, listScopedContentIds } from "./queries";
export {
  DEFAULT_TRANSLATION_TARGET_LANG,
  ensureTranslationsForItems,
  type TranslatableContentInput,
  contentTranslationFragments,
  submitContentTranslations,
  loadVisibleTranslatableItems,
} from "./translations";
export type { BatchMembership, ContentVisibilityResolver } from "./search";
export { createContentTranslationRuntime, pruneContentTranslations, startContentTranslationWorker, readTranslationTask, type ContentTranslationRuntime } from './translation-runtime';
