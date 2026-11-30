import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { ClassificationJob } from "../ticket";

export async function insertOutbox(db: PoolClient, { ticketId, runId }: ClassificationJob): Promise<void> {
  await db.query("INSERT INTO ticket_outbox (ticket_id, run_id) VALUES ($1, $2)", [ticketId, runId]);
}

interface Lease extends ClassificationJob {
  token: string;
  attempts: number;
}

export async function leaseOutbox(db: Pool, limit: number): Promise<Lease[]> {
  const result = await db.query<Lease>(`
    WITH due AS (
      SELECT run_id FROM ticket_outbox
      WHERE published_at IS NULL AND next_publish_at <= now()
        AND (lease_expires_at IS NULL OR lease_expires_at <= now())
      ORDER BY next_publish_at, created_at, run_id
      LIMIT $1 FOR UPDATE SKIP LOCKED
    )
    UPDATE ticket_outbox AS outbox
    SET lease_token = $2, lease_expires_at = now() + interval '45 seconds',
        publish_attempts = publish_attempts + 1
    FROM due WHERE outbox.run_id = due.run_id
    RETURNING outbox.ticket_id AS "ticketId", outbox.run_id AS "runId",
              lease_token AS token, publish_attempts AS attempts`, [limit, randomUUID()]);
  return result.rows;
}

export async function recordPublished(db: Pool, lease: Lease): Promise<void> {
  await db.query(`
    UPDATE ticket_outbox SET published_at = now(), lease_token = NULL, lease_expires_at = NULL
    WHERE run_id = $1 AND lease_token = $2`, [lease.runId, lease.token]);
}

export async function deferPublication(db: Pool, lease: Lease): Promise<void> {
  const delay = lease.attempts >= 6 ? 30 : 2 ** (lease.attempts - 1);
  await db.query(`
    UPDATE ticket_outbox SET next_publish_at = now() + $3::integer * interval '1 second',
        lease_token = NULL, lease_expires_at = NULL
    WHERE run_id = $1 AND lease_token = $2`, [lease.runId, lease.token, delay]);
}

export async function publishedPending(db: Pool, after: string | undefined, limit: number): Promise<ClassificationJob[]> {
  const result = await db.query<ClassificationJob>(`
    SELECT tickets.id AS "ticketId", tickets.run_id AS "runId"
    FROM tickets JOIN ticket_outbox ON ticket_outbox.run_id = tickets.run_id
    WHERE tickets.status = 'pending' AND ticket_outbox.published_at IS NOT NULL
      AND ($1::text IS NULL OR tickets.id > $1)
    ORDER BY tickets.id LIMIT $2`, [after ?? null, limit]);
  return result.rows;
}
