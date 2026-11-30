import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { classifierMode, positiveInteger } from "../src/config";
import {
  ClassificationError, classifierVersion, classifyTicket, decisionModelId,
  localModelId, localModelRevision, localSummary, runModelWithDeadline, summaryModelId,
} from "../src/classifier/classifier";
import { createGroundhogClassifier } from "../src/classifier/groundhog";
import { loadClassifier } from "../src/classifier/load";
import { categories, priorities, type Category, type Priority, type TicketInput } from "../src/ticket";
import { openLocalWorkers } from "./collector-workers";

interface LabeledTicket extends TicketInput {
  category: Category;
  priority: Priority;
  holdout?: boolean;
}

type Predict = (ticket: TicketInput) => Promise<unknown>;

function labeledTicket(value: unknown, location: string): LabeledTicket {
  if (value && typeof value === "object") {
    const row = value as Record<string, unknown>;
    const category = categories.find((label) => label === row.category);
    const priority = priorities.find((label) => label === row.priority);
    if (typeof row.id === "string" && row.id.trim() && typeof row.subject === "string" &&
        typeof row.body === "string" && row.body.trim() && category && priority &&
        (row.holdout === undefined || typeof row.holdout === "boolean")) {
      return { id: row.id, subject: row.subject, body: row.body, category, priority, holdout: row.holdout };
    }
  }
  throw new Error(`${location}: expected id, subject, body, category, and priority`);
}

async function* readDataset(path: string): AsyncGenerator<LabeledTicket> {
  const input = createReadStream(path, { encoding: "utf8" });
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    let number = 0;
    for await (const line of lines) {
      number++;
      if (!line.trim()) continue;
      const location = `Dataset line ${number}`;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        throw new Error(`${location}: invalid JSON`);
      }
      yield labeledTicket(value, location);
    }
  } finally {
    lines.close();
    input.destroy();
  }
}

async function readFixtures(): Promise<LabeledTicket[]> {
  const labels: (Partial<TicketInput> & { id: string })[] =
    await Bun.file(new URL("./labeled-tickets.json", import.meta.url)).json();
  const samples: TicketInput[] = await Bun.file(new URL("../fixtures/sample-tickets.json", import.meta.url)).json();
  const byId = new Map(samples.map((ticket) => [ticket.id, ticket]));
  return labels.map((label) => labeledTicket({ ...byId.get(label.id), ...label }, `Fixture ${label.id}`));
}

async function writeLine(data: object): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    process.stdout.write(JSON.stringify(data) + "\n", (error) => error ? reject(error) : resolve());
  });
}

async function createLivePredictor(labelsOnly: boolean): Promise<Predict> {
  if (labelsOnly) {
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) throw new Error("OPENROUTER_API_KEY is required in live mode");
    const decide = createGroundhogClassifier(apiKey);
    return (ticket) => runModelWithDeadline((signal) => decide(ticket, signal), 60_000);
  }

  const classifier = await loadClassifier("live");
  return (ticket) => classifyTicket(classifier, ticket, "live", 60_000);
}

export async function* ticketWindows(
  tickets: AsyncIterable<LabeledTicket> | LabeledTicket[], fixture: string | undefined, limit: number, size: number,
): AsyncGenerator<LabeledTicket[]> {
  let window: LabeledTicket[] = [];
  let remaining = limit;
  for await (const ticket of tickets) {
    if (fixture !== undefined && ticket.id !== fixture) continue;
    window.push(ticket);
    remaining--;
    if (remaining === 0 || fixture !== undefined) break;
    if (window.length === size) {
      yield window;
      window = [];
    }
  }
  if (window.length) yield window;
}

export async function processWindow(
  window: LabeledTicket[], predictors: Predict[], fixedSummary: string | null, emit = writeLine,
): Promise<void> {
  let next = 0;
  await Promise.all(predictors.slice(0, window.length).map(async (predict) => {
    for (let ticket = window[next++]; ticket; ticket = window[next++]) {
      const { id, subject, body, category, priority, holdout } = ticket;
      const input = { id, subject, body };
      const expected = { category, priority, summary: fixedSummary };
      const record = { input, expected, holdout: holdout ?? false };
      try {
        const actual = await predict(input);
        await emit({ ...record, actual });
      } catch (error) {
        if (!(error instanceof ClassificationError)) throw error;
        await emit({ ...record, actual: null, error: error.message });
      }
    }
  }));
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      mode: { type: "string" },
      fixture: { type: "string" },
      dataset: { type: "string" },
      limit: { type: "string" },
      concurrency: { type: "string" },
      "labels-only": { type: "boolean" },
    },
  });
  const mode = classifierMode(values.mode ?? "local");
  const labelsOnly = values["labels-only"] ?? false;
  if (labelsOnly && mode !== "live") throw new Error("--labels-only requires --mode live");
  const limit = values.limit === undefined ? Infinity : positiveInteger(values.limit, "--limit");
  const concurrency = positiveInteger(values.concurrency ?? "64", "--concurrency", 256);
  const tickets = values.dataset === undefined ? await readFixtures() : readDataset(values.dataset);
  const total = Array.isArray(tickets)
    ? values.fixture === undefined
      ? Math.min(limit, tickets.length)
      : Number(tickets.some((ticket) => ticket.id === values.fixture))
    : null;

  const models = mode === "local"
    ? { classifier: localModelId, revision: localModelRevision }
    : { classifier: decisionModelId, ...(labelsOnly ? {} : { summarizer: summaryModelId }) };
  const workerLimit = Math.min(concurrency, limit, total || Infinity, values.fixture ? 1 : Infinity);
  const local = mode === "local" ? openLocalWorkers(workerLimit) : undefined;
  const control = createInterface({ input: process.stdin, terminal: false });
  const acknowledgements = control[Symbol.asyncIterator]();
  try {
    const predictors = local?.predictors ?? Array<Predict>(concurrency).fill(await createLivePredictor(labelsOnly));
    await writeLine({ mode, classifierVersion, models, total, concurrency, ...(local ? { localWorkers: predictors.length } : {}) });

    let count = 0;
    for await (const window of ticketWindows(tickets, values.fixture, limit, concurrency)) {
      await processWindow(window, predictors, mode === "local" ? localSummary : null);
      count += window.length;
      await writeLine({ windowComplete: true });
      if ((await acknowledgements.next()).done) throw new Error("Eval runner closed before acknowledging results");
    }
    if (!count) throw new Error(values.fixture === undefined ? "The eval dataset is empty" : "No matching eval fixture");
  } finally {
    control.close();
    process.stdin.pause();
    local?.close();
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Classifier collection failed");
    process.exitCode = 1;
  }
}
