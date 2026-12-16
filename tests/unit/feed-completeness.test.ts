import assert from 'node:assert/strict';
import test from 'node:test';
import { feedTextCompleteness } from '../../src/connectors/web/feed-completeness';

test('encoded ProPublica body stays full; encoded Quanta lead stays summary', () => {
  assert.equal(feedTextCompleteness('https://www.propublica.org/feeds/propublica/main', '<p>Full article</p>'), 'full');
  assert.equal(feedTextCompleteness('https://www.quantamagazine.org/feed/', '<p>Article lead</p>'), 'summary');
  assert.equal(feedTextCompleteness('https://feeds.arstechnica.com/arstechnica/index', '<p>Lead. Read full article</p>'), 'summary');
  assert.equal(feedTextCompleteness('https://www.propublica.org/feeds/propublica/main', '  '), 'summary');
});
