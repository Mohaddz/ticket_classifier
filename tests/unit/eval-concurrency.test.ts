import { expect, test } from "bun:test";
import { processWindow, ticketWindows } from "../../evals/collect";

test("the eval runs at most 64 predictions before waiting for the next window", async () => {
  const tickets = Array.from({ length: 69 }, (_, index) => ({
    id: String(index), subject: "", body: "Invoice", category: "billing", priority: "low",
  } as const));
  const windows = ticketWindows(tickets, undefined, Infinity, 64);
  const first = await windows.next();
  expect(first.value).toHaveLength(64);

  let started = 0;
  let unlock!: () => void;
  const gate = new Promise<void>((resolve) => { unlock = resolve; });
  const predict = async ({ id }: { id: string }) => {
    started++;
    await gate;
    return { id };
  };
  const emitted: object[] = [];
  const processing = processWindow(first.value!, Array(64).fill(predict), null, async (record) => {
    emitted.push(record);
  });
  try {
    expect(started).toBe(64);
    expect(emitted).toHaveLength(0);
  } finally {
    unlock();
  }
  await processing;
  expect(emitted).toHaveLength(64);
  expect((await windows.next()).value).toHaveLength(5);
  expect((await windows.next()).done).toBe(true);
});
