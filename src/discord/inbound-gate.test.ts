import { expect, test } from "vitest";
import { createInboundGate } from "./inbound-gate.ts";

const fail = (error: unknown) => {
  throw error;
};

test("a join that arrives before listen() is handled once it opens; nothing is handled after it closes", async () => {
  const gate = createInboundGate<string>();
  const handled: string[] = [];
  gate.push("joined early", fail);
  expect(handled).toEqual([]);
  gate.open(async (event) => {
    handled.push(event);
  });
  gate.push("joined later", fail);
  await gate.settled(1_000);
  expect(handled).toEqual(["joined early", "joined later"]);
  gate.close();
  gate.push("joined after stop", fail);
  await gate.settled(1_000);
  expect(handled).toEqual(["joined early", "joined later"]);
});

test("settled waits for work already running, and a failure goes to its own handler", async () => {
  const gate = createInboundGate<string>();
  const { promise, resolve: finish } = Promise.withResolvers<void>();
  let done = false;
  gate.track(
    promise.then(() => {
      done = true;
    }),
    fail,
  );
  const errors: unknown[] = [];
  gate.track(Promise.reject(new Error("refused")), (error) => {
    errors.push(error);
  });
  let drained = false;
  const waiting = gate.settled(1_000).then((unfinished) => {
    drained = true;
    expect(unfinished).toBe(0);
  });
  await new Promise((resolve) => setImmediate(resolve));
  expect(drained).toBe(false);
  finish();
  await waiting;
  expect(drained).toBe(true);
  expect(done).toBe(true);
  expect(errors).toHaveLength(1);
});
