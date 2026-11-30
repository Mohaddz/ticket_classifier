import { setTimeout as delay } from "node:timers/promises";
import type { Pool } from "pg";
import { deferPublication, leaseOutbox, publishedPending, recordPublished } from "../db/outbox";
import { markFailed } from "../db/tickets";
import { classificationJobOptions, type ClassificationQueue } from "./queue";

export async function publishDue(db: Pool, queue: ClassificationQueue, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  const leases = await leaseOutbox(db, 8);
  const outcomes = await Promise.allSettled(leases.map(async (lease) => {
    const { runId, ticketId } = lease;
    try {
      await queue.add("classify", { ticketId, runId }, { ...classificationJobOptions, jobId: runId });
      await recordPublished(db, lease);
    } catch {
      console.warn("Outbox publish failed; will retry", { ticketId, runId });
      await deferPublication(db, lease);
    }
  }));
  if (outcomes.some((outcome) => outcome.status === "rejected")) {
    console.error("Outbox update failed; leases will expire");
  }
}

export async function reconcileFailures(
  db: Pool, queue: ClassificationQueue, cursor: string | undefined, signal: AbortSignal,
): Promise<string | undefined> {
  if (signal.aborted) return cursor;
  const page = await publishedPending(db, cursor, 32);
  for (const job of page) {
    if (signal.aborted) return cursor;
    if (await queue.getJobState(job.runId) === "failed") {
      await markFailed(db, job, "CLASSIFICATION_FAILED");
      console.warn("Classification failed permanently", job);
    }
  }
  return page.length === 32 ? page.at(-1)?.ticketId : undefined;
}

export async function runOutbox(db: Pool, queue: ClassificationQueue, signal: AbortSignal): Promise<void> {
  let cursor: string | undefined;
  let nextReconciliation = 0;
  while (!signal.aborted) {
    try {
      await publishDue(db, queue, signal);
      if (Date.now() >= nextReconciliation) {
        cursor = await reconcileFailures(db, queue, cursor, signal);
        nextReconciliation = Date.now() + (cursor === undefined ? 2_000 : 0);
      }
    } catch {
      console.error("Outbox iteration failed; will retry");
    }
    try {
      await delay(250, undefined, { signal });
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }
}
