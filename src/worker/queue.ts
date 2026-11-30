import { createPostgresBackend, withBackend } from "bullmq";
import type { Processor } from "bullmq";
import type { ClassificationJob } from "../ticket";

const queueName = "ticket_classification";
const { Queue, Worker } = withBackend(createPostgresBackend);

export const classificationJobOptions = {
  attempts: 3,
  backoff: { type: "classification" },
  removeOnComplete: false,
  removeOnFail: false,
} as const;

export function queueConnection(connectionString: string) {
  return { connectionString, connectionTimeoutMillis: 5_000, statement_timeout: 5_000, max: 5 };
}

export function createClassificationQueue(connection: ReturnType<typeof queueConnection>) {
  return new Queue<ClassificationJob, void, string>(
    queueName, { connection },
  );
}

export type ClassificationQueue = ReturnType<typeof createClassificationQueue>;

export function createConsumer(
  connection: ReturnType<typeof queueConnection>,
  processor: Processor<ClassificationJob, void, string>,
  options: { concurrency: number; lockDuration: number },
) {
  return new Worker<ClassificationJob, void, string>(
    queueName, processor, {
      connection,
      ...options,
      autorun: false,
      stalledInterval: 5_000,
      maxStalledCount: 2,
      maxStartedAttempts: 3,
      settings: { backoffStrategy: (attemptsMade) => attemptsMade === 1 ? 5_000 : 30_000 },
    },
  );
}
