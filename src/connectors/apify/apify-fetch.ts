const APIFY_ORIGIN = "https://api.apify.com";

// Only the relay holds the credential. Coalesce simultaneous probes without
// keeping an HTTP response, account details or the credential in the worker.
export function createApifyRelayProbe(env: NodeJS.ProcessEnv, fetchPage: typeof fetch = fetch) {
  if (!env.APIFY_RELAY_ORIGIN?.trim()) return undefined;
  const request = createApifyFetch(env, fetchPage);
  let inflight: Promise<string | null> | undefined;
  let lastError: string | null = null;
  let expiresAt = 0;
  async function probe() {
    try {
      const response = await request(APIFY_ORIGIN + "/v2/users/me", {
        method: "GET", redirect: "error", signal: AbortSignal.timeout(6_000),
      });
      await response.body?.cancel();
      return response.status === 200 ? null : `Apify relay preflight HTTP ${response.status}`;
    } catch {
      return "Apify relay preflight unreachable";
    }
  }
  return async () => {
    if (Date.now() < expiresAt) return lastError;
    inflight ??= probe().then(error => {
      lastError = error;
      expiresAt = Date.now() + (error ? 30_000 : 10_000);
      inflight = undefined;
      return error;
    });
    return inflight;
  };
}

export function createApifyFetch(
  env: NodeJS.ProcessEnv,
  fetchPage: typeof fetch = fetch,
): typeof fetch {
  const configured = env.APIFY_RELAY_ORIGIN?.trim();
  if (!configured) return fetchPage;
  const relay = new URL(configured);
  if (relay.protocol !== "http:" || relay.username || relay.password || relay.href !== relay.origin + "/") {
    throw new Error("APIFY_RELAY_ORIGIN must be a private HTTP origin");
  }

  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (input instanceof Request || url.origin !== APIFY_ORIGIN || url.username || url.password) {
      throw new Error("Apify relay requires a canonical API URL");
    }
    const headers = new Headers(init?.headers);
    headers.delete("Authorization");
    const target = new URL(relay.origin);
    target.pathname = url.pathname;
    target.search = url.search;
    return fetchPage(target, { ...init, headers, redirect: "error" });
  };
}
