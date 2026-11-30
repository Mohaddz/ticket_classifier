import { databaseUrl, envInteger } from "../config";
import { createPool } from "../db/client";
import { buildApi } from "./app";

const host = process.env.HOST ?? "0.0.0.0";
const port = envInteger("PORT", 3000, 65_535);
const rate = envInteger("SUBMISSION_RATE_LIMIT_PER_MINUTE", 30);
const db = createPool(databaseUrl());
const app = await buildApi(db, rate);

try {
  await app.listen({ host, port });
} catch (error) {
  await db.end();
  throw error;
}

let closing: Promise<void> | undefined;
function stop(): void {
  closing ??= app.close().finally(() => db.end()).catch(() => {
    app.log.error("API shutdown failed");
    process.exitCode = 1;
  });
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
