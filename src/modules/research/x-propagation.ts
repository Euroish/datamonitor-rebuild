import type { XPropagationSummary } from "../../../packages/contracts/src/research-findings";
import type { AnalyticsDocument } from "./analytics-text";

export type PropagationRole =
  | "originator"
  | "self_thread"
  | "quote_commentary"
  | "independent_replication"
  | "repost_amplification";

export interface LogicalAnalyticsUnit {
  /** Primary anchor document (root tweet for stitched self-threads). */
  anchor: AnalyticsDocument;
  /** Ordered member documents (root + chronological self-replies), each preserving raw projection offsets. */
  members: AnalyticsDocument[];
  /** Combined text for document-level topic/sentiment modeling (quoter-only for quotes). */
  combinedText: string;
  role: Exclude<PropagationRole, "self_thread"> | "repost_amplification";
  hasMissingParentGap: boolean;
}

function refTarget(doc: AnalyticsDocument, relation: string): string | null {
  const hit = doc.references?.find((r) => r.relation === relation);
  return hit?.externalId ?? null;
}

function conversationIdOf(doc: AnalyticsDocument): string | null {
  const fromDetails = typeof doc.platformDetails?.conversationId === "string" ? doc.platformDetails.conversationId : null;
  if (fromDetails) return fromDetails;
  const rootRef = refTarget(doc, "thread_root");
  if (rootRef) return rootRef;
  if (doc.kind === "post" && doc.externalId && !refTarget(doc, "repost") && !refTarget(doc, "quote") && doc.platformDetails?.isRepost !== true && doc.platformDetails?.isQuote !== true) {
    return doc.externalId;
  }
  return null;
}

export function classifyDocumentPropagationRole(
  doc: AnalyticsDocument,
  convRootAuthorByConvId?: ReadonlyMap<string, string>,
): PropagationRole {
  if (doc.platform !== "x") return "originator";
  const details = doc.platformDetails ?? {};
  const isRepost =
    details.isRepost === true ||
    Boolean(refTarget(doc, "repost")) ||
    /^RT\s+@[a-z0-9_]{1,32}:/i.test((doc.body ?? "").trim());
  if (isRepost) return "repost_amplification";

  const isQuote = details.isQuote === true || Boolean(refTarget(doc, "quote"));
  const isReply = details.isReply === true || Boolean(refTarget(doc, "reply_to"));
  const convId = conversationIdOf(doc);
  const normAuthor = doc.author?.trim().toLowerCase() ?? null;

  if (isReply && convId && normAuthor) {
    const rootAuthor = convRootAuthorByConvId?.get(convId);
    if (rootAuthor && rootAuthor === normAuthor && doc.externalId !== convId) {
      return "self_thread";
    }
  }
  if (isQuote) return "quote_commentary";
  if (isReply) return "independent_replication";
  return "originator";
}

function compareChronological(a: AnalyticsDocument, b: AnalyticsDocument): number {
  const ta = a.publishedAt ?? a.ts ?? a.firstSeenAt;
  const tb = b.publishedAt ?? b.ts ?? b.firstSeenAt;
  if (ta !== tb) return ta.localeCompare(tb);
  if (a.externalId && b.externalId && a.externalId.length !== b.externalId.length) {
    return a.externalId.length - b.externalId.length;
  }
  return (a.externalId ?? a.id).localeCompare(b.externalId ?? b.id);
}

/**
 * Separates X original threads, stitched author self-replies, quote commentaries,
 * independent replications/rebuttals, and pure repost amplifications without mutating
 * underlying document projections so UTF-16 TextReferences stay exact.
 */
export function analyzeXPropagation(
  documents: readonly AnalyticsDocument[],
  mode: "all" | "original_and_quotes" | "independent_only" = "original_and_quotes",
): {
  summary: XPropagationSummary | undefined;
  units: LogicalAnalyticsUnit[];
  roleByDocId: Map<string, PropagationRole>;
  missingStepGaps: Array<{ conversationId: string; childId: string; missingReplyToExternalId: string }>;
} {
  const xDocs = documents.filter((d) => d.platform === "x");
  const roleByDocId = new Map<string, PropagationRole>();
  if (xDocs.length === 0) {
    return {
      summary: undefined,
      units: documents.map((d) => ({
        anchor: d,
        members: [d],
        combinedText: d.body ?? "",
        role: "originator",
        hasMissingParentGap: false,
      })),
      roleByDocId,
      missingStepGaps: [],
    };
  }

  // Identify root author per conversationId (explicit root externalId === convId, or earliest non-repost author in conv)
  const convGroups = new Map<string, AnalyticsDocument[]>();
  const externalIdSet = new Set<string>();
  for (const d of xDocs) {
    if (d.externalId) externalIdSet.add(d.externalId);
    const cid = conversationIdOf(d);
    if (cid) {
      const list = convGroups.get(cid) ?? [];
      list.push(d);
      convGroups.set(cid, list);
    }
  }

  const convRootAuthor = new Map<string, string>();
  const convAnchorDoc = new Map<string, AnalyticsDocument>();
  for (const [cid, members] of convGroups.entries()) {
    const sorted = [...members].sort(compareChronological);
    const explicitRoot = sorted.find((m) => m.externalId === cid && m.platformDetails?.isRepost !== true);
    const chosen =
      explicitRoot ??
      sorted.find(
        (m) =>
          m.platformDetails?.isRepost !== true &&
          !refTarget(m, "repost") &&
          !/^RT\s+@[a-z0-9_]{1,32}:/i.test((m.body ?? "").trim()),
      );
    if (chosen) {
      convAnchorDoc.set(cid, chosen);
      if (chosen.author) convRootAuthor.set(cid, chosen.author.trim().toLowerCase());
    }
  }

  const repostObservedByTarget = new Map<string, number>();
  for (const d of xDocs) {
    const role = classifyDocumentPropagationRole(d, convRootAuthor);
    roleByDocId.set(d.id, role);
    if (role === "repost_amplification") {
      const targetExt = refTarget(d, "repost") ?? conversationIdOf(d);
      if (targetExt) {
        repostObservedByTarget.set(targetExt, (repostObservedByTarget.get(targetExt) ?? 0) + 1);
      }
    }
  }

  // Group self_thread continuations onto their conversation anchor
  const selfRepliesByAnchorId = new Map<string, AnalyticsDocument[]>();
  const attachedSelfReplyIds = new Set<string>();
  const missingStepGaps: Array<{ conversationId: string; childId: string; missingReplyToExternalId: string }> = [];

  for (const d of xDocs) {
    if (roleByDocId.get(d.id) !== "self_thread") continue;
    const cid = conversationIdOf(d);
    const anchor = cid ? convAnchorDoc.get(cid) : undefined;
    if (!anchor || anchor.id === d.id) continue;
    const replyTo = refTarget(d, "reply_to");
    if (replyTo && !externalIdSet.has(replyTo)) {
      missingStepGaps.push({ conversationId: cid!, childId: d.id, missingReplyToExternalId: replyTo });
    }
    const list = selfRepliesByAnchorId.get(anchor.id) ?? [];
    list.push(d);
    selfRepliesByAnchorId.set(anchor.id, list);
    attachedSelfReplyIds.add(d.id);
  }

  // Among standalone non-repost, non-quote X roots, earliest chronological root is originator;
  // later independent threads with hands-on/rebuttal/benchmark/comparison signals or distinct authors are independent_replication
  const standaloneRoots = xDocs
    .filter((d) => roleByDocId.get(d.id) === "originator" && !attachedSelfReplyIds.has(d.id))
    .sort(compareChronological);
  const earliestRootId = standaloneRoots[0]?.id;
  for (const d of standaloneRoots) {
    if (
      d.id !== earliestRootId &&
      standaloneRoots.length > 1 &&
      /\b(?:tested|benchmark|reproduc|rebuttal|disagree|tried|verified|measured|wrong|counter|actually|experiment)\b|实测|复现|反驳|验证|测试|对比|试了|纠错/iu.test(
        `${d.title ?? ""} ${d.body ?? ""}`,
      )
    ) {
      roleByDocId.set(d.id, "independent_replication");
    }
  }

  let originalThreads = 0;
  let stitchedSelfReplies = 0;
  let quoteCommentaries = 0;
  let independentReplications = 0;
  let repostAmplifications = 0;
  const timelineTracks: XPropagationSummary["timelineTracks"] = [];
  const units: LogicalAnalyticsUnit[] = [];

  for (const d of documents) {
    if (d.platform !== "x") {
      units.push({
        anchor: d,
        members: [d],
        combinedText: d.body ?? "",
        role: "originator",
        hasMissingParentGap: false,
      });
      continue;
    }

    const role = roleByDocId.get(d.id) ?? "originator";
    if (role === "repost_amplification") {
      repostAmplifications += 1;
      if (mode === "all") {
        units.push({
          anchor: d,
          members: [d],
          combinedText: d.body ?? "",
          role: "repost_amplification",
          hasMissingParentGap: false,
        });
      }
      continue;
    }

    if (attachedSelfReplyIds.has(d.id)) {
      stitchedSelfReplies += 1;
      if (mode === "all") {
        units.push({
          anchor: d,
          members: [d],
          combinedText: d.body ?? "",
          role: "originator",
          hasMissingParentGap: false,
        });
      }
      continue;
    }

    const selfReplies = (selfRepliesByAnchorId.get(d.id) ?? []).sort(compareChronological);
    const members = mode === "all" ? [d] : [d, ...selfReplies];
    const hasGap = selfReplies.some((sr) => missingStepGaps.some((g) => g.childId === sr.id));
    const convId = conversationIdOf(d);
    const quoteTargetId = refTarget(d, "quote");
    const observedReposts =
      (d.externalId ? (repostObservedByTarget.get(d.externalId) ?? 0) : 0) +
      (convId && d.externalId === convId ? 0 : convId ? (repostObservedByTarget.get(convId) ?? 0) : 0);
    const repostCount = Math.max(d.reposts ?? 0, observedReposts);

    if (role === "quote_commentary") {
      quoteCommentaries += 1;
      if (mode !== "independent_only") {
        units.push({
          anchor: d,
          members,
          // Score ONLY the quoter's own commentary, never nested quotedContext
          combinedText: members.map((m) => m.body ?? "").filter(Boolean).join("\n"),
          role: "quote_commentary",
          hasMissingParentGap: hasGap,
        });
      }
      timelineTracks.push({
        id: d.id,
        track: "quote_commentary",
        ts: d.publishedAt ?? d.ts ?? d.firstSeenAt,
        author: d.author,
        conversationId: convId,
        quoteTargetId,
        repostCount,
      });
    } else if (role === "independent_replication") {
      independentReplications += 1;
      units.push({
        anchor: d,
        members,
        combinedText: members.map((m) => m.body ?? "").filter(Boolean).join("\n"),
        role: "independent_replication",
        hasMissingParentGap: hasGap,
      });
      timelineTracks.push({
        id: d.id,
        track: "independent_replication",
        ts: d.publishedAt ?? d.ts ?? d.firstSeenAt,
        author: d.author,
        conversationId: convId,
        quoteTargetId: null,
        repostCount,
      });
    } else {
      originalThreads += 1;
      units.push({
        anchor: d,
        members,
        combinedText: members.map((m) => m.body ?? "").filter(Boolean).join("\n"),
        role: "originator",
        hasMissingParentGap: hasGap,
      });
      timelineTracks.push({
        id: d.id,
        track: "originator",
        ts: d.publishedAt ?? d.ts ?? d.firstSeenAt,
        author: d.author,
        conversationId: convId,
        quoteTargetId: null,
        repostCount,
      });
    }
  }

  timelineTracks.sort((a, b) => a.ts.localeCompare(b.ts) || a.id.localeCompare(b.id));

  return {
    summary: {
      originalThreads,
      stitchedSelfReplies,
      quoteCommentaries,
      independentReplications,
      repostAmplifications,
      timelineTracks: timelineTracks.slice(0, 200),
    },
    units,
    roleByDocId,
    missingStepGaps,
  };
}
