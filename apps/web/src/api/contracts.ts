/**
 * Zero-runtime shared backend contract types.
 * Strict rule: ONLY `import type` / `export type` from `@contracts/*`.
 * Never hand-write duplicate DTO interfaces in `apps/web`.
 */
import type { Static } from "@sinclair/typebox";
import type { Actor } from "@contracts/access";
import type { Content } from "@contracts/content";
import type { FeedCardDto, FeedModeValue, FeedStreamResponse } from "@contracts/feed";
import type { IntelMonitorDto } from "@contracts/intelligence";

export type { Actor, FeedCardDto, FeedModeValue, IntelMonitorDto };

export type FeedStreamResponseDto = Static<typeof FeedStreamResponse>;
export type ContentRecordDto = Static<typeof Content>;

/** Exact response payload of GET /v1/auth/session (src/modules/access/routes.ts) */
export interface AuthSessionResponse {
  user: Actor | null;
  publicRead: boolean;
  publicRegistration: boolean;
  turnstileSiteKey?: string;
  mfaActive?: boolean;
}

/** Exact response payload of GET /v1/intelligence/monitors */
export interface MonitorsListResponse {
  monitors: IntelMonitorDto[];
}

/** Exact response payload of GET /v1/content */
export interface ContentListResponse {
  items: ContentRecordDto[];
  nextCursor: string | null;
}

/** Login response: 200 completed OR 202 MFA challenge */
export interface LoginChallengeResponse {
  mfaRequired?: boolean;
  challenge?: string;
  user?: Actor;
}
