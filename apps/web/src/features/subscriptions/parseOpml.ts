export interface OpmlFeedEntry {
  url: string;
  label: string;
  sourceGroup: string | null;
}

interface OpmlParseResult {
  entries: OpmlFeedEntry[];
  skippedCount: number;
}

const GROUP_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;

/**
 * Normalizes a pasted RSS / Atom / blog URL.
 * Prepends https:// when the user pastes a bare domain such as `simonwillison.net/atom/everything/`.
 */
export function normalizeCandidateFeedUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname || !parsed.hostname.includes(".")) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function normalizeGroupSlug(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return GROUP_SLUG_RE.test(slug) ? slug : null;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

function readAttr(attrs: string, name: string): string | null {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
  const match = attrs.match(re);
  if (!match) return null;
  return decodeXmlEntities((match[1] ?? match[2] ?? "").trim());
}

/**
 * Pure, dependency-free OPML 1.0/2.0 parser (works identically in Browser & Node/Vitest).
 * Extracts `<outline xmlUrl="...">` feeds, inherits parent folder group when valid, and deduplicates by URL.
 */
export function parseOpmlXml(xmlText: string): OpmlParseResult {
  const entries: OpmlFeedEntry[] = [];
  const seenUrls = new Set<string>();
  let skippedCount = 0;

  const groupStack: Array<string | null> = [];
  const tokenRe = /<(\/?)outline\b([^>]*?)(\/?)>/gi;

  for (const match of xmlText.matchAll(tokenRe)) {
    const isClosing = match[1] === "/";
    const attrs = match[2] ?? "";
    const isSelfClosing = match[3] === "/";

    if (isClosing) {
      if (groupStack.length > 0) groupStack.pop();
      continue;
    }

    const xmlUrl = readAttr(attrs, "xmlUrl");
    const title = readAttr(attrs, "title") || readAttr(attrs, "text");

    if (xmlUrl) {
      const normalizedUrl = normalizeCandidateFeedUrl(xmlUrl);
      if (!normalizedUrl || seenUrls.has(normalizedUrl.toLowerCase())) {
        skippedCount += 1;
      } else {
        seenUrls.add(normalizedUrl.toLowerCase());
        const parentGroup = [...groupStack].reverse().find((g) => g !== null) ?? null;
        const fallbackHost = new URL(normalizedUrl).hostname.replace(/^www\./, "");
        entries.push({
          url: normalizedUrl,
          label: (title || fallbackHost).slice(0, 100),
          sourceGroup: parentGroup,
        });
      }
      if (!isSelfClosing) {
        groupStack.push(null);
      }
    } else if (!isSelfClosing) {
      groupStack.push(normalizeGroupSlug(title));
    }
  }

  return { entries, skippedCount };
}
