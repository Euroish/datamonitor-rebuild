import { kaixCollectionBudget, providerResourceReservation, viewerCollectionDemand } from "../../../packages/contracts/src/collection-budget";
import type { ContentProvider } from "../../connectors/shared/content-provider.interface";

export function collectionDemand(
  providerName: string,
  provider: ContentProvider | undefined,
  targetType: string,
  input: { limit: number; includeComments?: boolean; maxCommentsPerPost?: number },
) {
  const pageSize = providerName === "twitterapis" ? Math.min(input.limit, 20)
    : providerName === "scrapebadger" ? Math.min(input.limit, 100)
    : input.limit;
  const kaix = providerName === "kaix" ? kaixCollectionBudget(targetType, input.limit, input) : undefined;
  const maxPages = providerName === "twitterapis" ? Math.min(500, Math.ceil(input.limit / 20))
    : providerName === "scrapebadger" ? Math.min(500, Math.ceil(input.limit / 100))
    : kaix?.requests ?? 1;
  const systemResources = kaix && kaix.requests > 1 ? kaix.systemResources : maxPages * (provider
    ? providerResourceReservation({ provider: providerName, targetType, pageSize,
        includeComments: input.includeComments, maxCommentsPerPost: input.maxCommentsPerPost,
        requestResourceUpperBound: provider.capability.requestResourceUpperBound })
    : pageSize);
  return { pageSize, maxPages, requests: maxPages, systemResources,
    personalResources: viewerCollectionDemand(providerName, targetType, input.limit, input).resources };
}
