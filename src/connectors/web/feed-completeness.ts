// These feeds publish leads, abstracts or video descriptions, including in content:encoded.
const summaryHosts = new Set([
  'quantamagazine.org', 'theguardian.com', 'theverge.com', 'eurogamer.net',
  'infoq.com', 'developer.nvidia.com', 'arxiv.org', 'youtube.com', 'arstechnica.com',
]);

export function feedTextCompleteness(feedUrl: string, encoded: string | undefined): 'full' | 'summary' {
  const host = new URL(feedUrl).hostname.replace(/^www\./, '');
  const summaryOnly = [...summaryHosts].some(domain => host===domain || host.endsWith('.'+domain));
  return encoded?.trim() && !summaryOnly ? 'full' : 'summary';
}
