import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { trendingReader } from "../../src/modules/feed/trending";

test("board refresh coalesces requests, rejects unsafe links and expires stale boards independently",async()=>{
  let clock=0,calls=0;
  const {snapshot:reader}=trendingReader(new AbortController().signal,async url=>{
    calls++;
    if(url.hostname==="lobste.rs")return {status:200,body:JSON.stringify([
      {title:"bad",score:1,url:"javascript:alert(1)"},
      {title:"Good",score:10,url:"https://example.com/post?utm_source=lobsters"},
      {title:"Copy",score:9,url:"https://example.com/post"},
    ])};
    if(!clock && url.hostname==="dev.to")return {status:200,body:JSON.stringify([
      {title:"New",url:"https://dev.to/user/story",public_reactions_count:12},
    ])};
    throw new Error("timeout");
  },()=>clock);
  const cold = await reader();
  assert.ok(cold.boards.every(board => board.status === "unavailable"));
  await setImmediate();
  const [first,other]=await Promise.all([reader(),reader()]);
  assert.equal(first,other);
  assert.equal(await reader(),first);
  assert.equal(calls,6);
  const lobsters=first.boards.find(b=>b.id==="lobsters")!;
  assert.equal(lobsters.items.length,1);
  assert.equal(lobsters.items[0].rank,1);
  assert.equal(lobsters.items[0].url,"https://example.com/post");
  clock=190000;
  assert.equal(await reader(), first);
  await setImmediate();
  const next=await reader();
  assert.equal(next.boards.find(b=>b.id==="dev")?.status,"stale");
  assert.equal(next.boards.find(b=>b.id==="lobsters")?.status,"ok");
  clock=3600001;
  const expired=(await reader()).boards.find(b=>b.id==="dev")!;
  assert.equal(expired.status,"unavailable");
  assert.equal(expired.updatedAt,null);
  assert.deepEqual(expired.items,[]);
});

test("startup and periodic refresh share a flight with requests and honor shutdown", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const shutdown = new AbortController();
  let clock = 0, calls = 0, enabled = false;
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const reader = trendingReader(shutdown.signal, async url => {
    calls++;
    await gate;
    if (url.hostname !== "dev.to") throw new Error("offline");
    return { status: 200, body: JSON.stringify([{ title: "Warm", url: "https://dev.to/story", public_reactions_count: 1 }]) };
  }, () => clock);
  reader.start(() => enabled);
  await setImmediate();
  assert.equal(calls, 0);
  enabled = true;
  reader.start(() => enabled);
  await setImmediate();
  assert.equal(calls, 6);
  const burst = await Promise.all(Array.from({ length: 30 }, reader.snapshot));
  assert.ok(burst.every(snapshot => snapshot.boards.every(board => board.status === "unavailable")));
  assert.equal(calls, 6);
  finish();
  await setImmediate();
  const snapshot = await reader.snapshot();
  assert.equal(snapshot.boards.find(board => board.id === "dev")?.items[0].title, "Warm");
  clock += 180_000;
  t.mock.timers.tick(180_000);
  assert.equal(await reader.snapshot(), snapshot);
  await setImmediate();
  assert.equal(calls, 12);
  assert.notEqual(await reader.snapshot(), snapshot);
  shutdown.abort();
  clock += 180_000;
  t.mock.timers.tick(180_000);
  await setImmediate();
  assert.equal(calls, 12);
});
