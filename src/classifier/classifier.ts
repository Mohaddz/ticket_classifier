import type { ClassifierMode } from "../config";
import { categories, priorities, type Classification, type TicketInput } from "../ticket";

export const classifierVersion = 1;
export const localSummary = "This is the fixed summary for this ticket";
export const localModelId = "MoritzLaurer/xtremedistil-l6-h256-zeroshot-v1.1-all-33";
export const localModelRevision = "c07f66d9cbf781191bee66edfe8ad7856f045781";
export const decisionModelId = "baseten/groundhog-1";
export const summaryModelId = "liquid/lfm-3-1.7b";

export const categoryRubric = {
  billing: "invoices, payments, refunds, or charges",
  technical: "product errors, integration failures, or broken functionality",
  account: "sign-in, password resets, or profile and account changes",
  other: "feature requests, unclear issues, or general questions",
} as const;

export const priorityRubric = {
  low: "a routine request with little or no disruption",
  medium: "noncritical work is blocked",
  high: "a critical outage or a serious security incident",
} as const;

export interface Classifier {
  classify(ticket: TicketInput, signal: AbortSignal): Promise<unknown>;
}

export class ClassificationError extends Error {
  constructor(readonly code: string, message = code) {
    super(message);
    this.name = "ClassificationError";
  }
}

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });

export function validateClassification(value: unknown, mode: ClassifierMode): Classification {
  const invalid = new ClassificationError("INVALID_MODEL_OUTPUT");
  if (!value || typeof value !== "object") throw invalid;
  const { category, priority, summary } = value as Record<string, unknown>;
  const validCategory = categories.find((label) => label === category);
  const validPriority = priorities.find((label) => label === priority);
  if (!validCategory || !validPriority || typeof summary !== "string") throw invalid;

  const trimmed = summary.trim();
  const validSummary = mode === "local"
    ? summary === localSummary
    : Boolean(trimmed) && trimmed.length <= 1_200 && !/[\r\n\u0000]/.test(trimmed)
      && Array.from(sentences.segment(trimmed)).length === 1;
  if (!validSummary) throw invalid;
  return { category: validCategory, priority: validPriority, summary: trimmed };
}

export async function runModelWithDeadline<T>(
  run: (signal: AbortSignal) => Promise<T>, timeoutMs: number,
): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const output = await run(signal);
    if (signal.aborted || performance.now() >= deadline) throw new ClassificationError("MODEL_TIMEOUT");
    return output;
  } catch (error) {
    if (signal.aborted || performance.now() >= deadline) throw new ClassificationError("MODEL_TIMEOUT");
    if (error instanceof ClassificationError) throw error;
    throw new ClassificationError("MODEL_ERROR");
  }
}

export async function classifyTicket(
  classifier: Classifier, ticket: TicketInput, mode: ClassifierMode, timeoutMs: number,
): Promise<Classification> {
  const output = await runModelWithDeadline((signal) => classifier.classify(ticket, signal), timeoutMs);
  return validateClassification(output, mode);
}
