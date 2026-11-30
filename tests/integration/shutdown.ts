import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmod, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { until } from "./helpers";

const project = `loura-shutdown-${randomUUID().slice(0, 8)}`;
const gates = resolve(".tmp", project);
await mkdir(gates, { recursive: true });
await chmod(gates, 0o777);

const prefix = ["docker", "compose", "-p", project, "-f", "compose.yaml", "-f", "tests/integration/compose.shutdown.yaml"];
const env = {
  ...process.env, API_PORT: "0", DATABASE_URL: "postgresql://loura:loura@db:5432/loura",
  CLASSIFIER_MODE: "local", SEED_SAMPLE_TICKETS: "false", OPENROUTER_API_KEY: "", SHUTDOWN_GATES_DIR: gates,
};

async function compose(...args: string[]): Promise<string> {
  const process = Bun.spawn([...prefix, ...args], { env, stdout: "pipe", stderr: "pipe" });
  const [status, output, error] = await Promise.all([
    process.exited, new Response(process.stdout).text(), new Response(process.stderr).text(),
  ]);
  if (status !== 0) throw new Error(`Docker Compose ${args.join(" ")} failed (${status})\n${error}\n${output}`);
  return output.trim();
}

let apiUrl: string;

async function submit(id: string): Promise<void> {
  const response = await fetch(`${apiUrl}/tickets`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, subject: "Invoice", body: "Where is my invoice?" }),
    signal: AbortSignal.timeout(2_000),
  });
  assert.equal(response.status, 202);
  await response.body?.cancel();
}

async function ticketStatus(id: string): Promise<string> {
  const response = await fetch(`${apiUrl}/tickets/${id}`, { signal: AbortSignal.timeout(2_000) });
  assert.equal(response.status, 200);
  return (await response.json() as { status: string }).status;
}

async function waitForMarker(marker: string): Promise<void> {
  await until(marker, async () => await Bun.file(resolve(gates, marker)).exists() ? true : undefined, 25_000);
}

async function waitForCompleted(id: string, attempt: number): Promise<void> {
  await until(`${id} acknowledgement`, async () => {
    const result = await compose("exec", "-T", "db", "psql", "-U", "loura", "-d", "loura", "-At", "-c",
      `SELECT job.state::text || ':' || tickets.attempt FROM tickets
       JOIN bullmq.job ON job.id = tickets.run_id::text WHERE tickets.id = '${id}'`);
    return result === `completed:${attempt}` ? true : undefined;
  }, 30_000);
  assert.equal(await ticketStatus(id), "classified");
}

try {
  await compose("up", "-d", "--no-build");
  apiUrl = `http://${await compose("port", "api", "3000")}`;
  await until("API", async () => {
    try {
      const response = await fetch(`${apiUrl}/tickets`, { signal: AbortSignal.timeout(2_000) });
      await response.body?.cancel();
      return response.ok ? true : undefined;
    } catch {
      return undefined;
    }
  });

  await submit("drain");
  await waitForMarker("drain.before");
  await submit("waiting");
  const stopping = compose("stop", "worker");
  try {
    await until("worker drain signal", async () =>
      (await compose("logs", "worker")).includes("Worker draining") ? true : undefined);
  } finally {
    await Bun.write(resolve(gates, "drain.release"), "continue");
    await stopping;
  }
  await waitForCompleted("drain", 1);
  assert.equal(await ticketStatus("waiting"), "pending");
  await compose("start", "worker");
  await waitForCompleted("waiting", 1);

  await submit("forced");
  await waitForMarker("forced.before");
  await compose("kill", "-s", "SIGKILL", "worker");
  assert.equal(await ticketStatus("forced"), "pending");
  await compose("start", "worker");
  await waitForCompleted("forced", 2);

  await submit("committed");
  await waitForMarker("committed.after");
  await compose("kill", "-s", "SIGKILL", "worker");
  assert.equal(await ticketStatus("committed"), "classified");
  await compose("start", "worker");
  await waitForCompleted("committed", 1);
  console.log("Graceful stop, forced recovery, and result reuse passed");
} catch (error) {
  console.error(await compose("logs", "worker").catch(() => ""));
  throw error;
} finally {
  await compose("down", "--volumes");
}
