import assert from "node:assert/strict";
import test from "node:test";
import { providerFilterCapabilities, queryHintsRestriction } from "../../src/modules/collection/config";
import { deriveTargetIdentity } from "../../src/modules/research/scope";

test("capabilities distinguish supported account filters from discarded hints", () => {
  assert.equal(providerFilterCapabilities("kaix", "account").supportsMinLikes, false);
  assert.match(queryHintsRestriction("kaix", "account", { minLikes: 5 }) ?? "", /does not support minLikes/);
  assert.equal(providerFilterCapabilities("twitterapis", "account").supportsLanguage, false);
  assert.match(queryHintsRestriction("twitterapis", "account", { language: "en" }) ?? "", /does not support language/);
  assert.equal(providerFilterCapabilities("scrapebadger", "search").engagementFilterMode, "native");
});

test("community search target identities retain both community and query", () => {
  const id = (query: string) => deriveTargetIdentity({ id: "1", label: "fixture", target: { type: "community", community: "LocalLLaMA", query } });
  assert.notEqual(id("llama").key, id("ollama").key);
  assert.notEqual(id("llama").key, deriveTargetIdentity({ id: "2", label: "fixture", target: { type: "community", community: "LocalLLaMA" } }).key);
});
