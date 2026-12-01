import type { PublicContentKind } from "../../../packages/contracts/src/common";
import type { SourceCapability, SourceTarget } from "../../../packages/contracts/src/collection";
import { ContentProviderError } from "../shared/content-provider.interface";

export const redditSnapshotMetrics: SourceCapability["metrics"] = [
  {
    key: "reddit.score", label: "Score", unit: "count", cumulative: false, signed: true,
    contentKinds: ["post", "comment"], direction: "higher",
  },
  {
    key: "reddit.num_comments", label: "Comments", unit: "count", cumulative: true, signed: false,
    contentKinds: ["post"], direction: "higher",
  },
  {
    key: "reddit.upvote_ratio", label: "Upvote ratio", unit: "ratio", cumulative: false, signed: false,
    contentKinds: ["post"], direction: "higher",
  },
];

export function normalizeRedditTarget(target: SourceTarget, kind: PublicContentKind): SourceTarget {
  if (
    !target ||
    !["post", "comment"].includes(kind) ||
    !["community", "account", "post", "search"].includes(target.type)
  )
    throw new ContentProviderError(
      "Unsupported kaix target/content kind",
      false,
    );
  const query = "query" in target ? target.query : undefined;
  if (
    query !== undefined &&
    (typeof query !== "string" ||
      !query.trim() ||
      query.length > 200 ||
      /[\u0000-\u001f\u007f]/.test(query))
  )
    throw new ContentProviderError(
      "Kaix query must contain 1–200 characters without controls",
      false,
    );
  const hints = {
    ...("sort" in target && target.sort ? { sort: target.sort } : {}),
    ...("timeRange" in target && target.timeRange ? { timeRange: target.timeRange } : {}),
    ...("minLikes" in target && target.minLikes !== undefined ? { minLikes: target.minLikes } : {}),
    ...("minComments" in target && target.minComments !== undefined ? { minComments: target.minComments } : {}),
  };
  if (target.type === "search") {
    if (!query || kind !== "post")
      throw new ContentProviderError(
        "Kaix global search collects posts only",
        false,
      );
    return { type: "search", query: query.trim(), ...hints };
  }
  if (target.type === "feed")
    throw new ContentProviderError("Unsupported kaix target", false);
  if (
    (target.type === "community" && kind !== "post") ||
    (target.type === "post" && kind !== "comment")
  )
    throw new ContentProviderError(
      "Kaix community targets collect posts; post targets collect comments",
      false,
    );
  const raw =
    target.type === "community"
      ? target.community
      : target.type === "account"
        ? target.account
        : target.postId;
  if (typeof raw !== "string")
    throw new ContentProviderError("Invalid kaix target identifier", false);
  const name = raw
    .trim()
    .replace(/^[ru]\//i, "")
    .replace(/^t3_/i, "")
    .toLowerCase();
  if (
    !(
      target.type === "post" ? /^[a-z0-9]{2,32}$/ : /^[a-z0-9_-]{2,40}$/
    ).test(name)
  )
    throw new ContentProviderError("Invalid kaix target identifier", false);
  const filter = query ? { query: query.trim() } : {};
  return target.type === "community"
    ? { type: "community", community: name, ...filter, ...hints }
    : target.type === "account"
      ? { type: "account", account: name, ...filter, ...(target.sort ? { sort: target.sort } : {}) }
      : { type: "post", postId: name, ...filter };
}
