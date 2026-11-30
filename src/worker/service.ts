import type { Processor } from "bullmq";
import type { Pool } from "pg";
import type { ClassificationJob } from "../ticket";
import { createPool } from "../db/client";
import { runOutbox } from "./outbox";
import { createClassificationQueue, createConsumer, queueConnection } from "./queue";

interface WorkerSettings {
  url: string;
  concurrency: number;
  lockDuration: number;
}

export async function runWorker(
  settings: WorkerSettings,
  createProcessor: (db: Pool) => Processor<ClassificationJob, void, string>,
): Promise<void> {
  const stopPublisher = new AbortController();
  const db = createPool(settings.url);
  const connection = queueConnection(settings.url);
  const queue = createClassificationQueue(connection);
  const worker = createConsumer(connection, createProcessor(db), {
    concurrency: settings.concurrency, lockDuration: settings.lockDuration,
  });
  queue.on("error", (error) => console.error("BullMQ queue error", { name: error.name }));
  worker.on("error", (error) => console.error("BullMQ worker error", { name: error.name }));

  let publisher: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  function stop(): void {
    if (closing) return;
    console.info("Worker draining");
    stopPublisher.abort();
    closing = (async () => {
      const drained = await Promise.allSettled([worker.close(), publisher]);
      const closed = await Promise.allSettled([queue.close(), db.end()]);
      if ([...drained, ...closed].some((result) => result.status === "rejected")) {
        process.exitCode = 1;
        console.error("Worker shutdown failed");
      }
    })();
  }

  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  try {
    await Promise.all([queue.waitUntilReady(), worker.waitUntilReady()]);
    if (!closing) {
      console.info("Worker ready", { concurrency: settings.concurrency });
      publisher = runOutbox(db, queue, stopPublisher.signal);
      await Promise.race([worker.run(), publisher]);
      if (!closing) throw new Error("A worker loop exited unexpectedly");
    }
  } finally {
    stop();
    await closing;
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
  }
}
