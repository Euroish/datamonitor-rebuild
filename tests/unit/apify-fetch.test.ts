import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { createApifyFetch } from "../../src/connectors/apify/apify-fetch";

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
