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

export async function testDatabase(schemaDir?: string) {
  const template = schemaDir === undefined ? process.env.TEST_SOURCE_DATABASE_TEMPLATE : undefined;
  const db = await createTestDatabase(template);
  if (template) return db;
  try {
    await runMigrations({ pool: db.pool, schemaDir });
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}
