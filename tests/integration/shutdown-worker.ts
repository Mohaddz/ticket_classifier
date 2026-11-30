import { join } from "node:path";
import { localSummary } from "../../src/classifier/classifier";
import { databaseUrl } from "../../src/config";
import { ticketProcessor } from "../../src/worker/classify";
import { runWorker } from "../../src/worker/service";
import { until } from "./helpers";

const gates = process.env.SHUTDOWN_GATES_DIR;
if (!gates) throw new Error("SHUTDOWN_GATES_DIR is required");

async function pause(ticketId: string, stage: "before" | "after"): Promise<void> {
  await Bun.write(join(gates!, `${ticketId}.${stage}`), "paused");
  await until(`${ticketId} release`, async () =>
    await Bun.file(join(gates!, `${ticketId}.release`)).exists() ? true : undefined, 45_000);
}

await runWorker({ url: databaseUrl(), concurrency: 1, lockDuration: 2_000 }, (db) => {
  const processTicket = ticketProcessor(db, {
    async classify({ id }) {
      await Bun.write(join(gates, `${id}.inference`), "started");
      return { category: "billing", priority: "low", summary: localSummary };
    },
  }, "local", 60_000);

  return async (job) => {
    const ticketId = job.data.ticketId;
    if (job.attemptsStarted === 1 && (ticketId === "drain" || ticketId === "forced")) {
      const classify = ticketProcessor(db, {
        async classify() {
          await pause(ticketId, "before");
          await Bun.write(join(gates, `${ticketId}.inference`), "started");
          return { category: "billing", priority: "low", summary: localSummary };
        },
      }, "local", 60_000);
      await classify(job);
      return;
    }
    await processTicket(job);
    if (job.attemptsStarted === 1 && ticketId === "committed") await pause(ticketId, "after");
  };
});
