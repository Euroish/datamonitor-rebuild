import type { Pool, PoolClient } from "pg";

// With no registered worker, durable jobs can wait for initial startup. Once
// registered, its advertised connector capabilities govern admission.
export async function collectionWorkerDisabled(db: Pool | PoolClient, provider: string): Promise<boolean> {
  const {rows:[worker]} = await db.query<{enabled:boolean}>(
    `SELECT $1=ANY(enabled_providers) AS enabled FROM source_worker_heartbeat WHERE id='unified-collection'`, [provider]);
  return worker !== undefined && !worker.enabled;
}
