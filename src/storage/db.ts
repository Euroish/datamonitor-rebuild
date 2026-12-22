import { Client, Pool, type PoolClient } from "pg";
import { AppError } from "../shared/errors";

export function createPool(connectionString = process.env.DATABASE_URL, max = 10, profile: "api" | "data" | "control" = "api") {
  if (!connectionString) throw new Error("DATABASE_URL is required");
  return new Pool({
    connectionString,
    // Background analyses already run concurrently with ingestion. Avoid
    // multiplying each scan into parallel workers sharing the DB's small /dev/shm.
    options: profile === "data" ? "-c timezone=UTC -c max_parallel_workers_per_gather=0" : "-c timezone=UTC",
    max,
    connectionTimeoutMillis: profile === "data" ? 15000 : 3000,
    statement_timeout: profile === "control" ? 1000 : profile === "data" ? 45000 : 8000,
    lock_timeout: profile === "control" ? 250 : 3000,
    idle_in_transaction_session_timeout: 10000,
  });
}

export async function transaction<T>(
  pool: Pool,
  action: (client: PoolClient) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const cancelled = () => new AppError(499, "Database work cancelled");
  if (signal?.aborted) throw cancelled();
  const acquiring = pool.connect();
  let abortWait: (() => void) | undefined;
  let client: PoolClient;
  try {
    client = signal ? await Promise.race([
      acquiring,
      new Promise<never>((_, reject) => {
        abortWait = () => reject(cancelled());
        signal.addEventListener("abort", abortWait, { once: true });
      }),
    ]) : await acquiring;
  } catch (error) {
    if (signal?.aborted) void acquiring.then(connection => connection.release(), () => {});
    throw error;
  } finally {
    if (abortWait) signal?.removeEventListener("abort", abortWait);
  }
  let released = false;
  // pg exposes the backend PID from BackendKeyData, but its TypeScript declaration omits it.
  const backendPid = (client as PoolClient & { processID: number }).processID;
  let cancellation: Promise<void> | undefined;
  const abort = () => {
    if (backendPid === undefined) {
      released = true;
      client.release(true);
      return;
    }
    const cancelClient = new Client({ ...pool.options, password: pool.options.password, connectionTimeoutMillis: 2000, query_timeout: 2000 });
    cancellation = (async () => {
      try {
        await cancelClient.connect();
        await cancelClient.query("SELECT pg_cancel_backend($1)", [backendPid]);
      } finally {
        await cancelClient.end().catch(() => {});
      }
    })().catch(() => {}).finally(() => {
      released = true;
      client.release(true);
    });
  };
  if (signal?.aborted) {
    client.release();
    throw cancelled();
  }
  signal?.addEventListener("abort", abort, { once: true });
  try {
    await client.query("BEGIN");
    const result = await action(client);
    if (signal?.aborted) throw cancelled();
    await client.query("COMMIT");
    return result;
  } catch (error) {
    if (signal?.aborted) {
      await cancellation;
      throw cancelled();
    }
    if (!released) await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    signal?.removeEventListener("abort", abort);
    await cancellation;
    if (!released) client.release();
  }
}
