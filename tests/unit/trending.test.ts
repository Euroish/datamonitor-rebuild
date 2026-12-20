import test from "node:test";
import assert from "node:assert/strict";
import { trendingReader } from "../../src/modules/feed/trending";

test("board refresh coalesces requests, rejects unsafe links and expires stale boards independently",async()=>{
  let clock=0,calls=0;
  const reader=trendingReader(new AbortController().signal,async url=>{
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
  const [first,other]=await Promise.all([reader(),reader()]);
  assert.equal(first,other);
  assert.equal(await reader(),first);
  assert.equal(calls,6);
  const lobsters=first.boards.find(b=>b.id==="lobsters")!;
  assert.equal(lobsters.items.length,1);
  assert.equal(lobsters.items[0].rank,1);
  assert.equal(lobsters.items[0].url,"https://example.com/post");
  clock=190000;
  const next=await reader();
  assert.equal(next.boards.find(b=>b.id==="dev")?.status,"stale");
  assert.equal(next.boards.find(b=>b.id==="lobsters")?.status,"ok");
  clock=3600001;
  const expired=(await reader()).boards.find(b=>b.id==="dev")!;
  assert.equal(expired.status,"unavailable");
  assert.equal(expired.updatedAt,null);
  assert.deepEqual(expired.items,[]);
});
