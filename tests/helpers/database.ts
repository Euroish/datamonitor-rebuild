import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { runMigrations } from "../../src/storage/schema/run-migrations";

export async function createTestDatabase(template?: string) {
  const url = URL.parse(process.env.TEST_SOURCE_DATABASE_URL ?? "");
  assert.ok(
    url && ["postgres:", "postgresql:"].includes(url.protocol) &&
      ["localhost", "127.0.0.1"].includes(url.hostname) &&
      /^\/source_validation_[a-z0-9_]+$/.test(url.pathname) && !url.search && !url.hash,
    "TEST_SOURCE_DATABASE_URL must point to an isolated loopback source_validation_* PG16 instance without URL options",
  );
  assert.ok(template === undefined || /^source_validation_[a-f0-9]{32}$/.test(template), "Invalid test database template");
  const database = `source_validation_${randomUUID().replaceAll("-", "")}`;
  const adminUrl = new URL(url);
  adminUrl.pathname = "/postgres";
  const admin = new Pool({ connectionString: adminUrl.href, max: 1, connectionTimeoutMillis: 3000 });
  try {
    const { rows: [row] } = await admin.query("SHOW server_version_num");
    assert.equal(Math.floor(Number(row.server_version_num) / 10000), 16, "Tests require PostgreSQL 16");
    await admin.query(`CREATE DATABASE "${database}"${template ? ` TEMPLATE "${template}"` : ""}`);
  } catch (error) {
    await admin.end();
    throw error;
  }
  url.pathname = `/${database}`;
  const pool = new Pool({
    connectionString: url.href,
    max: 10,
    statement_timeout: 10000,
    options: "-c timezone=UTC",
  });
  let disconnected: Promise<void> | undefined;
  const disconnect = () => disconnected ??= pool.end();
  return {
    pool,
    name: database,
    url: url.href,
    disconnect,
    close: async () => {
      try {
        await disconnect();
        await admin.query(`DROP DATABASE "${database}"`);
      } finally {
        await admin.end();
      }
    },
  };
}

// Interleave a real committed read and its subsequent publication/authorization check.
export function afterFirstCommit(pool: Pool, hook: () => Promise<unknown>, onQuery?: (sql: string) => void): Pool {
  let fired = false;
  return new Proxy(pool, { get(target, property) {
    if (property === "connect") return async () => {
      const client = await target.connect();
      return new Proxy(client, { get(inner, key) {
        if (key === "query") return async (...args: unknown[]) => {
          if (typeof args[0] === "string") onQuery?.(args[0]);
          const result = await Reflect.apply(inner.query, inner, args);
          if (!fired && args[0] === "COMMIT") { fired = true; await hook(); }
          return result;
        };
        const value: unknown = Reflect.get(inner, key, inner);
        return typeof value === "function" ? value.bind(inner) : value;
      } });
    };
    const value: unknown = Reflect.get(target, property, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
}

export async function testDatabase(schemaDir?: string) {
  const template = schemaDir === undefined ? process.env.TEST_SOURCE_DATABASE_TEMPLATE : undefined;
  const db = await createTestDatabase(template);
  try {
    if(!template)await runMigrations({ pool: db.pool, schemaDir });
    if(!schemaDir)await db.pool.query(`INSERT INTO source_billing_account VALUES('apify','USD',10000),('twitterapis','credits',10000),('scrapebadger','credits',10000);
      INSERT INTO source_billing_price VALUES ('kaix','apify',1,0),('red_crawler','apify',1,0),('twitterapis','twitterapis',1,0),('scrapebadger','scrapebadger',1,0)`);
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}
