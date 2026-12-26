import type { Static } from "@sinclair/typebox";
import type { Collect, SourceTarget } from "../../../packages/contracts/src/collection";
import {
  kaixCollectionBudget,
  kaixTargetMeta,
  providerResourceReservation,
  viewerCollectionDemand,
  xReplyHydrationBudget,
} from "../../../packages/contracts/src/collection-budget";
import type { ContentProvider } from "../../connectors/shared/content-provider.interface";

export function collectionDemand(
  providerName: string,
  provider: ContentProvider | undefined,
  target: SourceTarget,
  options: Static<typeof Collect>,
) {
  const targetType = target.type;
  const targetMeta = kaixTargetMeta(target);
  const input = { ...options, ...targetMeta };
  const pageSize = providerName === "twitterapis" ? Math.min(input.limit, 20)
    : providerName === "scrapebadger" ? Math.min(input.limit, 100)
    : input.limit;
  const kaix = providerName === "kaix" ? kaixCollectionBudget(targetType, input.limit, input) : undefined;
  const xReply = providerName === "twitterapis" && (targetType === "search" || targetType === "account")
    ? xReplyHydrationBudget(input.limit, input)
    : undefined;
  const maxPages = kaix?.requests ?? (Math.ceil(input.limit / pageSize) + (xReply?.replyPages ?? 0));
  const systemResources = kaix && kaix.requests > 1 ? kaix.systemResources : maxPages * (provider
    ? providerResourceReservation({ provider: providerName, targetType, pageSize,
        includeComments: input.includeComments, maxCommentsPerPost: input.maxCommentsPerPost,
        requestResourceUpperBound: provider.capability.requestResourceUpperBound })
    : pageSize);
  const commentSample = kaix?.hydratePosts ? {
    threads: kaix.hydratePosts,
    perThread: input.maxCommentsPerPost ?? 15,
    requests: kaix.requests - kaix.fanoutPages - kaix.sweepPasses,
  } : xReply?.threads ? {
    threads: xReply.threads,
    perThread: Math.min(input.maxCommentsPerPost ?? 10, 40),
    requests: xReply.replyPages,
  } : undefined;
  const viewer = viewerCollectionDemand(providerName, targetType, input.limit, input);
  return { targetMeta, pageSize, maxPages, requests: maxPages, systemResources, commentSample, viewer, personalResources: viewer.resources };
}
