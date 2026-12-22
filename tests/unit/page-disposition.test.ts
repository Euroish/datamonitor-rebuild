import assert from "node:assert/strict";
import test from "node:test";
import type { CollectedPage } from "../../src/connectors/shared/content-provider.interface";
import { pageDisposition } from "../../src/modules/collection/page-disposition";

const job = { provider: "kaix", purpose: "collect", pages_committed: 0, max_pages: 2, request_json: {} };
const counts = { rawScanned: 20, inWindowMatched: 10, filteredOutOfWindow: 10 };
const page: CollectedPage = {
  items: [], exhausted: false, coverage: "partial", warning: null,
  nextCheckpoint: { phase: "fanout", acceptedCount: 12, candidates: [{ id: "t3_one" }, { id: "t3_two" }] },
};

test("only committed primary items advance discovery; at the limit only hydration remains", () => {
  const first = pageDisposition(job, page, counts, 8, 10, true, true);
  assert.deepEqual(first.checkpoint, { ...page.nextCheckpoint as object, acceptedCount: 8 });
  const last = pageDisposition(job, page, counts, 10, 10, true, true);
  assert.deepEqual(last.checkpoint, { phase: "hydrate_comments", postIds: ["t3_one", "t3_two"], missingComments: false });
  assert.equal(last.nextPage, true);
  const empty = pageDisposition(job, { ...page, nextCheckpoint: { phase: "fanout", candidates: [] } }, counts, 10, 10, true, true);
  assert.equal(empty.stopReason, "limit_reached");
  assert.equal(empty.checkpoint, null);
});

test("the schedule exception cannot continue discovery, a paused source or a failed remote run", () => {
  const schedule = { ...job, purpose: "scheduled", pages_committed: 2, request_json: { threadPlan: "monitor@2", allThreads: true } };
  const replies = { ...page, continueAfterLimit: true, nextCheckpoint: { phase: "hydrate_comments", postIds: ["t3_one"] } };
  const decide = (p: CollectedPage, active = true, enabled = true) =>
    pageDisposition(schedule, p, counts, 10, 10, active, enabled);
  assert.equal(decide(replies).nextPage, true);
  assert.equal(decide({ ...page, continueAfterLimit: true }).nextPage, false);
  assert.equal(decide(replies, false).nextPage, false);
  assert.equal(decide(replies, true, false).nextPage, false);
  const failed = decide({ ...replies, runChunk: { hasMore: false, state: {}, failure: "TIMED-OUT" } });
  assert.equal(failed.stopReason, "failed");
  assert.equal(failed.nextPage, false);
});
