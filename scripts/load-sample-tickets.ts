import { fileURLToPath } from "node:url";
import type { TicketInput } from "../src/ticket";

const fixture = fileURLToPath(new URL("../fixtures/sample-tickets.json", import.meta.url));
const tickets: TicketInput[] = await Bun.file(fixture).json();
const apiUrl = process.env.API_URL ?? "http://127.0.0.1:3000";

let added = 0;
let existing = 0;
for (const ticket of tickets) {
  const response = await fetch(new URL("/tickets", apiUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(ticket),
    signal: AbortSignal.timeout(10_000),
  });
  await response.body?.cancel();
  if (response.status === 202) added++;
  else if (response.status === 200) existing++;
  else throw new Error(`Could not submit ${ticket.id} (HTTP ${response.status})`);
}
console.log(JSON.stringify({ added, existing }));
