import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { createApifyFetch, createApifyRelayProbe } from "../../src/connectors/apify/apify-fetch";

test("automated Apify checks share a read-only relay probe and fail closed", async () => {
  assert.equal(createApifyRelayProbe({}), undefined);
  for (const status of [200, 401, 502, 0]) {
    const calls: string[] = [];
    const probe = createApifyRelayProbe({ APIFY_RELAY_ORIGIN: "http://relay:8080" }, async (url, init) => {
      calls.push(`${init?.method} ${url}`);
      if (!status) throw new Error("network error with sensitive details");
      return new Response("{}", { status });
    })!;
    const expected = status === 200 ? null : status ? `Apify relay preflight HTTP ${status}` : "Apify relay preflight unreachable";
    assert.deepEqual(await Promise.all([probe(), probe()]), [expected, expected]);
    assert.equal(await probe(), expected);
    assert.deepEqual(calls, ["GET http://relay:8080/v2/users/me"]);
  }
});

test("Apify relay drops caller credentials and preserves the operation", async () => {
  const fetchPage: typeof fetch = async (target, options) => {
    assert.equal(String(target), "http://10.250.249.2:8080/v2/acts/kaix~reddit-scraper/runs?waitForFinish=0");
    assert.equal(options?.method, "POST");
    assert.equal(options?.body, "{}");
    assert.equal(options?.redirect, "error");
    assert.equal(new Headers(options?.headers).get("Authorization"), null);
    return new Response("{}", { status: 201 });
  };
  const request = createApifyFetch({ APIFY_RELAY_ORIGIN: "http://10.250.249.2:8080" }, fetchPage);
  assert.equal((await request("https://api.apify.com/v2/acts/kaix~reddit-scraper/runs?waitForFinish=0", {
    method: "POST", body: "{}", headers: { Authorization: "Bearer test-credential" },
  })).status, 201);
  await assert.rejects(request("https://example.com/v2/users/me"));
  assert.equal(createApifyFetch({}, fetchPage), fetchPage);
});

test("API relay client can inspect credentials but cannot start paid runs", async t => {
  const modulePath = "../../deploy/apify-relay.mjs";
  const { handleApifyRelay } = await import(modulePath);
  let calls = 0;
  const server = createServer((request, response) => handleApifyRelay(request, response, "127.0.0.2", {
    readClient: "127.0.0.1",
    readToken: async () => "apify_api_fixture_only_123456",
    fetcher: async () => { calls++; return new Response("{}"); },
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const read = await fetch(origin + "/v2/users/me");
  assert.equal(read.status, 200);
  await read.text();
  const start = await fetch(origin + "/v2/acts/kaix~reddit-scraper/runs", { method: "POST", body: "{}" });
  assert.equal(start.status, 403);
  await start.text();
  assert.equal(calls, 1);
});
