import { InfiniteQueryObserver, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { AuthSessionProvider } from '@/app/AuthSessionProvider';
import OpenTopicsPage from '@/features/topics/OpenTopicsPage';
import { DEMO_OPEN_TOPICS } from '@/features/topics/demoTopics';
import { feedStreamQueryOptions, openTopicDetailQueryOptions, openTopicsListQueryOptions } from './queries';

afterEach(() => vi.unstubAllGlobals());
it.each([['foryou','info'],['hot','social'],['hot','info']] as const)('uses signed stream cursors for %s/%s',async (mode,scope)=>{
  const urls:URL[]=[];
  vi.stubGlobal('fetch', async (path: string) => {
    urls.push(new URL(String(path),'https://fixture.test'));
    const n=urls.length;
    return Response.json({items:[{id:String(n)}],meta:{nextCursor:n===2?null:'signed-1'}});
  });
  const client=new QueryClient();const observer=new InfiniteQueryObserver(client,feedStreamQueryOptions(mode,0,scope));
  await observer.refetch();await observer.fetchNextPage();
  expect(observer.getCurrentResult().hasNextPage).toBe(false);
  expect(urls[1]!.pathname).toBe('/api/v1/feed/stream');
  expect(urls[1]!.searchParams.get('cursor')).toBe('signed-1');
  if(mode==='hot'){
    expect(urls[0]!.searchParams.get('channelScope')).toBe(scope);
    expect(urls[0]!.searchParams.get('lens')).toBe(scope==='social'?'discussion':null);
    expect(urls[0]!.searchParams.get('window')).toBe('7d');
  }
  client.clear();
});

const windowRange = { from: '2026-11-25T00:00:00.000Z', to: '2026-12-02T00:00:00.000Z' };
const filters = { limit: 20, community: 'coding', query: 'tools' };

it.each([{}, windowRange])('pins open topic pages to the returned window and preserves unique evidence with %o', async range => {
  const first = Array.from({ length: 20 }, (_, n) => ({ id: String(n) }));
  const requests: URLSearchParams[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    const params = new URL(url, 'https://fixture.test').searchParams;
    requests.push(params);
    return Response.json({
      topic: { window: windowRange },
      evidence: params.has('cursor') ? [first[19], { id: '20' }] : first,
      nextCursor: params.has('cursor') ? null : 'next',
    });
  });
  const client = new QueryClient();
  const scope = { ...filters, ...range };
  const observer = new InfiniteQueryObserver(client, openTopicDetailQueryOptions('topic-25', scope, 0));
  await observer.refetch();
  const result = await observer.fetchNextPage();
  expect(requests.map(params => Object.fromEntries(params))).toEqual([
    { ...filters, ...range, limit: '20' },
    { ...filters, ...windowRange, limit: '20', cursor: 'next' },
  ]);
  expect(result.data?.evidence).toEqual([...first, { id: '20' }]);
  expect(result.hasNextPage).toBe(false);
  for (const changed of [
    openTopicDetailQueryOptions('other', scope, 0),
    openTopicDetailQueryOptions('topic-25', scope, 1),
    openTopicDetailQueryOptions('topic-25', { ...scope, query: 'new' }, 0),
    openTopicDetailQueryOptions('topic-25', { ...scope, community: 'new' }, 0),
    openTopicDetailQueryOptions('topic-25', { ...scope, from: '2026-12-01T00:00:00.000Z', to: windowRange.to }, 0),
  ]) {
    observer.setOptions(changed);
    expect(observer.getCurrentResult().data).toBeUndefined();
  }
  client.clear();
});

function renderTopic(client: QueryClient, slug: string) {
  vi.stubGlobal('document', { visibilityState: 'visible' });
  const route = createElement(Route, { path: '/topics/:slug', element: createElement(OpenTopicsPage) });
  const router = createElement(MemoryRouter, { initialEntries: [`/topics/${slug}`] }, createElement(Routes, null, route));
  return renderToString(createElement(QueryClientProvider, { client }, createElement(AuthSessionProvider, null, router)));
}

it('opens a topic beyond the first 24 summaries and reports unavailability only after a detail 404', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } });
  const sample = DEMO_OPEN_TOPICS['local-llm-inference']!;
  const topics = Array.from({ length: 24 }, (_, i) => ({ ...sample.topic, slug: `topic-${i + 1}` }));
  client.setQueryData(openTopicsListQueryOptions(0).queryKey, { topics, nextAfter: 'topic-24' });
  vi.stubGlobal('fetch', async (url: string) => url.startsWith('/api/v1/open/topics/topic-25?')
    ? Response.json({ ...sample, topic: { ...sample.topic, slug: 'topic-25', question: 'Published 25' } })
    : Response.json({}, { status: 404 }));
  for (const slug of ['topic-25', 'topic-1']) {
    const observer = new InfiniteQueryObserver(client, openTopicDetailQueryOptions(slug, { limit: 20 }, 0));
    await observer.refetch();
    expect(renderTopic(client, slug)).toContain(slug === 'topic-25' ? 'Published 25' : '话题未公开或已下架');
  }
  client.setQueryData(openTopicsListQueryOptions(0).queryKey, { topics: [], nextAfter: null });
  expect(renderTopic(client, 'topic-25')).toContain('Published 25');
  expect(renderTopic(client, 'topic-1')).toContain('查看示例话题');
  expect(renderTopic(client, 'local-llm-inference?demo=1')).toContain('退出示例');
  client.clear();
});
