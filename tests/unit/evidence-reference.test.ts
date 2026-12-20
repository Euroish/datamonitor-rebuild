import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { parseEvidenceRef } from "../../src/modules/research/analytics-runs";

test("pain cluster run references with input snapshots stay on the owned run path", () => {
  const ref={runId:randomUUID(),resultId:randomUUID(),moduleId:"pain_points",nodeId:"cluster:1"};
  const parse=(snapshotId:unknown, extra={})=>parseEvidenceRef(JSON.stringify({...ref,snapshotId,...extra}));
  for(const id of [undefined,ref.runId,randomUUID()]) assert.equal(parse(id).kind,"run");
  assert.equal(parse("a".repeat(64)+":30",{runId:undefined}).kind,"precomputed");
  assert.equal(parse("overview:abc",{resultId:"statistics",moduleId:"facets"}).kind,"precomputed");
  for(const id of [42,{},null,"overview:abc","a".repeat(64)+":31"]) assert.throws(()=>parse(id),{statusCode:422});
  assert.throws(()=>parse(ref.runId,{nodeId:"constructor"}),{statusCode:422});
});
