import type { TicketInput } from "../src/ticket";

export async function readSampleTickets(): Promise<TicketInput[]> {
  const fixture = new URL("../fixtures/sample-tickets.json", import.meta.url);
  const tickets: TicketInput[] = await Bun.file(fixture).json();
  if (!tickets.length) throw new Error("No sample tickets are available");
  return tickets;
}
