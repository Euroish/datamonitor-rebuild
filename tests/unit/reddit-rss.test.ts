import assert from 'node:assert/strict';
import test from 'node:test';
import {redditNativeRss} from '../../src/connectors/reddit/native-rss';
import type {CollectionSource} from '../../packages/contracts/src/collection';

test('free top/day preserves native identity and leaves unobserved interaction metrics absent',async()=>{
  const rss=redditNativeRss(true,async url=>{assert.equal(url.searchParams.get('t'),'day');return {status:200,body:'<feed><entry><id>t3_a12</id><title>Books</title><published>2026-12-07T01:02:03Z</published><link href="https://www.reddit.com/r/books/comments/a12/books/"/></entry></feed>'}});
  const req={source:{id:'source',target:{type:'community',community:'books'},contentKind:'post'} as CollectionSource,limit:5,from:'2026-12-07T00:00:00Z',to:'2026-12-08T00:00:00Z',checkpoint:null};
  const page=await rss.collectPage(req);assert.equal(page.items[0].externalId,'t3_a12');assert.deepEqual(page.items[0].observation.metrics,{});
  await assert.rejects(rss.collectPage({...req,includeComments:true}),/listings only/);
});
