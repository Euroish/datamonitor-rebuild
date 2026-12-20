// These feeds publish leads, abstracts or video descriptions, including in content:encoded.
const summaryHosts = new Set([
  'quantamagazine.org', 'theguardian.com', 'theverge.com', 'eurogamer.net',
  'infoq.com', 'developer.nvidia.com', 'arxiv.org', 'youtube.com', 'arstechnica.com',
]);

export function feedTextCompleteness(feedUrl: string, encoded: string | undefined): 'full' | 'summary' {
  const host = new URL(feedUrl).hostname.replace(/^www\./, '');
  const summaryOnly = [...summaryHosts].some(domain => host===domain || host.endsWith('.'+domain));
  const lead = encoded?.replace(/<[^>]{1,512}>/g,' ').trim();
  if (!lead || summaryOnly || /(?:…|\.{3}|read (?:more|the full (?:article|story))|continue reading|阅读全文|查看全文|原文链接)\s*[»→.…]*$/iu.test(lead)) return 'summary';
  return 'full';
}
