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
} from "./client";

function streamedJson(onBodyRead: () => void): Response {
  const body = new ReadableStream({
    pull(controller) {
      onBodyRead();
      controller.enqueue(new TextEncoder().encode('{"ok":true}'));
      controller.close();
    },
  }, { highWaterMark: 0 });
  return new Response(body, { headers: { "content-type": "application/json" } });
}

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

    const result = await apiRequest<{ status: string }>("/analytics/runs", {
      fetchImpl: fakeFetch,
    });

    expect(result.kind).toBe("accepted");
    if (result.kind === "accepted") {
      expect(result.retryAfterMs).toBe(1200);
      expect(result.requestId).toBe("req-202");
    }
  });

  it("preserves empty 204 and 202 responses", async () => {
    await expect(apiRequest("/auth/logout", {
      method: "POST",
      fetchImpl: async () => new Response(null, { status: 204 }),
    })).resolves.toMatchObject({ kind: "ok", status: 204, data: null });

    await expect(apiRequest("/analytics/runs", {
      fetchImpl: async () => new Response("", {
        status: 202,
        headers: { "content-type": "application/json", "retry-after": "3" },
      }),
    })).resolves.toMatchObject({ kind: "accepted", status: 202, data: null, retryAfterMs: 3000 });
  });

  it.each([200, 202])("rejects a malformed JSON body for HTTP %i", async (status) => {
    await expect(apiRequest("/analytics/runs", {
      fetchImpl: async () => new Response("{", {
        status,
        headers: { "content-type": "application/json", "x-request-id": "req-malformed" },
      }),
    })).rejects.toMatchObject({ status, code: "INVALID_RESPONSE", requestId: "req-malformed" });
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

  it("preserves the status and request ID when an error body is malformed", async () => {
    await expect(apiRequest("/intelligence/monitors/1", {
      method: "PATCH",
      fetchImpl: async () => new Response("{", {
        status: 409,
        headers: { "content-type": "application/json", "x-request-id": "req-conflict" },
      }),
    })).rejects.toMatchObject({ status: 409, code: "HTTP_409", requestId: "req-conflict", isConflict: true });
  });

  it("discards a late response when authGeneration advances during body reading", async () => {
    const capturedGen = getAuthGeneration();
    await expect(
      apiRequest("/workspace/annotations", {
        authGeneration: capturedGen,
        fetchImpl: async () => streamedJson(bumpAuthGeneration),
      }),
    ).rejects.toBeInstanceOf(StaleGenerationError);
  });

  it("preserves the caller's abort reason during body reading", async () => {
    const controller = new AbortController();
    const reason = new DOMException("Request cancelled", "AbortError");
    await expect(apiRequest("/workspace/annotations", {
      signal: controller.signal,
      fetchImpl: async () => streamedJson(() => controller.abort(reason)),
    })).rejects.toBe(reason);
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

  it("bounds Retry-After and produces a valid ASCII Idempotency-Key", () => {
    expect(parseRetryAfterMs("60")).toBe(15_000);
    expect(createIdempotencyKey("collect")).toMatch(/^[\x21-\x7e]{1,128}$/);
  });
});
