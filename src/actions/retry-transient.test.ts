import { expect, test } from "vitest";
import { UserError } from "./errors.ts";
import { retryTransient } from "./retry-transient.ts";

const refused = () =>
  Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });

test("a transient failure is retried after each delay, and any other error is thrown at once", async () => {
  const waited: number[] = [];
  const wait = async (ms: number) => {
    waited.push(ms);
  };
  let calls = 0;
  const result = await retryTransient(
    async () => {
      calls += 1;
      if (calls < 3) throw refused();
      return "recorded";
    },
    [1_000, 5_000, 30_000],
    wait,
  );
  expect(result).toBe("recorded");
  expect(waited).toEqual([1_000, 5_000]);

  waited.length = 0;
  await expect(
    retryTransient(() => Promise.reject(refused()), [1_000, 5_000], wait),
  ).rejects.toThrow("ECONNREFUSED");
  expect(waited).toEqual([1_000, 5_000]);

  waited.length = 0;
  await expect(
    retryTransient(
      () => Promise.reject(new UserError("Already running.", "Wait.")),
      [1_000],
      wait,
    ),
  ).rejects.toThrow("Already running");
  expect(waited).toEqual([]);

  let maybe = 0;
  await retryTransient(
    async () => {
      maybe += 1;
      if (maybe === 1) throw new UserError("May have been recorded.", "Check.");
    },
    [1_000],
    wait,
    (error) => error instanceof UserError,
  );
  expect(maybe).toBe(2);
});
