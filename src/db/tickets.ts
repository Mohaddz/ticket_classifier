import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { Category, Classification, ClassificationJob, Priority, Ticket, TicketInput, TicketStatus } from "../ticket";
import { inTransaction } from "./client";
import { insertOutbox } from "./outbox";

const ticketFields = `id, subject, body, status, category, priority, summary,
  created_at AS "createdAt", updated_at AS "updatedAt"`;

export async function submitTicket(db: Pool, input: TicketInput) {
  return inTransaction(db, async (client) => {
    const runId = randomUUID();
    const result = await client.query<Ticket>(`
      INSERT INTO tickets (id, subject, body, run_id) VALUES ($1, $2, $3, $4)
      ON CONFLICT (id) DO NOTHING RETURNING ${ticketFields}`,
      [input.id, input.subject, input.body, runId]);
    const ticket = result.rows[0];
    if (ticket) {
      await insertOutbox(client, { ticketId: ticket.id, runId });
      return { created: true, ticket };
    }

    // READ COMMITTED takes a fresh snapshot after a concurrent insert wins.
    const existing = await client.query<Ticket>(`SELECT ${ticketFields} FROM tickets WHERE id = $1`, [input.id]);
    const existingTicket = existing.rows[0];
    if (!existingTicket) throw new Error("Conflicting ticket disappeared");
    return { created: false, ticket: existingTicket };
  });
}

export async function getTicket(db: Pool, id: string): Promise<Ticket | undefined> {
  const result = await db.query<Ticket>(`SELECT ${ticketFields} FROM tickets WHERE id = $1`, [id]);
  return result.rows[0];
}

export interface TicketCursor {
  createdAt: string;
  id: string;
}

export interface TicketFilters {
  category?: Category;
  priority?: Priority;
  limit: number;
  cursor?: TicketCursor;
}

export async function listTickets(db: Pool, filters: TicketFilters): Promise<Ticket[]> {
  const conditions: string[] = [];
  const values: (string | number)[] = [];
  if (filters.category) conditions.push(`category = $${values.push(filters.category)}`);
  if (filters.priority) conditions.push(`priority = $${values.push(filters.priority)}`);
  if (filters.cursor) {
    const timeParameter = values.push(filters.cursor.createdAt);
    const idParameter = values.push(filters.cursor.id);
    conditions.push(`(created_at, id) < ($${timeParameter}, $${idParameter})`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await db.query<Ticket>(`
    SELECT ${ticketFields} FROM tickets ${where}
    ORDER BY created_at DESC, id DESC LIMIT $${values.push(filters.limit + 1)}`, values);
  return result.rows;
}

export async function beginAttempt(db: Pool, job: ClassificationJob, attempt: number): Promise<TicketInput | undefined> {
  const result = await db.query<TicketInput>(`
    UPDATE tickets SET attempt = $3
    WHERE id = $1 AND run_id = $2 AND status = 'pending' AND attempt < $3
    RETURNING id, subject, body`, [job.ticketId, job.runId, attempt]);
  return result.rows[0];
}

export async function saveClassification(
  db: Pool, job: ClassificationJob, attempt: number, result: Classification, version: number,
): Promise<boolean> {
  const update = await db.query(`
    UPDATE tickets SET status = 'classified', category = $4, priority = $5, summary = $6,
        classifier_version = $7, updated_at = now()
    WHERE id = $1 AND run_id = $2 AND attempt = $3 AND status = 'pending'`,
  [job.ticketId, job.runId, attempt, result.category, result.priority, result.summary, version]);
  return update.rowCount === 1;
}

export async function markFailed(db: Pool, job: ClassificationJob, code: string): Promise<void> {
  await db.query(`
    UPDATE tickets SET status = 'failed', failure_code = $3, updated_at = now()
    WHERE id = $1 AND run_id = $2 AND status = 'pending'`, [job.ticketId, job.runId, code]);
}

const resetClassification = `
  status = 'pending', category = NULL, priority = NULL, summary = NULL, classifier_version = NULL,
  failure_code = NULL, attempt = 0, updated_at = now()`;

export async function requeueTicket(db: Pool, id: string, version: number): Promise<TicketStatus | "requeued" | "unknown"> {
  return inTransaction(db, async (client) => {
    const runId = randomUUID();
    const updated = await client.query(`
      UPDATE tickets SET ${resetClassification}, run_id = $3
      WHERE id = $1 AND (status = 'failed' OR (status = 'classified' AND classifier_version < $2))
      RETURNING id`, [id, version, runId]);
    if (updated.rowCount) {
      await insertOutbox(client, { ticketId: id, runId });
      return "requeued";
    }
    const current = await client.query<{ status: TicketStatus }>("SELECT status FROM tickets WHERE id = $1", [id]);
    return current.rows[0]?.status ?? "unknown";
  });
}

export async function countStale(db: Pool, version: number): Promise<number> {
  const result = await db.query<{ count: string }>(`
    SELECT count(*) FROM tickets WHERE status = 'classified' AND classifier_version < $1`, [version]);
  return Number(result.rows[0]?.count);
}

export async function requeueStaleBatch(db: Pool, version: number, limit: number): Promise<number> {
  const result = await db.query(`
    WITH eligible AS (
      SELECT id FROM tickets WHERE status = 'classified' AND classifier_version < $1
      ORDER BY classifier_version, id LIMIT $2 FOR UPDATE
    ), requeued AS (
      UPDATE tickets SET ${resetClassification}, run_id = gen_random_uuid()
      FROM eligible WHERE tickets.id = eligible.id RETURNING tickets.id, tickets.run_id
    )
    INSERT INTO ticket_outbox (ticket_id, run_id) SELECT id, run_id FROM requeued`, [version, limit]);
  return result.rowCount ?? 0;
}
