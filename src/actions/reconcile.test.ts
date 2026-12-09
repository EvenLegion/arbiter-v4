import { expect, test } from "vitest";
import { DiscordError } from "../discord/port.ts";
import { settle, SETTLE_ROUNDS } from "./reconcile.ts";

test("settling stops once nothing changed, and gives up with the caller's words after the last round", async () => {
  const rounds: (readonly string[])[] = [];
  await settle(
    ["a", "b"],
    async (pending) => {
      rounds.push(pending);
      return pending.slice(1);
    },
    () => "never",
  );
  expect(rounds).toEqual([["a", "b"], ["b"]]);

  const stuck = settle(
    ["a"],
    async (pending) => pending,
    (left) => `${left.length} still changed`,
  );
  await expect(stuck).rejects.toThrow(DiscordError);
  await expect(stuck).rejects.toMatchObject({
    kind: "unavailable",
    message: "1 still changed",
  });
  let calls = 0;
  await settle(
    [],
    async (pending) => {
      calls += 1;
      return pending;
    },
    () => "never",
  );
  expect(calls).toBe(0);
  expect(SETTLE_ROUNDS).toBe(3);
});
