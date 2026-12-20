import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Pool } from "pg";
import type { Actor } from "../../packages/contracts/src/access";
import { createFacetReader } from "../../src/modules/content/facets";

test("facet hits reauthorize project access and coalesce only identical aggregate queries", async () => {
  const actor: Actor = {
    userId: randomUUID(), sessionId: randomUUID(), email: "viewer@example.test",
    role: "viewer", clientKind: "browser", scopes: ["read"], allowedSourceIds: null,
  };
  const query = { from: "2025-01-01T00:00:00Z", to: "2025-01-08T00:00:00Z", projectId: randomUUID() };
  let version = "1", projectRevision = 1, authorized = true, checks = 0;
  const aggregates: string[] = [];
  const pool = {
    async query(sql: string, params?: unknown[]) {
      if (!params) return { rows: [{ version }] };
      aggregates.push(sql);
      return { rows: [] };
    },
  } as unknown as Pool;
  const read = createFacetReader(pool, async () => {
    checks++;
    if (!authorized) throw new Error("project revoked");
    return {
      id: query.projectId, revision: projectRevision, source_ids: [], filter: {},
      thread_aware: false, include_push_in_trends: false,
    };
  });
  await Promise.all([read(actor, query), read(actor, query)]);
  await read(actor, query);
  assert.equal(checks, 3);
  assert.equal(aggregates.length, 1);
  await read(actor, { ...query, availableOnly: true });
  await read(actor, { ...query, bucket: "6h" });
  await read({ ...actor, userId: randomUUID() }, query);
  projectRevision++;
  await read(actor, query);
  version = "2";
  await read(actor, query);
  assert.equal(aggregates.length, 6);
  authorized = false;
  await assert.rejects(read(actor, query), /project revoked/);
  assert.equal(aggregates.length, 6);
});
