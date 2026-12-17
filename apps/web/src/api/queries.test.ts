import { InfiniteQueryObserver, QueryClient } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { apiRequest } from './client';
import { feedStreamQueryOptions } from './queries';

vi.mock('./client', () => ({apiRequest: vi.fn()}));
afterEach(() => vi.mocked(apiRequest).mockReset());
it.each([['foryou','info'],['hot','social'],['hot','info']] as const)('uses signed stream cursors for %s/%s',async (mode,scope)=>{
  const urls:URL[]=[];
  vi.mocked(apiRequest).mockImplementation(async path=>{
    urls.push(new URL(String(path),'https://fixture.test'));
    const n=urls.length;
    return {kind:'ok',status:200,data:{items:[{id:String(n)}],meta:{nextCursor:n===2?null:'signed-1'}},requestId:'fixture'} as Awaited<ReturnType<typeof apiRequest>>;
  });
  const client=new QueryClient();const observer=new InfiniteQueryObserver(client,feedStreamQueryOptions(mode,1,scope));
  await observer.refetch();await observer.fetchNextPage();
  expect(observer.getCurrentResult().hasNextPage).toBe(false);
  expect(urls[1]!.pathname).toBe('/feed/stream');
  expect(urls[1]!.searchParams.get('cursor')).toBe('signed-1');
  if(mode==='hot'){
    expect(urls[0]!.searchParams.get('channelScope')).toBe(scope);
    expect(urls[0]!.searchParams.get('lens')).toBe(scope==='social'?'discussion':null);
    expect(urls[0]!.searchParams.get('window')).toBe('7d');
  }
  client.clear();
});
