import { randomInt, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { positiveInteger } from "../src/config";
import type { TicketInput } from "../src/ticket";
import { readSampleTickets } from "./sample-fixtures";

const maxCount = 300;
const maxConcurrent = 12;

async function submitSamples(tickets: TicketInput[], endpoint: URL) {
  const stop = new AbortController();
  const started = performance.now();
  let blockedUntil = 0;
  let next = 0;
  let added = 0;
  let existing = 0;
  let rateLimitedRequests = 0;

  async function submit(ticket: TicketInput): Promise<202 | 200> {
    while (true) {
      let pause = blockedUntil - Date.now();
      while (pause > 0) {
        await delay(pause, undefined, { signal: stop.signal });
        pause = blockedUntil - Date.now();
      }

      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(ticket),
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(10_000)]),
      });
      await response.body?.cancel();
      if (response.status === 202 || response.status === 200) return response.status;
      if (response.status !== 429) throw new Error(`Could not submit ${ticket.id} (HTTP ${response.status})`);

      rateLimitedRequests++;
      const now = Date.now();
      const retryAfter = response.headers.get("retry-after");
      const seconds = retryAfter !== null && /^\d+$/.test(retryAfter) ? Number(retryAfter) : 60;
      const waitMs = Math.max(1, seconds) * 1000;
      if (blockedUntil <= now) console.error(`Rate limited. Resuming in ${Math.ceil(waitMs / 1000)}s.`);
      blockedUntil = Math.max(blockedUntil, now + waitMs);
    }
  }

  async function sendNext(): Promise<void> {
    for (let ticket = tickets[next++]; ticket; ticket = tickets[next++]) {
      if (await submit(ticket) === 202) added++;
      else existing++;
    }
  }

  try {
    await Promise.all(Array.from({ length: Math.min(maxConcurrent, tickets.length) }, () => sendNext()));
  } catch (error) {
    stop.abort();
    throw error;
  }

  return { requested: tickets.length, added, existing, rateLimitedRequests, durationMs: Math.round(performance.now() - started) };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { count: { type: "string" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help) {
    console.log("Usage: bash loura.sh samples [--count N]\nN can be 1–300 (default: 10).");
    return;
  }

  const count = positiveInteger(values.count ?? "10", "--count", maxCount);
  const fixtures = await readSampleTickets();
  const tickets = Array.from({ length: count }, () => ({
    ...fixtures[randomInt(fixtures.length)]!,
    id: `sample-${randomUUID()}`,
  }));
  const endpoint = new URL("/tickets", process.env.API_URL ?? "http://127.0.0.1:3000");
  console.log(JSON.stringify(await submitSamples(tickets, endpoint)));
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Sample submission failed");
  process.exitCode = 1;
}
