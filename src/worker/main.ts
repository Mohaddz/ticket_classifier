import { loadClassifier } from "../classifier/load";
import { classifierMode, databaseUrl, envInteger } from "../config";
import { ticketProcessor } from "./classify";
import { runWorker } from "./service";

const settings = {
  url: databaseUrl(),
  concurrency: envInteger("WORKER_CONCURRENCY", 1),
  lockDuration: envInteger("BULLMQ_LOCK_DURATION_MS", 90_000),
};
const mode = classifierMode();
const timeoutMs = envInteger("CLASSIFICATION_TIMEOUT_SECONDS", 60, 86_400) * 1_000;
const classifier = await loadClassifier(mode);

await runWorker(settings, (db) => ticketProcessor(db, classifier, mode, timeoutMs));
