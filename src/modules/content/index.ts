/**
 * Public cross-module facade for the content domain.
 * Other modules MUST import shared content primitives through this file only
 * (enforced by `.dependency-cruiser.cjs` `modules-public-api-only`).
 */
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
export {
  countDiscoveriesBySourceSince,
  findHydratableRedditPosts,
  findCommunityHydrationCandidates,
  findRefreshablePostsForSource,
  hasSourceDiscoveries,
  isContentVisibleToActor,
  listAiFirsthandArticles,
  listAiOfficialFeedUpdates,
  loadAnnotatedContentByIds,
  searchAiOfficialArticlesByTerm,
  type AiFirsthandArticleRow,
} from "./queries";
export { contentRoutes, contentRoutes as registerContentModule } from "./routes";
export {
  compileContentFilter,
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
  loadCachedTranslationsByContentIds,
  translateVisibleContentBatch,
  translateVisibleContentById,
  type TranslatableContentInput,
} from "./translations";
export type { BatchMembership, ContentVisibilityResolver } from "./search";
