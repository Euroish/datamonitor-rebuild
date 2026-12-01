import { spawn } from "node:child_process";
import { once } from "node:events";
import { runMigrations } from "../src/storage/schema/run-migrations";
import { createTestDatabase } from "../tests/helpers/database";

async function main() {
  const files = process.argv.slice(2);
  const template = await createTestDatabase();
  try {
    await runMigrations({ pool: template.pool });
    await template.disconnect(); // PostgreSQL cannot clone a database with an open connection.
    const child = spawn(process.execPath, ["--import", "tsx", "--test", "--test-concurrency=2",
      ...(files.length ? files : ["tests/integration/*-postgres.test.ts"])], {
      env: { ...process.env, TEST_SOURCE_DATABASE_TEMPLATE: template.name },
      stdio: "inherit",
    });
    const [code] = await once(child, "exit");
    process.exitCode = code ?? 1;
  } finally {
    await template.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
