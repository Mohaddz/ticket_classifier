import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { buildApi } from "../../src/api/app";
import { classifierVersion, localSummary } from "../../src/classifier/classifier";
import { createPool } from "../../src/db/client";
import { leaseOutbox, recordPublished } from "../../src/db/outbox";
import { beginAttempt, countStale, getTicket, requeueStaleBatch, requeueTicket, saveClassification } from "../../src/db/tickets";
import { ticketProcessor } from "../../src/worker/classify";
import { publishDue, reconcileFailures } from "../../src/worker/outbox";
import { classificationJobOptions, createClassificationQueue, createConsumer, queueConnection } from "../../src/worker/queue";
import type { Classification, ClassificationJob } from "../../src/ticket";
import { until } from "./helpers";

const serverUrl = process.env.TEST_DATABASE_URL;
if (!serverUrl) throw new Error("TEST_DATABASE_URL must point to a test Postgres server with CREATE DATABASE permission");

const databaseName = `loura_test_${randomUUID().replaceAll("-", "")}`;
const admin = createPool(serverUrl);
const url = new URL(serverUrl);
url.pathname = `/${databaseName}`;
const connection = queueConnection(url.toString());
const db = createPool(url.toString());
let queue: ReturnType<typeof createClassificationQueue> | undefined;
const stop = new AbortController();
const consumers: ReturnType<typeof createConsumer>[] = [];
const api = await buildApi(db, 12, false);

const validResult: Classification = { category: "billing", priority: "low", summary: localSummary };

function submit(id: string, body = "I was charged twice", remoteAddress = "127.0.0.1") {
  return api.inject({ method: "POST", url: "/tickets", remoteAddress, payload: { id, subject: "", body } });
}

async function runFor(ticketId: string): Promise<ClassificationJob> {
  const result = await db.query<{ runId: string }>("SELECT run_id AS \"runId\" FROM tickets WHERE id = $1", [ticketId]);
  const runId = result.rows[0]?.runId;
  assert.ok(runId);
  return { ticketId, runId };
}

async function main(): Promise<void> {
  await admin.query(`CREATE DATABASE ${databaseName}`);
  const migrate = Bun.spawn([process.execPath, "scripts/migrate.ts"], {
    env: { ...process.env, DATABASE_URL: url.toString() }, stdout: "inherit", stderr: "inherit",
  });
  assert.equal(await migrate.exited, 0);
  const testQueue = createClassificationQueue(connection);
  queue = testQueue;
  testQueue.on("error", (error) => console.error(error.message));
  await testQueue.waitUntilReady();

  const inputErrors = await Promise.all([
    api.inject({ method: "POST", url: "/tickets", payload: { id: 1, subject: "", body: "Text" } }),
    submit("invalid", "  "),
    api.inject("/tickets?cursor=bad"),
    api.inject("/tickets?limit=0"),
  ]);
  assert.ok(inputErrors.every((response) => response.statusCode === 400));
  assert.equal((await api.inject("/tickets/unknown")).statusCode, 404);

  const duplicates = await Promise.all([submit("duplicate"), submit("duplicate", "Different ticket body")]);
  assert.deepEqual(duplicates.map((response) => response.statusCode).sort(), [200, 202]);
  assert.deepEqual(duplicates[0]?.json(), duplicates[1]?.json());

  const outboxCount = await db.query("SELECT count(*)::int AS count FROM ticket_outbox WHERE ticket_id = 'duplicate'");
  assert.equal(outboxCount.rows[0]?.count, 1);
  await db.query("ALTER TABLE ticket_outbox ADD CONSTRAINT reject_test CHECK (ticket_id <> 'rollback')");
  assert.equal((await submit("rollback")).statusCode, 500);
  assert.equal(await getTicket(db, "rollback"), undefined);
  await db.query("ALTER TABLE ticket_outbox DROP CONSTRAINT reject_test");

  for (let index = 0; index < 12; index++) {
    await submit("duplicate", "Rate-limit probe", "127.0.0.2");
  }
  const throttled = await submit("throttled", "Rate-limit probe", "127.0.0.2");
  assert.equal(throttled.statusCode, 429);
  assert.ok(throttled.headers["retry-after"]);
  assert.equal(throttled.json().error.code, "RATE_LIMIT_EXCEEDED");

  assert.equal((await submit("second")).statusCode, 202);
  assert.equal((await submit("malformed")).statusCode, 202);
  const duplicateJob = await runFor("duplicate");
  const malformedJob = await runFor("malformed");

  const leases = await leaseOutbox(db, 10);
  const duplicateLease = leases.find((lease) => lease.runId === duplicateJob.runId);
  assert.ok(duplicateLease);
  for (const lease of leases) {
    await testQueue.add("classify", { ticketId: lease.ticketId, runId: lease.runId }, {
      ...classificationJobOptions, jobId: lease.runId,
    });
    if (lease.runId !== duplicateJob.runId) await recordPublished(db, lease);
  }

  const calls = new Map<string, number>();
  const attempts: number[] = [];
  const pendingStarts = new Set<string>();
  let releaseTogether!: () => void;
  const together = new Promise<void>((resolve) => { releaseTogether = resolve; });
  const classifier = {
    async classify({ id }: { id: string }) {
      calls.set(id, (calls.get(id) ?? 0) + 1);
      if (id === "malformed") {
        attempts.push(performance.now());
        return { ...validResult, priority: "unconfigured" };
      }
      pendingStarts.add(id);
      if (pendingStarts.size === 2) releaseTogether();
      await together;
      return validResult;
    },
  };
  for (let index = 0; index < 2; index++) {
    const consumer = createConsumer(connection, ticketProcessor(db, classifier, "local", 60_000), {
      concurrency: 1, lockDuration: 10_000,
    });
    consumer.on("error", (error) => console.error(error.message));
    consumers.push(consumer);
    void consumer.run().catch((error) => console.error(error));
  }

  await until("both consumers to finish distinct tickets", async () => {
    const states = await Promise.all(["duplicate", "second"].map(async (id) => (await getTicket(db, id))?.status));
    return states.every((status) => status === "classified") ? true : undefined;
  });
  assert.equal(calls.get("duplicate"), 1);
  assert.equal(calls.get("second"), 1);
  await until("first job acknowledgement", async () =>
    await testQueue.getJobState(duplicateJob.runId) === "completed" ? true : undefined);
  await db.query("UPDATE ticket_outbox SET lease_expires_at = now() WHERE run_id = $1", [duplicateJob.runId]);
  await publishDue(db, testQueue, stop.signal);
  assert.equal(await testQueue.getJobState(duplicateJob.runId), "completed");
  const outbox = await db.query("SELECT published_at FROM ticket_outbox WHERE run_id = $1", [duplicateJob.runId]);
  assert.ok(outbox.rows[0]?.published_at);

  const first = (await api.inject("/tickets?category=billing&priority=low&limit=1")).json();
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = (await api.inject(`/tickets?category=billing&priority=low&limit=1&cursor=${first.nextCursor}`)).json();
  assert.equal(second.items.length, 1);
  assert.notEqual(first.items[0].id, second.items[0].id);
  assert.equal(second.nextCursor, null);

  await until("invalid model output to exhaust retries", async () =>
    await testQueue.getJobState(malformedJob.runId) === "failed" ? true : undefined, 55_000);
  assert.equal(attempts.length, 3);
  assert.ok(attempts[1]! - attempts[0]! >= 4_800);
  assert.ok(attempts[2]! - attempts[1]! >= 29_800);
  await reconcileFailures(db, testQueue, undefined, stop.signal);
  const failed = await getTicket(db, "malformed");
  assert.deepEqual([failed?.status, failed?.category, failed?.priority, failed?.summary], ["failed", null, null, null]);

  assert.deepEqual((await Promise.all([
    requeueTicket(db, "malformed", classifierVersion), requeueTicket(db, "malformed", classifierVersion),
  ])).sort(), ["pending", "requeued"]);
  const fresh = await runFor("malformed");
  assert.notEqual(fresh.runId, malformedJob.runId);
  assert.equal(await beginAttempt(db, malformedJob, 3), undefined);
  assert.ok(await beginAttempt(db, fresh, 2));
  assert.equal(await saveClassification(db, fresh, 1, validResult, classifierVersion), false);
  assert.equal(await saveClassification(db, fresh, 2, validResult, classifierVersion), true);

  assert.equal(await countStale(db, classifierVersion + 1), 3);
  assert.equal(await countStale(db, classifierVersion + 1), 3);
  assert.equal(await requeueTicket(db, "duplicate", classifierVersion + 1), "requeued");
  assert.equal(await requeueStaleBatch(db, classifierVersion + 1, 1), 1);
  assert.equal(await requeueStaleBatch(db, classifierVersion + 1, 1), 1);
  assert.equal(await requeueStaleBatch(db, classifierVersion + 1, 1), 0);
  assert.equal(await countStale(db, classifierVersion + 1), 0);
  const seed = async () => {
    const child = Bun.spawn([process.execPath, "scripts/seed-sample-tickets.ts"], {
      env: { ...process.env, DATABASE_URL: url.toString(), SEED_SAMPLE_TICKETS: "true" },
      stdout: "pipe", stderr: "inherit",
    });
    const output = await new Response(child.stdout).text();
    assert.equal(await child.exited, 0);
    return JSON.parse(output);
  };
  assert.deepEqual(await seed(), { added: 50, existing: 0 });
  const seededRun = await runFor("t-1008");
  assert.equal((await getTicket(db, "t-1008"))?.subject, "");
  assert.deepEqual(await seed(), { added: 0, existing: 50 });
  assert.deepEqual(await runFor("t-1008"), seededRun);
  console.log("API, transactions, duplicate delivery, concurrency, retries, reclassification, and sample seeding passed");
  releaseTogether();
}

try {
  await main();
} finally {
  for (const consumer of consumers) await consumer.close(true);
  await Promise.allSettled([queue?.close(), api.close(), db.end()]);
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
}
