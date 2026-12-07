/**
 * Domain-agnostic lightweight text translation primitive.
 * Keeps external translation IO isolated from CPU workers and business modules
 * (compliant with `.dependency-cruiser.cjs` `platform-no-modules-or-apps`).
 */

export interface TranslateTextsRequest {
  texts: readonly string[];
  from: string;
  to: string;
  signal?: AbortSignal;
}

export interface TextTranslator {
  readonly provider: string;
  readonly enabled: boolean;
  readonly maxConcurrency?: number;
  translateTexts(input: TranslateTextsRequest): Promise<string[]>;
}

export interface MTranServerConfig {
  baseUrl: string;
  apiToken?: string;
  timeoutMs?: number;
  maxConcurrency?: number;
  fetcher?: typeof fetch;
}

const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_PACKED_CHARS = 900;
const RAW_URL_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`|https?:\/\/[^\s<>()]+|\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s<>()]*)?|[@#][\w-]+|\b[ru]\/[A-Za-z0-9_-]+|\b[A-Za-z]*[a-z][A-Z][A-Za-z0-9]*\b|\b[A-Z][A-Z0-9_]{1,}\b|\bv?\d+(?:\.\d+)+(?:-[a-zA-Z0-9]+(?:[.-][a-zA-Z0-9]+)*)?(?:\+[a-zA-Z0-9]+(?:[.-][a-zA-Z0-9]+)*)?\b|\b\d+(?:[.,]\d+)*(?:%|[a-zA-Z]+)?\b/g;

async function readBoundedText(response: Response, maxBytes: number, signal: AbortSignal): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`Translator response exceeded ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks, total).toString("utf8");
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

function normalizeMTranLang(code: string): string {
  const lower = code.trim().toLowerCase();
  if (lower === "zh" || lower === "zh-cn" || lower === "zh-hans") return "zh-Hans";
  if (lower === "zh-tw" || lower === "zh-hant") return "zh-Hant";
  return lower || "en";
}

function protectUrls(text: string): { masked: string; urls: string[] } {
  const urls: string[] = [];
  const masked = text.replace(RAW_URL_RE, (match) => {
    const idx = urls.length;
    urls.push(match);
    return `https://siftline.invalid/${idx}`;
  });
  return { masked, urls };
}

function restoreUrls(text: string, urls: readonly string[]): string {
  if (!urls.length) return text;
  const seen = new Set<number>();
  // URL-shaped markers survive Bergamot token normalization. Restore in one pass
  // so a literal source URL cannot be mistaken for another marker after insertion.
  const restored = text.replace(/https:\/\/siftline\.invalid\/(\d+)\b/gi, (_match, index: string) => {
    const position = Number(index);
    if (urls[position] === undefined) throw new Error("Translator changed a protected identifier");
    seen.add(position);
    return urls[position];
  });
  if (seen.size !== urls.length) throw new Error("Translator changed a protected identifier");
  return restored;
}

function cleanTranslatedOutput(text: string): string {
  return text
    .replace(/\u2581/g, " ")
    .replace(/\s+([，。！？；：、])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function createConcurrencyLimiter(maxConcurrency: number) {
  let active = 0;
  const waiters: Array<() => void> = [];
  return async <T>(fn: () => Promise<T>, signal: AbortSignal): Promise<T> => {
    signal.throwIfAborted();
    if (active >= maxConcurrency) {
      if (waiters.length >= 32) throw new Error("Translator queue is full");
      await new Promise<void>((resolve, reject) => {
        const start = () => { signal.removeEventListener("abort", abort); resolve(); };
        const abort = () => {
          const index = waiters.indexOf(start);
          if (index >= 0) waiters.splice(index, 1);
          reject(new Error("Translation cancelled"));
        };
        waiters.push(start);
        signal.addEventListener("abort", abort, { once: true });
      });
    } else active++;
    try {
      signal.throwIfAborted();
      return await fn();
    } finally {
      const next = waiters.shift();
      if (next) next();
      else active--;
    }
  };
}

export function createDisabledTranslator(): TextTranslator {
  return {
    provider: "disabled",
    enabled: false,
    async translateTexts() {
      throw new Error("Text translator is disabled");
    },
  };
}

/**
 * HTTP client for self-hosted MTranServer (Go + Mozilla Bergamot INT8).
 * Packs multi-sentence arrays into bounded newline batches when safe for single-RTT speed,
 * automatically falling back to per-item translation if line alignment ever drifts.
 */
export function createMTranServerTranslator(config: MTranServerConfig): TextTranslator {
  const baseUrl = config.baseUrl.replace(/\/+$/, "");
  const endpoint = `${baseUrl}/translate`;
  const timeoutMs = Math.max(250, Math.min(15_000, config.timeoutMs ?? 2_000));
  const maxConcurrency = config.maxConcurrency ?? 8;
  if(!Number.isSafeInteger(maxConcurrency)||maxConcurrency<1||maxConcurrency>8)throw new Error('MTRAN_MAX_CONCURRENCY must be an integer from 1 to 8');
  const fetcher = config.fetcher ?? fetch;
  const runLimited = createConcurrencyLimiter(maxConcurrency);

  async function callSingle(text: string, from: string, to: string, signal?: AbortSignal): Promise<string> {
    const trimmed = text.trim();
    if (!trimmed) return "";
    const { masked, urls } = protectUrls(trimmed);
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (config.apiToken) headers.Authorization = config.apiToken;

    return runLimited(async () => {
      const res = await fetcher(endpoint, {
        method: "POST",
        headers,
        signal: combinedSignal,
        body: JSON.stringify({ from, to, text: masked }),
      });

    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`MTranServer HTTP ${res.status}`);
    }

    const rawBody = await readBoundedText(res, MAX_RESPONSE_BYTES, combinedSignal);
    const parsed = JSON.parse(rawBody) as { result?: unknown };
    if (typeof parsed.result !== "string") {
      throw new Error("MTranServer returned invalid payload");
    }
    combinedSignal.throwIfAborted();
    return cleanTranslatedOutput(restoreUrls(parsed.result, urls));
    }, combinedSignal);
  }

  return {
    provider: "mtranserver",
    enabled: true,
    maxConcurrency,
    async translateTexts(input: TranslateTextsRequest): Promise<string[]> {
      if (!input.texts.length) return [];
      const from = normalizeMTranLang(input.from);
      const to = normalizeMTranLang(input.to);

      // Single-element fast path
      if (input.texts.length === 1) {
        return [await callSingle(input.texts[0], from, to, input.signal)];
      }

      // Pack clean single-line inputs into bounded newline chunks to minimize HTTP RTTs.
      const canPackAll =
        input.texts.every((t) => !t.includes("\n") && t.trim().length > 0) &&
        input.texts.reduce((sum, t) => sum + t.length + 1, 0) <= MAX_PACKED_CHARS;

      if (canPackAll) {
        const packed = input.texts.map((t) => t.trim()).join("\n");
        const translatedPacked = await callSingle(packed, from, to, input.signal);
        const lines = translatedPacked
          .split(/\r?\n/)
          .map((l) => cleanTranslatedOutput(l))
          .filter((l) => l.length > 0);
        if (lines.length === input.texts.length) {
          return lines;
        }
      }

      // Deterministic per-item fallback (bounded by maxConcurrency) guarantees exact 1:1 alignment.
      const translated: string[] = [];
      for (const text of input.texts) translated.push(await callSingle(text, from, to, input.signal));
      return translated;
    },
  };
}

export function createTranslatorFromEnv(env: NodeJS.ProcessEnv = process.env): TextTranslator {
  const provider = (env.TRANSLATOR_PROVIDER ?? "").trim().toLowerCase();
  const baseUrl = (env.MTRAN_API_URL ?? "").trim();
  if (provider && !["disabled","mtranserver"].includes(provider)) throw new Error("Unsupported TRANSLATOR_PROVIDER");
  if (provider === "disabled") return createDisabledTranslator();
  if ((provider === "mtranserver" || (!provider && baseUrl)) && baseUrl) {
    return createMTranServerTranslator({
      baseUrl,
      apiToken: env.MTRAN_API_TOKEN?.trim() || undefined,
      timeoutMs: env.MTRAN_TIMEOUT_MS ? Number(env.MTRAN_TIMEOUT_MS) : undefined,
      maxConcurrency: env.MTRAN_MAX_CONCURRENCY ? Number(env.MTRAN_MAX_CONCURRENCY) : undefined,
    });
  }
  return createDisabledTranslator();
}
