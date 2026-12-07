import assert from "node:assert/strict";
import test from "node:test";
import type { Scope } from "../../packages/contracts/src/analytics-scope";
import { normalizeScope } from "../../src/shared/analytics-scope";
import { compileContentFilter } from "../../src/modules/content/search";

test("scope keys normalize set order and keep preset intent stable across snapshots", () => {
  const scope: Scope = { universe: "authorized", communities: ["r/Technology","books","books"], window: { preset: "90d" }, timeBasis: "published" };
  const first = normalizeScope(scope, "owner", new Date("2026-12-01T12:00:00Z"));
  const second = normalizeScope({ ...scope, communities: ["books","technology"] }, "owner", new Date("2026-12-02T12:00:00Z"));
  assert.equal(first.scopeKey, second.scopeKey);
  assert.notDeepEqual(first.resolvedWindow, second.resolvedWindow);
  assert.deepEqual(first.scope.communities, ["books","technology"]);
  assert.throws(() => normalizeScope({ ...scope, window: { from: "2026-01-01T00:00:00Z", to: "2026-04-02T00:00:00Z" } }, "owner"), { statusCode: 422 });
});

test("Boolean filters preserve field selection, parameterize terms, and bound query depth", () => {
  const expression = { op: "and" as const, args: [
    { op: "phrase" as const, value: "battery life", fields: ["title" as const] },
    { op: "not" as const, arg: { op: "term" as const, value: "sponsored" } },
  ] };
  const result = compileContentFilter({ allowedSourceIds: null }, { expression, platforms: [] });
  assert.ok(result.values.includes("%battery life%"));
  assert.match(result.text, /NOT/);
  assert.match(result.text, /substring/);
  assert.ok(result.values.some(value => Array.isArray(value) && value.length === 0));
  assert.equal(result.text.includes("battery life"), false);
  let query: Scope["query"] = { op: "term", value: "battery" };
  for (let i=0;i<8;i++) query = { op: "not", arg: query };
  assert.throws(() => compileContentFilter({ allowedSourceIds: null }, { expression: query }), { statusCode: 422 });
});
