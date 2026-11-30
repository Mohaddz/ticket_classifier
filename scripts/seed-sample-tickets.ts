import { databaseUrl } from "../src/config";
import { createPool } from "../src/db/client";
import { submitTicket } from "../src/db/tickets";
import { readSampleTickets } from "./sample-fixtures";

const enabled = process.env.SEED_SAMPLE_TICKETS ?? "true";
if (enabled === "false") {
  console.log("Startup sample seeding is disabled");
} else {
  if (enabled !== "true") throw new Error("SEED_SAMPLE_TICKETS must be true or false");

  const tickets = await readSampleTickets();
  const db = createPool(databaseUrl());
  try {
    let added = 0;
    for (const ticket of tickets) {
      const { created } = await submitTicket(db, ticket);
      if (created) added++;
    }
    console.log(JSON.stringify({ added, existing: tickets.length - added }));
  } finally {
    await db.end();
  }
}
