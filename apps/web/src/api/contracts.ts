/**
 * Zero-runtime shared backend contract types.
 * Strict rule: ONLY `import type` / `export type` from `@contracts/*`.
 * Never hand-write duplicate DTO interfaces in `apps/web`.
 */
import type { Static } from "@sinclair/typebox";
import type { Actor } from "@contracts/access";
import type { FeedCardDto, FeedModeValue, FeedStreamResponse } from "@contracts/feed";
import type { IntelMonitorDto } from "@contracts/intelligence";

export type { Actor, FeedCardDto, FeedModeValue, IntelMonitorDto };

export type FeedStreamResponseDto = Static<typeof FeedStreamResponse>;

/** Session payload returned by GET /v1/auth/session */
export interface AuthSessionResponse {
  authenticated: boolean;
  publicRead: boolean;
  actor: Actor | null;
}
