import assert from 'node:assert/strict';
import test from 'node:test';
import { browserSessionLifetime } from '../../src/modules/access/sql';
import { publicCommunityDirectory } from '../../src/modules/intelligence/open-topics';

test('remember only persists viewer cookies and matches their absolute lifetime', () => {
  for (const role of ['admin','owner','viewer'] as const) {
    assert.deepEqual(browserSessionLifetime(role,false),{days:1,maxAge:undefined});
    if (role !== 'viewer') assert.deepEqual(browserSessionLifetime(role,true),{days:1,maxAge:undefined});
  }
  assert.deepEqual(browserSessionLifetime('viewer',true),{days:30,maxAge:2592000});
});

test('guest directory keeps empty baseline rows and merges only the projected sample', () => {
  const range = {from:'2026-01-01T00:00:00Z',to:'2026-01-31T00:00:00Z'};
  const empty = publicCommunityDirectory(null,{range});
  assert.equal(empty.items.length,30);
  assert.ok(empty.items.every(item=>item.summary?.totalCount===0));
  const sample = {subreddit:'books',count:1,latest:range.from,trend:[{day:'2026-01-01',postCount:1}],
    representative:{id:'post',title:'<b>Book club</b>'}};
  const page = publicCommunityDirectory([sample,{...sample,subreddit:'bookstore'}],{range,search:'BOOK',limit:1});
  assert.equal(page.nextCursor,'books');
  assert.equal(page.items[0].summary?.representativePost?.title,'Book club');
  assert.equal(page.items[0].summary?.totalCount,1);
  assert.equal(publicCommunityDirectory(null,{search:'books'}).items[0].summary,undefined);
});
