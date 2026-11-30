import type { Processor } from "bullmq";
import type { Pool } from "pg";
import { ClassificationError, classifierVersion, classifyTicket, type Classifier } from "../classifier/classifier";
import type { ClassifierMode } from "../config";
import { beginAttempt, saveClassification } from "../db/tickets";
import type { ClassificationJob } from "../ticket";

export function ticketProcessor(
  db: Pool, classifier: Classifier, mode: ClassifierMode, timeoutMs: number,
): Processor<ClassificationJob, void, string> {
  return async (job) => {
    const data = job.data;
    const attempt = job.attemptsStarted;
    const context = { ...data, attempt, mode };
    const ticket = await beginAttempt(db, data, attempt);
    if (!ticket) return;

    const startedAt = performance.now();
    try {
      const result = await classifyTicket(classifier, ticket, mode, timeoutMs);
      const saved = await saveClassification(db, data, attempt, result, classifierVersion);
      console.info("Classification finished", {
        ...context, durationMs: Math.round(performance.now() - startedAt), outcome: saved ? "classified" : "superseded",
      });
    } catch (error) {
      const code = error instanceof ClassificationError ? error.code : "RESULT_WRITE_ERROR";
      console.warn("Classification attempt failed", {
        ...context, durationMs: Math.round(performance.now() - startedAt), code,
        ...(error instanceof ClassificationError ? { detail: error.message } : {}),
      });
      throw new Error(code);
    }
  };
}
