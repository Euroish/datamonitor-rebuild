import type { ContentPlatform } from "../../../packages/contracts/src/common";

export const DISCOVERY_TOKEN_LIMIT = 240;

export interface ResearchTextDocument {
  id: string;
  platform: ContentPlatform;
  title: string | null;
  body_text: string | null;
  title_truncated: boolean;
  body_truncated: boolean;
  author_handle: string | null;
  thread_kind: string | null;
  thread_external_id: string | null;
  fingerprint: string;
}

export function hasResearchText(doc: Pick<ResearchTextDocument, "title" | "body_text">): boolean {
  return Boolean(doc.title?.trim() || doc.body_text?.trim());
}
