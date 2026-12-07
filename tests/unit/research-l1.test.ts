import assert from "node:assert/strict";
import test from "node:test";
import { compileContentFilter } from "../../src/modules/content/search";
import { deriveTargetIdentity } from "../../src/modules/research/index";

test("research filters bind normalized communities and use the selected time basis", () => {
  const collected = compileContentFilter({ allowedSourceIds: null }, {
    platforms: ["reddit", "x"], kinds: ["post", "comment"],
    communities: ["r/LocalLLaMA", "MachineLearning"], languages: ["en", "zh"],
    timeBasis: "collected", from: "2026-11-01T00:00:00.000Z",
  });
  assert.ok(collected.values.some(value => JSON.stringify(value) === '["localllama","machinelearning"]'));
  assert.match(collected.text, /MIN\(d\.first_fetched_at\)/);
  const disabled = compileContentFilter({ role: "viewer", allowedSourceIds: [] }, {
    batchIds: ["aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1"],
  });
  assert.match(disabled.text, /d\.collection_source_id=ANY\(\$/);
  assert.deepEqual(disabled.values[0], []);
});

test("research target identity groups search, community, account and fallback sources", () => {
  assert.deepEqual(
    deriveTargetIdentity({ id: "s1", label: "x", target: { type: "search", query: "  Cursor IDE " } }),
    { key: "search:cursor ide", label: "Cursor IDE", targetType: "search" },
  );
  assert.deepEqual(
    deriveTargetIdentity({ id: "s2", label: "r/LocalLLaMA", target: { type: "community", community: "r/LocalLLaMA" } }),
    { key: "community:localllama", label: "r/LocalLLaMA", targetType: "community" },
  );
  assert.deepEqual(
    deriveTargetIdentity({ id: "s3", label: "@karpathy", target: { type: "account", account: "@karpathy" } }),
    { key: "account:karpathy", label: "@karpathy", targetType: "account" },
  );
  assert.deepEqual(
    deriveTargetIdentity({ id: "s4", label: "HN RSS", target: {} }),
    { key: "source:s4", label: "HN RSS", targetType: "source" },
  );
});
