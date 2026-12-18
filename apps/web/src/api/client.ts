/**
 * Sole typed HTTP client for SIFTLINE Web (`/api/v1`).
 * Implements the 4-class concurrency & backpressure protocol:
 *  - Class A/B: AbortSignal + generation guards + HeavyQueryGate (<=2 concurrent heavy queries)
 *  - Class C: explicit 202 Accepted discriminator + Retry-After bounded polling with document.hidden pause
 *  - Class D: Idempotency-Key helper + typed 409/429/401/403/422 error classification (never blind-replayed)
 */

type ApiResponse<T> =
  | { kind: "ok"; status: number; data: T; requestId: string | null }
  | { kind: "accepted"; status: 202; data: T; retryAfterMs: number; requestId: string | null };

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | null;
  readonly retryAfterMs: number | null;
  readonly details: unknown;

  constructor(params: {
    status: number;
    code: string;
    message: string;
    requestId: string | null;
    retryAfterMs?: number | null;
    details?: unknown;
  }) {
    super(params.message);
    this.name = "ApiError";
    this.status = params.status;
    this.code = params.code;
    this.requestId = params.requestId;
    this.retryAfterMs = params.retryAfterMs ?? null;
    this.details = params.details;
  }

  get isAuthError(): boolean {
    return this.status === 401;
  }

  get isForbidden(): boolean {
    return this.status === 403 || this.status === 404;
  }

  get isConflict(): boolean {
    return this.status === 409;
  }

  get isRateLimited(): boolean {
    return this.status === 429;
  }

  get isTransient(): boolean {
    return this.status === 502 || this.status === 503 || this.status === 504;
  }
}

export class StaleGenerationError extends Error {
  constructor(scope: "auth" | "scope") {
    super(`Discarded stale response due to ${scope} generation change`);
    this.name = "StaleGenerationError";
  }
}

let currentAuthGeneration = 0;

export function getAuthGeneration(): number {
  return currentAuthGeneration;
}

export function bumpAuthGeneration(): number {
  currentAuthGeneration += 1;
  return currentAuthGeneration;
}

/**
 * Bounded semaphore protecting the single-host PG16 pool from concurrent heavy analysis bursts.
 */
export class HeavyQueryGate {
  private readonly maxConcurrent: number;
  private active = 0;
  private readonly queue: Array<{
    resolve: () => void;
    reject: (reason: unknown) => void;
    cleanup?: () => void;
  }> = [];

  constructor(maxConcurrent = 2) {
    this.maxConcurrent = maxConcurrent;
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
    }
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return this.createRelease();
    }

    await new Promise<void>((resolve, reject) => {
      const entry: {
        resolve: () => void;
        reject: (reason: unknown) => void;
        cleanup?: () => void;
      } = { resolve, reject };

      if (signal) {
        const onAbort = () => {
          const idx = this.queue.indexOf(entry);
          if (idx >= 0) this.queue.splice(idx, 1);
          reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        entry.cleanup = () => signal.removeEventListener("abort", onAbort);
      }

      this.queue.push(entry);
    });

    return this.createRelease();
  }

  private createRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.queue.shift();
      if (next) {
        next.cleanup?.();
        next.resolve();
      } else {
        this.active = Math.max(0, this.active - 1);
      }
    };
  }
}

const defaultHeavyGate = new HeavyQueryGate(2);

export function parseRetryAfterMs(
  headerValue: string | null,
  bodyRetryAfterMs?: unknown,
  fallbackMs = 1500,
): number {
  if (typeof bodyRetryAfterMs === "number" && Number.isFinite(bodyRetryAfterMs) && bodyRetryAfterMs > 0) {
    return clamp(bodyRetryAfterMs, 500, 15_000);
  }
  if (headerValue) {
    const asSeconds = Number(headerValue);
    if (Number.isFinite(asSeconds) && asSeconds >= 0) {
      return clamp(asSeconds * 1000, 500, 15_000);
    }
    const asDate = Date.parse(headerValue);
    if (Number.isFinite(asDate)) {
      return clamp(asDate - Date.now(), 500, 15_000);
    }
  }
  return clamp(fallbackMs, 500, 15_000);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function createIdempotencyKey(prefix: string): string {
  const safePrefix = prefix.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24) || "cmd";
  const entropy =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${safePrefix}_${entropy}`.slice(0, 128);
}

interface ApiRequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  query?: Record<string, string | string[] | number | boolean | null | undefined>;
  signal?: AbortSignal;
  idempotencyKey?: string;
  heavy?: boolean;
  heavyGate?: HeavyQueryGate;
  authGeneration?: number;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<ApiResponse<T>> {
  const {
    method = "GET",
    body,
    query,
    signal,
    idempotencyKey,
    heavy = false,
    heavyGate = defaultHeavyGate,
    authGeneration = currentAuthGeneration,
    baseUrl = "/api/v1",
    fetchImpl = fetch,
  } = options;

  const release = heavy ? await heavyGate.acquire(signal) : null;
  try {
    const normalizedPath = path.startsWith("/") ? path : `/${path}`;
    const url = buildUrl(`${baseUrl}${normalizedPath}`, query);

    const headers = new Headers();
    headers.set("Accept", "application/json");
    if (body !== undefined) {
      headers.set("Content-Type", "application/json");
    }
    if (idempotencyKey) {
      headers.set("Idempotency-Key", idempotencyKey);
    }

    const response = await fetchImpl(url, {
      method,
      credentials: "same-origin",
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });

    if (authGeneration !== currentAuthGeneration) {
      throw new StaleGenerationError("auth");
    }

    const requestId = response.headers.get("x-request-id");
    const contentType = response.headers.get("content-type") ?? "";
    const parsedBody = contentType.includes("application/json")
      ? await response.json().catch(() => null)
      : await response.text().catch(() => null);

    if (response.status === 202) {
      const retryAfterMs = parseRetryAfterMs(
        response.headers.get("retry-after"),
        isRecord(parsedBody) ? parsedBody.retryAfterMs : undefined,
      );
      return {
        kind: "accepted",
        status: 202,
        data: parsedBody as T,
        retryAfterMs,
        requestId,
      };
    }

    if (!response.ok) {
      const failure = isRecord(parsedBody) && isRecord(parsedBody.error) ? parsedBody.error : parsedBody;
      const code =
        isRecord(failure) && typeof failure.code === "string"
          ? failure.code
          : `HTTP_${response.status}`;
      const message =
        isRecord(failure) && typeof failure.message === "string"
          ? failure.message
          : response.statusText || `请求失败（${response.status}）`;
      const retryAfterHeader = response.headers.get("retry-after");
      throw new ApiError({
        status: response.status,
        code,
        message,
        requestId: requestId ?? (isRecord(failure) && typeof failure.requestId === "string" ? failure.requestId : null),
        retryAfterMs: retryAfterHeader ? parseRetryAfterMs(retryAfterHeader) : null,
        details: parsedBody,
      });
    }

    return {
      kind: "ok",
      status: response.status,
      data: parsedBody as T,
      requestId,
    };
  } finally {
    release?.();
  }
}

interface PollAcceptedOptions<T> {
  fetchStep: (signal: AbortSignal) => Promise<ApiResponse<T>>;
  signal: AbortSignal;
  maxAttempts?: number;
  onPending?: (payload: T, attempt: number, retryAfterMs: number) => void;
}

/**
 * Bounded 202 poller that respects server Retry-After and pauses when the tab is hidden.
 */
export async function pollAccepted<T>(
  options: PollAcceptedOptions<T>,
): Promise<{ status: "ready"; data: T } | { status: "timeout"; lastPending: T | null }> {
  const maxAttempts = options.maxAttempts ?? 12;
  let lastPending: T | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (options.signal.aborted) {
      throw options.signal.reason ?? new DOMException("Aborted", "AbortError");
    }

    await waitWhileHidden(options.signal);

    const res = await options.fetchStep(options.signal);
    if (res.kind === "ok") {
      return { status: "ready", data: res.data };
    }

    lastPending = res.data;
    options.onPending?.(res.data, attempt, res.retryAfterMs);

    if (attempt < maxAttempts) {
      const backoffMs = Math.min(10_000, Math.round(res.retryAfterMs * Math.min(2, 1 + (attempt - 1) * 0.25)));
      await sleepAbortable(backoffMs, options.signal);
    }
  }

  return { status: "timeout", lastPending };
}

function buildUrl(
  base: string,
  query?: Record<string, string | string[] | number | boolean | null | undefined>,
): string {
  if (!query) return base;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) value.forEach(item => params.append(key, item));
    else params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function waitWhileHidden(signal: AbortSignal): Promise<void> {
  if (typeof document === "undefined" || !document.hidden) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      document.removeEventListener("visibilitychange", onVis);
      signal.removeEventListener("abort", onAbort);
    };
    const onVis = () => {
      if (!document.hidden) {
        cleanup();
        resolve();
      }
    };
    const onAbort = () => {
      cleanup();
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    document.addEventListener("visibilitychange", onVis);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
