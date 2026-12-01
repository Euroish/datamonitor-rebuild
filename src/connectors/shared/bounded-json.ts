import { ContentProviderError } from "./content-provider.interface";

/**
 * Reads a fetch Response body stream up to `maxBytes` and parses UTF-8 JSON.
 * Cancels the stream immediately if the payload exceeds `maxBytes` so large
 * responses cannot exhaust process memory before parsing.
 */
export async function readBoundedJson(
  response: Response,
  maxBytes: number,
  label: string,
): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const reader = response.body?.getReader();
  if (reader) {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > maxBytes) {
          await reader.cancel().catch(() => {});
          const mib = Number((maxBytes / (1024 * 1024)).toFixed(1));
          throw new ContentProviderError(`${label} response exceeds ${mib} MiB`, false);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  }
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    const mib = Number((maxBytes / (1024 * 1024)).toFixed(1));
    throw new ContentProviderError(`${label} response exceeds ${mib} MiB`, false);
  }
  return JSON.parse(text);
}
