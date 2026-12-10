import { expect, test } from "vitest";
import { DiscordError } from "../discord/port.ts";
import { confirmedRecipients, settle } from "./reconcile.ts";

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

  const tried: number[] = [];
  const stuck = settle(
    ["a"],
    async (pending, n) => {
      tried.push(n);
      return pending;
    },
    (left) => `${left.length} still changed`,
  );
  await expect(stuck).rejects.toThrow(DiscordError);
  await expect(stuck).rejects.toMatchObject({
    kind: "unavailable",
    message: "1 still changed",
  });
  expect(tried).toEqual([0, 1, 2]);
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
});

test("only members of confirmed batches count as confirmed, and none once confirming stopped early", () => {
  const batches = [
    { key: "1", userIds: ["a", "b"] },
    { key: "2", userIds: ["c"] },
    { key: "3", userIds: ["d"] },
  ];
  const failed = { key: "2" };
  expect(
    confirmedRecipients(batches, { skipped: 0, problems: [failed] }),
  ).toEqual(["a", "b", "d"]);
  expect(
    confirmedRecipients(batches, { skipped: 1, problems: [failed] }),
  ).toEqual([]);
});
