import { describe, expect, it } from "vitest";
import {
  ApiError,
  HeavyQueryGate,
  StaleGenerationError,
  apiRequest,
  bumpAuthGeneration,
  createIdempotencyKey,
  getAuthGeneration,
  parseRetryAfterMs,
  pollAccepted,
} from "./client";

describe("api/client protocol invariants", () => {
  it("discriminates 202 Accepted with bounded Retry-After", async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ status: "pending", retryAfterMs: 1200 }), {
        status: 202,
        headers: {
          "content-type": "application/json",
          "retry-after": "3",
          "x-request-id": "req-202",
        },
      });

    const result = await apiRequest<{ status: string }>("/content/stories/insights", {
      fetchImpl: fakeFetch,
    });

    expect(result.kind).toBe("accepted");
    if (result.kind === "accepted") {
      expect(result.retryAfterMs).toBe(1200);
      expect(result.requestId).toBe("req-202");
    }
  });

  it("preserves the API error envelope when a policy update is rejected", async () => {
    await expect(apiRequest("/quotas/plans/free", {
      method: "PUT",
      fetchImpl: async () => Response.json({error:{code:"http_422",message:"Unknown provider: removed",requestId:"req-policy"}},{status:422}),
    })).rejects.toMatchObject({status:422,code:"http_422",message:"Unknown provider: removed",requestId:"req-policy"});
  });

  it("classifies 409 conflict and 429 rate-limit into typed ApiError", async () => {
    const fake409: typeof fetch = async () =>
      new Response(JSON.stringify({ code: "revision_conflict", message: "配置已被其他会话更新" }), {
        status: 409,
        headers: { "content-type": "application/json", "x-request-id": "req-409" },
      });

    await expect(apiRequest("/intelligence/monitors/1", { method: "PATCH", fetchImpl: fake409 })).rejects.toSatisfy(
      (err: unknown) => err instanceof ApiError && err.isConflict && err.requestId === "req-409",
    );

    const fake429: typeof fetch = async () =>
      new Response(JSON.stringify({ code: "rate_limited", message: "请求过于频繁" }), {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "4" },
      });

    await expect(apiRequest("/intelligence/monitors/1/collect", { method: "POST", fetchImpl: fake429 })).rejects.toSatisfy(
      (err: unknown) => err instanceof ApiError && err.isRateLimited && err.retryAfterMs === 4000,
    );
  });

  it("discards late response when authGeneration advances mid-flight", async () => {
    const capturedGen = getAuthGeneration();
    const fakeSlowFetch: typeof fetch = async () => {
      bumpAuthGeneration();
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    await expect(
      apiRequest("/workspace/annotations", {
        authGeneration: capturedGen,
        fetchImpl: fakeSlowFetch,
      }),
    ).rejects.toBeInstanceOf(StaleGenerationError);
  });

  it("enforces HeavyQueryGate maxConcurrent=2 and aborts queued requests cleanly", async () => {
    const gate = new HeavyQueryGate(2);
    const r1 = await gate.acquire();
    const r2 = await gate.acquire();

    const ac = new AbortController();
    const queued = gate.acquire(ac.signal);
    ac.abort();
    await expect(queued).rejects.toThrow();

    let thirdAcquired = false;
    const thirdPromise = gate.acquire().then((rel) => {
      thirdAcquired = true;
      return rel;
    });
    await Promise.resolve();
    expect(thirdAcquired).toBe(false);

    r1();
    const r3 = await thirdPromise;
    expect(thirdAcquired).toBe(true);
    r2();
    r3();
  });

  it("polls 202 until ready and produces valid ASCII Idempotency-Key", async () => {
    let calls = 0;
    const ac = new AbortController();
    const outcome = await pollAccepted<{ ready: boolean }>({
      signal: ac.signal,
      maxAttempts: 4,
      fetchStep: async () => {
        calls += 1;
        if (calls < 2) {
          return { kind: "accepted", status: 202, data: { ready: false }, retryAfterMs: 10, requestId: null };
        }
        return { kind: "ok", status: 200, data: { ready: true }, requestId: null };
      },
    });
    expect(outcome).toEqual({ status: "ready", data: { ready: true } });
    expect(parseRetryAfterMs("60")).toBe(15_000);
    expect(createIdempotencyKey("collect")).toMatch(/^[\x21-\x7e]{1,128}$/);
  });
});
