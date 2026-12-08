import { expect, test } from "vitest";
import { settableClock } from "../clock.ts";
import { DiscordError } from "../discord/port.ts";
import { FakeDiscord } from "../discord/fake.ts";
import { createLog } from "../log.ts";
import { TEST_START } from "../testing/app.ts";
import {
  deliverReport,
  PROGRESS_MS,
  progressReporter,
  reportTargets,
} from "./delivery.ts";

const log = createLog("silent");

const row = (expiresInMs: number) => ({
  id: 7,
  source: "command" as const,
  actorDiscordUserId: "42",
  replyToken: "token",
  replyExpiresAt: new Date(TEST_START.getTime() + expiresInMs),
});

const counts = { total: 100, done: 10, failed: 0, warned: 0, skipped: 0 };

test("progress is sent only when it changed", async () => {
  const discord = new FakeDiscord();
  const clock = settableClock(TEST_START);
  const report = progressReporter({ discord, clock, log, row: row(900_000) });

  await report(counts);
  clock.advance(PROGRESS_MS);
  await report(counts);
  clock.advance(PROGRESS_MS);
  await report({ ...counts, done: 20 });

  expect(discord.calls.map((call) => call.args[1])).toEqual([
    { content: "Working on it: 10 of 100 handled. (A-7)" },
    { content: "Working on it: 20 of 100 handled. (A-7)" },
  ]);
});

test.each([
  ["the token has expired", -1, false],
  ["the reply edit fails", 900_000, true],
])("the report falls back to a DM when %s", async (_, expiresInMs, fails) => {
  const discord = new FakeDiscord();
  if (fails) discord.failNext("editReply", new DiscordError("token_expired"));
  const target = row(expiresInMs);
  const targets = reportTargets(target, "SUCCEEDED", TEST_START);
  const via = await deliverReport({ discord, log }, target, targets, {
    content: "Done.",
  });

  expect(via).toBe("dm");
  expect(discord.calls).toEqual([
    {
      method: "sendDm",
      args: ["42", { content: "Done." }, { nonce: "A-7:report" }],
    },
  ]);
});
