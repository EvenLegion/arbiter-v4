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
  REQUEUE_REPLY_MS,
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
  const { report } = progressReporter({
    discord,
    clock,
    log,
    row: row(900_000),
    bulk: true,
  });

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

test("a bulk action from a button shows progress in one ephemeral follow-up and ends it with the report", async () => {
  const discord = new FakeDiscord();
  const clock = settableClock(TEST_START);
  const target = { ...row(900_000), source: "button" as const };
  const reporter = progressReporter({
    discord,
    clock,
    log,
    row: target,
    bulk: true,
  });

  await reporter.report(counts);
  clock.advance(PROGRESS_MS);
  await reporter.report({ ...counts, done: 20 });
  const id = reporter.followUpId();
  const targets = reportTargets(target, "SUCCEEDED", clock.now(), true);
  const via = await deliverReport(
    { discord, log },
    target,
    targets,
    {
      content: "Done.",
    },
    id,
  );

  expect(targets).toEqual(["followUp", "dm"]);
  expect(reportTargets(target, "SUCCEEDED", clock.now(), false)).toEqual([]);
  expect(via).toBe("followUp");
  expect(discord.calls).toEqual([
    {
      method: "followUp",
      args: [
        "token",
        { content: "Working on it: 10 of 100 handled. (A-7)" },
        { ephemeral: true },
      ],
    },
    {
      method: "editFollowUp",
      args: [
        "token",
        id,
        { content: "Working on it: 20 of 100 handled. (A-7)" },
      ],
    },
    { method: "editFollowUp", args: ["token", id, { content: "Done." }] },
  ]);
});

test.each([
  ["longer than", REQUEUE_REPLY_MS, true],
  ["shorter than", REQUEUE_REPLY_MS - 1, false],
])(
  "a requeue %s the threshold decides whether the reply lists the finished steps",
  async (_, delayMs, replies) => {
    const discord = new FakeDiscord();
    const clock = settableClock(TEST_START);
    const { requeued } = progressReporter({
      discord,
      clock,
      log,
      row: row(900_000),
      bulk: false,
    });
    const steps = {
      draft: { status: "done", label: "Draft" },
      thread: { status: "done", label: "Thread" },
      rename: { status: "started", label: "Channel rename" },
    } as const;
    const runAt = new Date(TEST_START.getTime() + delayMs);

    await requeued(steps, runAt);

    const at = Math.ceil(runAt.getTime() / 1000);
    const content = [
      "Not finished yet. Done so far:",
      "- Draft: done.",
      "- Thread: done.",
      `The rest will run <t:${at}:R>, and this reply will show the report. (A-7)`,
    ].join("\n");
    expect(discord.calls).toEqual(
      replies ? [{ method: "editReply", args: ["token", { content }] }] : [],
    );
  },
);
