import { runMigrations } from "bullmq";
import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { databaseUrl } from "../src/config";
import { createPool, inTransaction } from "../src/db/client";

const url = databaseUrl();
const db = createPool(url);

try {
  const directory = resolve(import.meta.dir, "../migrations");
  const files = (await readdir(directory)).filter((name) => name.endsWith(".sql")).sort();
  await inTransaction(db, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('loura_app_migrations'))");
    await client.query("CREATE TABLE IF NOT EXISTS app_migrations (name text PRIMARY KEY)");
    const { rows } = await client.query<{ name: string }>("SELECT name FROM app_migrations");
    const applied = new Set(rows.map((row) => row.name));
    for (const file of files) {
      if (applied.has(file)) continue;
      await client.query(await Bun.file(resolve(directory, file)).text());
      await client.query("INSERT INTO app_migrations (name) VALUES ($1)", [file]);
    }
  });
  const migrationClient = await db.connect();
  try {
    await runMigrations(migrationClient);
  } finally {
    migrationClient.release();
  }
  console.info("Database migrations applied");
} finally {
  await db.end();
}
