/**
 * Public cross-module facade for the content domain.
 * Other modules MUST import shared content primitives through this file only
 * (enforced by `.dependency-cruiser.cjs` `modules-public-api-only`).
 */
export { ensureTextFeatures } from "./text-features";
export { compileAnalyticsScope, type AnalyticsScopeResolver, type AnalyticsScopeAccess } from "./analytics-scope";
export { canonical } from "./batch";
export {
  heuristicV1Enricher,
  scoreObservation,
  upgradeContentEnrichment,
  type ContentEnricher,
  type ContentEnrichmentUpgrade,
  type EnrichedContentFields,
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
export { contentRoutes, contentRoutes as registerContentModule } from "./routes";
export {
  compileContentFilter,
  contentCandidateTables,
  contentSourceTables,
  contentTables,
  legacyPublicContentBoundary,
  matchedAnchors,
  matchingNodes,
  normalizePublicSearchText,
  type ContentScope,
  type ContentScopeResolver,
} from "./search";
export { commitContentBatch, prepareContentBatch } from "./sql";

export { countSourceSamples, isWebArticlePullSource, listScopedContentIds } from "./queries";
export {
  DEFAULT_TRANSLATION_TARGET_LANG,
  ensureTranslationsForItems,
  translateVisibleContentBatch,
  translateVisibleContentById,
  type TranslatableContentInput,
  contentTranslationFragments,
  submitContentTranslations,
  loadVisibleTranslatableItems,
} from "./translations";
export type { BatchMembership, ContentVisibilityResolver, ScopedFilterInput } from "./search";
export { createContentTranslationRuntime, pruneContentTranslations, startContentTranslationWorker, readTranslationTask, type ContentTranslationRuntime, type TranslationReference } from './translation-runtime';
