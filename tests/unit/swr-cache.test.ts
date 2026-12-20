import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { SwrCache } from "../../src/shared/swr-cache";

test("SWR coalesces misses, returns stale immediately and joins the refresh at hard expiry", async () => {
  let clock = 0, loads = 0;
  const cache = new SwrCache<string>({ maxEntries: 1, freshMs: 10, staleMs: 20, now: () => clock });
  const initial = async () => { loads++; clock = 5; return "first"; };
  assert.deepEqual(await Promise.all([cache.get("a", initial), cache.get("a", initial)]), ["first", "first"]);
  clock = 14;
  assert.equal(await cache.get("a", initial), "first");
  assert.equal(loads, 1);
  clock = 15;
  let finish!: (value: string) => void;
  const refresh = (old?: string) => {
    assert.equal(old, "first");
    loads++;
    return new Promise<string>(resolve => { finish = resolve; });
  };
  assert.deepEqual(await Promise.all([cache.get("a", refresh), cache.get("a", refresh)]), ["first", "first"]);
  clock = 35;
  const expired = cache.get("a", initial);
  finish("second");
  assert.equal(await expired, "second");
  assert.equal(await cache.get("a", initial), "second");
  assert.equal(loads, 2);
});

test("SWR retries rejected loads without extending the stale window or sharing evicted scopes", async () => {
  let clock = 0;
  const cache = new SwrCache<number>({ maxEntries: 2, freshMs: 5, staleMs: 5, now: () => clock });
  const fail = async () => { throw new Error("offline"); };
  await assert.rejects(cache.get("a", fail), /offline/);
  await cache.get("a", async () => 1);
  await cache.get("b", async () => 2);
  assert.equal(await cache.get("a", fail), 1);
  await cache.get("c", async () => 3);
  await assert.rejects(cache.get("b", fail), /offline/);
  clock = 5;
  assert.equal(await cache.get("a", fail), 1);
  await setImmediate();
  clock = 10;
  await assert.rejects(cache.get("a", fail), /offline/);
  assert.equal(await cache.get("a", async () => 4), 4);
});
