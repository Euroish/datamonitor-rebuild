import type { Pool } from "pg";

// Publication may briefly hold the task row. Skip that lock while the current
// committed lease remains valid; token changes, cancellation and expiry fail loud.
export async function renewResearchLease(pool: Pool, id: string, token: string): Promise<boolean> {
  const { rows: [row] } = await pool.query<{ valid: boolean }>(`
    WITH candidate AS (
      SELECT id FROM intel_research_task
      WHERE id=$1 AND status='running' AND lease_token=$2 AND lease_until>clock_timestamp()
      FOR UPDATE SKIP LOCKED
    ), renewed AS (
      UPDATE intel_research_task t SET lease_until=clock_timestamp()+interval '30 seconds'
      FROM candidate c WHERE t.id=c.id RETURNING t.id
    )
    SELECT EXISTS(SELECT 1 FROM renewed) OR EXISTS(
      SELECT 1 FROM intel_research_task
      WHERE id=$1 AND status='running' AND lease_token=$2 AND lease_until>clock_timestamp()
    ) AS valid`, [id, token]);
  return row.valid;
}
