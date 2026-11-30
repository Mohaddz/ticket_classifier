import { availableParallelism } from "node:os";
import { ClassificationError } from "../src/classifier/classifier";
import type { TicketInput } from "../src/ticket";

export function openLocalWorkers(concurrency: number) {
  const count = Math.min(concurrency, availableParallelism(), 4);
  const workers = Array.from({ length: count }, () => new Worker(new URL("./local-worker.ts", import.meta.url)));

  const predictors = workers.map((worker) => {
    let resolve: ((result: unknown) => void) | undefined;
    let reject: ((error: Error) => void) | undefined;
    let stopped: Error | undefined;

    worker.onmessage = ({ data }: MessageEvent<{ actual: unknown; error?: string }>) => {
      if (data.error) reject?.(new ClassificationError("MODEL_ERROR", data.error));
      else resolve?.(data.actual);
    };
    worker.onerror = () => {
      stopped = new Error("A local inference worker stopped");
      reject?.(stopped);
    };

    return (ticket: TicketInput): Promise<unknown> => {
      if (stopped) return Promise.reject(stopped);
      return new Promise((done, failed) => {
        resolve = done;
        reject = failed;
        worker.postMessage(ticket);
      });
    };
  });

  return {
    predictors,
    close() {
      for (const worker of workers) worker.terminate();
    },
  };
}
