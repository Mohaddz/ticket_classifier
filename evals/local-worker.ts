import { ClassificationError, classifyTicket } from "../src/classifier/classifier";
import { createLocalClassifier } from "../src/classifier/xtremedistil";
import type { TicketInput } from "../src/ticket";

const classifier = await createLocalClassifier(1);

self.onmessage = async ({ data }: MessageEvent<TicketInput>) => {
  try {
    self.postMessage({ actual: await classifyTicket(classifier, data, "local", 60_000) });
  } catch (error) {
    self.postMessage({ actual: null, error: error instanceof ClassificationError ? error.message : "MODEL_ERROR" });
  }
};
