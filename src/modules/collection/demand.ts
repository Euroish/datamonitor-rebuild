import { type CollectionOptions, kaixCollectionBudget, providerResourceReservation, viewerCollectionDemand } from "../../../packages/contracts/src/collection-budget";
import type { ContentProvider } from "../../connectors/shared/content-provider.interface";

export function collectionDemand(
  providerName: string,
  provider: ContentProvider | undefined,
  targetType: string,
  input: CollectionOptions & { limit: number },
) {
  const pageSize = providerName === "twitterapis" ? Math.min(input.limit, 20)
    : providerName === "scrapebadger" || providerName === "bluesky_appview" ? Math.min(input.limit, 100)
    : input.limit;
  const kaix = providerName === "kaix" ? kaixCollectionBudget(targetType, input.limit, input) : undefined;
  const maxPages = kaix?.requests ?? Math.ceil(input.limit / pageSize);
  const systemResources = kaix && kaix.requests > 1 ? kaix.systemResources : maxPages * (provider
    ? providerResourceReservation({ provider: providerName, targetType, pageSize,
        includeComments: input.includeComments, maxCommentsPerPost: input.maxCommentsPerPost,
        requestResourceUpperBound: provider.capability.requestResourceUpperBound })
    : pageSize);
  const commentSample = kaix?.hydratePosts ? {
    threads: kaix.hydratePosts,
    perThread: input.maxCommentsPerPost ?? 15,
    requests: kaix.requests - kaix.fanoutPages - 1,
  } : undefined;
  return { pageSize, maxPages, requests: maxPages, systemResources, commentSample,
    personalResources: viewerCollectionDemand(providerName, targetType, input.limit, input).resources };
}
