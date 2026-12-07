import { createHash } from "node:crypto";
import { tokenizeClauses } from "./analysis";
import { scoreBilingualSentiment } from "./sentiment";
import { findCommercialNeeds } from "./need-expressions";

export function literalPattern(aliases: readonly string[]) {
  const escape = (value:string) => Array.from(value, c => ".*+?^${}()|[]\\".includes(c) ? "\\" + c : c).join("");
  return aliases.length ? aliases.map(alias=>`${/^[a-z0-9_]/i.test(alias) ? "(?<![a-z0-9_])" : ""}${escape(alias)}${/[a-z0-9_]$/i.test(alias) ? "(?![a-z0-9_])" : ""}`).join("|") : "(?!)";
}

export const TEXT_FEATURE_VERSION = "bilingual-clauses-need-v1";
export function textProjectionHash(title: string | null, body: string | null) {
  return createHash("sha256").update((title ?? "") + "\u001f" + (body ?? "")).digest("hex");
}
export function classifyText(title: string | null, body: string | null) {
  const text = [title, body].filter(Boolean).join("\n");
  return { projectionSha256: textProjectionHash(title, body), sentiment: scoreBilingualSentiment(text),
    intents: [...new Set(findCommercialNeeds(text, 0).map(m => m.bucket))], clauses: tokenizeClauses(text) };
}
