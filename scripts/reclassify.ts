import { parseArgs } from "node:util";
import { classifierVersion } from "../src/classifier/classifier";
import { databaseUrl, positiveInteger } from "../src/config";
import { createPool } from "../src/db/client";
import { countStale, requeueStaleBatch, requeueTicket } from "../src/db/tickets";

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      stale: { type: "boolean" },
      "dry-run": { type: "boolean" },
      batch: { type: "string" },
    },
  });
  const id = positionals[0];
  if (values.stale ? positionals.length !== 0 : positionals.length !== 1 || values["dry-run"] || values.batch !== undefined) {
    throw new Error("Usage: reclassify <id> | reclassify --stale [--dry-run] [--batch <size>]");
  }
  const batchSize = positiveInteger(values.batch ?? "100", "--batch", 2_147_483_647);
  const db = createPool(databaseUrl());
  try {
    if (id !== undefined) {
      const outcome = await requeueTicket(db, id, classifierVersion);
      console.log(JSON.stringify({ id, outcome }));
      if (outcome === "unknown") process.exitCode = 1;
    } else if (values["dry-run"]) {
      console.log(JSON.stringify({ stale: await countStale(db, classifierVersion), dryRun: true }));
    } else {
      let requeued = 0;
      while (true) {
        const count = await requeueStaleBatch(db, classifierVersion, batchSize);
        if (!count) break;
        requeued += count;
      }
      console.log(JSON.stringify({ requeued }));
    }
  } finally {
    await db.end();
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Reclassification failed");
  process.exitCode = 1;
}
