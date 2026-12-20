import type { Pool, PoolClient } from "pg";

// Read on every lookup, including stale hits. ACL and content revisions must
// come from the same committed snapshot. Embed as an uncorrelated subquery
// when reading authorized metadata to avoid a separate round trip.
export const contentRevisionSql = `SELECT revision::text || '/' ||
  (SELECT coalesce(sum(revision), 0) FROM content_read_revision) AS version
  FROM intel_precompute_acl WHERE singleton`;

export async function readContentRevision(pool: Pool | PoolClient): Promise<string> {
  const { rows: [row] } = await pool.query<{ version: string }>(contentRevisionSql);
  return row.version;
}
