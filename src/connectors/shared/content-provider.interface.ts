import type { CollectionSource, SourceCapability, SourceTarget } from "../../../packages/contracts/src/collection";
import type { ContentObservation, PublicContent } from "../../../packages/contracts/src/content";
import type { JsonValue, PublicContentKind } from "../../../packages/contracts/src/common";

export type ProviderExecutionFamily = "apify" | "http_paged" | "feed" | "ingest";
export type ProviderCredentialVendor = "apify" | "twitterapis" | "scrapebadger";
export type TimeWindowFilterMode = "native" | "post_filter" | "unsupported";

/**
 * Internal execution/credential metadata declared once by a provider adapter.
 * Never exposed in public SourceCapability DTOs.
 */
export interface ProviderExecutionMeta {
  executionFamily: ProviderExecutionFamily;
  credentialVendor: ProviderCredentialVendor | null;
  capacityGroup: "apify" | null;
  supportsRunReconcile: boolean;
  deferDatasetRead: boolean;
  budgetedSocial: boolean;
  timeWindowFilterMode: TimeWindowFilterMode;
  /** Whether manual collect `limit` caps accepted primary target items across pages. */
  primaryTargetCapped?: boolean;
}

export interface CollectedContent extends Omit<
  PublicContent,
  "firstFetchedAt" | "lastFetchedAt" | "observations" | "textState"
> {
  fetchedAt: string;
  observation: ContentObservation;
}

/**
 * Sanitized upstream payload captured prior to local filtering or target-cap slicing.
 * Must NEVER contain auth headers, API tokens, or unrelated account credentials.
 */
export interface CollectedPageRawCapture {
  kind: "apify_chunk" | "x_page";
  requestKey: string;
  runId?: string | null;
  actorBuild?: string | null;
  executionSpecHash?: string | null;
  rowOffset: number;
  rowCount: number;
  normalizerVersion: string;
  fetchedAt: string;
  payload: JsonValue;
}

/**
 * Separate accounting for raw upstream rows vs parsed/in-window/accepted records.
 */
export interface CollectedPageDiagnostics {
  rawScanned: number;
  parsedValid: number;
  inWindowMatched: number;
  filteredOutOfWindow: number;
  /** Distinct threads first requested / first receiving readable replies in this chunk. */
  commentSample?: { requested: number; covered: number };
  /** Connector-local rejections before its page is returned to the worker. */
  runTarget?: number;
  repeatedRoots?: number;
  duplicatesSkipped?: number;
  overflowCount?: number;
  timeWindowMode: TimeWindowFilterMode;
  activeSliceIndex?: number;
  sliceCount?: number;
  sliceFrom?: string;
  sliceTo?: string;
  sliceWarning?: string;
}

export interface CollectedPage {
  items: CollectedContent[];
  nextCheckpoint: JsonValue | null;
  /** The next page only enriches items already counted against the target limit. */
  continueAfterLimit?: boolean;
  exhausted: boolean;
  coverage: "unknown" | "partial";
  warning: string | null;
  pending?: boolean;
  creditsUsed?: number;
  notModified?: boolean;
  discoveredFeeds?: string[];
  httpEtag?: string | null;
  httpLastModified?: string | null;
  truncated?: boolean;
  /** Persist only with this chunk's content and memberships, never at fetch time. */
  runChunk?: { state: JsonValue; hasMore: boolean; failure?: string };
  /** Controlled raw capture persisted alongside page commit for deterministic remapping. */
  rawCapture?: CollectedPageRawCapture;
  /** Structured per-page coverage & filtering diagnostics. */
  diagnostics?: CollectedPageDiagnostics;
}

export interface CollectContentPageRequest {
  source: CollectionSource;
  from: string;
  to: string;
  limit: number;
  /** Total page budget for this job, used by multi-slice connectors to allocate fairly. */
  maxPages?: number;
  checkpoint: JsonValue | null;
  httpEtag?: string | null;
  httpLastModified?: string | null;
  execution?: {
    state: JsonValue;
    saveState: (state: JsonValue) => Promise<void>;
  };
  signal?: AbortSignal;
  preview?: boolean;
  scheduledDiscovery?: boolean;
  /** Yield after recording a terminal receipt so dataset reads use separate admission. */
  deferDataset?: boolean;
  /** Preserve the input of jobs admitted as single runs, including already-paid runs. */
  singleRun?: boolean;
  /** Operator-approved scheduled community scan, drained until the dataset ends. */
  allThreads?: boolean;
  /** A per-job sort override, including explicit new, pins the Reddit ranking. */
  pinnedSort?: boolean;
  includeComments?: boolean;
  maxCommentPosts?: number;
  maxCommentsPerPost?: number;
  commentSort?: "top";
}

export interface ContentProvider {
  readonly capability: SourceCapability;
  readonly executionMeta?: ProviderExecutionMeta;
  normalizeTarget(target: SourceTarget, kind: PublicContentKind): SourceTarget;
  collectPage(request: CollectContentPageRequest): Promise<CollectedPage>;
  /** Re-normalize a previously archived raw payload without touching upstream or charging resources. */
  remapRawPayload?(input: {
    sourceId: string;
    fetchedAt: string;
    runId?: string | null;
    payload: JsonValue;
  }): CollectedContent[];
  /** A bounded lookup of existing IDs, independent of time/search pagination. */
  refreshIds?(request: {
    source: CollectionSource;
    externalIds: string[];
    signal?: AbortSignal;
  }): Promise<CollectedPage>;
}

export class ContentProviderError extends Error {
  constructor(
    message: string,
    public readonly retryable: boolean,
    public readonly retryAfterSeconds = 30,
    public readonly httpStatus?: number,
    public readonly startOutcome?: {
      /** Only an explicit upstream capacity rejection permits a paid start retry. */
      confirmedPreStartRejection?: boolean;
      /** False only for an explicitly recognized rejection, not for HTTP status alone. */
      outcomeUnknown?: boolean;
    },
  ) {
    super(message);
  }
}

export class FeedFormatError extends ContentProviderError {}
