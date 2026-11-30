import { expect, test } from "bun:test";
import { setTimeout as delay } from "node:timers/promises";
import { classifyTicket, localSummary, validateClassification } from "../../src/classifier/classifier";

const ticket = { id: "test", subject: "Invoices", body: "Where are my invoices?" };
const result = { category: "billing", priority: "low", summary: localSummary } as const;

test("validates both labels and each mode's summary", () => {
  expect(validateClassification(result, "local")).toEqual(result);
  expect(validateClassification({ ...result, summary: " The customer needs their invoices. " }, "live").summary)
    .toBe("The customer needs their invoices.");

  for (const value of [
    null, {}, { ...result, category: "technical support" }, { ...result, priority: "urgent" },
    { ...result, summary: 42 }, { ...result, summary: " " }, { ...result, summary: "One sentence. A second sentence." },
  ]) {
    expect(() => validateClassification(value, "live")).toThrow("INVALID_MODEL_OUTPUT");
  }
  expect(() => validateClassification({ ...result, summary: "Unexpected" }, "local")).toThrow("INVALID_MODEL_OUTPUT");
});

test("discards a result returned after the inference deadline", async () => {
  const classifier = { async classify() { await delay(20); return result; } };
  await expect(classifyTicket(classifier, ticket, "local", 5)).rejects.toThrow("MODEL_TIMEOUT");
});
